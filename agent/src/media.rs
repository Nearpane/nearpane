//! One WebRTC peer = one GStreamer pipeline:
//!
//!   ximagesrc -> videoconvert -> H.264 encoder -> rtph264pay -> webrtcbin
//!
//! plus two data channels the agent creates:
//!   "input" (reliable, ordered): keys, clicks, wheel, clipboard, resize
//!   "mouse" (unordered, no retransmits): pointer motion; stale moves are dropped

use anyhow::{anyhow, bail, Context, Result};
use gst::prelude::*;
use gst_webrtc::{WebRTCDataChannel, WebRTCPeerConnectionState, WebRTCRTPTransceiverDirection, WebRTCSDPType, WebRTCSessionDescription};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc::UnboundedSender;

use crate::auth;
use crate::clipboard::ClipCmd;
use crate::display;
use crate::input::InputEvent;
use crate::Ctl;

#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum Encoder {
    /// Pick the first available software encoder (openh264, then x264).
    Auto,
    /// Cisco OpenH264 (BSD). Default; fine for closed-source distribution.
    Openh264,
    /// x264 (GPL). Better quality per bit; mind the license.
    X264,
    /// VA-API hardware encoder (Intel/AMD GPUs).
    Va,
    /// NVIDIA NVENC.
    Nvenc,
}

#[derive(Debug, Clone)]
pub struct MediaOpts {
    pub display: String,
    pub encoder: Encoder,
    pub fps: u32,
    pub bitrate_kbps: u32,
    /// Let the browser resize the X screen. Turn off when sharing a real
    /// desktop whose resolution someone else depends on.
    pub allow_resize: bool,
}

