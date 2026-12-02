//! Capture through ScreenCaptureKit (macOS 13+): the main display, without
//! the pointer (its shape goes to the browser, see cursor.rs), and the
//! system's sound, from one `SCStream` per session. Frames go into the
//! pipeline's `appsrc name=src` (NV12), sound into `appsrc name=asrc`
//! (interleaved 32-bit float, 48 kHz stereo).
//!
//! ScreenCaptureKit sends a frame only when the screen changed, so an idle
//! desktop costs nothing; `videorate drop-only=true` then caps the rate at
//! what the session asks for.

use anyhow::{anyhow, Context, Result};
use gst::prelude::*;
use screencapturekit::cm::SCFrameStatus;
use screencapturekit::prelude::*;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::Duration;

use super::ffi;

/// The video source fragment (`Desktop::capture_source`).
pub const VIDEO: &str =
    "appsrc name=src is-live=true do-timestamp=true format=time min-latency=0 max-buffers=2 leaky-type=downstream ! videorate drop-only=true";
/// The sound source fragment (`Desktop::audio_source`; media.rs names it `asrc`).
pub const AUDIO: &str =
    "appsrc is-live=true do-timestamp=true format=time min-latency=0 caps=audio/x-raw,format=F32LE,layout=interleaved,rate=48000,channels=2";
/// The capture rate's ceiling; the session's own rate is set downstream.
const MAX_FPS: i32 = 60;

/// The running stream (one viewer at a time), and which session it serves.
static CURRENT: Mutex<Option<SCStream>> = Mutex::new(None);
static GENERATION: AtomicU64 = AtomicU64::new(0);

/// Start capturing into `pipeline`'s `src` (and `asrc`, if it has one).
/// Replaces any stream an earlier session left running.
pub fn start(pipeline: &gst::Pipeline) -> Result<()> {
    stop();
    let video = pipeline.by_name("src").context("no appsrc named src")?;
    let audio = pipeline.by_name("asrc");

    let content = SCShareableContent::get().map_err(|e| anyhow!("ScreenCaptureKit: listing displays: {e}"))?;
    // SAFETY: plain query.
    let main = unsafe { ffi::CGMainDisplayID() };
    let displays = content.displays();
    let display = displays.iter().find(|d| d.display_id() == main).or_else(|| displays.first()).context("ScreenCaptureKit: no display")?;
    let (_, (w, h)) = super::main_display();
    let config = SCStreamConfiguration::new()
        .with_width(w as u32)
        .with_height(h as u32)
        .with_pixel_format(PixelFormat::YCbCr_420v)
        .with_shows_cursor(false)
        .with_minimum_frame_interval(&CMTime::new(1, MAX_FPS))
        .with_queue_depth(5)
        .with_captures_audio(audio.is_some())
        .with_sample_rate(48_000)
        .with_channel_count(2)
        .with_excludes_current_process_audio(true);
    let filter = SCContentFilter::create().with_display(display).with_excluding_windows(&[]).build();
    let mut stream = SCStream::new(&filter, &config);

    let (v, size) = (video.downgrade(), Mutex::new((0usize, 0usize)));
    stream.add_output_handler(
        move |sample: CMSampleBuffer, _: SCStreamOutputType| {
            if let Some(src) = v.upgrade() {
                push_video(&src, &sample, &size);
            }
        },
        SCStreamOutputType::Screen,
    );
    if let Some(a) = audio.as_ref().map(|a| a.downgrade()) {
        stream.add_output_handler(
            move |sample: CMSampleBuffer, _: SCStreamOutputType| {
                if let Some(src) = a.upgrade() {
                    push_audio(&src, &sample);
                }
            },
            SCStreamOutputType::Audio,
        );
    }
    stream.start_capture().map_err(|e| anyhow!("ScreenCaptureKit: starting capture: {e}"))?;
    tracing::info!("capture: ScreenCaptureKit, {w}x{h}{}", if audio.is_some() { " with sound" } else { "" });
    let generation = GENERATION.fetch_add(1, Relaxed) + 1;
    *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = Some(stream);

    // Stop once the session's pipeline is gone.
    let weak = pipeline.downgrade();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        if GENERATION.load(Relaxed) != generation {
            return;
        }
        let done = weak.upgrade().is_none_or(|p| p.current_state() == gst::State::Null);
        if done {
            if GENERATION.load(Relaxed) == generation {
                stop();
            }
            return;
        }
    });
    Ok(())
}

