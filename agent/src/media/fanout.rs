//! The stream's side of the str0m transport (`--transport str0m`): encoded
//! pictures leave the pipeline once, at the element "rtcout", and go to every
//! browser's `rtc::Peer`.
//!
//!   capture -> videoconvert -> H.264 encoder -> h264parse -> "rtcout" => peers
//!
//! No sound yet: browsers are told so in "caps".

use super::*;
use crate::rtc::{self, Feed, Frame};
use std::time::{Duration, Instant};

/// One browser, on either transport.
pub enum Peer {
    Gst(GstPeer),
    Rtc(RtcPeer),
}

impl Peer {
    pub fn start(sid: &str, opts: &MediaOpts, ice: &[IceServer], links: &Links) -> Result<Self> {
        Ok(match opts.transport {
            Transport::Webrtcbin => Self::Gst(GstPeer::start(sid, opts, ice, links)?),
            Transport::Str0m => Self::Rtc(RtcPeer::start(sid, opts, links)?),
        })
    }
    /// Media and data flow between the two ends (ICE and DTLS are up): the
    /// session no longer needs the signaling server.
    pub fn connected(&self) -> bool {
        match self {
            Self::Gst(p) => p.connected(),
            Self::Rtc(p) => p.peer.connected(),
        }
    }
    pub fn set_answer(&self, sdp: &str) -> Result<()> {
        match self {
            Self::Gst(p) => p.set_answer(sdp),
            Self::Rtc(p) => p.peer.set_answer(sdp),
        }
    }
    pub fn add_ice(&self, mline: u32, candidate: &str) {
        match self {
            Self::Gst(p) => p.add_ice(mline, candidate),
            // Everything shares one transport, so the line doesn't matter.
            Self::Rtc(p) if !candidate.is_empty() => p.peer.add_ice(candidate),
            Self::Rtc(_) => {}
        }
    }
    pub fn chans(&self) -> &Channels<DataChan> {
        match self {
            Self::Gst(p) => &p.chans,
            Self::Rtc(p) => &p.chans,
        }
    }
}

pub struct RtcPeer {
    sid: String,
    peer: rtc::Peer,
    chans: Channels<DataChan>,
    // Last: the stream stops with its last peer.
    stream: Arc<Stream>,
}

impl RtcPeer {
    fn start(sid: &str, opts: &MediaOpts, links: &Links) -> Result<Self> {
        let stream = Stream::shared(opts, links)?;
        let fanout = stream.fanout.clone().context("the stream runs on the other transport")?;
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
        });
        wire_file_channel(&chans.file, sid, links);
        for dc in [&chans.input, &chans.mouse] {
            wire_data_channel(dc, sid, links, opts, &viewer.pinger, &stream, &viewer.view, &viewer.said_bye);
        }
        wire_greeting(&chans.input, sid, links, &stream);
        fanout.viewers.lock().unwrap().push(viewer.clone());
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
        me.peer.launch(sid, start_kbps, rtc::Hooks { offer: Box::new(offer), candidate: Box::new(candidate), event: Box::new(event) })?;
        Ok(me)
    }
}

