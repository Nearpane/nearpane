//! What the agent needs from the operating system's desktop, behind one
//! interface, so each OS (and on Linux, each display server) gets its own
//! backend while everything else is shared: signaling, auth, WebRTC, rate
//! control, clipboard sync and file transfer.
//!
//! | Need            | Linux / X11 (`x11`) | Windows (`windows`)        | macOS (planned)               |
//! |-----------------|---------------------|----------------------------|-------------------------------|
//! | capture         | `ximagesrc`         | `d3d11screencapturesrc`    | `avfvideosrc` (ScreenCaptureKit later) |
//! | input           | XTEST               | `SendInput`                | `CGEventPost`                 |
//! | cursor shape    | XFixes              | `GetCursorInfo` (polled)   | drawn into the video (for now) |
//! | resize          | xrandr              | `ChangeDisplaySettingsEx` (driver's modes) | not yet       |
//! | clipboard watch | XFixes owner events | clipboard sequence number  | `NSPasteboard` change count   |
//! | files on clipboard | own X selection owner | `CF_HDROP` (arboard)  | not yet                       |
//!
//! Clipboard *contents* (text, images, file lists) go through arboard on every
//! OS; backends only add what arboard lacks.

use anyhow::Result;
use gst::prelude::*;
use std::path::PathBuf;
use std::sync::mpsc::Sender;
use std::sync::Arc;

use crate::input::InputEvent;

pub mod dirs;
#[cfg(windows)]
pub mod windows;
// The Windows backend's platform-independent parts, built everywhere so
// their tests run on any OS.
#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
#[path = "windows/pure.rs"]
mod windows_pure;
#[cfg(target_os = "linux")]
mod x11;
#[cfg(target_os = "macos")]
pub mod macos;
// The macOS key map, built everywhere so its tests run on any OS.
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[path = "macos/keys.rs"]
mod macos_keys;

/// The desktop's "virtual display" setting: on Windows with the Virtual
/// Display Driver, resizes make an exact-size virtual monitor the only screen.
pub fn set_virtual_display(on: bool) {
    #[cfg(windows)]
    windows::set_virtual_display(on);
    #[cfg(not(windows))]
    let _ = on;
}

/// Something about the screen the dashboard should show (the virtual display
/// unavailable, say), or None.
pub fn screen_notice() -> Option<String> {
    #[cfg(windows)]
    return windows::virtual_display_notice();
    #[cfg(not(windows))]
    None
}

/// The desktop the agent shows and controls. One per agent process; shared by
/// all sessions and threads.
pub trait Desktop: Send + Sync {
    /// For logs, e.g. "X11 display :0".
    fn describe(&self) -> String;

    /// GStreamer launch fragment that produces raw video in system memory.
    /// Its source element must be named `src`. Backends whose capture isn't a
    /// GStreamer element (ScreenCaptureKit, PipeWire portals) will feed an
    /// `appsrc name=src` from their own thread.
    fn capture_source(&self) -> String;

    /// Re-date captured frames by when they leave the capture element
    /// (`media::restamp_capture`): for sources that stamp the start of their
    /// frame slot even when the grab ran late.
    fn restamp_capture(&self) -> bool {
        false
    }

    /// GStreamer element that records what the desktop plays (its sound), or
    /// None where there's no way to. Tried before use (`audio_works`).
    fn audio_source(&self) -> Option<String> {
        None
    }

    /// After a resize, a fresh agent process captures again instead of this
    /// one (`restart_capture` can't recover the capture here): the session
    /// ends, the agent restarts, the browser reconnects. Only when a
    /// supervisor starts the agent again.
    fn restarts_after_resize(&self) -> bool {
        false
    }

    /// Screen previews (machine::preview) can be taken while a session
    /// streams: a second capture alongside the stream's works here.
    fn previews_while_streaming(&self) -> bool {
        false
    }

    /// Display layout changes the agent made itself (e.g. switching to a
    /// virtual monitor): a resize that keeps the size can still need a
    /// capture restart.
    fn layout_changes(&self) -> u64 {
        0
    }

    /// The display's refresh rate (Hz), when known: frame rates above it
    /// only repeat frames.
    fn refresh_rate(&self) -> Option<u32> {
        None
    }

    /// Make capture pick up a new screen size without ending the session.
    /// Default: cycle the source element through NULL, which suits elements
    /// that read the geometry when they start (ximagesrc).
    fn restart_capture(&self, pipeline: &gst::Pipeline) -> Result<()> {
        use anyhow::Context;
        let src = pipeline.by_name("src").context("capture element missing")?;
        src.set_state(gst::State::Null)?;
        src.sync_state_with_parent()?;
        Ok(())
    }

    /// Current screen size in pixels.
    fn screen_size(&self) -> Result<(u32, u32)>;

    /// Change the screen size (already normalized; see `display::normalize`).
    /// Returns the size actually set.
    fn resize(&self, w: u32, h: u32) -> Result<(u32, u32)>;

    /// Start injecting keyboard and mouse input; events go into the sender.
    fn spawn_input(&self) -> Result<Sender<InputEvent>>;

    /// Call `on_change` with the cursor image now and whenever it changes.
    /// Blocks; runs on a thread of its own.
    fn watch_cursor(&self, on_change: &mut dyn FnMut(CursorImage)) -> Result<()>;

