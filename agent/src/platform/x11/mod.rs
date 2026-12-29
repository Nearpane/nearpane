//! Linux desktops on X11: ximagesrc capture, XTEST input, XFixes cursor and
//! clipboard events, xrandr resizing.

use anyhow::{Context, Result};
use std::path::PathBuf;
use std::sync::mpsc::Sender;

use super::{CursorImage, Desktop};
use crate::input::InputEvent;

mod clipboard;
mod cursor;
pub(super) mod input;
mod xrandr;

pub struct X11Desktop {
    display: String,
}

impl X11Desktop {
    /// `display`: X display name; defaults to ":0".
    pub fn open(display: Option<String>) -> Result<Self> {
        let display = display.filter(|d| !d.is_empty()).unwrap_or_else(|| ":0".into());
        // Check it's reachable now rather than failing in every thread later.
        x11rb::connect(Some(&display)).with_context(|| format!("connect to X display {display}"))?;
        // arboard and xrandr find the X server through $DISPLAY.
        std::env::set_var("DISPLAY", &display);
        survive_xlib_errors();
        Ok(Self { display })
    }
}

/// Xlib's default error handler exits the process. GStreamer's ximagesrc uses
/// Xlib, and an X error while it starts or stops (e.g. `BadShmSeg` from
/// `XShmDetach` when capture restarts on a resize) would take the whole agent
/// and every session down. Log X errors instead; the failing element reports
/// its own error through the pipeline if it can't carry on.
fn survive_xlib_errors() {
    use std::os::raw::c_int;
    use x11_dl::xlib::{Display, XErrorEvent, Xlib};

    unsafe extern "C" fn log_error(_display: *mut Display, e: *mut XErrorEvent) -> c_int {
        // SAFETY: Xlib passes a valid event for the duration of the call.
        let e = unsafe { &*e };
        tracing::warn!(
            "X error ignored: code {} on request {}.{} (resource {:#x})",
            e.error_code, e.request_code, e.minor_code, e.resourceid
        );
        0
    }

    match Xlib::open() {
        Ok(xlib) => {
            // SAFETY: setting the handler is allowed at any time; the handler
            // only reads the event it's given. The handler is process-wide, so
            // it covers the Xlib connections GStreamer opens later.
            unsafe { (xlib.XSetErrorHandler)(Some(log_error)) };
            std::mem::forget(xlib); // keep libX11 loaded for the handler's lifetime
        }
        Err(e) => tracing::debug!("libX11 not loadable ({e}); X errors stay fatal"),
    }
}

/// Whether there's a PulseAudio server to record from. A `pulsesrc` that can't
/// reach one never cleans up: its thread and two files stay, each time it is
/// tried. `pulsesink` looks for the server the same way, and does clean up;
/// nothing is played.
fn sound_server_answers(server: Option<&str>) -> bool {
    use gst::prelude::*;
    let Ok(sink) = gst::ElementFactory::make("pulsesink").build() else { return false };
    if let Some(server) = server {
        sink.set_property("server", server);
    }
    let answers = sink.set_state(gst::State::Ready).is_ok();
    let _ = sink.set_state(gst::State::Null);
    answers
}

#[cfg(test)]
mod tests {
    #[test]
    fn no_sound_server_leaves_no_threads() {
        gst::init().unwrap();
        for _ in 0..3 {
            assert!(!super::sound_server_answers(Some("unix:/nonexistent")));
        }
        // PulseAudio's name for its thread, cut to 15 letters by the system.
        assert_eq!(crate::platform::threads_named("threaded-ml"), 0);
    }

    /// Needs an X server: `DISPLAY=:0 cargo test -- --ignored xlib_errors`.
    #[test]
    #[ignore]
    fn xlib_errors_are_not_fatal() {
        use x11_dl::xlib::Xlib;
        super::survive_xlib_errors();
        let xlib = Xlib::open().unwrap();
        unsafe {
            let dpy = (xlib.XOpenDisplay)(std::ptr::null());
            assert!(!dpy.is_null(), "no X display");
            // Freeing a pixmap that doesn't exist raises BadPixmap.
            (xlib.XFreePixmap)(dpy, 0x7fff_fff0);
            (xlib.XSync)(dpy, 0);
            (xlib.XCloseDisplay)(dpy);
        }
        // Still here: the default handler would have exited the process.
    }
}

impl Desktop for X11Desktop {
    fn describe(&self) -> String {
        format!("X11 display {}", self.display)
    }

    // A second ximagesrc is just more XGetImage/XShm requests.
    fn previews_while_streaming(&self) -> bool {
        true
    }

    fn capture_source(&self) -> String {
        // The pointer is drawn by the browser (see cursor.rs), not into the video.
        format!("ximagesrc name=src display-name=\"{}\" use-damage=false show-pointer=false", self.display)
    }

    fn restamp_capture(&self) -> bool {
        // ximagesrc dates frames by slot. RDESK_X11_RESTAMP=0 keeps its stamps.
        std::env::var("RDESK_X11_RESTAMP").map_or(true, |v| v != "0")
    }

    fn audio_source(&self) -> Option<String> {
        // What the user's PulseAudio (or PipeWire) plays: the default output's
        // monitor. A system service has no XDG_RUNTIME_DIR, so name the socket.
        let mut src = "pulsesrc device=@DEFAULT_MONITOR@ provide-clock=false".to_string();
        let mut server = None;
        if std::env::var_os("PULSE_SERVER").is_none() && std::env::var_os("XDG_RUNTIME_DIR").is_none() {
            use std::os::unix::fs::MetadataExt;
            let uid = std::fs::metadata("/proc/self").ok()?.uid();
            let socket = format!("unix:/run/user/{uid}/pulse/native");
            src.push_str(&format!(" server={socket}"));
            server = Some(socket);
        }
        sound_server_answers(server.as_deref()).then_some(src)
    }

    fn screen_size(&self) -> Result<(u32, u32)> {
        xrandr::current_size(&self.display)
    }

    fn resize(&self, w: u32, h: u32) -> Result<(u32, u32)> {
        xrandr::resize(&self.display, w, h)
    }

    fn spawn_input(&self) -> Result<Sender<InputEvent>> {
        input::spawn(&self.display)
    }

    fn watch_cursor(&self, on_change: &mut dyn FnMut(CursorImage)) -> Result<()> {
        cursor::watch(&self.display, on_change)
    }

    fn watch_clipboard(&self, on_change: &mut dyn FnMut()) -> Result<()> {
        clipboard::watch_owner(&self.display, on_change)
    }

    fn set_clipboard_files(&self, paths: &[PathBuf]) -> Result<()> {
        clipboard::serve_files(&self.display, paths)
    }
}
