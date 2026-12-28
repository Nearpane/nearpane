//! Windows desktops: Desktop Duplication capture (`d3d11screencapturesrc`),
//! `SendInput`, cursor shapes from `GetCursorInfo`, display modes via
//! `ChangeDisplaySettingsEx`, clipboard change counter.
//!
//! The agent must run inside the signed-in user's session (a logon task, see
//! deploy/windows), not as a service: services live in session 0, which has no
//! desktop to capture. The primary monitor is shared. Not covered yet: the
//! secure desktop (UAC prompts, lock screen, Ctrl+Alt+Del), which needs a
//! SYSTEM service that starts the agent in the active session.

use anyhow::{Context, Result};
use std::path::PathBuf;
use std::sync::mpsc::Sender;
use std::time::Duration;

use super::{CursorImage, Desktop};
use crate::input::InputEvent;

mod cursor;
mod display;
mod input;
pub mod service;
pub mod session;
mod vdd;

/// The desktop's "virtual display" setting (see vdd.rs).
pub fn set_virtual_display(on: bool) {
    vdd::set_enabled(on);
}

/// Why the virtual display isn't in use although it's on, for the dashboard.
pub fn virtual_display_notice() -> Option<String> {
    vdd::notice()
}

/// `tabdoor-agent virtual-display install|remove`.
pub fn virtual_display_driver(install: bool) -> Result<()> {
    if install {
        vdd::install()
    } else {
        vdd::remove()
    }
}
pub(super) use super::windows_pure as pure;

pub struct WindowsDesktop;

impl WindowsDesktop {
    pub fn open(display: Option<String>) -> Result<Self> {
        if let Some(d) = display.filter(|d| !d.is_empty()) {
            tracing::warn!("--display {d:?} is ignored on Windows; sharing the primary monitor");
        }
        // Physical pixels everywhere (screen size, cursor bitmaps), matching
        // what Desktop Duplication captures, whatever the scaling setting.
        // SAFETY: plain call; failing (older Windows, already set) is harmless.
        unsafe {
            windows_sys::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(
                windows_sys::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
            )
        };
        use_bundled_gstreamer();
        Ok(Self)
    }
}

/// The Windows package ships GStreamer next to the agent: its DLLs beside
/// tabdoor-agent.exe and the plugins in `lib\gstreamer-1.0`. Point GStreamer
/// there (and only there), so an installed GStreamer is never mixed in.
/// Must run before `gst::init`.
fn use_bundled_gstreamer() {
    let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(PathBuf::from)) else { return };
    let plugins = dir.join("lib").join("gstreamer-1.0");
    if !plugins.is_dir() {
        return; // development build using an installed GStreamer
    }
    std::env::set_var("GST_PLUGIN_SYSTEM_PATH_1_0", &plugins);
    std::env::remove_var("GST_PLUGIN_PATH_1_0");
    std::env::remove_var("GST_PLUGIN_PATH");
    // Scan plugins in-process: no gst-plugin-scanner.exe to ship.
    std::env::set_var("GST_REGISTRY_FORK", "no");
    if let Ok(cache) = super::dirs::cache() {
        let cache = super::dirs::app(&cache);
        let _ = std::fs::create_dir_all(&cache);
        std::env::set_var("GST_REGISTRY_1_0", cache.join("gst-registry.bin"));
    }
    // Plugins load their own dependencies (in our folder) through PATH.
    let mut path = std::ffi::OsString::from(&dir);
    if let Some(old) = std::env::var_os("PATH") {
        path.push(";");
        path.push(old);
    }
    std::env::set_var("PATH", path);
}

/// Frames stay on the GPU until converted to NV12 (what the encoder takes):
/// the copy to system memory is then 12 instead of 32 bits per pixel, and
/// the CPU doesn't convert colours at all.
const CAPTURE_GPU_CONVERT: &str =
    "d3d11screencapturesrc name=src show-cursor=false ! d3d11convert ! video/x-raw(memory:D3D11Memory),format=NV12 ! d3d11download";
