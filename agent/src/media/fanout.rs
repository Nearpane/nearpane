//! The stream's side of the str0m transport: encoded pictures are read off the
//! pipeline once, on their way into rtph264pay, and go to every browser's
//! `rtc::Peer`. With no browser on str0m it does nothing.
//!
//!   capture -> videoconvert -> H.264 encoder -> h264parse -> rtph264pay -> ...
//!                                                         `=> str0m peers
//!
//! Sound likewise, between opusenc and rtpopuspay, to the browsers that asked
//! for it.

use super::*;
use super::annexb::{Layout, Packer};
use crate::gather::{Server, Url};
use crate::rtc::{self, Feed, Frame, Health, Sound};
use std::time::{Duration, Instant};

/// One browser on str0m.
pub(super) struct RtcPeer {
    sid: String,
    peer: rtc::Peer,
    chans: Channels<DataChan>,
    // Last: the stream stops with its last peer.
    stream: Arc<Stream>,
}

impl RtcPeer {
    pub(super) fn start(sid: &str, opts: &MediaOpts, ice: &[IceServer], links: &Links) -> Result<Self> {
        let stream = Stream::shared(opts, links)?;
        let fanout = stream.fanout.clone();
        let peer = rtc::Peer::new();
        let chan = |i: usize| DataChan::Rtc(peer.chans[i].clone());
        let chans = Channels { input: chan(rtc::INPUT), mouse: chan(rtc::MOUSE), file: chan(rtc::FILE) };
        let viewer = Arc::new(Viewer {
            sid: sid.to_string(),
            feed: peer.feed(),
            chans: chans.clone(),
            pinger: Arc::new(Pinger::new()),
            view: Arc::default(),
            said_bye: Arc::default(),
            sound: AtomicBool::new(false),
        });
        wire_file_channel(&chans.file, sid, links);
        for dc in [&chans.input, &chans.mouse] {
            wire_data_channel(dc, sid, links, opts, &viewer.pinger, &stream, &viewer.view, &viewer.said_bye);
        }
        wire_greeting(&chans.input, sid, links, &stream, Transport::Str0m);
        fanout.viewers.lock().unwrap().push(viewer.clone());
        let sound = stream.audio;
        // From here on, dropping it takes it off the stream again.
        let mut me = Self { sid: sid.to_string(), peer, chans, stream };

        // Probe for the cap from the start; `judge` takes over from here.
        set_desired(&viewer.feed, opts.bitrate_kbps);
        let (key, ws, id) = (links.key.clone(), links.ws.clone(), sid.to_string());
        let offer = move |sdp: String| {
            let mac = auth::mac(&key, "offer", &id, &sdp);
            let _ = ws.send(json!({ "type": "offer", "sid": id, "sdp": sdp, "mac": mac }));
        };
        let (ws, id) = (links.ws.clone(), sid.to_string());
        let candidate = move |c: String| {
            let _ = ws.send(json!({ "type": "ice", "sid": id, "candidate": c, "sdpMLineIndex": 0 }));
        };
        let (ctl, id, fanout) = (links.ctl.clone(), sid.to_string(), Arc::downgrade(&fanout));
        let event = move |e| match e {
            rtc::Event::Connected | rtc::Event::Keyframe => {
                if let Some(f) = fanout.upgrade() {
                    f.request_key();
                }
            }
            rtc::Event::Ended(reason) => {
                if viewer.said_bye.load(Relaxed) {
                    tracing::info!("[{id}] the browser closed the connection");
                } else {
                    tracing::warn!("[{id}] {reason}, the browser not having said goodbye");
                }
                let _ = ctl.send(Ctl::EndSession { sid: id.clone(), reason: reason.into() });
            }
        };
        let start_kbps = rate::Controller::new(MIN_KBPS, opts.bitrate_kbps).target_kbps();
        let net = rtc::Net { servers: servers(ice), tls: crate::tls::client_config(links.ca_cert.as_deref())? };
        me.peer.launch(sid, start_kbps, sound, net, rtc::Hooks { offer: Box::new(offer), candidate: Box::new(candidate), event: Box::new(event) })?;
        Ok(me)
    }
}

fn servers(ice: &[IceServer]) -> Vec<Server> {
    let each = ice.iter().flat_map(|s| s.urls().iter().map(move |u| (s, u)));
    each.filter_map(|(s, u)| {
        let url = Url::parse(u);
        if url.is_none() {
            tracing::debug!("not a server str0m can use: {u}");
        }
        Some(Server { url: url?, username: s.username.clone().unwrap_or_default(), password: s.credential.clone().unwrap_or_default() })
    })
    .collect()
}