impl Drop for RtcPeer {
    fn drop(&mut self) {
        if let Some(f) = &self.stream.fanout {
            f.viewers.lock().unwrap().retain(|v| v.sid != self.sid);
        }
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

#[derive(Default)]
pub(super) struct Fanout {
    viewers: Mutex<Vec<Arc<Viewer>>>,
    pipeline: gst::glib::WeakRef<gst::Pipeline>,
    /// `Stream::wake`: a keyframe needs a picture, also on a still screen.
    wake: Mutex<Option<Arc<AtomicBool>>>,
    key: Mutex<KeyTimer>,
    last: Mutex<Option<Last>>,
}

/// The pipeline after the encoder.
pub(super) const TAIL: &str = "h264parse config-interval=-1 \
     ! video/x-h264,stream-format=byte-stream,alignment=au \
     ! fakesink name=rtcout sync=false async=false enable-last-sample=false";

impl Fanout {
    /// Hook up to the pipeline. Before `skip_still_frames`: a frame skipped
    /// here must not count there as shown.
    pub(super) fn attach(self: &Arc<Self>, pipeline: &gst::Pipeline) -> Result<()> {
        self.pipeline.set(Some(pipeline));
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
        let out = pipeline.by_name("rtcout").and_then(|s| s.static_pad("sink")).context("rtcout missing")?;
        let me = Arc::downgrade(self);
        out.add_probe(gst::PadProbeType::BUFFER, move |pad, info| {
            if let (Some(f), Some(buf)) = (me.upgrade(), info.buffer()) {
                f.send(pad, buf);
            }
            gst::PadProbeReturn::Ok
        });
        Ok(())
    }

    pub(super) fn set_wake(&self, wake: Arc<AtomicBool>) {
        *self.wake.lock().unwrap() = Some(wake);
    }

    fn hold(&self) -> bool {
        rtc::hold_encoder(self.viewers.lock().unwrap().iter().filter(|v| v.feed.connected()).map(|v| v.feed.health()))
    }

    fn send(&self, pad: &gst::Pad, buf: &gst::BufferRef) {
        let Some(pts) = buf.pts() else { return };
        // RTP time follows running time, as in the clock message.
        let at = pad
            .sticky_event::<gst::event::Segment>(0)
            .and_then(|s| s.segment().downcast_ref::<gst::ClockTime>().and_then(|s| s.to_running_time(pts)))
            .unwrap_or(pts);
        let rtp = rtp_time(at);
        let Ok(map) = buf.map_readable() else { return };
        let frame = Arc::new(Frame { data: Arc::from(map.as_slice()), rtp, key: !buf.flags().contains(gst::BufferFlags::DELTA_UNIT) });
        *self.last.lock().unwrap() = Some(Last { rtp, at });
        for v in self.viewers.lock().unwrap().iter() {
            v.feed.push(&frame);
        }
    }

    fn request_key(&self) {
        if self.key.lock().unwrap().ask(Instant::now()) {
            self.force_key();
        }
    }

    fn force_key(&self) {
        let Some(out) = self.pipeline.upgrade().and_then(|p| p.by_name("rtcout")).and_then(|s| s.static_pad("sink")) else { return };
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
    pub(super) fn spawn_rate_control(self: &Arc<Self>, enc: EncCtl) {
        let me = self.clone();
        let spawned = std::thread::Builder::new().name("rate".into()).spawn(move || {
            let mut rc = RateControl {
                applied: rate::Controller::new(MIN_KBPS, enc.max_kbps).target_kbps(),
                fps: enc.fps,
                sliced: false,
                links: Default::default(),
                enc,
            };
            for n in 1u64.. {
                std::thread::sleep(Duration::from_millis(1000 / PROBES_PER_TICK as u64));
                let Some(encoder) = rc.enc.encoder() else { return };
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
                rc.set_bitrate(&encoder, &viewers);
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

fn rtp_time(at: gst::ClockTime) -> u64 {
    (at.nseconds() as u128 * 90_000 / 1_000_000_000) as u64
}

/// The bitrate for one link: most of what it is said to carry, and less while
/// packets queue up, so the queue drains.
fn want_kbps(estimate: u32, backlog: Duration, max: u32) -> u32 {
    let pct = match backlog.as_millis() {
        101.. => 60,
        51..=100 => 80,
        _ => 90,
    };
    ((estimate as u64 * pct / 100) as u32).min(max).max(MIN_KBPS)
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
    max_kbps: u32,
    fps: u32,
    loss: f64,
    rtt: Option<f64>,
    path: Option<String>,
}

struct RateControl {
    enc: EncCtl,
    links: std::collections::HashMap<String, RtcLink>,
    applied: u32,
    fps: u32,
    sliced: bool,
}

impl RateControl {
    /// Once a second: what each link allows.
    fn judge(&mut self, viewers: &[Arc<Viewer>]) {
        let enc = &self.enc;
        self.links.retain(|sid, _| viewers.iter().any(|v| &v.sid == sid));
        for v in viewers {
            let sid = &v.sid;
            let l = self.links.entry(sid.clone()).or_insert_with(|| RtcLink {
                judge: rate::Controller::new(MIN_KBPS, enc.max_kbps),
                meter: Default::default(),
                fast: Default::default(),
                boost: Default::default(),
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
            let want = want_kbps(v.feed.estimate_kbps(), v.feed.backlog(), l.max_kbps);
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
                "[{sid}] estimate {} kbps, queue {} ms ({:?}), loss {:.1}%, rtt {:?} ms, pli {}, nack {}, cap {max} kbps ({verdict:?})",
                v.feed.estimate_kbps(),
                v.feed.backlog().as_millis(),
                v.feed.health(),
                l.loss * 100.0,
                l.rtt.map(|r| (r * 1000.0).round()),
                st.plis,
                st.nacks
            );
        }
        let Some(fps) = self.links.values().map(|l| l.fps).min() else { return };
        if fps != self.fps {
            enc.set_fps(fps);
            self.fps = fps;
        }
        // One slice per core only while every link is a LAN (`x264_launch`).
        let lan = self.links.values().all(|l| l.fast.is_on());
        if let (true, true, Some(pipeline)) = (lan != self.sliced, enc.x264, enc.pipeline.upgrade()) {
            match swap_x264(&pipeline, self.applied, enc.gop, lan) {
                Ok(()) => tracing::info!("x264: {}", if lan { "one slice per core" } else { "one slice, one thread" }),
                Err(e) => tracing::warn!("x264 swap failed: {e:#}"),
            }
            self.sliced = lan;
        }
    }

    /// All share one encoder: it gets what the slowest link can take.
    fn set_bitrate(&mut self, encoder: &gst::Element, viewers: &[Arc<Viewer>]) {
        let max = |v: &Viewer| self.links.get(&v.sid).map_or(self.enc.max_kbps, |l| l.max_kbps);
        let Some(target) = viewers.iter().map(|v| want_kbps(v.feed.estimate_kbps(), v.feed.backlog(), max(v))).min() else { return };
        // The estimate moves all the time; the encoder needn't for 2%.
        if target.abs_diff(self.applied) * 50 > self.applied {
            // `judge` may just have replaced it.
            let encoder = self.enc.encoder().unwrap_or_else(|| encoder.clone());
            encoder.set_property("bitrate", target * 1000 / self.enc.unit);
            tracing::debug!("bitrate {} -> {target} kbps", self.applied);
            self.applied = target;
        }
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
        assert_eq!(want_kbps(3000, MS(80), 4000), 2400);
        assert_eq!(want_kbps(3000, MS(150), 4000), 1800);
        assert_eq!(want_kbps(30_000, MS(0), 4000), 4000);
        assert_eq!(want_kbps(100, MS(0), 4000), MIN_KBPS);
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
    fn rtp_time_is_90_khz() {
        assert_eq!(rtp_time(gst::ClockTime::from_mseconds(1000)), 90_000);
        // Past where 64-bit nanoseconds times the rate would overflow.
        assert_eq!(rtp_time(gst::ClockTime::from_seconds(400_000)), 36_000_000_000);
    }

    /// The real pipeline tail: what comes out is what the peers need.
    #[test]
    fn frames_leave_the_pipeline_whole() {
        gst::init().unwrap();
        if gst::ElementFactory::find("x264enc").is_none() {
            return;
        }
        let desc = format!(
            "videotestsrc is-live=true num-buffers=40 ! video/x-raw,width=320,height=240,framerate=30/1 \
             ! videoconvert name=convert ! x264enc name=enc tune=zerolatency speed-preset=ultrafast key-int-max=1000 ! {TAIL}"
        );
        let pipeline = gst::parse::launch(&desc).unwrap().downcast::<gst::Pipeline>().unwrap();
        let fanout = Arc::new(Fanout::default());
        fanout.attach(&pipeline).unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = seen.clone();
        pipeline.by_name("rtcout").unwrap().static_pad("sink").unwrap().add_probe(gst::PadProbeType::BUFFER, move |_, i| {
            let b = i.buffer().unwrap();
            let map = b.map_readable().unwrap();
            let kinds: Vec<u8> = map.windows(4).filter(|w| w[..3] == [0, 0, 1]).map(|w| w[3] & 31).collect();
            s.lock().unwrap().push((!b.flags().contains(gst::BufferFlags::DELTA_UNIT), kinds));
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
        assert_eq!((seen.len(), keys.len()), (40, 2), "one keyframe to start with, one asked for");
        for k in keys {
            assert!(k.1.contains(&7) && k.1.contains(&8) && k.1.contains(&5), "parameter sets with each keyframe: {:?}", k.1);
        }
        assert!(fanout.last.lock().unwrap().is_some_and(|l| l.rtp > 90_000));
    }
}
