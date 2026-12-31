//! The screen is captured and encoded once (`Stream`), and each browser gets
//! a WebRTC peer fed from it (`Peer`):
//!
//!   screen capture (platform backend) -> videoconvert -> H.264 encoder -> rtph264pay -> tee -> webrtcbin (one per browser)
//!
//! Which browser's input reaches the desktop is `collab::Room`'s call.

use anyhow::{anyhow, bail, Context, Result};
use gst::prelude::*;
use gst_webrtc::{WebRTCDataChannel, WebRTCPeerConnectionState, WebRTCRTPTransceiverDirection, WebRTCSDPType, WebRTCSessionDescription};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::mpsc::UnboundedSender;

use crate::auth;
use crate::chan::DataChan;
use crate::clipboard::{self, ClipCmd};
use crate::collab::{Chan, Channels, Room};
use crate::display;
use crate::platform::Desktop;
use crate::input::InputEvent;
use crate::rate;
use crate::turns::Forwarder;
use crate::Ctl;

mod annexb;
mod fanout;
mod share;
use share::{Ask, SharedEncoder};

/// One browser's connection. Dropping it closes it. The rest of the agent
/// doesn't know which transport it has; what its link can take goes to the
/// encoder through `SharedEncoder`.
pub trait Connection {
    /// Media and data flow between the two ends (ICE and DTLS are up): the
    /// session no longer needs the signaling server.
    fn connected(&self) -> bool;
    /// Whether that was ever so.
    fn reached(&self) -> bool;
    fn set_answer(&self, sdp: &str) -> Result<()>;
    fn add_ice(&self, mline: u32, candidate: &str);
    fn chans(&self) -> &Channels<DataChan>;
}
pub type Peer = Box<dyn Connection>;

/// Connect a browser to the stream over `transport`. Browsers on either share
/// one stream.
pub fn start_peer(transport: Transport, sid: &str, opts: &MediaOpts, ice: &[IceServer], links: &Links) -> Result<Peer> {
    Ok(match transport {
        Transport::Webrtcbin => Box::new(GstPeer::start(sid, opts, ice, links)?),
        Transport::Str0m => Box::new(fanout::RtcPeer::start(sid, opts, ice, links)?),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum Encoder {
    /// A hardware (GPU) encoder that works on this machine, else software.
    Auto,
    /// The first available software encoder (x264, then openh264).
    Software,
    /// Cisco OpenH264 (BSD). Fallback: on a still screen its text stays
    /// slightly soft (~1.5% of text pixels visibly off) at any bitrate.
    Openh264,
    /// x264 (GPL-2.0-or-later). The software default: still text converges to pixel-exact
    /// within ~0.4 s, and it uses less CPU than openh264. Its GPL is fine for
    /// an open-source (GPL/AGPL) agent, not for a closed-source one.
    X264,
    /// VA-API hardware encoder (Intel/AMD GPUs).
    Va,
    /// NVIDIA NVENC.
    Nvenc,
}

/// What carries the stream to the browser.
#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum Transport {
    /// GStreamer's webrtcbin.
    Webrtcbin,
    /// The str0m library (`rtc.rs`, `media/fanout.rs`). Being built.
    Str0m,
}

impl Transport {
    pub const ALL: [Self; 2] = [Self::Webrtcbin, Self::Str0m];

    pub fn named(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|t| t.name() == name)
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Webrtcbin => "webrtcbin",
            Self::Str0m => "str0m",
        }
    }
}

#[derive(Clone)]
pub struct MediaOpts {
    /// The desktop to capture and control.
    pub desktop: Arc<dyn Desktop>,
    pub encoder: Encoder,
    /// For new sessions (see `Agent::transport_for`).
    pub transport: Transport,
    pub fps: u32,
    pub bitrate_kbps: u32,
    /// Frame rate and bitrate cap once the link proves to be a fast local
    /// network (see `rate::FastLink`); never below `fps` / `bitrate_kbps`.
    pub fast_fps: u32,
    pub fast_bitrate_kbps: u32,
    /// Let the browser resize the screen. Turn off when sharing a real
    /// desktop whose resolution someone else depends on.
    pub allow_resize: bool,
}

/// Switches the dashboard can flip during a session (see `Agent::apply_settings`).
pub struct Gates {
    pub clipboard: std::sync::atomic::AtomicBool,
    pub files: std::sync::atomic::AtomicBool,
    pub resize: std::sync::atomic::AtomicBool,
}

impl Gates {
    pub fn new(resize: bool) -> Self {
        use std::sync::atomic::AtomicBool;
        Self { clipboard: AtomicBool::new(true), files: AtomicBool::new(true), resize: AtomicBool::new(resize) }
    }
    pub fn clipboard(&self) -> bool {
        self.clipboard.load(std::sync::atomic::Ordering::Relaxed)
    }
    pub fn files(&self) -> bool {
        self.files.load(std::sync::atomic::Ordering::Relaxed)
    }
    pub fn resize(&self) -> bool {
        self.resize.load(std::sync::atomic::Ordering::Relaxed)
    }
}

/// Everything a peer needs to talk back to the rest of the agent.
#[derive(Clone)]
pub struct Links {
    pub key: Arc<Vec<u8>>,
    pub ws: UnboundedSender<Value>,
    pub ctl: UnboundedSender<Ctl>,
    pub clip: Sender<ClipCmd>,
    /// The browsers streaming, and which one controls the desktop; input goes
    /// through it.
    pub room: Arc<Room>,
    /// Current remote cursor shape message, sent when a channel opens.
    pub cursor: crate::cursor::Latest,
    pub gates: Arc<Gates>,
    /// The service's own CA (PEM), if any; its relays may use it too.
    pub ca_cert: Option<String>,
    /// The stream all peers share, while any is up.
    pub stream: Arc<Mutex<Weak<Stream>>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
enum Urls {
    One(String),
    Many(Vec<String>),
}

#[derive(Debug, Clone, Deserialize)]
pub struct IceServer {
    urls: Urls,
    username: Option<String>,
    credential: Option<String>,
}

impl IceServer {
    fn urls(&self) -> &[String] {
        match &self.urls {
            Urls::One(u) => std::slice::from_ref(u),
            Urls::Many(v) => v,
        }
    }
}

/// What the rate controller needs of each peer (see `spawn_rate_control`).
struct RatePeer {
    sid: String,
    webrtc: gst::glib::WeakRef<gst::Element>,
    /// Its "mouse" channel, for RTT probes.
    probe: WebRTCDataChannel,
    /// Its "input" channel, for rate reports and capture clocks.
    report: WebRTCDataChannel,
    pinger: Arc<Pinger>,
    view: Arc<Mutex<ViewPref>>,
    /// Set when the browser says goodbye: the link breaking right after is expected.
    said_bye: Arc<AtomicBool>,
    started: std::time::Instant,
}

/// The screen, captured and encoded once, whoever watches:
///
///   capture -> videoconvert -> H.264 encoder -> rtph264pay -> tee "vtee"
///   sound -> opusenc -> rtpopuspay -> tee "atee"
///
/// Each peer hangs its webrtcbin off the tees; those on str0m get the encoded
/// pictures and sound from in front of the payloaders (`fanout.rs`). Lives while
/// any peer does.
pub struct Stream {
    pipeline: gst::Pipeline,
    encoder_name: &'static str,
    audio: bool,
    peers: Arc<Mutex<Vec<Arc<RatePeer>>>>,
    /// The peers on the str0m transport.
    fanout: Arc<fanout::Fanout>,
    /// Let the next frame through even on a still screen: a new peer needs one.
    wake: Arc<AtomicBool>,
}

impl Stream {
    /// The running stream, or a new one.
    fn shared(opts: &MediaOpts, links: &Links) -> Result<Arc<Self>> {
        let mut slot = links.stream.lock().unwrap();
        if let Some(s) = slot.upgrade() {
            return Ok(s);
        }
        let s = Arc::new(Self::start(opts, links)?);
        *slot = Arc::downgrade(&s);
        Ok(s)
    }

