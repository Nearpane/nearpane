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
    /// `{kbps}` and `{gop}` are filled in by the caller. Low latency, no
    /// B-frames, constant bitrate (the rate controller moves it).
    pub fragment: &'static str,
}

/// Candidates in order of preference, per platform. Profiles: browsers decode
/// any of these; the caps after the encoder ask for the simplest it offers.
#[cfg(target_os = "linux")]
const CANDIDATES: &[Hw] = &[
    Hw {
        element: "nvh264enc",
        fragment: "nvh264enc name=enc preset=low-latency-hq rc-mode=cbr zerolatency=true bframes=0 bitrate={kbps} gop-size={gop}",
    },
    Hw {
        element: "vah264enc",
        fragment: "vah264enc name=enc rate-control=cbr b-frames=0 ref-frames=1 bitrate={kbps} key-int-max={gop}",
    },
    // Intel's low-power engine, where it's the only one.
    Hw {
        element: "vah264lpenc",
        fragment: "vah264lpenc name=enc rate-control=cbr b-frames=0 ref-frames=1 bitrate={kbps} key-int-max={gop}",
    },
];

#[cfg(windows)]
const CANDIDATES: &[Hw] = &[
    Hw {
        element: "nvd3d11h264enc",
        fragment: "nvd3d11h264enc name=enc preset=low-latency-hq rc-mode=cbr zerolatency=true bframes=0 bitrate={kbps} gop-size={gop}",
    },
    Hw {
        element: "nvh264enc",
        fragment: "nvh264enc name=enc preset=low-latency-hq rc-mode=cbr zerolatency=true bframes=0 bitrate={kbps} gop-size={gop}",
    },
    Hw {
        element: "qsvh264enc",
        fragment: "qsvh264enc name=enc rate-control=cbr b-frames=0 ref-frames=1 bitrate={kbps} gop-size={gop}",
    },
    Hw {
        element: "amfh264enc",
        fragment: "amfh264enc name=enc usage=ultra-low-latency rate-control=cbr bitrate={kbps} gop-size={gop}",
    },
    // Media Foundation: whatever encoder Windows offers (a GPU's, if any).
    Hw {
        element: "mfh264enc",
        fragment: "mfh264enc name=enc low-latency=true rc-mode=cbr bframes=0 bitrate={kbps} gop-size={gop}",
    },
];

#[cfg(target_os = "macos")]
const CANDIDATES: &[Hw] = &[Hw {
    element: "vtenc_h264_hw",
    fragment: "vtenc_h264_hw name=enc realtime=true allow-frame-reordering=false bitrate={kbps} max-keyframe-interval={gop}",
}];

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
const CANDIDATES: &[Hw] = &[];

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
            .filter(|c| gst::ElementFactory::find(c.element).is_some())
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

/// A hardware encoder failed in a session: software from now on.
pub fn mark_broken() {
    if !BROKEN.swap(true, Ordering::Relaxed) {
        tracing::warn!("hardware encoder failed; using software for the rest of this run");
    }
}

/// Fill in a fragment's bitrate and keyframe interval.
pub fn fragment(hw: &Hw, kbps: u32, gop: &str) -> String {
    hw.fragment.replace("{kbps}", &kbps.to_string()).replace("{gop}", gop)
}

/// Encode a few frames; Ok if they come out.
fn probe(hw: &Hw) -> Result<(), String> {
    let desc = format!(
        "videotestsrc num-buffers=10 ! video/x-raw,format=NV12,width=1280,height=720,framerate=30/1 \
         ! {} ! {CAPS} ! h264parse ! fakesink name=sink",
        fragment(hw, 2000, "60")
    );
    let pipeline = gst::parse::launch(&desc).map_err(|e| e.to_string())?;
    let result = run_to_end(&pipeline);
    let _ = pipeline.set_state(gst::State::Null);
    result
}

fn run_to_end(pipeline: &gst::Element) -> Result<(), String> {
    pipeline.set_state(gst::State::Playing).map_err(|e| e.to_string())?;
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
            let f = fragment(c, 1500, "300");
            assert!(f.starts_with(c.element), "{f}");
            assert!(f.contains("name=enc") && f.contains("1500") && f.contains("300"), "{f}");
            assert!(!f.contains('{'), "{f}");
        }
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