/// Stop the running stream, if any.
pub fn stop() {
    if let Some(s) = CURRENT.lock().unwrap_or_else(|e| e.into_inner()).take() {
        if let Err(e) = s.stop_capture() {
            tracing::debug!("ScreenCaptureKit: stopping: {e}");
        }
    }
}

/// One NV12 frame into the appsrc, in GStreamer's default layout (rows
/// padded to 4 bytes); new caps when the size changes.
fn push_video(src: &gst::Element, sample: &CMSampleBuffer, size: &Mutex<(usize, usize)>) {
    if sample.frame_status() != Some(SCFrameStatus::Complete) {
        return; // idle (nothing changed), blank, suspended
    }
    let Some(pb) = sample.image_buffer() else { return };
    let (w, h) = (pb.width(), pb.height());
    if w == 0 || h == 0 || pb.plane_count() < 2 {
        return;
    }
    let Ok(lock) = pb.lock_read_only() else { return };
    let (Some(y), Some(uv)) = (lock.base_address_of_plane(0), lock.base_address_of_plane(1)) else { return };
    let (y_stride, uv_stride) = (pb.bytes_per_row_of_plane(0), pb.bytes_per_row_of_plane(1));
    let stride = (w + 3) & !3;
    let (rows, uv_rows) = ((h + 1) & !1, h.div_ceil(2));
    let row = w.min(y_stride).min(uv_stride);
    let Ok(mut buf) = gst::Buffer::with_size(stride * rows + stride * uv_rows) else { return };
    {
        let Some(b) = buf.get_mut() else { return };
        let Ok(mut map) = b.map_writable() else { return };
        let out = map.as_mut_slice();
        // SAFETY: the planes are locked for reading; each row read lies within
        // the plane (rows < its height, `row` <= its bytes per row).
        unsafe {
            for r in 0..h {
                out[r * stride..r * stride + row].copy_from_slice(std::slice::from_raw_parts(y.add(r * y_stride), row));
            }
            let base = stride * rows;
            for r in 0..uv_rows {
                out[base + r * stride..base + r * stride + row].copy_from_slice(std::slice::from_raw_parts(uv.add(r * uv_stride), row));
            }
        }
    }
    drop(lock);
    let mut last = size.lock().unwrap_or_else(|e| e.into_inner());
    if *last != (w, h) {
        *last = (w, h);
        let caps = gst::Caps::builder("video/x-raw")
            .field("format", "NV12")
            .field("width", w as i32)
            .field("height", h as i32)
            .field("framerate", gst::Fraction::new(0, 1))
            .field("colorimetry", "bt709")
            .build();
        src.set_property("caps", &caps);
    }
    drop(last);
    let _ = src.emit_by_name::<gst::FlowReturn>("push-buffer", &[&buf]);
}

/// Sound into the appsrc as interleaved float. ScreenCaptureKit hands it
/// over planar (a buffer per channel), or already interleaved.
fn push_audio(src: &gst::Element, sample: &CMSampleBuffer) {
    let Some(list) = sample.audio_buffer_list() else { return };
    let bufs: Vec<&[u8]> = (0..list.num_buffers()).filter_map(|i| list.get(i)).map(|b| b.data()).collect();
    let bytes: Vec<u8> = match bufs.as_slice() {
        [one] => one.to_vec(),
        [l, r, ..] => {
            let n = l.len().min(r.len()) / 4;
            let mut out = Vec::with_capacity(n * 8);
            for i in 0..n {
                out.extend_from_slice(&l[i * 4..i * 4 + 4]);
                out.extend_from_slice(&r[i * 4..i * 4 + 4]);
            }
            out
        }
        [] => return,
    };
    if bytes.is_empty() {
        return;
    }
    let buf = gst::Buffer::from_mut_slice(bytes);
    let _ = src.emit_by_name::<gst::FlowReturn>("push-buffer", &[&buf]);
}