    /// Call `on_change` whenever something new is copied (the clipboard's
    /// owner or contents changed). Blocks; runs on a thread of its own.
    fn watch_clipboard(&self, on_change: &mut dyn FnMut()) -> Result<()>;

    /// Put files on the clipboard so file managers paste them. Returns once
    /// the clipboard holds them.
    fn set_clipboard_files(&self, paths: &[PathBuf]) -> Result<()>;
}

/// GStreamer elements `capture_source` uses here (`tabdoor-agent check`).
#[cfg(target_os = "linux")]
pub const CAPTURE_ELEMENTS: &[&str] = &["ximagesrc"];
#[cfg(windows)]
pub const CAPTURE_ELEMENTS: &[&str] = &["d3d11screencapturesrc", "d3d11convert", "d3d11download"];
#[cfg(target_os = "macos")]
pub const CAPTURE_ELEMENTS: &[&str] = &["avfvideosrc"];
#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
pub const CAPTURE_ELEMENTS: &[&str] = &[];

/// A system program to run (xrandr, …). When the agent runs from the
/// single-file bundle, the launcher pointed the library and plugin paths at
/// the bundled runtime; system programs get the environment they'd normally
/// have, so they load their own libraries.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn system_command(program: &str) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    if std::env::var_os("RDESK_RUNTIME_DIR").is_some() {
        match std::env::var_os("RDESK_SYSTEM_LD_LIBRARY_PATH").filter(|v| !v.is_empty()) {
            Some(path) => cmd.env("LD_LIBRARY_PATH", path),
            None => cmd.env_remove("LD_LIBRARY_PATH"),
        };
        for var in ["GST_PLUGIN_SYSTEM_PATH_1_0", "GST_REGISTRY_1_0", "GST_REGISTRY_FORK", "GIO_MODULE_DIR"] {
            cmd.env_remove(var);
        }
    }
    cmd
}

/// Capture a few frames through `source` (a `capture_source`-style fragment
/// whose source is named `src`) and throw them away: whether this capture
/// path works on this machine right now. Needs `gst::init`.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn try_capture(source: &str) -> Result<()> {
    use anyhow::Context;
    let pipeline = gst::parse::launch(&format!("{source} ! fakesink"))?
        .downcast::<gst::Pipeline>()
        .map_err(|_| anyhow::anyhow!("not a pipeline"))?;
    pipeline.by_name("src").context("no element named src")?.set_property("num-buffers", 3i32);
    let result = (|| -> Result<()> {
        pipeline.set_state(gst::State::Playing)?;
        let bus = pipeline.bus().context("bus")?;
        let msg = bus.timed_pop_filtered(gst::ClockTime::from_seconds(5), &[gst::MessageType::Eos, gst::MessageType::Error]);
        match msg.as_ref().map(|m| m.view()) {
            Some(gst::MessageView::Eos(_)) => Ok(()),
            Some(gst::MessageView::Error(e)) => anyhow::bail!("{}", e.error()),
            _ => anyhow::bail!("no frames within 5 s"),
        }
    })();
    let _ = pipeline.set_state(gst::State::Null);
    result
}

/// How many of this process's threads have this name.
#[cfg(all(test, target_os = "linux"))]
pub fn threads_named(name: &str) -> usize {
    let tasks = std::fs::read_dir("/proc/self/task").unwrap();
    tasks.flatten().filter(|t| std::fs::read_to_string(t.path().join("comm")).is_ok_and(|c| c.trim_end() == name)).count()
}

#[cfg(test)]
mod capture_tests {
    #[test]
    fn try_capture_tells_working_from_broken() {
        gst::init().unwrap();
        super::try_capture("videotestsrc name=src ! videoconvert").unwrap();
        // Caps nothing can produce: negotiation fails, as a GPU conversion would.
        assert!(super::try_capture("videotestsrc name=src ! video/x-raw,format=NOPE").is_err());
        assert!(super::try_capture("nosuchelement name=src").is_err());
    }
}

/// Whether `source` (`Desktop::audio_source`) delivers sound here: no audio
/// server, or a plugin missing, means a session without sound.
pub fn audio_works(source: &str) -> bool {
    try_capture(&format!("{source} name=src ! audioconvert")).is_ok()
}

/// A cursor image: straight-alpha RGBA, row-major.
pub struct CursorImage {
    /// Changes whenever the shape changes.
    pub serial: u64,
    pub width: u32,
    pub height: u32,
    pub hot_x: u32,
    pub hot_y: u32,
    pub rgba: Vec<u8>,
}

/// Open the desktop to share. `display` picks it where the OS has several
/// (an X display name like ":0" on Linux).
pub fn open(display: Option<String>) -> Result<Arc<dyn Desktop>> {
    #[cfg(target_os = "linux")]
    {
        // Wayland (PipeWire capture + libei input) would be picked here.
        Ok(Arc::new(x11::X11Desktop::open(display)?))
    }
    #[cfg(windows)]
    {
        Ok(Arc::new(windows::WindowsDesktop::open(display)?))
    }
    #[cfg(target_os = "macos")]
    {
        Ok(Arc::new(macos::MacDesktop::open(display)?))
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    {
        let _ = display;
        anyhow::bail!("{} isn't supported yet (Linux/X11, Windows and macOS)", std::env::consts::OS)
    }
}