/// Everything a peer needs to talk back to the rest of the agent.
#[derive(Clone)]
pub struct Links {
    pub key: Arc<Vec<u8>>,
    pub ws: UnboundedSender<Value>,
    pub ctl: UnboundedSender<Ctl>,
    pub input: Sender<InputEvent>,
    pub clip: Sender<ClipCmd>,
    /// The active session's "input" channel, used to push clipboard changes.
    pub active_dc: Arc<Mutex<Option<WebRTCDataChannel>>>,
    /// Current remote cursor shape message, sent when a channel opens.
    pub cursor: crate::cursor::Latest,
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

pub struct Peer {
    pipeline: gst::Pipeline,
    webrtc: gst::Element,
}

impl Peer {
    pub fn start(sid: &str, opts: &MediaOpts, ice: &[IceServer], links: &Links) -> Result<Self> {
        let (enc, fmt) = encoder_desc(opts)?;
        let gop = opts.fps * 10; // long GOP; browsers request keyframes via PLI when needed
        let desc = format!(
            "webrtcbin name=webrtc bundle-policy=max-bundle latency=0 \
             ximagesrc display-name=\"{display}\" use-damage=false show-pointer=false \
             ! video/x-raw,framerate={fps}/1 \
             ! queue max-size-buffers=1 max-size-bytes=0 max-size-time=0 leaky=downstream \
             ! videoconvert n-threads=2 ! video/x-raw,format={fmt} \
             ! {enc} \
             ! h264parse ! rtph264pay config-interval=-1 aggregate-mode=zero-latency pt=96 \
             ! application/x-rtp,media=video,encoding-name=H264,payload=96,clock-rate=90000 \
             ! webrtc.",
            display = opts.display,
            fps = opts.fps,
            enc = enc.replace("{gop}", &gop.to_string()),
        );
        tracing::debug!("pipeline: {desc}");
        let pipeline = gst::parse::launch(&desc)?
            .downcast::<gst::Pipeline>()
            .map_err(|_| anyhow!("launch line did not produce a pipeline"))?;
        let webrtc = pipeline.by_name("webrtc").context("webrtcbin missing")?;

        configure_ice(&webrtc, ice);

        if let Some(t) = webrtc.emit_by_name::<Option<gst_webrtc::WebRTCRTPTransceiver>>("get-transceiver", &[&0i32]) {
            t.set_property("direction", WebRTCRTPTransceiverDirection::Sendonly);
            t.set_property("do-nack", true);
        }

        // Data channels must be created once webrtcbin is at least READY.
        pipeline.set_state(gst::State::Ready)?;
        let input_dc = create_dc(&webrtc, "input", None)?;
        let mouse_opts = gst::Structure::builder("config").field("ordered", false).field("max-retransmits", 0i32).build();
        let mouse_dc = create_dc(&webrtc, "mouse", Some(mouse_opts))?;
        wire_data_channel(&input_dc, sid, links, opts);
        wire_data_channel(&mouse_dc, sid, links, opts);
        {
            let latest = links.cursor.clone();
            input_dc.connect_on_open(move |dc| {
                if let Some(msg) = latest.lock().unwrap().as_deref() {
                    dc.send_string(Some(msg));
                }
            });
        }
        *links.active_dc.lock().unwrap() = Some(input_dc);

        // Offer: create, set locally, send it MACed so the relay can't swap fingerprints.
        {
            let sid = sid.to_string();
            let links = links.clone();
            webrtc.connect("on-negotiation-needed", false, move |values| {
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
            webrtc.connect_notify(Some("connection-state"), move |w, _| {
                let state = w.property::<WebRTCPeerConnectionState>("connection-state");
                tracing::info!("[{sid}] connection {state:?}");
                if matches!(state, WebRTCPeerConnectionState::Failed | WebRTCPeerConnectionState::Closed) {
                    let _ = ctl.send(Ctl::EndSession { sid: sid.clone(), reason: "connection lost".into() });
                }
            });
        }

        // Surface pipeline errors (e.g. missing encoder, X display gone).
        {
            let bus = pipeline.bus().context("pipeline bus")?;
            let sid = sid.to_string();
            let ctl = links.ctl.clone();
            std::thread::Builder::new().name("gst-bus".into()).spawn(move || {
                for msg in bus.iter_timed(gst::ClockTime::NONE) {
                    match msg.view() {
                        gst::MessageView::Error(e) => {
                            tracing::error!("[{sid}] pipeline error: {} ({:?})", e.error(), e.debug());
                            let _ = ctl.send(Ctl::EndSession { sid: sid.clone(), reason: "stream error".into() });
                            break;
                        }
                        gst::MessageView::Eos(_) => break,
                        _ => {}
                    }
                }
            })?;
        }

        pipeline.set_state(gst::State::Playing)?;
        Ok(Self { pipeline, webrtc })
    }

    pub fn set_answer(&self, sdp: &str) -> Result<()> {
        let msg = gst_sdp::SDPMessage::parse_buffer(sdp.as_bytes()).map_err(|e| anyhow!("bad answer SDP: {e}"))?;
        let answer = WebRTCSessionDescription::new(WebRTCSDPType::Answer, msg);
        self.webrtc.emit_by_name::<()>("set-remote-description", &[&answer, &None::<gst::Promise>]);
        Ok(())
    }

    pub fn add_ice(&self, mline: u32, candidate: &str) {
        if !candidate.is_empty() {
            self.webrtc.emit_by_name::<()>("add-ice-candidate", &[&mline, &candidate]);
        }
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        if let Some(bus) = self.pipeline.bus() {
            bus.set_flushing(true); // unblocks the bus thread
        }
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

fn create_dc(webrtc: &gst::Element, label: &str, opts: Option<gst::Structure>) -> Result<WebRTCDataChannel> {
    webrtc
        .emit_by_name::<Option<WebRTCDataChannel>>("create-data-channel", &[&label, &opts])
        .with_context(|| format!("create data channel {label}"))
}

fn wire_data_channel(dc: &WebRTCDataChannel, sid: &str, links: &Links, opts: &MediaOpts) {
    let sid = sid.to_string();
    let links = links.clone();
    let display = opts.display.clone();
    let allow_resize = opts.allow_resize;
    dc.connect_on_message_string(move |_dc, text| {
        let Some(text) = text else { return };
        let Ok(v) = serde_json::from_str::<Value>(text) else { return };
        match v.get("t").and_then(Value::as_str) {
            Some("clip") => {
                if let Some(t) = v.get("text").and_then(Value::as_str) {
                    let _ = links.clip.send(ClipCmd::Set(t.to_string()));
                }
            }
            Some("resize") => {
                if !allow_resize {
                    return;
                }
                let (Some(w), Some(h)) = (v.get("w").and_then(Value::as_u64), v.get("h").and_then(Value::as_u64)) else { return };
                let (display, ctl, sid) = (display.clone(), links.ctl.clone(), sid.clone());
                // ximagesrc can't change size mid-stream; resize, then have the
                // browser reconnect so a fresh pipeline picks up the new size.
                std::thread::spawn(move || match display::resize(&display, w as u32, h as u32) {
                    Ok(_) => {
                        let _ = ctl.send(Ctl::EndSession { sid, reason: "resize".into() });
                    }
                    Err(e) => tracing::warn!("resize failed: {e:#}"),
                });
            }
            _ => match serde_json::from_value::<InputEvent>(v) {
                Ok(ev) => {
                    let _ = links.input.send(ev);
                }
                Err(e) => tracing::debug!("bad input message: {e}"),
            },
        }
    });
}

fn encoder_desc(opts: &MediaOpts) -> Result<(String, &'static str)> {
    let has = |name: &str| gst::ElementFactory::find(name).is_some();
    let kbps = opts.bitrate_kbps;
    let enc = match opts.encoder {
        Encoder::Auto if has("openh264enc") => Encoder::Openh264,
        Encoder::Auto if has("x264enc") => Encoder::X264,
        Encoder::Auto => bail!("no H.264 encoder found: install gstreamer1.0-plugins-bad (openh264) or -ugly (x264)"),
        e => e,
    };
    Ok(match enc {
        Encoder::Openh264 => (
            format!("openh264enc usage-type=screen complexity=low rate-control=bitrate bitrate={} gop-size={{gop}}", kbps * 1000),
            "I420",
        ),
        Encoder::X264 => (
            format!(
                "x264enc tune=zerolatency speed-preset=ultrafast bitrate={kbps} key-int-max={{gop}} bframes=0 \
                 ! video/x-h264,profile=constrained-baseline"
            ),
            "I420",
        ),
        Encoder::Va => (format!("vah264enc rate-control=cbr bitrate={kbps} key-int-max={{gop}} b-frames=0"), "NV12"),
        Encoder::Nvenc => (format!("nvh264enc bitrate={kbps} gop-size={{gop}} zerolatency=true bframes=0"), "NV12"),
        Encoder::Auto => unreachable!(),
    })
}

/// Map browser-style ICE servers onto webrtcbin's stun-server / add-turn-server.
fn configure_ice(webrtc: &gst::Element, servers: &[IceServer]) {
    let mut stun_set = false;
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
                let uri = format!("{scheme}://{}:{}@{rest}", pct(user), pct(pass));
                if !webrtc.emit_by_name::<bool>("add-turn-server", &[&uri]) {
                    tracing::warn!("webrtcbin rejected TURN server {scheme}:{rest}");
                }
            }
        }
    }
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

#[cfg(test)]
mod tests {
    use super::pct;

    #[test]
    fn percent_encodes_userinfo() {
        assert_eq!(pct("1700000000:abc"), "1700000000%3Aabc");
        assert_eq!(pct("a+b/c="), "a%2Bb%2Fc%3D");
    }
}