impl Connection for RtcPeer {
    fn connected(&self) -> bool {
        self.peer.connected()
    }
    fn reached(&self) -> bool {
        self.peer.reached()
    }
    fn set_answer(&self, sdp: &str) -> Result<()> {
        self.peer.set_answer(sdp)
    }
    /// Everything shares one transport, so the line doesn't matter.
    fn add_ice(&self, _mline: u32, candidate: &str) {
        if !candidate.is_empty() {
            self.peer.add_ice(candidate);
        }
    }
    fn chans(&self) -> &Channels<DataChan> {
        &self.chans
    }
}

impl Drop for RtcPeer {
    fn drop(&mut self) {
        self.stream.fanout.viewers.lock().unwrap().retain(|v| v.sid != self.sid);
        tracing::debug!("[{}] off the stream", self.sid);
    }
}

struct Viewer {
    sid: String,
    feed: Feed,
    chans: Channels<DataChan>,
    pinger: Arc<Pinger>,
    view: Arc<Mutex<ViewPref>>,
    said_bye: Arc<AtomicBool>,
    /// It wants the sound (`{"t":"audio","on":true}`).
    sound: AtomicBool,
}

/// Least time between keyframes asked of the encoder. They are big, and with
/// several viewers one keyframe answers all who ask.
const KEY_EVERY: Duration = Duration::from_millis(300);
/// Ask again if a viewer still waits for one after this long.
const KEY_RETRY: Duration = Duration::from_millis(1000);

/// When to ask for keyframes. A request is never lost, at most put off.
#[derive(Default)]
struct KeyTimer {
    last: Option<Instant>,
    pending: bool,
}

impl KeyTimer {
    fn since(&self, now: Instant) -> Duration {
        self.last.map_or(Duration::MAX, |l| now.saturating_duration_since(l))
    }
    /// Someone needs one: whether to ask for it now.
    fn ask(&mut self, now: Instant) -> bool {
        self.pending = true;
        self.tick(now, false)
    }
    /// Now and then: whether to ask for one. `waiting`: a viewer can't start
    /// (or go on) without.
    fn tick(&mut self, now: Instant, waiting: bool) -> bool {
        let since = self.since(now);
        let go = (self.pending && since >= KEY_EVERY) || (waiting && since >= KEY_RETRY);
        if go {
            self.last = Some(now);
            self.pending = false;
        }
        go
    }
}

/// The last picture sent: its RTP time and its running time.
#[derive(Clone, Copy)]
struct Last {
    rtp: u64,
    at: gst::ClockTime,
}

pub(super) struct Fanout {
    viewers: Mutex<Vec<Arc<Viewer>>>,
    /// The browsers on webrtcbin: they need the encoder to go on.
    others: Arc<Mutex<Vec<Arc<RatePeer>>>>,
    pipeline: gst::glib::WeakRef<gst::Pipeline>,
    /// `Stream::wake`: a keyframe needs a picture, also on a still screen.
    wake: Mutex<Option<Arc<AtomicBool>>>,
    key: Mutex<KeyTimer>,
    last: Mutex<Option<Last>>,
    packer: Mutex<Packer>,
}

impl Fanout {
    pub(super) fn new(pipeline: &gst::Pipeline, others: Arc<Mutex<Vec<Arc<RatePeer>>>>) -> Self {
        Self {
            viewers: Mutex::default(),
            others,
            pipeline: pipeline.downgrade(),
            wake: Mutex::default(),
            key: Mutex::default(),
            last: Mutex::default(),
            packer: Mutex::default(),
        }
    }

