//! Hardware H.264 encoders: which one this machine has, and whether it works.
//!
//! A GPU encoder takes the encoding off the CPU, which matters most on big
//! screens and weak machines. Which elements exist depends on the GPU and
//! its driver, and an element that exists can still fail (no device access,
//! a driver too old for the bundled libraries). So each candidate is tried on
//! a few frames first, once per process, and the first that encodes is used.
//! One that fails later, in a session, is dropped for the rest of the process
//! and the session restarts with software (`mark_broken`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use gst::prelude::*;

/// A hardware encoder: its element and the launch fragment for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hw {
    pub element: &'static str,
    /// `{kbps}` is filled in by the caller. Low latency, no B-frames, constant
    /// bitrate (the rate controller moves it), and keyframes only on request
    /// (see `media::X264_NO_GOP`), or as far apart as the element allows.
    pub fragment: &'static str,
    /// The element can also be a software encoder (Media Foundation names
    /// Windows' own CPU encoder the same way, on a machine without a GPU's):
    /// used only when its factory says it's hardware.
    pub software_too: bool,
}

/// Candidates in order of preference, per platform. Profiles: browsers decode
/// any of these; the caps after the encoder ask for the simplest it offers.
#[cfg(target_os = "linux")]
const CANDIDATES: &[Hw] = &[
    Hw {
        element: "nvh264enc",
        fragment: "nvh264enc name=enc preset=low-latency-hq rc-mode=cbr zerolatency=true bframes=0 bitrate={kbps} gop-size=-1",
        software_too: false,
    },
    Hw {
        element: "vah264enc",
        fragment: "vah264enc name=enc rate-control=cbr b-frames=0 ref-frames=1 bitrate={kbps} key-int-max=1024",
        software_too: false,
    },
    // Intel's low-power engine, where it's the only one.
    Hw {
        element: "vah264lpenc",
        fragment: "vah264lpenc name=enc rate-control=cbr b-frames=0 ref-frames=1 bitrate={kbps} key-int-max=1024",
        software_too: false,
    },
];

#[cfg(windows)]
const CANDIDATES: &[Hw] = &[
    Hw {
        element: "nvd3d11h264enc",
        fragment: "nvd3d11h264enc name=enc preset=low-latency-hq rc-mode=cbr zerolatency=true bframes=0 bitrate={kbps} gop-size=-1",
        software_too: false,
    },
    Hw {
        element: "nvh264enc",
        fragment: "nvh264enc name=enc preset=low-latency-hq rc-mode=cbr zerolatency=true bframes=0 bitrate={kbps} gop-size=-1",
        software_too: false,
    },
    Hw {
        element: "qsvh264enc",
        fragment: "qsvh264enc name=enc rate-control=cbr b-frames=0 ref-frames=1 bitrate={kbps} gop-size=65535",
        software_too: false,
    },
    // AMF and Media Foundation: what a very long or zero interval does is up to
    // the driver, so these two keep a plain one (10 s at 60 fps).
    Hw {
        element: "amfh264enc",
        fragment: "amfh264enc name=enc usage=ultra-low-latency rate-control=cbr bitrate={kbps} gop-size=600",
        software_too: false,
    },
    // Media Foundation: whatever encoder Windows offers (a GPU's, if any).
    Hw {
        element: "mfh264enc",
        fragment: "mfh264enc name=enc low-latency=true rc-mode=cbr bframes=0 bitrate={kbps} gop-size=600",
        software_too: true,
    },
];

#[cfg(target_os = "macos")]
const CANDIDATES: &[Hw] = &[Hw {
    element: "vtenc_h264_hw",
    fragment: "vtenc_h264_hw name=enc realtime=true allow-frame-reordering=false bitrate={kbps} max-keyframe-interval=2147483647",
    software_too: false,
}];

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
const CANDIDATES: &[Hw] = &[];

/// The factory says it drives a device (its class ends in "Hardware").
fn is_hardware(f: &gst::ElementFactory) -> bool {
    f.metadata(gst::ELEMENT_METADATA_KLASS).is_some_and(|k| k.split('/').any(|p| p == "Hardware"))
}

/// The caps after a hardware encoder: the simplest profile it can do.
pub const CAPS: &str = "video/x-h264,profile=(string){constrained-baseline,baseline,main,high}";

static CHOSEN: OnceLock<Option<Hw>> = OnceLock::new();
static BROKEN: AtomicBool = AtomicBool::new(false);

/// The hardware encoder to use, if any works (tried once, then remembered).
pub fn pick() -> Option<Hw> {
    if BROKEN.load(Ordering::Relaxed) {
        return None;
    }
    *CHOSEN.get_or_init(|| {
        let found = CANDIDATES
            .iter()
            .filter(|c| {
                gst::ElementFactory::find(c.element).is_some_and(|f| {
                    let ok = !c.software_too || is_hardware(&f);
                    if !ok {
                        tracing::info!("{} is a software encoder here; not used", c.element);
                    }
                    ok
                })
            })
            .find(|c| match probe(c) {
                Ok(()) => true,
                Err(e) => {
                    tracing::info!("hardware encoder {} doesn't work here: {e}", c.element);
                    false
                }
            })
            .copied();
        match found {
            Some(c) => tracing::info!("hardware encoder: {}", c.element),
            None => tracing::info!("no working hardware encoder; using software"),
        }
        found
    })
}