    fn start(opts: &MediaOpts, links: &Links) -> Result<Self> {
        CAPTURED.store(true, Relaxed);
        let EncoderDesc { launch: enc, format: fmt, unit: bitrate_unit, name: encoder_name, hardware } = encoder_desc(opts)?;
        // Nothing past the converter may hold a capture buffer, so the queue
        // comes after it. ximagesrc's buffers are shared memory tied to its X
        // connection; restarting it for a resize opens a new one, and a buffer
        // still held then goes back into its pool when released. Every grab
        // into it fails from then on: half the frames stale, a flickering
        // picture (at whatever sizes the timing hit).
        // Sound, when there's a working source. Each peer gets it only while
        // its browser asks for it ({"t":"audio","on":true}): see its valve.
        let audio = opts.desktop.audio_source().filter(|src| {
            ["opusenc", "rtpopuspay", "audioresample"].iter().all(|e| gst::ElementFactory::find(e).is_some())
                && crate::platform::audio_works(src)
        });
        let audio_branch = audio.as_ref().map_or_else(String::new, |src| {
            format!(
                " {src} name=asrc ! queue max-size-time=200000000 leaky=downstream ! audioconvert ! audioresample \
                 ! audio/x-raw,rate=48000,channels=2 \
                 ! opusenc name=aenc bitrate=64000 inband-fec=true packet-loss-percentage={AUDIO_START_LOSS_PCT} \
                 ! rtpopuspay name=apay pt=111 ! application/x-rtp,media=audio,encoding-name=OPUS,payload=111,clock-rate=48000 \
                 ! tee name=atee allow-not-linked=true"
            )
        });
        let desc = format!(
            "{src} \
             ! capsfilter name=fps caps=video/x-raw,framerate={fps}/1 \
             ! videoconvert name=convert n-threads=0 ! video/x-raw,format={fmt} \
             ! queue max-size-buffers=1 max-size-bytes=0 max-size-time=0 leaky=downstream \
             ! {enc} \
             ! h264parse ! rtph264pay name=pay config-interval=-1 aggregate-mode=zero-latency pt=96 \
             ! application/x-rtp,media=video,encoding-name=H264,payload=96,clock-rate=90000 \
             ! tee name=vtee allow-not-linked=true{audio_branch}",
            src = opts.desktop.capture_source(),
            fps = opts.fps,
        );
        tracing::debug!("pipeline: {desc}");
        tracing::info!("encoding with {encoder_name}");
        let pipeline = gst::parse::launch(&desc)?
            .downcast::<gst::Pipeline>()
            .map_err(|_| anyhow!("launch line did not produce a pipeline"))?;
        let peers: Arc<Mutex<Vec<Arc<RatePeer>>>> = Arc::default();
        let fanout = Arc::new(fanout::Fanout::new(&pipeline, peers.clone()));
        fanout.attach(&pipeline)?;
        let wake = skip_still_frames(&pipeline)?;
        fanout.set_wake(wake.clone());
        if opts.desktop.restamp_capture() {
            restamp_capture(&pipeline)?;
        }

        // Surface pipeline errors (e.g. missing encoder, X display gone). One
        // inside a peer's webrtcbin ends that peer; any other, the stream.
        {
            let bus = pipeline.bus().context("pipeline bus")?;
            let ctl = links.ctl.clone();
            let peers = peers.clone();
            std::thread::Builder::new().name("gst-bus".into()).spawn(move || {
                for msg in bus.iter_timed(gst::ClockTime::NONE) {
                    match msg.view() {
                        gst::MessageView::Error(e) => {
                            let src = e.src();
                            let peer = std::iter::successors(src.cloned(), |o| o.parent())
                                .find_map(|o| o.name().strip_prefix("webrtc-").map(str::to_string));
                            if let Some(sid) = peer {
                                tracing::error!("[{sid}] pipeline error: {} ({:?})", e.error(), e.debug());
                                // The data channels' transport gave up (its own
                                // retransmissions ran out, or the peer aborted).
                                let sctp = src.is_some_and(|s| s.name().starts_with("sctp"));
                                let bye = peers.lock().unwrap().iter().find(|p| p.sid == sid).map(|p| (p.said_bye.load(Relaxed), p.started));
                                if let (true, Some((said_bye, started))) = (sctp, bye) {
                                    if said_bye {
                                        tracing::info!("[{sid}] the browser closed the connection");
                                    } else {
                                        tracing::warn!(
                                            "[{sid}] data channels lost after {} s, the browser not having said goodbye (GST_DEBUG=sctp*:3,sctplib:7 shows which side gave up); it reconnects",
                                            started.elapsed().as_secs()
                                        );
                                    }
                                }
                                let reason = if sctp { "connection lost" } else { "stream error" };
                                let _ = ctl.send(Ctl::EndSession { sid, reason: reason.into() });
                                continue;
                            }
                            tracing::error!("pipeline error: {} ({:?})", e.error(), e.debug());
                            // "src" is the capture element (`Desktop::capture_source`).
                            let capture = src.is_some_and(|s| s.name() == "src");
                            // Anything else, with a GPU encoder, is most likely
                            // the encoder (or its driver): software from now on,
                            // and the browsers reconnect to it.
                            let hw_failed = hardware && !capture;
                            if hw_failed {
                                tracing::warn!("{encoder_name} failed");
                                crate::hwenc::mark_broken();
                            }
                            let reason = if hw_failed { "encoder failed" } else { "stream error" };
                            let _ = ctl.send(Ctl::StreamFailed { capture, reason });
                            break;
                        }
                        gst::MessageView::Eos(_) => break,
                        _ => {}
                    }
                }
            })?;
        }

        if let Err(e) = pipeline.set_state(gst::State::Playing) {
            stop(&pipeline);
            return Err(e.into());
        }
        let enc = pipeline.by_name("enc").context("encoder missing")?;
        let fps_caps = pipeline.by_name("fps").context("fps capsfilter missing")?;
        let fast_fps = opts.desktop.refresh_rate().map_or(opts.fast_fps, |hz| opts.fast_fps.min(hz)).max(opts.fps);
        let fast_max_kbps = opts.fast_bitrate_kbps.max(opts.bitrate_kbps);
        let enc = EncCtl {
            pipeline: pipeline.downgrade(),
            x264: enc.factory().is_some_and(|f| f.name() == "x264enc"),
            unit: bitrate_unit,
            max_kbps: opts.bitrate_kbps,
            fps_caps: fps_caps.downgrade(),
            audio: pipeline.by_name("aenc").map(|a| a.downgrade()),
            fps: opts.fps,
            // Frames beyond the display's refresh rate would only repeat.
            fast_fps,
            fast_max_kbps,
            // Twice the defaults, within the LAN's.
            boost_fps: (opts.fps * 2).min(fast_fps).max(opts.fps),
            boost_max_kbps: (opts.bitrate_kbps * 2).min(fast_max_kbps).max(opts.bitrate_kbps),
        };
        let enc = Arc::new(SharedEncoder::new(enc));
        spawn_rate_control(enc.clone(), peers.clone());
        fanout.spawn_rate_control(enc);
        Ok(Self { pipeline, encoder_name, audio: audio.is_some(), peers, fanout, wake })
    }

    /// Restart capture in place (the screen was resized).
    pub fn restart_capture(&self, desktop: &dyn Desktop) -> Result<()> {
        desktop.restart_capture(&self.pipeline)
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        stop(&self.pipeline);
        tracing::info!("stream stopped");
    }
}

/// Stop a stream's pipeline, and the thread reading its bus.
fn stop(pipeline: &gst::Pipeline) {
    let bus = pipeline.bus();
    // Errors from here on are of its stopping: nobody needs them.
    if let Some(bus) = &bus {
        bus.set_flushing(true);
    }
    let _ = pipeline.set_state(gst::State::Null);
    // Flushing doesn't wake a thread waiting for a message; a message does.
    // Only now: stopping throws away what is on the bus.
    if let Some(bus) = &bus {
        bus.set_flushing(false);
        let _ = bus.post(gst::message::Eos::new());
    }
}

/// One browser: a webrtcbin fed from the shared stream, plus three data
/// channels the agent creates:
///   "input" (reliable, ordered): keys, clicks, wheel, clipboard, resize
///   "mouse" (unordered, no retransmits): pointer motion; stale moves are dropped
///   "file": file transfers, so they never hold up input
struct GstPeer {
    sid: String,
    webrtc: gst::Element,
    /// Its branches' own elements (queues, the sound's valve), between the
    /// tees and its webrtcbin.
    branch: Vec<gst::Element>,
    /// The tees' pads feeding this peer.
    taps: Vec<(gst::Element, gst::Pad)>,
    chans: Channels<DataChan>,
    reached: Arc<AtomicBool>,
    /// Its way to `turns:` relays.
    _turns: Vec<Forwarder>,
    // Last: dropped after this peer has let go of it.
    stream: Arc<Stream>,
}

impl GstPeer {
    fn start(sid: &str, opts: &MediaOpts, ice: &[IceServer], links: &Links) -> Result<Self> {
        let stream = Stream::shared(opts, links)?;
        let webrtc = gst::ElementFactory::make("webrtcbin").name(format!("webrtc-{sid}")).build()?;
        webrtc.set_property_from_str("bundle-policy", "max-bundle");
        webrtc.set_property("latency", 0u32);
        // Its state changes stay its own: a sink inside it prerolling would
        // otherwise take the whole (live) pipeline back to PAUSED, and the
        // stream would stop for everyone when a second browser joins.
        webrtc.set_property("async-handling", true);
        let turns = configure_ice(&webrtc, ice, links.ca_cert.as_deref());
        replace_lost_picture(&webrtc, &stream, sid);

        // Set up apart from the running pipeline, then added and linked once
        // it can take data (a tee pushing into a pad that can't would stall
        // the stream for everyone).
        webrtc.set_state(gst::State::Ready)?;
        let vsink = webrtc.request_pad_simple("sink_%u").context("webrtcbin video pad")?;
        if let Some(t) = webrtc.emit_by_name::<Option<gst_webrtc::WebRTCRTPTransceiver>>("get-transceiver", &[&0i32]) {
            t.set_property("direction", WebRTCRTPTransceiverDirection::Sendonly);
            t.set_property("do-nack", true);
            // No FEC: lost packets come back by retransmission only. GStreamer's
            // ULPFEC goes in after the retransmission buffer, so a lost FEC
            // packet can never be resent; in H.264 the browser can't tell it
            // from video, waits for it, gives up and asks for a keyframe.
            // Measured on a path with 11% loss: ~16 picture breaks a minute
            // with FEC (10% or 20%), none without.
        }
        let asink = match stream.audio {
            true => {
                let pad = webrtc.request_pad_simple("sink_%u").context("webrtcbin audio pad")?;
                if let Some(t) = webrtc.emit_by_name::<Option<gst_webrtc::WebRTCRTPTransceiver>>("get-transceiver", &[&1i32]) {
                    t.set_property("direction", WebRTCRTPTransceiverDirection::Sendonly);
                }
                Some(pad)
            }
            false => None,
        };

        // Data channels must be created once webrtcbin is at least READY.
        let input_dc = create_dc(&webrtc, "input", None)?;
        let mouse_opts = gst::Structure::builder("config").field("ordered", false).field("max-retransmits", 0i32).build();
        let mouse_dc = create_dc(&webrtc, "mouse", Some(mouse_opts))?;
        let file_dc = create_dc(&webrtc, "file", None)?;
        let chans = Channels { input: DataChan::Gst(input_dc.clone()), mouse: DataChan::Gst(mouse_dc.clone()), file: DataChan::Gst(file_dc) };
        wire_file_channel(&chans.file, sid, links);
        let pinger = Arc::new(Pinger::new());
        let said_bye = Arc::new(AtomicBool::new(false));
        let view = Arc::new(Mutex::new(ViewPref::default()));
        let reached = Arc::new(AtomicBool::new(false));
        wire_data_channel(&chans.input, sid, links, opts, &pinger, &stream, &view, &said_bye);
        wire_data_channel(&chans.mouse, sid, links, opts, &pinger, &stream, &view, &said_bye);
        wire_greeting(&chans.input, sid, links, &stream, Transport::Webrtcbin);

        // Offer: create, set locally, send it MACed so the relay can't swap fingerprints.
        // Only once: the browser answers a single offer per session, so later
        // negotiation-needed signals (e.g. caps changing on a resize) are ignored.
        {
            let sid = sid.to_string();
            let links = links.clone();
            let offered = AtomicBool::new(false);
            webrtc.connect("on-negotiation-needed", false, move |values| {
                if offered.swap(true, std::sync::atomic::Ordering::SeqCst) {
                    tracing::debug!("[{sid}] ignoring renegotiation request");
                    return None;
                }
                let webrtc = values[0].get::<gst::Element>().expect("webrtcbin");
                let w = webrtc.clone();
                let sid = sid.clone();
                let links = links.clone();
                let promise = gst::Promise::with_change_func(move |reply| {
                    let offer = match reply {
                        Ok(Some(s)) => s.get::<WebRTCSessionDescription>("offer"),
                        _ => {
                            tracing::error!("create-offer failed");
                            return;
                        }
                    };
                    let Ok(offer) = offer else {
                        tracing::error!("create-offer reply had no offer");
                        return;
                    };
                    w.emit_by_name::<()>("set-local-description", &[&offer, &None::<gst::Promise>]);
                    match offer.sdp().as_text() {
                        Ok(sdp) => {
                            let mac = auth::mac(&links.key, "offer", &sid, &sdp);
                            let _ = links.ws.send(json!({ "type": "offer", "sid": sid, "sdp": sdp, "mac": mac }));
                        }
                        Err(e) => tracing::error!("serialize offer: {e}"),
                    }
                });
                webrtc.emit_by_name::<()>("create-offer", &[&None::<gst::Structure>, &promise]);
                None
            });
        }

        {
            let sid = sid.to_string();
            let ws = links.ws.clone();
            webrtc.connect("on-ice-candidate", false, move |values| {
                let mline = values[1].get::<u32>().unwrap_or(0);
                let candidate = values[2].get::<String>().unwrap_or_default();
                let _ = ws.send(json!({ "type": "ice", "sid": sid, "candidate": candidate, "sdpMLineIndex": mline }));
                None
            });
        }

        {
            let sid = sid.to_string();
            let ctl = links.ctl.clone();
            let reached = reached.clone();
            webrtc.connect_notify(Some("connection-state"), move |w, _| {
                let state = w.property::<WebRTCPeerConnectionState>("connection-state");
                tracing::info!("[{sid}] connection {state:?}");
                if state == WebRTCPeerConnectionState::Connected {
                    reached.store(true, Relaxed);
                }
                if matches!(state, WebRTCPeerConnectionState::Failed | WebRTCPeerConnectionState::Closed) {
                    let _ = ctl.send(Ctl::EndSession { sid: sid.clone(), reason: "connection lost".into() });
                }
            });
        }

        let mut peer = Self { sid: sid.to_string(), webrtc: webrtc.clone(), branch: Vec::new(), taps: Vec::new(), chans, reached, _turns: turns, stream: stream.clone() };
        // From here on, dropping `peer` takes it all apart again.
        let pipeline = &stream.pipeline;
        pipeline.add(&webrtc)?;
        webrtc.sync_state_with_parent()?;
        // Each branch starts with a queue: a webrtcbin can hold up data it is
        // given (its transport closing), and the tee must never wait on one
        // browser, nor can its pad be released while a push into it hangs.
        let mut branch = |tee: &str, chain: &[gst::Element], sink: &gst::Pad| -> Result<gst::Pad> {
            let tee = pipeline.by_name(tee).with_context(|| format!("{tee} missing"))?;
            let queue = gst::ElementFactory::make("queue")
                .property("max-size-buffers", 0u32)
                .property("max-size-bytes", 0u32)
                .property("max-size-time", 1_000_000_000u64)
                .property_from_str("leaky", "downstream")
                .build()?;
            let elements: Vec<gst::Element> = std::iter::once(queue).chain(chain.iter().cloned()).collect();
            for e in &elements {
                pipeline.add(e)?;
                peer.branch.push(e.clone());
                e.sync_state_with_parent()?;
            }
            gst::Element::link_many(&elements)?;
            elements.last().unwrap().static_pad("src").context("branch src")?.link(sink)?;
            let tap = tee.request_pad_simple("src_%u").context("tee pad")?;
            peer.taps.push((tee, tap.clone()));
            tap.link(&elements[0].static_pad("sink").context("queue sink")?)?;
            Ok(tap)
        };
        if let Some(asink) = asink {
            // Open until negotiated (webrtcbin makes its offer once every
            // pad has caps), then shut until the browser asks for sound.
            let valve = gst::ElementFactory::make("valve").name(format!("agate-{sid}")).build()?;
            branch("atee", &[valve], &asink)?;
        }
        let tap = branch("vtee", &[], &vsink)?;
        // A keyframe now, for the newcomer, and a frame even if the screen is
        // still: the caps it brings let the offer be made.
        tap.send_event(force_keyframe());
        stream.wake.store(true, Relaxed);

        stream.peers.lock().unwrap().push(Arc::new(RatePeer {
            sid: sid.to_string(),
            webrtc: webrtc.downgrade(),
            probe: mouse_dc,
            report: input_dc,
            pinger,
            view,
            said_bye,
            started: std::time::Instant::now(),
        }));
        Ok(peer)
    }
}

impl Connection for GstPeer {
    fn connected(&self) -> bool {
        self.webrtc.property::<WebRTCPeerConnectionState>("connection-state") == WebRTCPeerConnectionState::Connected
    }