    /// Hook up to the pipeline. Before `skip_still_frames`: a frame skipped
    /// here must not count there as shown.
    pub(super) fn attach(self: &Arc<Self>, pipeline: &gst::Pipeline) -> Result<()> {
        let convert = pipeline.by_name("convert").and_then(|c| c.static_pad("sink")).context("videoconvert missing")?;
        let me = Arc::downgrade(self);
        convert.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
            if !me.upgrade().is_some_and(|f| f.hold()) {
                return gst::PadProbeReturn::Ok;
            }
            // Dropped this way for GStreamer 1.22 (see `skip_still_frames`).
            info.data = None;
            info.flow_res = Ok(gst::FlowSuccess::Ok);
            gst::PadProbeReturn::Handled
        });
        let out = pipeline.by_name("pay").and_then(|s| s.static_pad("sink")).context("rtph264pay missing")?;
        let me = Arc::downgrade(self);
        out.add_probe(gst::PadProbeType::BUFFER, move |pad, info| {
            if let (Some(f), Some(buf)) = (me.upgrade(), info.buffer()) {
                f.send(pad, buf);
            }
            gst::PadProbeReturn::Ok
        });
        let Some(sound) = pipeline.by_name("apay").and_then(|s| s.static_pad("sink")) else { return Ok(()) };
        let me = Arc::downgrade(self);
        sound.add_probe(gst::PadProbeType::BUFFER, move |pad, info| {
            if let (Some(f), Some(buf)) = (me.upgrade(), info.buffer()) {
                f.send_sound(pad, buf);
            }
            gst::PadProbeReturn::Ok
        });
        Ok(())
    }

    pub(super) fn set_wake(&self, wake: Arc<AtomicBool>) {
        *self.wake.lock().unwrap() = Some(wake);
    }

    fn hold(&self) -> bool {
        let viewers = self.viewers.lock().unwrap();
        if viewers.is_empty() {
            return false;
        }
        let others = (!self.others.lock().unwrap().is_empty()).then_some(Health::Good);
        rtc::hold_encoder(viewers.iter().filter(|v| v.feed.connected()).map(|v| v.feed.health()).chain(others))
    }

    fn send(&self, pad: &gst::Pad, buf: &gst::BufferRef) {
        let viewers = self.viewers.lock().unwrap();
        if viewers.is_empty() {
            return;
        }
        let Some(frame) = self.frame(pad, buf) else { return };
        let frame = Arc::new(frame);
        for v in viewers.iter() {
            v.feed.push(&frame);
        }
    }

    fn send_sound(&self, pad: &gst::Pad, buf: &gst::BufferRef) {
        let viewers = self.viewers.lock().unwrap();
        let mut to = viewers.iter().filter(|v| v.sound.load(Relaxed)).peekable();
        if to.peek().is_none() {
            return;
        }
        let (Some(at), Ok(data)) = (running_time(pad, buf), buf.map_readable()) else { return };
        let sound = Arc::new(Sound { data: Arc::from(data.as_slice()), rtp: rtp_time(at, 48_000) });
        to.for_each(|v| v.feed.push_sound(&sound));
    }

    /// Whether a browser gets the sound.
    pub(super) fn set_sound(&self, sid: &str, on: bool) {
        if let Some(v) = self.viewers.lock().unwrap().iter().find(|v| v.sid == sid) {
            v.sound.store(on, Relaxed);
        }
    }

    /// The encoded picture in `buf`, as str0m takes it.
    fn frame(&self, pad: &gst::Pad, buf: &gst::BufferRef) -> Option<Frame> {
        let at = running_time(pad, buf)?;
        let caps = pad.current_caps()?;
        let caps = caps.structure(0)?;
        let config = caps.get::<gst::Buffer>("codec_data").ok();
        let config = config.as_ref().and_then(|b| b.map_readable().ok());
        let layout = match caps.get::<&str>("stream-format") {
            Ok("byte-stream") => Layout::AnnexB,
            _ => Layout::Avc(config.as_ref().map(|c| c.as_slice())),
        };
        let key = !buf.flags().contains(gst::BufferFlags::DELTA_UNIT);
        let data = self.packer.lock().unwrap().pack(&buf.map_readable().ok()?, layout, key);
        let rtp = rtp_time(at, 90_000);
        *self.last.lock().unwrap() = Some(Last { rtp, at });
        Some(Frame { data: data.into(), rtp, key })
    }

    fn request_key(&self) {
        if self.key.lock().unwrap().ask(Instant::now()) {
            self.force_key();
        }
    }

    fn force_key(&self) {
        let Some(out) = self.pipeline.upgrade().and_then(|p| p.by_name("pay")).and_then(|s| s.static_pad("sink")) else { return };
        out.push_event(gst::event::CustomUpstream::new(gst::Structure::builder("GstForceKeyUnit").field("all-headers", true).build()));
        if let Some(w) = &*self.wake.lock().unwrap() {
            w.store(true, Relaxed);
        }
    }

    /// `capture_clock` for this transport.
    fn clock(&self, pinger: &Pinger) -> Option<Value> {
        let offset = pinger.clock_offset()?;
        let last = (*self.last.lock().unwrap())?;
        let age = self.pipeline.upgrade()?.current_running_time()?.checked_sub(last.at)?;
        if age > gst::ClockTime::from_seconds(10) {
            return None;
        }
        let ms = pinger.now_ms() - age.nseconds() as f64 / 1e6 + offset;
        Some(json!({ "t": "clock", "rtp": last.rtp as u32, "ms": (ms * 1000.0).round() / 1000.0 }))
    }

    /// Like `spawn_rate_control`, with str0m's bandwidth estimate in place of
    /// our own controller's target. That one runs along as the judge of the
    /// link (`Verdict`), for the LAN and boost modes.
    pub(super) fn spawn_rate_control(self: &Arc<Self>, enc: Arc<SharedEncoder>) {
        let me = self.clone();
        let spawned = std::thread::Builder::new().name("rate".into()).spawn(move || {
            let mut rc = RateControl {
                asked: 0,
                applied: 0,
                links: Default::default(),
                enc,
            };
            for n in 1u64.. {
                std::thread::sleep(Duration::from_millis(1000 / PROBES_PER_TICK as u64));
                if rc.enc.ctl.encoder().is_none() {
                    return;
                }
                let mut viewers: Vec<Arc<Viewer>> = me.viewers.lock().unwrap().iter().filter(|v| v.feed.connected()).cloned().collect();
                for v in viewers.iter().filter(|v| v.chans.mouse.open()) {
                    v.chans.mouse.send(&json!({ "t": "ping", "ts": v.pinger.now_ms() }).to_string());
                }
                if me.key.lock().unwrap().tick(Instant::now(), viewers.iter().any(|v| v.feed.wants_key())) {
                    me.force_key();
                }
                // One that has gone quiet has no say in the bitrate.
                viewers.retain(|v| !v.feed.silent());
                let full = n % PROBES_PER_TICK as u64 == 0;
                if full {
                    rc.judge(&viewers);
                }
                rc.ask(&viewers);
                if full {
                    rc.report(&me, &viewers);
                }
            }
        });
        if let Err(e) = spawned {
            tracing::warn!("rate control disabled: {e}");
        }
    }
}