/// One line per candidate, for `tabdoor-agent check`: missing, Windows' own
/// software encoder, or the probe's result.
pub fn report() -> Vec<String> {
    CANDIDATES
        .iter()
        .map(|c| match gst::ElementFactory::find(c.element) {
            None => format!("{}: not on this machine (no such device, or its driver isn't installed)", c.element),
            Some(f) if c.software_too && !is_hardware(&f) => format!("{}: a software encoder here, not used", c.element),
            Some(_) => match probe(c) {
                Ok(()) => format!("{}: works", c.element),
                Err(e) => format!("{}: fails ({e})", c.element),
            },
        })
        .collect()
}

/// A hardware encoder failed in a session: software from now on.
pub fn mark_broken() {
    if !BROKEN.swap(true, Ordering::Relaxed) {
        tracing::warn!("hardware encoder failed; using software for the rest of this run");
    }
}

/// Fill in a fragment's bitrate.
pub fn fragment(hw: &Hw, kbps: u32) -> String {
    hw.fragment.replace("{kbps}", &kbps.to_string())
}

/// Size of the probe's frames: large enough for every encoder's minimum.
const PROBE_W: usize = 1280;
const PROBE_H: usize = 720;
const PROBE_FRAMES: u64 = 10;

/// Encode a few frames; Ok if they come out. The frames are pushed by hand
/// (appsrc, which webrtcbin needs anyway) rather than from videotestsrc: the
/// packaged agents don't carry that plugin.
fn probe(hw: &Hw) -> Result<(), String> {
    let desc = format!(
        "appsrc name=frames format=time caps=video/x-raw,format=NV12,width={PROBE_W},height={PROBE_H},framerate=30/1 \
         ! {} ! {CAPS} ! h264parse ! fakesink",
        fragment(hw, 2000)
    );
    let pipeline = gst::parse::launch(&desc).map_err(|e| e.to_string())?;
    let result = (|| {
        let bin = pipeline.clone().downcast::<gst::Bin>().map_err(|_| "not a bin")?;
        let src = bin.by_name("frames").ok_or("no appsrc")?;
        pipeline.set_state(gst::State::Playing).map_err(|e| e.to_string())?;
        // Mid-grey NV12: luma, then interleaved chroma at quarter size.
        let mut frame = vec![128u8; PROBE_W * PROBE_H * 3 / 2];
        frame[..PROBE_W * PROBE_H].fill(100);
        let step = gst::ClockTime::SECOND / 30;
        for n in 0..PROBE_FRAMES {
            let mut buf = gst::Buffer::from_slice(frame.clone());
            {
                let b = buf.get_mut().ok_or("buffer not writable")?;
                b.set_pts(step * n);
                b.set_duration(step);
            }
            let flow = src.emit_by_name::<gst::FlowReturn>("push-buffer", &[&buf]);
            if flow != gst::FlowReturn::Ok {
                return Err(format!("encoder refused frames ({flow:?})"));
            }
        }
        let _ = src.emit_by_name::<gst::FlowReturn>("end-of-stream", &[]);
        run_to_end(&pipeline)
    })();
    let _ = pipeline.set_state(gst::State::Null);
    result
}

/// Wait for the pipeline (already playing) to finish.
fn run_to_end(pipeline: &gst::Element) -> Result<(), String> {
    let bus = pipeline.bus().ok_or("no bus")?;
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        if left.is_zero() {
            return Err("timed out".into());
        }
        let Some(msg) = bus.timed_pop(gst::ClockTime::from_mseconds(left.as_millis() as u64)) else {
            return Err("timed out".into());
        };
        match msg.view() {
            gst::MessageView::Eos(_) => return Ok(()),
            gst::MessageView::Error(e) => return Err(e.error().to_string()),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fragments_fill_in() {
        for c in CANDIDATES {
            let f = fragment(c, 1500);
            assert!(f.starts_with(c.element), "{f}");
            assert!(f.contains("name=enc") && f.contains("1500"), "{f}");
            assert!(!f.contains('{'), "{f}");
        }
    }

    /// The probe itself, with a software encoder standing in for a GPU's:
    /// one that encodes passes, one that can't be built fails.
    #[test]
    fn probe_encodes_frames() {
        gst::init().unwrap();
        if gst::ElementFactory::find("x264enc").is_none() {
            return; // no encoder to stand in on this machine
        }
        let works = Hw { element: "x264enc", fragment: "x264enc name=enc tune=zerolatency speed-preset=ultrafast bitrate={kbps}", software_too: false };
        assert_eq!(probe(&works), Ok(()));
        let broken = Hw { element: "x264enc", fragment: "x264enc name=enc no-such-property=1 bitrate={kbps}", software_too: false };
        assert!(probe(&broken).is_err());
    }

    #[test]
    fn no_hardware_means_none() {
        // CI machines have no GPU encoder elements; this must not hang or panic.
        gst::init().unwrap();
        if CANDIDATES.iter().all(|c| gst::ElementFactory::find(c.element).is_none()) {
            assert_eq!(pick(), None);
        }
    }
}