/// Fallback: copy BGRA frames as they are; videoconvert converts on the CPU.
const CAPTURE_CPU_CONVERT: &str = "d3d11screencapturesrc name=src show-cursor=false ! d3d11download";

/// Whether this machine's GPU (or virtual GPU) can do the conversion. Found
/// out once by capturing a few frames. A failure only counts if plain capture
/// works, since right after an RDP disconnect nothing can be captured at all.
fn gpu_convert_works() -> bool {
    static KNOWN: std::sync::Mutex<Option<bool>> = std::sync::Mutex::new(None);
    let mut known = KNOWN.lock().unwrap();
    if let Some(ok) = *known {
        return ok;
    }
    match super::try_capture(CAPTURE_GPU_CONVERT) {
        Ok(()) => {
            tracing::info!("capture: colour conversion on the GPU");
            *known = Some(true);
            true
        }
        Err(e) => {
            if super::try_capture(CAPTURE_CPU_CONVERT).is_ok() {
                tracing::info!("capture: colour conversion on the CPU (GPU conversion failed: {e:#})");
                *known = Some(false);
            }
            false
        }
    }
}

impl Desktop for WindowsDesktop {
    fn describe(&self) -> String {
        "Windows primary monitor".into()
    }

    fn capture_source(&self) -> String {
        // The pointer is drawn by the browser (see cursor.rs), not into the video.
        if gpu_convert_works() { CAPTURE_GPU_CONVERT } else { CAPTURE_CPU_CONVERT }.into()
    }

    fn audio_source(&self) -> Option<String> {
        // Loopback of the default output: what the user hears.
        Some("wasapi2src loopback=true low-latency=true".into())
    }

    fn screen_size(&self) -> Result<(u32, u32)> {
        display::current_size()
    }

    fn layout_changes(&self) -> u64 {
        vdd::changes()
    }

    fn restarts_after_resize(&self) -> bool {
        // Desktop Duplication in this process stays broken after a display
        // mode change (every new capture fails at once), while a new process
        // captures the new mode fine. The service starts one at once.
        session::is_session_child()
    }

    fn refresh_rate(&self) -> Option<u32> {
        display::refresh_rate()
    }

    fn resize(&self, w: u32, h: u32) -> Result<(u32, u32)> {
        // With the Virtual Display Driver and the setting on: exactly this
        // size; otherwise the closest mode the display offers.
        // If the virtual display fails, it stands aside for a while (vdd.rs)
        // and the real display does what it can, so the desktop stays usable.
        if vdd::active() {
            if let Ok(size) = vdd::resize(w, h, 60) {
                return Ok(size);
            }
        }
        display::resize(w, h)
    }

    fn spawn_input(&self) -> Result<Sender<InputEvent>> {
        input::spawn()
    }

    fn watch_cursor(&self, on_change: &mut dyn FnMut(CursorImage)) -> Result<()> {
        cursor::watch(on_change)
    }

    fn watch_clipboard(&self, on_change: &mut dyn FnMut()) -> Result<()> {
        // The sequence number goes up on every clipboard change. Polling it is
        // cheaper and simpler than a hidden window for WM_CLIPBOARDUPDATE.
        use windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber;
        // SAFETY: no arguments, no preconditions.
        let mut last = unsafe { GetClipboardSequenceNumber() };
        loop {
            std::thread::sleep(Duration::from_millis(250));
            let now = unsafe { GetClipboardSequenceNumber() };
            if now != last {
                last = now;
                on_change();
            }
        }
    }

    fn set_clipboard_files(&self, paths: &[PathBuf]) -> Result<()> {
        // CF_HDROP, which Explorer pastes as a copy.
        arboard::Clipboard::new()?.set().file_list(paths).context("put files on the clipboard")
    }
}