/// When `buf` was captured. RTP time follows it, as in the clock message.
fn running_time(pad: &gst::Pad, buf: &gst::BufferRef) -> Option<gst::ClockTime> {
    let pts = buf.pts()?;
    let segment = pad.sticky_event::<gst::event::Segment>(0);
    let at = segment.and_then(|s| s.segment().downcast_ref::<gst::ClockTime>().and_then(|s| s.to_running_time(pts)));
    Some(at.unwrap_or(pts))
}

fn rtp_time(at: gst::ClockTime, rate: u128) -> u64 {
    (at.nseconds() as u128 * rate / 1_000_000_000) as u64
}

/// The bitrate for one link: most of what it is said to carry, and less while
/// packets queue up (`wait`: how long), so the queue drains.
fn want_kbps(estimate: u32, wait: Duration, max: u32) -> u32 {
    let pct = match wait.as_millis() {
        101.. => 60,
        61..=100 => 70,
        31..=60 => 80,
        _ => 90,
    };
    ((estimate as u64 * pct / 100) as u32).min(max).max(MIN_KBPS)
}

/// How long packets for this viewer wait: here, or on the way. The estimate
/// climbs past what a slow link carries before it falls, and the queue that
/// makes there is seen first in the round trips.
fn wait(v: &Viewer) -> Duration {
    v.feed.backlog().max(v.pinger.queue())
}

/// Remembers the bitrate a link choked on. The estimate forgets: every few
/// seconds it climbs back to where the last queue came from.
#[derive(Default)]
struct Ceiling {
    /// The most to send, and when a queue last made it that.
    at: Option<(f64, Instant)>,
    last: Option<Instant>,
}

/// Packets waiting this long mean more is sent than the link carries.
const CHOKED: Duration = Duration::from_millis(60);
/// What is left of the bitrate that was too much.
const CEILING_PCT: f64 = 0.85;
/// The ceiling rises by this much a second at first, and faster if nothing
/// has queued up for a while: the link may have become a better one.
const CEILING_RISE: f64 = 0.02;
const CEILING_RISE_LATER: f64 = 0.15;
const CEILING_LATER: Duration = Duration::from_secs(12);