    fn reached(&self) -> bool {
        self.reached.load(Relaxed)
    }

    fn chans(&self) -> &Channels<DataChan> {
        &self.chans
    }

    fn set_answer(&self, sdp: &str) -> Result<()> {
        // Which codecs and repair schemes (rtx) the browser accepted.
        let accepted: Vec<&str> = sdp.lines().filter_map(|l| l.strip_prefix("a=rtpmap:")).collect();
        tracing::debug!("answer codecs: {}", accepted.join(", "));
        let msg = gst_sdp::SDPMessage::parse_buffer(sdp.as_bytes()).map_err(|e| anyhow!("bad answer SDP: {e}"))?;
        let answer = WebRTCSessionDescription::new(WebRTCSDPType::Answer, msg);
        self.webrtc.emit_by_name::<()>("set-remote-description", &[&answer, &None::<gst::Promise>]);
        Ok(())
    }

    fn add_ice(&self, mline: u32, candidate: &str) {
        if !candidate.is_empty() {
            self.webrtc.emit_by_name::<()>("add-ice-candidate", &[&mline, &candidate]);
        }
    }
}

impl Drop for GstPeer {
    fn drop(&mut self) {
        let sid = &self.sid;
        self.stream.peers.lock().unwrap().retain(|p| &p.sid != sid);
        // Off the tees first (a push into a queue never waits long), so the
        // stream goes on for the others; then the webrtcbin, which lets go of
        // anything its queues were pushing into it; then the queues.
        for (tee, tap) in self.taps.drain(..) {
            if let Some(sink) = tap.peer() {
                let _ = tap.unlink(&sink);
            }
            tee.release_request_pad(&tap);
        }
        let pipeline = &self.stream.pipeline;
        let _ = self.webrtc.set_state(gst::State::Null);
        let _ = pipeline.remove(&self.webrtc);
        for e in self.branch.drain(..) {
            let _ = e.set_state(gst::State::Null);
            let _ = pipeline.remove(&e);
        }
        tracing::debug!("[{sid}] off the stream");
    }
}

/// A resize is under way that ends with the agent restarting (see
/// `Desktop::restarts_after_resize`): new sessions wait for the new process.
pub static RESIZING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// This process has captured the screen. Until it has, a display mode change
/// needs no restart even where `Desktop::restarts_after_resize` (capture in a
/// process breaks only across a change it lived through).
pub static CAPTURED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Size the screen for a browser about to stream (its window size came with
/// its "auth"), before the stream starts. Returns whether the agent must
/// restart to capture the new size (then `RESIZING` stays set).
pub fn fit_before_stream(desktop: &dyn Desktop, w: u32, h: u32) -> bool {
    use std::sync::atomic::Ordering::Relaxed;
    let (w, h) = display::normalize(w, h);
    let before = desktop.screen_size().ok();
    // Close enough: the browser asks again only past 32 px.
    if before.is_some_and(|(bw, bh)| bw.abs_diff(w) <= 32 && bh.abs_diff(h) <= 32) {
        return false;
    }
    let layout = desktop.layout_changes();
    let restarts = desktop.restarts_after_resize() && CAPTURED.load(Relaxed);
    RESIZING.store(restarts, Relaxed);
    let result = desktop.resize(w, h);
    let changed = result.as_ref().is_ok_and(|s| Some(*s) != before) || desktop.layout_changes() != layout;
    match &result {
        Ok((rw, rh)) => tracing::info!("screen sized to {rw}x{rh} for the browser before streaming"),
        Err(e) => tracing::warn!("resize failed: {e:#}"),
    }
    if !(restarts && changed) {
        RESIZING.store(false, Relaxed);
    }
    restarts && changed
}

/// Lowest bitrate the controller will go to.
const MIN_KBPS: u32 = 300;

/// RTT probe over the "mouse" channel: the agent sends `{"t":"ping","ts"}`,
/// the browser echoes `{"t":"pong","ts"}`. The channel shares the video's
/// network path, so a filling bottleneck queue shows up here; it is
/// unreliable, so a lost probe yields no sample instead of a retransmit delay.
/// (Browsers' RTCP receiver reports carry no usable RTT for us.)
///
/// The pong also says when the ping arrived on the browser's clock
/// (`"at"`, its performance.now()), which gives the offset between the two
/// clocks: see `ClockSync`.
struct Pinger {
    /// Origin for probe timestamps.
    epoch: std::time::Instant,
    samples: Mutex<Vec<f64>>,
    clock: Mutex<ClockSync>,
}

/// Offset from this agent's probe clock to the browser's, NTP-style: a probe
/// sent at a1 and answered at a2 reached the browser at b, so b - (a1+a2)/2,
/// assuming it took as long each way. The probe with the lowest round trip of
/// the last few seconds is the least delayed by queues, so it is the one used.
#[derive(Default)]
struct ClockSync {
    /// (received at, rtt, offset), all in ms.
    recent: std::collections::VecDeque<(f64, f64, f64)>,
}

impl ClockSync {
    const KEEP_MS: f64 = 10_000.0;
    fn add(&mut self, now: f64, rtt: f64, offset: f64) {
        self.recent.push_back((now, rtt, offset));
        while self.recent.front().is_some_and(|s| now - s.0 > Self::KEEP_MS) {
            self.recent.pop_front();
        }
    }
    /// Browser time minus agent time, in ms.
    fn offset(&self) -> Option<f64> {
        self.recent.iter().min_by(|a, b| a.1.total_cmp(&b.1)).map(|s| s.2)
    }
    /// How long packets wait on the way right now, in ms: the round trip above
    /// the least one. The better of the last two, as one may just have been
    /// behind a big frame.
    fn queue(&self) -> f64 {
        let rtt = |s: &(f64, f64, f64)| s.1;
        let least = self.recent.iter().map(rtt).fold(f64::INFINITY, f64::min);
        let now = self.recent.iter().rev().take(2).map(rtt).fold(f64::INFINITY, f64::min);
        if now.is_finite() { now - least } else { 0.0 }
    }
}

impl Pinger {
    fn new() -> Self {
        Self {
            epoch: std::time::Instant::now(),
            samples: Mutex::default(),
            clock: Mutex::default(),
        }
    }
    fn now_ms(&self) -> f64 {
        self.epoch.elapsed().as_secs_f64() * 1000.0
    }
    /// `at`: when the browser got the ping, on its clock.
    fn pong(&self, ts: f64, at: Option<f64>) {
        let now = self.now_ms();
        let rtt = (now - ts) / 1000.0;
        if (0.0..10.0).contains(&rtt) {
            self.samples.lock().unwrap().push(rtt);
            if let Some(at) = at {
                self.clock.lock().unwrap().add(now, now - ts, at - (ts + now) / 2.0);
            }
        }
    }
    fn clock_offset(&self) -> Option<f64> {
        self.clock.lock().unwrap().offset()
    }
    fn queue(&self) -> std::time::Duration {
        std::time::Duration::from_secs_f64(self.clock.lock().unwrap().queue() / 1000.0)
    }
    /// Lowest RTT since the last call; the minimum filters scheduling noise.
    fn take(&self) -> Option<f64> {
        let mut v = self.samples.lock().unwrap();
        let min = v.iter().copied().reduce(f64::min);
        v.clear();
        min
    }
}

/// When the last frame sent was captured, on the browser's clock:
/// `{"t":"clock","rtp":<its RTP timestamp>,"ms":<browser performance.now()>}`.
/// With it the browser dates every frame from its RTP timestamp and measures
/// capture-to-screen latency (apps/web/src/remote/latency.ts). None until the
/// clocks are matched (browsers that send no `at` in pongs never are).
fn capture_clock(pay: &gst::Element, pinger: &Pinger) -> Option<Value> {
    let offset = pinger.clock_offset()?;
    let stats = pay.property::<gst::Structure>("stats");
    let rtp = stats.get::<u32>("timestamp").ok()?;
    let base = stats.get::<u32>("timestamp-offset").ok()?;
    let rate = stats.get::<u32>("clock-rate").ok().filter(|r| *r > 0)? as u64;
    // RTP time is the offset plus the frame's running time, which comes from
    // its timestamp, set at capture. Its age is then where RTP time would be
    // now, less the frame's (wrapping: the 32-bit counter rolls over).
    let now = pay.current_running_time()?.nseconds();
    let now_rtp = base.wrapping_add((now as u128 * rate as u128 / 1_000_000_000) as u32);
    let age_ms = now_rtp.wrapping_sub(rtp) as i32 as f64 * 1000.0 / rate as f64;
    if !(-1.0..10_000.0).contains(&age_ms) {
        return None; // nothing sent lately (a still screen sends a frame a second)
    }
    let ms = pinger.now_ms() - age_ms + offset;
    Some(json!({ "t": "clock", "rtp": rtp, "ms": (ms * 1000.0).round() / 1000.0 }))
}

/// Encoder handle plus what's needed to drive its bitrate.
struct EncCtl {
    /// The pipeline; its encoder is the element named "enc" (it may be
    /// replaced, see `swap_x264`).
    pipeline: gst::glib::WeakRef<gst::Pipeline>,
    /// The encoder is x264, which a LAN switches to one slice per core.
    x264: bool,
    /// Bits per second per unit of the encoder's `bitrate` property.
    unit: u32,
    max_kbps: u32,
    /// The capsfilter that sets the capture frame rate.
    fps_caps: gst::glib::WeakRef<gst::Element>,
    /// The Opus encoder, if there's sound: told the loss rate, so its
    /// in-band FEC covers what goes missing.
    audio: Option<gst::glib::WeakRef<gst::Element>>,
    fps: u32,
    /// Frame rate and bitrate cap on a fast local network.
    fast_fps: u32,
    fast_max_kbps: u32,
    /// Frame rate and bitrate cap on an internet path with room to spare
    /// (`rate::Boost`).
    boost_fps: u32,
    boost_max_kbps: u32,
}

impl EncCtl {
    fn encoder(&self) -> Option<gst::Element> {
        self.pipeline.upgrade()?.by_name("enc")
    }

    fn set_fps(&self, fps: u32) {
        if let Some(f) = self.fps_caps.upgrade() {
            // Capture and encoder renegotiate; the encoder restarts with a keyframe.
            f.set_property("caps", gst::Caps::builder("video/x-raw").field("framerate", gst::Fraction::new(fps as i32, 1)).build());
        }
    }
}

/// What the viewer prefers when there isn't bandwidth for everything
/// (`{"t":"view","picture":"sharp"|"balanced"|"smooth","fps":n|null}`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Picture {
    #[default]
    Balanced,
    /// Fewer frames, so each gets more of the bitrate: sharper text.
    Sharp,
    /// A lower bitrate cap: smaller frames wait less in the network.
    Smooth,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct ViewPref {
    picture: Picture,
    /// A frame rate of the viewer's choosing; None: the link's.
    fps: Option<u32>,
}

/// Frame rate of the sharp picture.
const SHARP_FPS: u32 = 15;
/// Share of the bitrate cap the smooth picture uses, in percent.
const SMOOTH_KBPS_PCT: u32 = 60;
const MIN_VIEW_FPS: u32 = 5;

impl ViewPref {
    /// Frame rate and bitrate cap for this preference, from the link's
    /// (`fps_ceiling`: the most a chosen rate may be).
    fn apply(self, fps: u32, max_kbps: u32, fps_ceiling: u32) -> (u32, u32) {
        let fps = match self.picture {
            Picture::Sharp => fps.min(SHARP_FPS),
            _ => fps,
        };
        let max_kbps = match self.picture {
            Picture::Smooth => max_kbps * SMOOTH_KBPS_PCT / 100,
            _ => max_kbps,
        };
        let fps = self.fps.map_or(fps, |f| f.clamp(MIN_VIEW_FPS, fps_ceiling.max(MIN_VIEW_FPS)));
        (fps, max_kbps.max(MIN_KBPS))
    }
}

/// Loss the Opus encoder plans for until the first measurement: its in-band
/// FEC (a low-rate copy of each 20 ms frame in the next packet, which the
/// browser decodes when one goes missing) is only sent while this is above 0.
const AUDIO_START_LOSS_PCT: i32 = 5;

/// The loss to tell Opus: what's measured, rounded up, at most 30%.
fn audio_loss_pct(loss: f64) -> i32 {
    ((loss * 100.0).ceil() as i32).clamp(0, 30)
}

/// RTT probes per controller interval. The controller sees the minimum, so a
/// momentary queue (one big frame sitting in a router for a moment) is
/// filtered out, while a sustained queue shows up in every probe.
const PROBES_PER_TICK: u32 = 5;

/// How one peer's link is doing (the rate controller keeps one per peer).
struct Link {
    ctl: rate::Controller,
    meter: rate::LossMeter,
    prev_sent: u64,
    /// The ICE pair in use, logged when it changes.
    path: Option<String>,
    fast: rate::FastLink,
    boost: rate::Boost,
    /// The bitrate cap in force for it.
    cur_max: u32,
}

/// What one peer's link asks of the shared encoder this second.
struct Want {
    target: u32,
    fps: u32,
    fast: bool,
    loss: f64,
}

/// Probe each peer's RTT several times a second; once a second read its
/// receiver's RTCP loss counters and update its own controller. All peers
/// share one encoder, so it gets the lowest bitrate and frame rate any of
/// their links can take (a link that can't keep up would otherwise lose
/// packets, ask for keyframes, and spoil the picture for everyone), and the
/// LAN settings only while every link is on a LAN; browsers on str0m have
/// their say too (`SharedEncoder`). Each browser is told the result. Ends when the stream's pipeline is torn down.
fn spawn_rate_control(shared: Arc<SharedEncoder>, peers: Arc<Mutex<Vec<Arc<RatePeer>>>>) {
    let spawned = std::thread::Builder::new().name("rate".into()).spawn(move || {
        let mut links: std::collections::HashMap<String, Link> = std::collections::HashMap::new();
        let enc = &shared.ctl;
        let can_go_faster = enc.fast_fps > enc.fps || enc.fast_max_kbps > enc.max_kbps;
        let can_boost = enc.boost_fps > enc.fps || enc.boost_max_kbps > enc.max_kbps;
        let open = |dc: &WebRTCDataChannel| dc.ready_state() == gst_webrtc::WebRTCDataChannelState::Open;
        for n in 1u64.. {
            std::thread::sleep(std::time::Duration::from_millis(1000 / PROBES_PER_TICK as u64));
            if enc.encoder().is_none() {
                return;
            }
            let list: Vec<Arc<RatePeer>> = peers.lock().unwrap().clone();
            for p in &list {
                if open(&p.probe) {
                    p.probe.send_string(Some(&json!({ "t": "ping", "ts": p.pinger.now_ms() }).to_string()));
                }
            }
            if n % PROBES_PER_TICK as u64 != 0 {
                continue;
            }
            links.retain(|sid, _| list.iter().any(|p| &p.sid == sid));
            let pay = enc.pipeline.upgrade().and_then(|p| p.by_name("pay"));
            let mut wants: Vec<(&Arc<RatePeer>, Want, Option<f64>)> = Vec::new();
            for p in &list {
                let sid = &p.sid;
                if let Some(msg) = pay.as_ref().and_then(|pay| capture_clock(pay, &p.pinger)) {
                    if open(&p.report) {
                        p.report.send_string(Some(&msg.to_string()));
                    }
                }
                let Some(webrtc) = p.webrtc.upgrade() else { continue };
                let Some(fb) = read_feedback(&webrtc) else { continue };
                let link = links.entry(sid.clone()).or_insert_with(|| Link {
                    ctl: rate::Controller::new(MIN_KBPS, enc.max_kbps),
                    meter: rate::LossMeter::default(),
                    prev_sent: 0,
                    path: None,
                    fast: rate::FastLink::default(),
                    boost: rate::Boost::default(),
                    cur_max: enc.max_kbps,
                });
                // Loss over this interval, from cumulative counters.
                let loss = link.meter.update(fb.sent, fb.lost);
                if fb.path.is_some() && fb.path != link.path {
                    tracing::info!("[{sid}] network path: {}", fb.path.as_deref().unwrap_or_default());
                    link.path = fb.path.clone();
                }
                let rtt = p.pinger.take().or(fb.rtt.filter(|r| *r > 0.0));
                let sample = rate::Sample { loss, rtt };
                let (mut target, verdict) = link.ctl.update(sample);
                if can_go_faster {
                    match link.fast.update(sample, verdict) {
                        Some(true) => tracing::info!("[{sid}] fast local network: up to {} fps, {} kbps", enc.fast_fps, enc.fast_max_kbps),
                        Some(false) => tracing::info!("[{sid}] network slowed down: back to {} fps, {} kbps", enc.fps, enc.max_kbps),
                        None => {}
                    }
                }
                if link.fast.is_on() {
                    link.boost.reset();
                } else if can_boost {
                    let at_cap = target as f64 >= link.cur_max as f64 * rate::BOOST_AT_CAP;
                    match link.boost.update(sample, verdict, at_cap) {
                        Some(true) => tracing::info!("[{sid}] the path has room: up to {} fps, {} kbps", enc.boost_fps, enc.boost_max_kbps),
                        Some(false) => tracing::info!("[{sid}] the path is busier: back to {} fps, {} kbps", enc.fps, enc.max_kbps),
                        None => {}
                    }
                }
                let (base_fps, base_max) = if link.fast.is_on() {
                    (enc.fast_fps, enc.fast_max_kbps)
                } else if link.boost.is_on() {
                    (enc.boost_fps, enc.boost_max_kbps)
                } else {
                    (enc.fps, enc.max_kbps)
                };
                let (want_fps, want_max) = p.view.lock().unwrap().apply(base_fps, base_max, enc.fast_fps.max(enc.fps));
                if want_max != link.cur_max {
                    link.ctl.set_max(want_max);
                    target = link.ctl.target_kbps();
                    link.cur_max = want_max;
                }
                tracing::debug!(
                    "[{sid}] {} pkts/s, loss {:.1}%, rtt {:?} ms, pli {}, nack {}, target {target} kbps ({verdict:?})",
                    fb.sent.saturating_sub(link.prev_sent),
                    loss * 100.0,
                    rtt.map(|r| (r * 1000.0).round()),
                    fb.pli,
                    fb.nack
                );
                link.prev_sent = fb.sent;
                wants.push((p, Want { target, fps: want_fps, fast: link.fast.is_on(), loss }, rtt));
            }
            if list.is_empty() {
                shared.ask(Transport::Webrtcbin, None);
            }
            if wants.is_empty() {
                continue;
            }
            // Every peer heard from, and all on a LAN.
            let lan = wants.len() == list.len() && wants.iter().all(|w| w.1.fast);
            let loss = wants.iter().map(|w| w.1.loss).fold(0.0, f64::max);
            let (Some(kbps), Some(fps)) = (wants.iter().map(|w| w.1.target).min(), wants.iter().map(|w| w.1.fps).min()) else { continue };
            let applied = shared.ask(Transport::Webrtcbin, Some(Ask { kbps, fps, lan, loss_pct: audio_loss_pct(loss) }));
            for (p, w, rtt) in &wants {
                if !open(&p.report) {
                    continue;
                }
                let link = &links[&p.sid];
                let msg = json!({
                    "t": "rate",
                    "kbps": applied,
                    "loss": (w.loss * 1000.0).round() / 10.0,
                    "rttMs": rtt.map(|r| (r * 1000.0).round()),
                    "queueMs": link.ctl.queue_delay().map(|q| (q * 1000.0).round()),
                    "fast": link.fast.is_on(),
                    "boost": link.boost.is_on(),
                });
                p.report.send_string(Some(&msg.to_string()));
            }
        }
    });
    if let Err(e) = spawned {
        tracing::warn!("rate control disabled: {e}");
    }
}

struct Feedback {
    sent: u64,
    lost: i64,
    rtt: Option<f64>,
    /// Keyframe requests (PLI) and retransmission requests (NACK) from the
    /// browser, cumulative. Many PLIs mean the picture keeps breaking.
    pli: u64,
    nack: u64,
    /// The ICE pair in use, e.g. "relay 1.2.3.4:3478 (udp) -> srflx 5.6.7.8:9 (udp)".
    path: Option<String>,
}

fn force_keyframe() -> gst::Event {
    gst::event::CustomUpstream::new(gst::Structure::builder("GstForceKeyUnit").field("all-headers", true).build())
}

/// Finds the retransmission requests that can't be met: packets already gone
/// from the retransmission buffer, which holds the last `kept`.
struct LostForGood {
    kept: u16,
    /// The newest packet when a keyframe was last made up for some, and when.
    asked: Option<(u16, std::time::Instant)>,
}

impl LostForGood {
    /// If the browser still wants packets from before a keyframe after this
    /// long, the keyframe got lost too.
    const RETRY: std::time::Duration = std::time::Duration::from_secs(1);
    /// The browser wants packet `seq` again and the newest one is `newest`:
    /// does it take a keyframe? One makes up for every packet before it.
    fn needs_keyframe(&mut self, seq: u16, newest: u16, now: std::time::Instant) -> bool {
        let age = newest.wrapping_sub(seq);
        // Over half the range is a packet newer than `newest`, not an old one.
        if age < self.kept || age > u16::MAX / 2 {
            return false;
        }
        if let Some((covered, at)) = self.asked {
            if now.duration_since(at) < Self::RETRY && covered.wrapping_sub(seq) <= u16::MAX / 2 {
                return false;
            }
        }
        self.asked = Some((newest, now));
        true
    }
}

/// After an outage of a few seconds the browser asks for the packets it
/// missed. When they are no longer there to resend, its picture can't move on
/// without a keyframe, but Chrome only asks for one 3 s after its last frame,
/// and every 3 s from then on. So send it as soon as such a request comes.
fn replace_lost_picture(webrtc: &gst::Element, stream: &Stream, sid: &str) {
    let (Some(bin), Some(pay)) = (webrtc.downcast_ref::<gst::Bin>(), stream.pipeline.by_name("pay")) else { return };
    let (pay, wake, sid) = (pay.downgrade(), stream.wake.clone(), sid.to_string());
    // webrtcbin makes its retransmitter while negotiating.
    bin.connect_deep_element_added(move |_, _, rtx| {
        if rtx.factory().is_none_or(|f| f.name() != "rtprtxsend") {
            return;
        }
        let Some(src) = rtx.static_pad("src") else { return };
        let (pay, wake, sid, rtx) = (pay.clone(), wake.clone(), sid.clone(), rtx.downgrade());
        let lost = Mutex::new(LostForGood { kept: 0, asked: None });
        src.add_probe(gst::PadProbeType::EVENT_UPSTREAM, move |_, info| {
            let Some(gst::PadProbeData::Event(ev)) = &info.data else { return gst::PadProbeReturn::Ok };
            let Some(want) = ev.structure().filter(|s| s.name() == "GstRTPRetransmissionRequest") else { return gst::PadProbeReturn::Ok };
            let (Some(rtx), Some(pay)) = (rtx.upgrade(), pay.upgrade()) else { return gst::PadProbeReturn::Ok };
            let sent = pay.property::<gst::Structure>("stats");
            let (Ok(seq), Ok(newest)) = (want.get::<u32>("seqnum"), sent.get::<u32>("seqnum")) else { return gst::PadProbeReturn::Ok };
            // Sound shares the connection; only the video needs keyframes.
            if want.get::<u32>("ssrc").ok() != sent.get::<u32>("ssrc").ok() {
                return gst::PadProbeReturn::Ok;
            }
            let needed = {
                let mut lost = lost.lock().unwrap();
                // Read here, as webrtcbin sets it after adding the element.
                lost.kept = rtx.property::<u32>("max-size-packets").min(u16::MAX as u32 / 2) as u16;
                lost.kept > 0 && lost.needs_keyframe(seq as u16, newest as u16, std::time::Instant::now())
            };
            if needed {
                tracing::debug!("[{sid}] packet {seq} is too old to resend (newest {newest}): sending a keyframe");
                if let Some(sink) = rtx.static_pad("sink") {
                    sink.push_event(force_keyframe());
                }
                // A frame to carry it, even if the screen is still.
                wake.store(true, Relaxed);
            }
            gst::PadProbeReturn::Ok
        });
    });
}

/// Pull the video stream's send counters and the receiver's report out of `get-stats`.
fn read_feedback(webrtc: &gst::Element) -> Option<Feedback> {
    let promise = gst::Promise::new();
    // The video's stats only (the transport's come along): with sound there
    // are two streams, and the controller steers the video.
    webrtc.emit_by_name::<()>("get-stats", &[&webrtc.static_pad("sink_0"), &promise]);
    if promise.wait() != gst::PromiseResult::Replied {
        return None;
    }
    let reply = promise.get_reply()?;
    let (mut sent, mut lost, mut rtt, mut have_rr) = (None, None, None, false);
    let (mut pli, mut nack) = (None, None);
    let mut candidates = std::collections::HashMap::new();
    let mut pair = None;
    for (id, value) in reply.iter() {
        let Ok(st) = value.get::<gst::Structure>() else {
            continue;
        };
        match st.name().as_str() {
            "outbound-rtp" => {
                tracing::trace!("outbound: {st}");
                sent = sent.or_else(|| num(&st, "packets-sent").map(|v| v as u64));
                pli = pli.or_else(|| num(&st, "pli-count").map(|v| v as u64));
                nack = nack.or_else(|| num(&st, "nack-count").map(|v| v as u64));
            }
            "remote-inbound-rtp" => {
                tracing::trace!("receiver report: {st}");
                have_rr = true;
                lost = lost.or_else(|| num(&st, "packets-lost").map(|v| v as i64));
                rtt = rtt.or_else(|| num(&st, "round-trip-time"));
            }
            "local-candidate" | "remote-candidate" => {
                let text = |f: &str| st.get::<String>(f).ok().unwrap_or_default();
                let kind = match st.value("candidate-type").ok().and_then(|v| v.serialize().ok()) {
                    Some(k) => k.to_string(),
                    None => "?".into(),
                };
                let port = num(&st, "port").map(|p| p as u64).unwrap_or(0);
                candidates.insert(id.to_string(), format!("{kind} {}:{port} ({})", text("address"), text("protocol")));
            }
            "candidate-pair" => {
                pair = Some((st.get::<String>("local-candidate-id").ok(), st.get::<String>("remote-candidate-id").ok()));
            }
            _ => {}
        }
    }
    if !have_rr {
        return None;
    }
    Some(Feedback {
        sent: sent?,
        lost: lost.unwrap_or(0),
        rtt,
        pli: pli.unwrap_or(0),
        nack: nack.unwrap_or(0),
        path: pair.and_then(|(l, r)| Some(format!("{} -> {}", candidates.get(&l?)?, candidates.get(&r?)?))),
    })
}

/// Read a numeric stats field whatever its integer/float type.
fn num(st: &gst::StructureRef, field: &str) -> Option<f64> {
    let v = st.value(field).ok()?;
    v.get::<f64>()
        .ok()
        .or_else(|| v.get::<u64>().ok().map(|x| x as f64))
        .or_else(|| v.get::<i64>().ok().map(|x| x as f64))
        .or_else(|| v.get::<u32>().ok().map(|x| x as f64))
        .or_else(|| v.get::<i32>().ok().map(|x| x as f64))
}

/// Raw bytes per image chunk (base64 in JSON stays well under the data
/// channel's message size limit).
const IMAGE_CHUNK: usize = 12 * 1024;
/// Pause sending while this much is queued in the channel, so a big image
/// doesn't sit in front of input events and swamp the link.
const MAX_BUFFERED: u64 = 1 << 20;

/// Send a PNG to the browser as `{"t":"clipimg","id","n","of","d"}` chunks.
pub fn send_image(dc: &DataChan, png: &[u8]) {
    use base64::Engine;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let total = png.len().div_ceil(IMAGE_CHUNK);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    for (n, chunk) in png.chunks(IMAGE_CHUNK).enumerate() {
        while dc.buffered() > MAX_BUFFERED {
            if std::time::Instant::now() > deadline || !dc.open() {
                tracing::warn!("clipboard image send abandoned");
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let d = base64::engine::general_purpose::STANDARD.encode(chunk);
        dc.send(&json!({ "t": "clipimg", "id": id, "n": n, "of": total, "d": d }).to_string());
    }
    tracing::info!("sent clipboard image to browser ({} KB)", png.len() / 1024);
}

/// Reassembles `clipimg` chunks from the browser.
#[derive(Default)]
struct ImageAssembly {
    id: Option<u64>,
    next: u64,
    bytes: Vec<u8>,
}

impl ImageAssembly {
    /// Add a chunk; returns the whole PNG after the last one.
    fn add(&mut self, v: &Value) -> Option<Vec<u8>> {
        use base64::Engine;
        let (id, n, of) = (v.get("id")?.as_u64()?, v.get("n")?.as_u64()?, v.get("of")?.as_u64()?);
        if n == 0 {
            *self = Self { id: Some(id), next: 0, bytes: Vec::new() };
        }
        if self.id != Some(id) || n != self.next {
            *self = Self::default(); // out of sequence: drop it
            return None;
        }
        let chunk = base64::engine::general_purpose::STANDARD.decode(v.get("d")?.as_str()?).ok()?;
        if self.bytes.len() + chunk.len() > clipboard::MAX_IMAGE_BYTES {
            *self = Self::default();
            return None;
        }
        self.bytes.extend_from_slice(&chunk);
        self.next += 1;
        (self.next == of).then(|| std::mem::take(&mut self.bytes))
    }
}

fn create_dc(webrtc: &gst::Element, label: &str, opts: Option<gst::Structure>) -> Result<WebRTCDataChannel> {
    webrtc
        .emit_by_name::<Option<WebRTCDataChannel>>("create-data-channel", &[&label, &opts])
        .with_context(|| format!("create data channel {label}"))
}

/// What a browser is told when its "input" channel opens.
fn wire_greeting(input: &DataChan, sid: &str, links: &Links, stream: &Stream, transport: Transport) {
    let latest = links.cursor.clone();
    let room = links.room.clone();
    let audio = stream.audio;
    let (sid, encoder) = (sid.to_string(), stream.encoder_name);
    let pipeline = stream.pipeline.downgrade();
    input.on_open(move |dc| {
        // What this agent understands beyond keys and clicks.
        let caps = json!({ "t": "caps", "text": true, "audio": audio, "view": true, "control": true, "encoder": encoder, "transport": transport.name() });
        dc.send(&caps.to_string());
        // Negotiated by now: no sound until the browser asks.
        if let Some(gate) = pipeline.upgrade().and_then(|p| p.by_name(&format!("agate-{sid}"))) {
            gate.set_property("drop", true);
        }
        if let Some(msg) = latest.lock().unwrap().as_deref() {
            dc.send(msg);
        }
        room.opened(&sid);
    });
}

fn wire_file_channel(dc: &DataChan, sid: &str, links: &Links) {
    let transfers = Arc::new(Mutex::new(crate::files::Transfers::new(sid, links.clip.clone())));
    let t = transfers.clone();
    let gates = links.gates.clone();
    let (room, sid) = (links.room.clone(), sid.to_string());
    dc.on_text(move |dc, text| {
        let Ok(v) = serde_json::from_str::<Value>(text) else { return };
        let ty = v.get("t").and_then(Value::as_str);
        // Files reach the desktop only from whoever controls it (sending one
        // takes control, as a click would).
        let refuse = if !gates.files() {
            // Turned off in the dashboard: refuse, so the browser shows why.
            Some("file transfer is turned off for this desktop")
        } else if matches!(ty, Some("put" | "paste-files")) && !room.claim(&sid) {
            Some("someone else is in control of this desktop")
        } else {
            None
        };
        if let Some(why) = refuse {
            let reply = match ty {
                Some("put") => json!({ "t": "put-err", "id": v.get("id"), "error": why }),
                Some("get") => json!({ "t": "file-err", "id": v.get("id").cloned().unwrap_or(json!(0)), "error": why }),
                Some("paste-files") => json!({ "t": "paste-ready", "batch": v.get("batch"), "ok": false }),
                _ => return,
            };
            dc.send(&reply.to_string());
            return;
        }
        t.lock().unwrap().on_text(dc, &v);
    });
    let gates = links.gates.clone();
    dc.on_data(move |dc, data| {
        if gates.files() {
            transfers.lock().unwrap().on_data(dc, data);
        }
    });
}

fn wire_data_channel(
    dc: &DataChan,
    sid: &str,
    links: &Links,
    opts: &MediaOpts,
    pinger: &Arc<Pinger>,
    stream: &Arc<Stream>,
    view: &Arc<Mutex<ViewPref>>,
    said_bye: &Arc<AtomicBool>,
) {
    let sid = sid.to_string();
    let view = view.clone();
    let said_bye = said_bye.clone();
    // Weak: the stream must go when its last peer does.
    let stream = Arc::downgrade(stream);
    let incoming_image = Mutex::new(ImageAssembly::default());
    // Serializes resizes: a burst of window-resize events must not run
    // screen changes and capture restarts concurrently.
    let resizing = Arc::new(Mutex::new(()));
    let pinger = pinger.clone();
    let links = links.clone();
    let desktop = opts.desktop.clone();
    let gates = links.gates.clone();
    dc.on_text(move |_dc, text| {
        let Ok(v) = serde_json::from_str::<Value>(text) else { return };
        match v.get("t").and_then(Value::as_str) {
            Some("pong") => {
                if let Some(ts) = v.get("ts").and_then(Value::as_f64) {
                    pinger.pong(ts, v.get("at").and_then(Value::as_f64));
                }
            }
            Some("clipimg" | "clip") if !gates.clipboard() => {}
            // Pasting sets the clipboard right before the paste keys: only
            // whoever controls the desktop (or takes control now) may.
            Some("clipimg" | "clip") if !links.room.claim(&sid) => {}
            Some("control") => {
                let on = |k: &str| v.get(k).and_then(Value::as_bool) == Some(true);
                links.room.control(&sid, on("take"), on("release"));
            }
            Some("clipimg") => {
                // A pasted image arrives in chunks, in order on this channel.
                // On the last one, decode it and wait (briefly) until it's in
                // the clipboard, like text, so the paste keystroke after it
                // finds it there.
                let Some(png) = incoming_image.lock().unwrap().add(&v) else { return };
                match clipboard::decode_png(&png) {
                    Ok(img) => {
                        let (done, applied) = std::sync::mpsc::channel();
                        if links.clip.send(ClipCmd::SetImage(img, Some(done))).is_ok() {
                            let _ = applied.recv_timeout(std::time::Duration::from_secs(2));
                        }
                    }
                    Err(e) => tracing::warn!("[{sid}] pasted image unreadable: {e:#}"),
                }
            }
            Some("clip") => {
                if let Some(t) = v.get("text").and_then(Value::as_str) {
                    // Wait (briefly) until it's in the clipboard: the browser sends
                    // the paste keystroke right after this on the same ordered
                    // channel, and the remote app must find the new text there.
                    let (done, applied) = std::sync::mpsc::channel();
                    if links.clip.send(ClipCmd::Set(t.to_string(), Some(done))).is_ok() {
                        let _ = applied.recv_timeout(std::time::Duration::from_millis(500));
                    }
                }
            }
            Some("view") => {
                let picture = match v.get("picture").and_then(Value::as_str) {
                    Some("sharp") => Picture::Sharp,
                    Some("smooth") => Picture::Smooth,
                    _ => Picture::Balanced,
                };
                let fps = v.get("fps").and_then(Value::as_u64).map(|f| f.min(240) as u32);
                let pref = ViewPref { picture, fps };
                tracing::info!("[{sid}] viewer prefers {picture:?} picture, {}", fps.map_or("automatic frame rate".into(), |f| format!("{f} fps")));
                *view.lock().unwrap() = pref;
            }
            Some("bye") => {
                // The browser is closing the connection, and says why (a
                // reconnect, a route change, its server connection dropped):
                // end here first, so it isn't taken for a broken link.
                let reason = v.get("reason").and_then(Value::as_str).unwrap_or("").chars().take(120).collect::<String>();
                tracing::info!("[{sid}] browser is closing the connection: {reason}");
                said_bye.store(true, Relaxed);
                let _ = links.ctl.send(Ctl::EndSession { sid: sid.clone(), reason: format!("browser: {reason}") });
            }
            Some("audio") => {
                let on = v.get("on").and_then(Value::as_bool) == Some(true);
                if let Some(s) = stream.upgrade() {
                    match s.pipeline.by_name(&format!("agate-{sid}")) {
                        Some(gate) => gate.set_property("drop", !on),
                        None => s.fanout.set_sound(&sid, on),
                    }
                }
            }
            Some("resize") => {
                if !gates.resize() {
                    return;
                }
                let (Some(w), Some(h)) = (v.get("w").and_then(Value::as_u64), v.get("h").and_then(Value::as_u64)) else { return };
                // With others watching, the screen keeps its size unless
                // someone asks for theirs (the browser's "fit" button, not a
                // window resize), and then only whoever controls the desktop.
                let manual = v.get("manual").and_then(Value::as_bool) == Some(true);
                if links.room.len() > 1 && (!manual || !links.room.claim(&sid)) {
                    tracing::debug!("[{sid}] not resizing to {w}x{h}: others are watching");
                    return;
                }
                let (desktop, ctl, sid) = (desktop.clone(), links.ctl.clone(), sid.clone());
                let (stream, resizing) = (stream.clone(), resizing.clone());
                std::thread::spawn(move || {
                    let _one_at_a_time = resizing.lock().unwrap();
                    let before = desktop.screen_size().ok();
                    let layout = desktop.layout_changes();
                    let (w, h) = display::normalize(w as u32, h as u32);
                    // Where a fresh process has to capture the new size, hold
                    // off new sessions meanwhile (a virtual display reload can
                    // take seconds and breaks capture on the way).
                    let restarts = desktop.restarts_after_resize() && CAPTURED.load(Relaxed);
                    RESIZING.store(restarts, Relaxed);
                    let result = desktop.resize(w, h);
                    let same = matches!(result, Ok(size) if Some(size) == before) && desktop.layout_changes() == layout;
                    if restarts && (same || result.is_err()) {
                        RESIZING.store(false, Relaxed);
                    }
                    match result {
                        Ok(_) if same => {}
                        Ok(_) if restarts => {
                            let _ = ctl.send(Ctl::RestartAfterResize { sid });
                        }
                        Ok(_) => {
                            // Restart capture in place; the session stays up.
                            // If that fails, fall back to having the browser reconnect.
                            // Capture picks up the new size; the encoder restarts with a
                            // keyframe carrying it, which browsers decode as an
                            // in-stream resolution change.
                            let restarted = stream.upgrade().map(|s| s.restart_capture(desktop.as_ref()));
                            if let Some(Err(e)) = restarted {
                                tracing::warn!("[{sid}] capture restart failed ({e:#}); reconnecting");
                                let _ = ctl.send(Ctl::StreamFailed { capture: false, reason: "resize" });
                            }
                        }
                        Err(e) => tracing::warn!("resize failed: {e:#}"),
                    }
                });
            }
            _ => match serde_json::from_value::<InputEvent>(v) {
                Ok(mut ev) => {
                    if let InputEvent::Text { s } = &mut ev {
                        if s.chars().count() > crate::input::MAX_TEXT {
                            *s = s.chars().take(crate::input::MAX_TEXT).collect();
                        }
                    }
                    links.room.input(&sid, ev);
                }
                Err(e) => tracing::debug!("bad input message: {e}"),
            },
        }
    });
}

/// x264's "infinite" keyframe interval (X264_KEYINT_MAX_INFINITE).
///
/// Encoders don't send keyframes on a timer (or as rarely as they allow, see
/// `hwenc`): each one adds traffic, and nothing needs it. A viewer that joins gets one (`Peer::start`),
/// a browser that lost the picture asks for one (PLI, passed up to the encoder
/// by webrtcbin), and a new size or frame rate restarts the encoder with one.
const X264_NO_GOP: u32 = 1 << 30;

/// The x264 element. `sliced`: one slice per core (threads encode parts of
/// one frame, so no added delay) for a LAN, where nothing is lost; one slice
/// and one thread otherwise (see `encoder_desc` for why).
fn x264_launch(kbps: u32, sliced: bool) -> String {
    let threads = if sliced { "sliced-threads=true threads=0" } else { "sliced-threads=false threads=1" };
    format!("x264enc name=enc tune=zerolatency speed-preset=ultrafast {threads} bitrate={kbps} vbv-buf-capacity=150 key-int-max={X264_NO_GOP} bframes=0")
}

/// Replace the running x264 encoder with one set for `sliced` (see
/// `x264_launch`), between the queue and the caps after it, without stopping
/// the stream: data is held at the queue while the elements change, the new
/// encoder starts with a keyframe.
fn swap_x264(pipeline: &gst::Pipeline, kbps: u32, sliced: bool) -> Result<()> {
    let old = pipeline.by_name("enc").context("no encoder")?;
    let upstream = old.static_pad("sink").and_then(|p| p.peer()).context("encoder not linked")?;
    let downstream = old.static_pad("src").and_then(|p| p.peer()).context("encoder not linked")?;
    let new = gst::parse::launch(&x264_launch(kbps, sliced))?;
    let pipeline = pipeline.clone();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    upstream.add_probe(gst::PadProbeType::BLOCK_DOWNSTREAM, move |pad, _| {
        let swapped = (|| -> Result<()> {
            let _ = pad.unlink(&old.static_pad("sink").context("old sink")?);
            let _ = old.static_pad("src").context("old src")?.unlink(&downstream);
            old.set_state(gst::State::Null)?;
            pipeline.remove(&old)?;
            pipeline.add(&new)?;
            // Linking makes the queue send its caps and segment again.
            new.static_pad("src").context("new src")?.link(&downstream)?;
            pad.link(&new.static_pad("sink").context("new sink")?)?;
            new.sync_state_with_parent()?;
            Ok(())
        })();
        let _ = done_tx.send(swapped);
        gst::PadProbeReturn::Remove
    });
    // A still screen sends a frame a second, so the swap happens within ~1 s.
    done_rx.recv_timeout(std::time::Duration::from_secs(3)).map_err(|_| anyhow!("no frame came to swap on"))?
}

/// The encoder part of the pipeline.
struct EncoderDesc {
    /// Launch fragment.
    launch: String,
    /// Raw format(s) it takes.
    format: &'static str,
    /// Bits per second per unit of its `bitrate` property.
    unit: u32,
    /// Element name, for logs and the browser's stats.
    name: &'static str,
    /// A hardware encoder: if it fails, software takes over (`hwenc::mark_broken`).
    hardware: bool,
}

fn encoder_desc(opts: &MediaOpts) -> Result<EncoderDesc> {
    let has = |name: &str| gst::ElementFactory::find(name).is_some();
    // Start at the controller's initial target; it adapts from there.
    let kbps = rate::Controller::new(MIN_KBPS, opts.bitrate_kbps).target_kbps();
    if opts.encoder == Encoder::Auto {
        if let Some(hw) = crate::hwenc::pick() {
            let launch = format!("{} ! {}", crate::hwenc::fragment(&hw, kbps), crate::hwenc::CAPS);
            return Ok(EncoderDesc { launch, format: "NV12", unit: 1000, name: hw.element, hardware: true });
        }
    }
    let enc = match opts.encoder {
        Encoder::Auto | Encoder::Software if has("x264enc") => Encoder::X264,
        Encoder::Auto | Encoder::Software if has("openh264enc") => Encoder::Openh264,
        Encoder::Auto | Encoder::Software => bail!("no H.264 encoder found: install gstreamer1.0-plugins-ugly (x264) or -bad (openh264)"),
        e => e,
    };
    let (launch, format, unit, name) = match enc {
        Encoder::Openh264 => (
            format!("openh264enc name=enc usage-type=screen complexity=low rate-control=bitrate bitrate={} gop-size=0", kbps * 1000),
            "I420",
            1,
            "openh264enc",
        ),
        Encoder::X264 => (
            // ultrafast, not a slower preset: veryfast saves data at good
            // bitrates, but when a large screen changes at a low one (2560x1352
            // under 900 kbps) it often sends the first frames as grey blocks
            // (8 dB against ultrafast's 16+), in CBR and constant-quality mode.
            // One slice per frame (zerolatency would cut it into one per
            // thread). With several, a keyframe missing its first slices can
            // still be decoded (Chrome doesn't check keyframes for gaps), and
            // the area those slices covered stays garbage until it changes:
            // seen in Chrome on a Mac as a green top part on a lossy direct
            // path. One slice arrives whole or not at all. It also means fewer
            // packets. Costs encoding speed: 1080p in one thread, ~70 fps here.
            // On a LAN (no loss) the session switches to one slice per core
            // (`swap_x264`): see `x264_launch`.
            format!("{} ! video/x-h264,profile=constrained-baseline", x264_launch(kbps, false)),
            // NV12 too: GPU capture paths deliver it, and videoconvert then passes it through.
            "(string){I420,NV12}", // no spaces: parse::launch splits on them
            1000,
            "x264enc",
        ),
        Encoder::Va => (format!("vah264enc name=enc rate-control=cbr bitrate={kbps} key-int-max=1024 b-frames=0"), "NV12", 1000, "vah264enc"),
        Encoder::Nvenc => (format!("nvh264enc name=enc bitrate={kbps} gop-size=-1 zerolatency=true bframes=0"), "NV12", 1000, "nvh264enc"),
        Encoder::Auto | Encoder::Software => unreachable!(),
    };
    Ok(EncoderDesc { launch, format, unit, name, hardware: false })
}

/// How long frames keep flowing after the picture last changed. x264 keeps
/// sharpening a still picture over the following frames (text gets
/// pixel-exact within ~0.4 s), so stopping right away would leave it soft.
const STILL_REFINE: std::time::Duration = std::time::Duration::from_millis(1000);
/// On a still screen, one frame per this interval keeps the stream alive.
const STILL_KEEPALIVE: std::time::Duration = std::time::Duration::from_millis(1000);

/// Drop frames identical to the previous one once the picture has been still
/// for `STILL_REFINE`: converting and encoding an unchanged screen 30-60
/// times a second is most of the agent's CPU while someone reads or types.
/// Comparing two raw frames costs a fraction of converting one. (Desktop
/// Duplication and XDamage know what changed, but the GStreamer capture
/// elements don't pass that on.)
///
/// Returns a flag that lets the next frame through regardless (and clears).
fn skip_still_frames(pipeline: &gst::Pipeline) -> Result<Arc<AtomicBool>> {
    use std::time::Instant;
    let convert = pipeline.by_name("convert").context("videoconvert missing")?;
    let pad = convert.static_pad("sink").context("videoconvert sink pad")?;
    let state = Mutex::new((None::<gst::Buffer>, Instant::now(), Instant::now())); // (previous, last change, last sent)
    let wake = Arc::new(AtomicBool::new(false));
    let woken = wake.clone();
    pad.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
        let Some(buf) = info.buffer() else { return gst::PadProbeReturn::Ok };
        let mut st = state.lock().unwrap();
        let now = Instant::now();
        let same = st.0.as_ref().is_some_and(|prev| same_pixels(prev, buf)) && !woken.swap(false, Relaxed);
        if !same {
            // A copy: keeping the capture's own buffer breaks it on a resize
            // (see `start` above).
            st.0 = buf.copy_deep().ok();
            st.1 = now;
        }
        if now.duration_since(st.1) < STILL_REFINE || now.duration_since(st.2) >= STILL_KEEPALIVE {
            st.2 = now;
            gst::PadProbeReturn::Ok
        } else {
            // Drop the frame by taking it and returning Handled: with
            // `Drop`, GStreamer 1.22 (what the single-file build ships) logs
            // "gst_mini_object_unref: assertion" for every skipped frame.
            info.data = None;
            info.flow_res = Ok(gst::FlowSuccess::Ok);
            gst::PadProbeReturn::Handled
        }
    });
    Ok(wake)
}

fn same_pixels(a: &gst::BufferRef, b: &gst::BufferRef) -> bool {
    if a.size() != b.size() {
        return false;
    }
    match (a.map_readable(), b.map_readable()) {
        (Ok(a), Ok(b)) => a.as_slice() == b.as_slice(),
        _ => false,
    }
}

/// Map browser-style ICE servers onto webrtcbin's stun-server / add-turn-server.
/// `turns:` relays go through the returned forwarders, which must live as long
/// as the webrtcbin (see `turns.rs`). Needs a tokio runtime.
fn configure_ice(webrtc: &gst::Element, servers: &[IceServer], ca_cert: Option<&str>) -> Vec<Forwarder> {
    let mut stun_set = false;
    let mut forwarders = Vec::new();
    for s in servers {
        let urls = match &s.urls {
            Urls::One(u) => vec![u.clone()],
            Urls::Many(v) => v.clone(),
        };
        for url in urls {
            if let Some(rest) = url.strip_prefix("stun:") {
                if !stun_set {
                    webrtc.set_property("stun-server", format!("stun://{rest}"));
                    stun_set = true;
                }
            } else if let Some((scheme, rest)) = url.split_once(':').filter(|(s, _)| *s == "turn" || *s == "turns") {
                let (Some(user), Some(pass)) = (&s.username, &s.credential) else { continue };
                let relay = if scheme == "turns" {
                    match crate::tls::client_config(ca_cert).and_then(|tls| Forwarder::start(rest, tls)) {
                        Ok(f) => {
                            let relay = format!("{}?transport=tcp", f.addr());
                            forwarders.push(f);
                            relay
                        }
                        // Not without TLS instead: that isn't what was asked for.
                        Err(e) => {
                            tracing::warn!("TURN server {url} left out: {e:#}");
                            continue;
                        }
                    }
                } else {
                    rest.to_string()
                };
                let uri = format!("turn://{}:{}@{relay}", pct(user), pct(pass));
                if !webrtc.emit_by_name::<bool>("add-turn-server", &[&uri]) {
                    tracing::warn!("webrtcbin rejected TURN server {url}");
                }
            }
        }
    }
    forwarders
}

/// Percent-encode for URI userinfo (TURN REST usernames contain ':').
fn pct(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(all(test, target_os = "linux"))]
mod stream_tests {
    use super::*;
    use crate::platform::CursorImage;

    /// A screen without a desktop, for the stream alone.
    struct Bars(&'static str);

    impl Desktop for Bars {
        fn describe(&self) -> String {
            "test bars".into()
        }
        fn capture_source(&self) -> String {
            self.0.into()
        }
        fn screen_size(&self) -> Result<(u32, u32)> {
            Ok((320, 240))
        }
        fn resize(&self, w: u32, h: u32) -> Result<(u32, u32)> {
            Ok((w, h))
        }
        fn spawn_input(&self) -> Result<Sender<InputEvent>> {
            bail!("none")
        }
        fn watch_cursor(&self, _: &mut dyn FnMut(CursorImage)) -> Result<()> {
            Ok(())
        }
        fn watch_clipboard(&self, _: &mut dyn FnMut()) -> Result<()> {
            Ok(())
        }
        fn set_clipboard_files(&self, _: &[std::path::PathBuf]) -> Result<()> {
            Ok(())
        }
    }

    fn opts(source: &'static str) -> MediaOpts {
        MediaOpts {
            desktop: Arc::new(Bars(source)),
            encoder: Encoder::Software,
            fps: 30,
            bitrate_kbps: 2000,
            fast_fps: 30,
            fast_bitrate_kbps: 2000,
            allow_resize: false,
            transport: Transport::Webrtcbin,
        }
    }

    fn links() -> (Links, tokio::sync::mpsc::UnboundedReceiver<Ctl>) {
        let (ctl, told) = tokio::sync::mpsc::unbounded_channel();
        let links = Links {
            key: Arc::default(),
            ws: tokio::sync::mpsc::unbounded_channel().0,
            ctl,
            clip: std::sync::mpsc::channel().0,
            room: Arc::new(Room::new(std::sync::mpsc::channel().0)),
            cursor: Arc::default(),
            gates: Arc::new(Gates::new(false)),
            stream: Arc::default(),
            ca_cert: None,
        };
        (links, told)
    }

    /// Waits for a stream's own threads to be gone: how many are left.
    fn threads_left() -> usize {
        let count = || crate::platform::threads_named("gst-bus") + crate::platform::threads_named("rate");
        for _ in 0..50 {
            if count() == 0 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        count()
    }

    // One test: it counts threads by name, in the whole process.
    #[test]
    fn a_stopped_stream_leaves_no_threads() {
        gst::init().unwrap();
        if gst::ElementFactory::find("x264enc").is_none() && gst::ElementFactory::find("openh264enc").is_none() {
            eprintln!("skipped: no software encoder here");
            return;
        }
        let (links, mut told) = links();
        for _ in 0..3 {
            let s = Stream::shared(&opts("videotestsrc name=src is-live=true"), &links).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(200));
            assert_eq!(crate::platform::threads_named("gst-bus"), 1);
            drop(s);
        }
        assert_eq!(threads_left(), 0);
        // The same with a browser on str0m. Its own threads all hold `links`;
        // other tests have threads of those names too.
        for _ in 0..3 {
            let p = start_peer(Transport::Str0m, "s", &opts("videotestsrc name=src is-live=true"), &[], &links).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(200));
            assert_eq!(crate::platform::threads_named("gst-bus"), 1);
            assert!(Arc::strong_count(&links.key) > 1);
            drop(p);
        }
        assert_eq!(threads_left(), 0);
        for _ in 0..50 {
            if Arc::strong_count(&links.key) == 1 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        assert_eq!(Arc::strong_count(&links.key), 1, "a browser's thread is still there");
        assert!(told.try_recv().is_err(), "stopping isn't a failure");

        // Errors still get through, and stopping after one is fine too.
        let s = Stream::shared(&opts("videotestsrc name=src is-live=true"), &links).unwrap();
        gst::element_error!(s.pipeline.by_name("src").unwrap(), gst::ResourceError::Read, ["gone"]);
        let mut failed = None;
        for _ in 0..50 {
            failed = told.try_recv().ok();
            if failed.is_some() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        assert!(matches!(failed, Some(Ctl::StreamFailed { capture: true, .. })));
        drop(s);
        // A screen that can't be captured: the stream doesn't even start.
        assert!(Stream::shared(&opts("filesrc name=src location=/nonexistent"), &links).is_err());
        assert_eq!(threads_left(), 0);
    }
}

#[cfg(test)]
mod view_tests {
    use super::*;

    #[test]
    fn view_preferences() {
        let p = |picture, fps| ViewPref { picture, fps };
        assert_eq!(p(Picture::Balanced, None).apply(30, 4000, 60), (30, 4000));
        assert_eq!(p(Picture::Sharp, None).apply(30, 4000, 60), (15, 4000));
        assert_eq!(p(Picture::Smooth, None).apply(60, 20000, 60), (60, 12000));
        // A chosen rate wins, within limits.
        assert_eq!(p(Picture::Sharp, Some(24)).apply(30, 4000, 60), (24, 4000));
        assert_eq!(p(Picture::Balanced, Some(120)).apply(30, 4000, 60), (60, 4000));
        assert_eq!(p(Picture::Balanced, Some(1)).apply(30, 4000, 60), (5, 4000));
    }
}

/// What webrtcbin really sends to relays.
#[cfg(test)]
mod relay_tests {
    use super::*;
    use crate::turns::testing::{Certs, TlsRelay};
    use std::time::Duration;
    use tokio::io::AsyncReadExt;

    /// A TURN Allocate request without credentials, as every client starts.
    fn is_allocate(m: &[u8]) -> bool {
        m[..2] == [0, 3] && m[4..8] == [0x21, 0x12, 0xa4, 0x42]
    }

    fn servers(url: &str) -> Vec<IceServer> {
        serde_json::from_value(json!([{ "urls": [url], "username": "1:a", "credential": "b" }])).unwrap()
    }

    /// A webrtcbin looking for its candidates; None where it isn't installed.
    fn gathering(url: &str, ca: Option<&str>) -> Option<(gst::Pipeline, Vec<Forwarder>)> {
        gst::init().unwrap();
        if gst::ElementFactory::find("webrtcbin").is_none() || gst::ElementFactory::find("nicesrc").is_none() {
            eprintln!("skipped: no webrtcbin or libnice here");
            return None;
        }
        let pipeline = gst::Pipeline::new();
        let webrtc = gst::ElementFactory::make("webrtcbin").build().unwrap();
        let forwarders = configure_ice(&webrtc, &servers(url), ca);
        pipeline.add(&webrtc).unwrap();
        pipeline.set_state(gst::State::Playing).unwrap();
        webrtc.emit_by_name::<WebRTCDataChannel>("create-data-channel", &[&"x", &None::<gst::Structure>]);
        let w = webrtc.clone();
        let made = gst::Promise::with_change_func(move |reply| {
            let offer = reply.unwrap().unwrap().value("offer").unwrap().get::<WebRTCSessionDescription>().unwrap();
            w.emit_by_name::<()>("set-local-description", &[&offer, &None::<gst::Promise>]);
        });
        webrtc.emit_by_name::<()>("create-offer", &[&None::<gst::Structure>, &made]);
        Some((pipeline, forwarders))
    }

    async fn within<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::time::timeout(Duration::from_secs(15), f).await.expect("nothing came")
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn turns_relays_get_real_tls() {
        let certs = Certs::new("localhost");
        let relay = TlsRelay::bind(&certs).await;
        let Some((pipeline, forwarders)) = gathering(&format!("turns:localhost:{}?transport=tcp", relay.port), Some(&certs.ca)) else { return };
        assert_eq!(forwarders.len(), 1);
        let (hello, tls) = within(relay.accept()).await;
        assert_eq!((hello[0], hello[1], hello[5]), (0x16, 3, 1), "not a TLS ClientHello: {hello:02x?}");
        let mut first = [0; 20];
        within(tls.unwrap().read_exact(&mut first)).await.unwrap();
        assert!(is_allocate(&first), "{first:02x?}");
        pipeline.set_state(gst::State::Null).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn turn_relays_are_asked_directly() {
        let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let Some((pipeline, forwarders)) = gathering(&format!("turn:127.0.0.1:{}?transport=tcp", tcp.local_addr().unwrap().port()), None) else { return };
        assert!(forwarders.is_empty());
        let mut first = [0; 20];
        within(async { tcp.accept().await.unwrap().0.read_exact(&mut first).await }).await.unwrap();
        assert!(is_allocate(&first), "{first:02x?}");
        pipeline.set_state(gst::State::Null).unwrap();

        // libnice sends UDP from this machine's addresses, and those don't
        // reach loopback, nor always a container bridge's address: the relay
        // gets the one this machine goes out with. Connecting sends nothing.
        let out = std::net::UdpSocket::bind("0.0.0.0:0").unwrap();
        if out.connect("192.0.2.1:9").is_err() {
            eprintln!("no UDP: this machine has no way out over IPv4");
            return;
        }
        let ip = out.local_addr().unwrap().ip();
        let udp = tokio::net::UdpSocket::bind((ip, 0)).await.unwrap();
        let (pipeline, forwarders) = gathering(&format!("turn:{ip}:{}?transport=udp", udp.local_addr().unwrap().port()), None).unwrap();
        assert!(forwarders.is_empty());
        // Room for all of it: Windows fails the read otherwise.
        let mut packet = [0; 1500];
        let (n, _) = within(udp.recv_from(&mut packet)).await.unwrap();
        assert!(n >= 20 && is_allocate(&packet), "{:02x?}", &packet[..n]);
        pipeline.set_state(gst::State::Null).unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::{pct, ClockSync, LostForGood, Pinger};

    #[test]
    fn keyframe_for_packets_too_old_to_resend() {
        let t = std::time::Instant::now();
        let ms = |n| t + std::time::Duration::from_millis(n);
        let mut l = LostForGood { kept: 500, asked: None };
        // Still in the buffer, or not sent yet: nothing to do.
        assert!(!l.needs_keyframe(1000, 1499, t));
        assert!(!l.needs_keyframe(1001, 1000, t));
        // Gone. One keyframe covers all that came before it.
        assert!(l.needs_keyframe(1000, 1500, t));
        assert!(!l.needs_keyframe(1001, 1510, ms(1)));
        assert!(!l.needs_keyframe(1000, 1600, ms(100)));
        // Lost after that keyframe: another.
        assert!(l.needs_keyframe(1520, 2100, ms(500)));
        // Still asking for the same: that keyframe was lost too.
        assert!(l.needs_keyframe(1520, 2500, ms(1600)));
        // Sequence numbers wrap.
        let mut l = LostForGood { kept: 500, asked: None };
        assert!(!l.needs_keyframe(65_500, 100, t));
        assert!(l.needs_keyframe(65_500, 600, t));
    }

    #[test]
    fn clock_offset_from_the_fastest_recent_probe() {
        let mut c = ClockSync::default();
        assert_eq!(c.offset(), None);
        c.add(0.0, 80.0, 500.0); // queued: its offset is off by the queueing
        c.add(1000.0, 20.0, 470.0);
        c.add(2000.0, 60.0, 490.0);
        assert_eq!(c.offset(), Some(470.0));
        // The fast probe ages out; the best of what's left counts.
        c.add(11_500.0, 40.0, 480.0);
        assert_eq!(c.offset(), Some(480.0));
    }

    #[test]
    fn a_queue_on_the_way_shows_in_the_round_trips() {
        let mut c = ClockSync::default();
        assert_eq!(c.queue(), 0.0);
        c.add(0.0, 20.0, 0.0);
        c.add(200.0, 90.0, 0.0); // one late answer says little
        assert_eq!(c.queue(), 0.0);
        c.add(400.0, 70.0, 0.0);
        assert_eq!(c.queue(), 50.0);
        c.add(600.0, 25.0, 0.0);
        assert_eq!(c.queue(), 5.0);
    }

    #[test]
    fn pong_with_browser_time_gives_offset() {
        let p = Pinger::new();
        let sent = p.now_ms();
        // The browser's clock is 1000 ms ahead; the ping took ~0 ms each way.
        p.pong(sent, Some(sent + 1000.0));
        let off = p.clock_offset().unwrap();
        assert!((off - 1000.0).abs() < 5.0, "{off}");
        // Pongs from browsers that don't send their time only give RTT.
        let q = Pinger::new();
        q.pong(q.now_ms(), None);
        assert_eq!(q.clock_offset(), None);
        assert!(q.take().is_some());
    }

    #[test]
    fn percent_encodes_userinfo() {
        assert_eq!(pct("1700000000:abc"), "1700000000%3Aabc");
        assert_eq!(pct("a+b/c="), "a%2Bb%2Fc%3D");
    }
}

/// Date each captured frame by when it left the capture element, just after
/// the grab. ximagesrc stamps the start of its frame slot instead, even when the grab ran late, so RTP timestamps
/// jitter against send times and the browser's jitter buffer holds frames
/// longer (measured on X11: 5-7 ms less change-to-screen at p50). Comes after
/// the grab by its duration (a few ms with XShm).
fn restamp_capture(pipeline: &gst::Pipeline) -> Result<()> {
    let src = pipeline.by_name("src").context("capture element missing")?;
    let pad = src.static_pad("src").context("capture element has no src pad")?;
    let last = Mutex::new(None::<gst::ClockTime>);
    let weak = src.downgrade();
    pad.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
        let Some(now) = weak.upgrade().and_then(|s| s.current_running_time()) else { return gst::PadProbeReturn::Ok };
        let mut last = last.lock().unwrap();
        // Strictly increasing, as encoders expect.
        let pts = last.map_or(now, |l| now.max(l + gst::ClockTime::from_useconds(1)));
        *last = Some(pts);
        if let Some(gst::PadProbeData::Buffer(buf)) = &mut info.data {
            buf.make_mut().set_pts(pts);
        }
        gst::PadProbeReturn::Ok
    });
    Ok(())
}
