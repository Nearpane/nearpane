//! macOS desktops: screen and sound capture with ScreenCaptureKit (sck.rs,
//! macOS 13+), the pointer's shape sent apart (cursor.rs), CGEvent input,
//! `NSPasteboard` change counting for the clipboard.
//!
//! The agent runs as a LaunchAgent in the user's login session (install.rs)
//! and needs two permissions the user grants once in System Settings >
//! Privacy & Security: Screen Recording (capture) and Accessibility (input).
//! The main display is shared. Not yet: resizing the screen, files on the
//! clipboard, the login window.

use anyhow::{bail, Context, Result};
use std::path::PathBuf;
use std::sync::mpsc::Sender;
use std::time::Duration;

use super::{CursorImage, Desktop};
use crate::input::InputEvent;

mod cursor;
pub mod ffi;
mod input;
mod sck;
pub(super) use super::macos_keys as keys;
pub use input::lock_screen;

pub struct MacDesktop;

impl MacDesktop {
    pub fn open(display: Option<String>) -> Result<Self> {
        if let Some(d) = display.filter(|d| !d.is_empty()) {
            tracing::warn!("--display {d:?} is ignored on macOS; sharing the main display");
        }
        use_bundled_gstreamer();
        let perms = permissions();
        if !perms.screen {
            // Shows the system prompt (once) and adds us to the list in Settings.
            // SAFETY: plain call.
            unsafe { ffi::CGRequestScreenCaptureAccess() };
            tracing::warn!(
                "rdesk-agent can't record the screen yet: allow it in System Settings > Privacy & Security > Screen Recording, then restart the agent"
            );
        }
        if !perms.input {
            ffi::prompt_accessibility();
            tracing::warn!("rdesk-agent can't control the mouse and keyboard yet: allow it in System Settings > Privacy & Security > Accessibility");
        }
        Ok(Self)
    }
}

/// The two permissions the agent needs.
pub struct Permissions {
    pub screen: bool,
    pub input: bool,
}

pub fn permissions() -> Permissions {
    // SAFETY: plain queries.
    unsafe { Permissions { screen: ffi::CGPreflightScreenCaptureAccess(), input: ffi::AXIsProcessTrusted() } }
}

/// A package with GStreamer next to the agent (`lib/gstreamer-1.0`): use only
/// that. Development builds use the installed GStreamer (Homebrew or the
/// GStreamer.framework).
fn use_bundled_gstreamer() {
    let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(PathBuf::from)) else { return };
    let plugins = dir.join("lib").join("gstreamer-1.0");
    if !plugins.is_dir() {
        return;
    }
    std::env::set_var("GST_PLUGIN_SYSTEM_PATH_1_0", &plugins);
    std::env::remove_var("GST_PLUGIN_PATH_1_0");
    std::env::remove_var("GST_PLUGIN_PATH");
    // No plugin scanner helper in the package: scan in this process.
    std::env::set_var("GST_REGISTRY_FORK", "no");
    if let Ok(cache) = super::dirs::cache() {
        let cache = cache.join("rdesk");
        let _ = std::fs::create_dir_all(&cache);
        std::env::set_var("GST_REGISTRY_1_0", cache.join("gst-registry.bin"));
    }
}

/// The main display's bounds in points and its size in pixels.
pub(super) fn main_display() -> (ffi::CGRect, (usize, usize)) {
    // SAFETY: plain queries; the mode is released.
    unsafe {
        let id = ffi::CGMainDisplayID();
        let bounds = ffi::CGDisplayBounds(id);
        let mode = ffi::CGDisplayCopyDisplayMode(id);
        let pixels = if mode.is_null() {
            (bounds.size.width as usize, bounds.size.height as usize)
        } else {
            let p = (ffi::CGDisplayModeGetPixelWidth(mode), ffi::CGDisplayModeGetPixelHeight(mode));
            ffi::CGDisplayModeRelease(mode);
            p
        };
        (bounds, pixels)
    }
}

impl Desktop for MacDesktop {
    fn describe(&self) -> String {
        "macOS main display".into()
    }

    fn capture_source(&self) -> String {
        sck::VIDEO.into()
    }

    fn audio_source(&self) -> Option<String> {
        Some(sck::AUDIO.into())
    }

    fn audio_works(&self, _source: &str) -> bool {
        // Comes with the screen from ScreenCaptureKit (no separate permission).
        true
    }

    fn feed(&self, pipeline: &gst::Pipeline) -> Result<()> {
        sck::start(pipeline)
    }

    fn screen_size(&self) -> Result<(u32, u32)> {
        let (_, (w, h)) = main_display();
        if w == 0 || h == 0 {
            bail!("no main display");
        }
        Ok((w as u32, h as u32))
    }

    fn resize(&self, _w: u32, _h: u32) -> Result<(u32, u32)> {
        bail!("resizing the screen isn't supported on macOS yet")
    }

    fn spawn_input(&self) -> Result<Sender<InputEvent>> {
        input::spawn()
    }

    fn watch_cursor(&self, on_change: &mut dyn FnMut(CursorImage)) -> Result<()> {
        cursor::watch(on_change);
        Ok(())
    }

    fn watch_clipboard(&self, on_change: &mut dyn FnMut()) -> Result<()> {
        let mut last = ffi::pasteboard_change_count();
        loop {
            std::thread::sleep(Duration::from_millis(250));
            let now = ffi::pasteboard_change_count();
            if now != last {
                last = now;
                on_change();
            }
        }
    }

    fn set_clipboard_files(&self, _paths: &[PathBuf]) -> Result<()> {
        Err(anyhow::anyhow!("pasting files isn't supported on macOS yet")).context("put files on the clipboard")
    }
}