impl Ceiling {
    /// Several times a second: `sent` is the bitrate in use. Returns the most
    /// to use now.
    fn update(&mut self, now: Instant, wait: Duration, sent: u32) -> u32 {
        let dt = self.last.replace(now).map_or(0.0, |l| now.saturating_duration_since(l).as_secs_f64());
        if let Some((kbps, since)) = &mut self.at {
            let calm = now.saturating_duration_since(*since);
            let rise = if calm < CEILING_LATER { CEILING_RISE } else { CEILING_RISE_LATER };
            *kbps *= 1.0 + rise * dt;
            if wait >= CHOKED {
                // The same queue, still draining, says nothing new.
                if calm > Duration::from_secs(2) {
                    *kbps = kbps.min(sent as f64 * CEILING_PCT);
                }
                *since = now;
            }
        } else if wait >= CHOKED {
            self.at = Some((sent as f64 * CEILING_PCT, now));
        }
        self.kbps()
    }
    fn kbps(&self) -> u32 {
        self.at.map_or(u32::MAX, |(k, _)| k.max(MIN_KBPS as f64) as u32)
    }
}

/// What to probe for: a little above `max`, for the share `want_kbps` keeps back.
fn set_desired(feed: &Feed, max: u32) {
    feed.set_desired(max + max / 5);
}

/// How one viewer's link is doing.
struct RtcLink {
    judge: rate::Controller,
    meter: rate::LossMeter,
    fast: rate::FastLink,
    boost: rate::Boost,
    ceiling: Ceiling,
    max_kbps: u32,
    fps: u32,
    loss: f64,
    rtt: Option<f64>,
    path: Option<String>,
}

struct RateControl {
    enc: Arc<SharedEncoder>,
    links: std::collections::HashMap<String, RtcLink>,
    /// The bitrate last asked for, and what the encoder then got (less, if
    /// the browsers on webrtcbin can't take as much).
    asked: u32,
    applied: u32,
}

impl RateControl {
    /// Once a second: what each link allows.
    fn judge(&mut self, viewers: &[Arc<Viewer>]) {
        let enc = &self.enc.ctl;
        self.links.retain(|sid, _| viewers.iter().any(|v| &v.sid == sid));
        for v in viewers {
            let sid = &v.sid;
            let l = self.links.entry(sid.clone()).or_insert_with(|| RtcLink {
                judge: rate::Controller::new(MIN_KBPS, enc.max_kbps),
                meter: Default::default(),
                fast: Default::default(),
                boost: Default::default(),
                ceiling: Default::default(),
                max_kbps: 0,
                fps: enc.fps,
                loss: 0.0,
                rtt: None,
                path: None,
            });
            let st = v.feed.stats();
            l.loss = l.meter.update(st.packets, st.lost as i64);
            l.rtt = v.pinger.take().or(st.rtt.map(|r| r.as_secs_f64()));
            if st.path.is_some() && st.path != l.path {
                tracing::info!("[{sid}] network path: {}", st.path.as_deref().unwrap_or_default());
                l.path = st.path.clone();
            }
            let sample = rate::Sample { loss: l.loss, rtt: l.rtt };
            let (_, verdict) = l.judge.update(sample);
            let want = want_kbps(v.feed.estimate_kbps(), wait(v), l.max_kbps).min(l.ceiling.kbps());
            if enc.fast_fps > enc.fps || enc.fast_max_kbps > enc.max_kbps {
                match l.fast.update(sample, verdict) {
                    Some(true) => tracing::info!("[{sid}] fast local network: up to {} fps, {} kbps", enc.fast_fps, enc.fast_max_kbps),
                    Some(false) => tracing::info!("[{sid}] network slowed down: back to {} fps, {} kbps", enc.fps, enc.max_kbps),
                    None => {}
                }
            }
            if l.fast.is_on() {
                l.boost.reset();
            } else if enc.boost_fps > enc.fps || enc.boost_max_kbps > enc.max_kbps {
                match l.boost.update(sample, verdict, want as f64 >= l.max_kbps as f64 * rate::BOOST_AT_CAP) {
                    Some(true) => tracing::info!("[{sid}] the path has room: up to {} fps, {} kbps", enc.boost_fps, enc.boost_max_kbps),
                    Some(false) => tracing::info!("[{sid}] the path is busier: back to {} fps, {} kbps", enc.fps, enc.max_kbps),
                    None => {}
                }
            }
            let (fps, max) = if l.fast.is_on() {
                (enc.fast_fps, enc.fast_max_kbps)
            } else if l.boost.is_on() {
                (enc.boost_fps, enc.boost_max_kbps)
            } else {
                (enc.fps, enc.max_kbps)
            };
            let (fps, max) = v.view.lock().unwrap().apply(fps, max, enc.fast_fps.max(enc.fps));
            l.fps = fps;
            if max != l.max_kbps {
                l.max_kbps = max;
                set_desired(&v.feed, max);
            }
            tracing::debug!(
                "[{sid}] estimate {} kbps, queue {} ms ({:?}), on the way {} ms, loss {:.1}%, rtt {:?} ms, pli {}, nack {}, cap {max} kbps ({verdict:?})",
                v.feed.estimate_kbps(),
                v.feed.backlog().as_millis(),
                v.feed.health(),
                v.pinger.queue().as_millis(),
                l.loss * 100.0,
                l.rtt.map(|r| (r * 1000.0).round()),
                st.plis,
                st.nacks
            );
        }
    }

