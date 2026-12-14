//! Linux desktops on X11: ximagesrc capture, XTEST input, XFixes cursor and
//! clipboard events, xrandr resizing.

use anyhow::{bail, Result};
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
        let (conn, screen) = match x11rb::connect(Some(&display)) {
            Ok(c) => c,
            Err(e) => {
                let err = anyhow::Error::new(e).context(format!("connect to X display {display}"));
                return Err(match wayland_session() {
                    true => err.context(wayland_hint(&format!("X display {display} isn't reachable"))),
                    false => err,
                });
            }
        };
        // XWayland answers, but only shows X11 apps' windows: capture would be
        // black or partial and input would miss native Wayland windows.
        if is_xwayland(&conn, screen) {
            bail!(wayland_hint(&format!("X display {display} is XWayland, inside a Wayland session")));
        }
        drop(conn);
        // arboard and xrandr find the X server through $DISPLAY.
        std::env::set_var("DISPLAY", &display);
        survive_xlib_errors();
        Ok(Self { display })
    }
}

/// Whether this process runs inside a Wayland desktop session.
fn wayland_session() -> bool {
    std::env::var("XDG_SESSION_TYPE").is_ok_and(|t| t.eq_ignore_ascii_case("wayland"))
        || std::env::var_os("WAYLAND_DISPLAY").is_some_and(|d| !d.is_empty())
}

/// The error for a desktop the agent can't share because it's Wayland, with
/// what to do instead.
fn wayland_hint(what: &str) -> String {
    format!(
        "{what}. Wayland desktops can't be shared yet. Either share a virtual desktop \
         (`sudo rdesk-agent install --desktop` sets up a headless X server with XFCE), \
         or log in with an X11 session (e.g. \"GNOME on Xorg\" on the login screen) where your distribution still offers one."
    )
}

/// XWayland: newer servers have the XWAYLAND extension; all of them name
/// their RandR outputs XWAYLAND0, XWAYLAND1, …
fn is_xwayland(conn: &impl x11rb::connection::Connection, screen: usize) -> bool {
    use x11rb::protocol::randr::ConnectionExt as _;
    use x11rb::protocol::xproto::ConnectionExt as _;
    if conn.query_extension(b"XWAYLAND").ok().and_then(|c| c.reply().ok()).is_some_and(|r| r.present) {
        return true;
    }
    let root = conn.setup().roots[screen].root;
    let Some(res) = conn.randr_get_screen_resources_current(root).ok().and_then(|c| c.reply().ok()) else {
        return false;
    };
    res.outputs.iter().any(|&o| {
        conn.randr_get_output_info(o, res.config_timestamp)
            .ok()
            .and_then(|c| c.reply().ok())
            .is_some_and(|info| looks_like_xwayland_output(&info.name))
    })
}

fn looks_like_xwayland_output(name: &[u8]) -> bool {
    name.starts_with(b"XWAYLAND")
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

#[cfg(test)]
mod tests {
    #[test]
    fn xwayland_outputs_are_recognized() {
        assert!(super::looks_like_xwayland_output(b"XWAYLAND0"));
        assert!(super::looks_like_xwayland_output(b"XWAYLAND12"));
        assert!(!super::looks_like_xwayland_output(b"DUMMY0"));
        assert!(!super::looks_like_xwayland_output(b"HDMI-1"));
    }

    #[test]
    fn wayland_hint_says_what_to_do() {
        let h = super::wayland_hint("X display :0 is XWayland");
        assert!(h.starts_with("X display :0 is XWayland."));
        assert!(h.contains("rdesk-agent install --desktop"));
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

    fn capture_source(&self) -> String {
        // The pointer is drawn by the browser (see cursor.rs), not into the video.
        format!("ximagesrc name=src display-name=\"{}\" use-damage=false show-pointer=false", self.display)
    }

    fn audio_source(&self) -> Option<String> {
        // What the user's PulseAudio (or PipeWire) plays: the default output's
        // monitor. A system service has no XDG_RUNTIME_DIR, so name the socket.
        let mut src = "pulsesrc device=@DEFAULT_MONITOR@ provide-clock=false".to_string();
        if std::env::var_os("PULSE_SERVER").is_none() && std::env::var_os("XDG_RUNTIME_DIR").is_none() {
            use std::os::unix::fs::MetadataExt;
            let uid = std::fs::metadata("/proc/self").ok()?.uid();
            src.push_str(&format!(" server=unix:/run/user/{uid}/pulse/native"));
        }
        Some(src)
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