    /// All share one encoder: it gets what the slowest link can take.
    fn ask(&mut self, viewers: &[Arc<Viewer>]) {
        if viewers.is_empty() {
            self.applied = self.enc.ask(Transport::Str0m, None);
            return;
        }
        // Nobody judged yet: within a second.
        let Some(fps) = self.links.values().map(|l| l.fps).min() else { return };
        let (now, sent, max) = (Instant::now(), self.applied, self.enc.ctl.max_kbps);
        let want = |v: &Arc<Viewer>| {
            let (wait, link) = (wait(v), self.links.get_mut(&v.sid));
            let (max, ceiling) = link.map_or((max, u32::MAX), |l| (l.max_kbps, l.ceiling.update(now, wait, sent)));
            want_kbps(v.feed.estimate_kbps(), wait, max).min(ceiling)
        };
        let Some(kbps) = viewers.iter().map(want).min() else { return };
        // The estimate moves all the time; the encoder needn't for 2%.
        if kbps.abs_diff(self.asked) * 50 > self.asked {
            self.asked = kbps;
        }
        let lan = self.links.values().all(|l| l.fast.is_on());
        let loss = self.links.values().map(|l| l.loss).fold(0.0, f64::max);
        self.applied = self.enc.ask(Transport::Str0m, Some(Ask { kbps: self.asked, fps, lan, loss_pct: audio_loss_pct(loss) }));
    }

    fn report(&self, fanout: &Fanout, viewers: &[Arc<Viewer>]) {
        for v in viewers.iter().filter(|v| v.chans.input.open()) {
            if let Some(msg) = fanout.clock(&v.pinger) {
                v.chans.input.send(&msg.to_string());
            }
            let Some(l) = self.links.get(&v.sid) else { continue };
            let msg = json!({
                "t": "rate",
                "kbps": self.applied,
                "loss": (l.loss * 1000.0).round() / 10.0,
                "rttMs": l.rtt.map(|r| (r * 1000.0).round()),
                "queueMs": l.judge.queue_delay().map(|q| (q * 1000.0).round()),
                "fast": l.fast.is_on(),
                "boost": l.boost.is_on(),
            });
            v.chans.input.send(&msg.to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[test]
    fn bitrate_follows_the_estimate_and_the_queue() {
        assert_eq!(want_kbps(3000, MS(0), 4000), 2700);
        assert_eq!(want_kbps(3000, MS(40), 4000), 2400);
        assert_eq!(want_kbps(3000, MS(80), 4000), 2100);
        assert_eq!(want_kbps(3000, MS(150), 4000), 1800);
        assert_eq!(want_kbps(30_000, MS(0), 4000), 4000);
        assert_eq!(want_kbps(100, MS(0), 4000), MIN_KBPS);
    }

    #[test]
    fn a_link_that_choked_is_tried_again_slowly() {
        let (t, mut c) = (Instant::now(), Ceiling::default());
        let sec = |s: f64| t + Duration::from_secs_f64(s);
        assert_eq!(c.update(t, MS(40), 2700), u32::MAX);
        assert_eq!(c.update(sec(0.2), MS(90), 2700), 2295);
        // The same queue draining, at a lower bitrate by now, isn't news.
        assert!(c.update(sec(0.4), MS(70), 1900) >= 2295);
        // Then up, slowly.
        for i in 1..=25 {
            c.update(sec(0.4 + i as f64 * 0.2), MS(5), 2295);
        }
        let after_5 = c.kbps();
        assert!((2450..2600).contains(&after_5), "{after_5}");
        // Too much again: back down.
        assert!(c.update(sec(5.6), MS(80), 2500) < 2150);
        // Never again: soon out of the way.
        for i in 0..150 {
            c.update(sec(6.0 + i as f64 * 0.2), MS(5), 2100);
        }
        assert!(c.kbps() > 20_000, "{}", c.kbps());
    }

    #[test]
    fn keyframe_requests_are_spaced_but_never_lost() {
        let t = Instant::now();
        let mut k = KeyTimer::default();
        assert!(k.ask(t)); // the first at once
        assert!(!k.ask(t + MS(100))); // too soon: put off
        assert!(!k.tick(t + MS(200), false));
        assert!(k.tick(t + MS(300), false));
        assert!(!k.tick(t + MS(900), false)); // that one was answered
        // A viewer still without one gets another after a while.
        assert!(!k.tick(t + MS(900), true));
        assert!(k.tick(t + MS(1300), true));
    }

    #[test]
    fn rtp_time_counts_at_the_medias_rate() {
        assert_eq!(rtp_time(gst::ClockTime::from_mseconds(1000), 90_000), 90_000);
        assert_eq!(rtp_time(gst::ClockTime::from_mseconds(20), 48_000), 960);
        // Past where 64-bit nanoseconds times the rate would overflow.
        assert_eq!(rtp_time(gst::ClockTime::from_seconds(400_000), 90_000), 36_000_000_000);
    }

    /// The end of the real pipeline, whichever form of H.264 it settles on:
    /// what comes out is what the peers need.
    #[test]
    fn frames_leave_the_pipeline_whole() {
        gst::init().unwrap();
        if gst::ElementFactory::find("x264enc").is_none() {
            return;
        }
        for form in ["", "! video/x-h264,stream-format=avc,alignment=au", "! video/x-h264,stream-format=byte-stream,alignment=au"] {
            let desc = format!(
                "videotestsrc is-live=true num-buffers=40 ! video/x-raw,width=320,height=240,framerate=30/1 \
                 ! videoconvert name=convert ! x264enc name=enc tune=zerolatency speed-preset=ultrafast key-int-max=1000 \
                 ! h264parse {form} ! rtph264pay name=pay ! fakesink sync=false"
            );
            let pipeline = gst::parse::launch(&desc).unwrap().downcast::<gst::Pipeline>().unwrap();
            let fanout = Arc::new(Fanout::new(&pipeline, Arc::default()));
            fanout.attach(&pipeline).unwrap();
            let seen = Arc::new(Mutex::new(Vec::new()));
            let (s, f) = (seen.clone(), fanout.clone());
            pipeline.by_name("pay").unwrap().static_pad("sink").unwrap().add_probe(gst::PadProbeType::BUFFER, move |pad, i| {
                let frame = f.frame(pad, i.buffer().unwrap()).unwrap();
                let kinds: Vec<u8> = frame.data.windows(4).filter(|w| w[..3] == [0, 0, 1]).map(|w| w[3] & 31).collect();
                s.lock().unwrap().push((frame.key, kinds));
                gst::PadProbeReturn::Ok
            });
            pipeline.set_state(gst::State::Playing).unwrap();
            std::thread::sleep(MS(600));
            fanout.request_key();
            let bus = pipeline.bus().unwrap();
            let end = bus.timed_pop_filtered(gst::ClockTime::from_seconds(10), &[gst::MessageType::Eos, gst::MessageType::Error]);
            assert!(matches!(end.unwrap().view(), gst::MessageView::Eos(_)));
            pipeline.set_state(gst::State::Null).unwrap();
            let seen = seen.lock().unwrap();
            let keys: Vec<_> = seen.iter().filter(|f| f.0).collect();
            assert_eq!((seen.len(), keys.len()), (40, 2), "{form}: one keyframe to start with, one asked for");
            for k in keys {
                assert!(k.1.contains(&7) && k.1.contains(&8) && k.1.contains(&5), "{form}: parameter sets with each keyframe: {:?}", k.1);
            }
            assert!(seen.iter().filter(|f| !f.0).all(|f| f.1.contains(&1)), "{form}");
            assert!(fanout.last.lock().unwrap().is_some_and(|l| l.rtp > 90_000));
        }
    }
}
