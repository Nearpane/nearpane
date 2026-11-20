//! The X11 parts of clipboard sync that arboard doesn't cover: noticing
//! copies (XFixes selection-owner events) and offering pasted files in the
//! formats file managers read.

use anyhow::{bail, Context, Result};
use std::path::PathBuf;

/// Call `on_change` whenever the CLIPBOARD selection gets a new owner.
pub fn watch_owner(display: &str, on_change: &mut dyn FnMut()) -> Result<()> {
    use x11rb::connection::Connection;
    use x11rb::protocol::xfixes::{ConnectionExt as _, SelectionEventMask};
    use x11rb::protocol::xproto::ConnectionExt as _;
    use x11rb::protocol::Event;

    let (conn, screen) = x11rb::connect(Some(display)).context("connect to X")?;
    conn.xfixes_query_version(5, 0)?.reply().context("XFixes missing")?;
    let root = conn.setup().roots[screen].root;
    let clipboard = conn.intern_atom(false, b"CLIPBOARD")?.reply()?.atom;
    conn.xfixes_select_selection_input(root, clipboard, SelectionEventMask::SET_SELECTION_OWNER)?;
    conn.flush()?;
    loop {
        if let Event::XfixesSelectionNotify(_) = conn.wait_for_event()? {
            on_change();
        }
    }
}

/// Put files on the CLIPBOARD the way file managers do, in both formats in
/// use: `text/uri-list` (Dolphin, PCManFM, …) and
/// `x-special/gnome-copied-files` (Thunar, Nautilus, Nemo, Caja), which arboard
/// doesn't offer. A thread owns the selection and answers requests until
/// someone else copies something. Returns once it owns the selection.
pub fn serve_files(display: &str, paths: &[PathBuf]) -> Result<()> {
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{
        Atom, AtomEnum, ConnectionExt as _, CreateWindowAux, EventMask, PropMode, SelectionNotifyEvent, WindowClass,
        SELECTION_NOTIFY_EVENT,
    };
    use x11rb::protocol::Event;
    use x11rb::wrapper::ConnectionExt as _;
    use x11rb::{COPY_DEPTH_FROM_PARENT, CURRENT_TIME, NONE};

    let uris: Vec<String> = paths.iter().map(|p| file_uri(p)).collect();
    let uri_list = uris.iter().map(|u| format!("{u}\r\n")).collect::<String>();
    let gnome = format!("copy\n{}", uris.join("\n"));

    let (conn, screen) = x11rb::connect(Some(display)).context("connect to X")?;
    let root = conn.setup().roots[screen].root;
    let atom = |name: &[u8]| -> Result<Atom> { Ok(conn.intern_atom(false, name)?.reply()?.atom) };
    let (clipboard, targets) = (atom(b"CLIPBOARD")?, atom(b"TARGETS")?);
    let (uri_atom, gnome_atom) = (atom(b"text/uri-list")?, atom(b"x-special/gnome-copied-files")?);

    let win = conn.generate_id()?;
    conn.create_window(COPY_DEPTH_FROM_PARENT, win, root, 0, 0, 1, 1, 0, WindowClass::INPUT_ONLY, 0, &CreateWindowAux::new())?;
    conn.set_selection_owner(win, clipboard, CURRENT_TIME)?;
    if conn.get_selection_owner(clipboard)?.reply()?.owner != win {
        bail!("could not take the clipboard");
    }

    std::thread::Builder::new().name("clipboard-files".into()).spawn(move || {
        let serve = || -> Result<()> {
            loop {
                match conn.wait_for_event()? {
                    Event::SelectionRequest(e) => {
                        let property = if e.property == NONE { e.target } else { e.property };
                        let answered = if e.target == targets {
                            conn.change_property32(PropMode::REPLACE, e.requestor, property, AtomEnum::ATOM, &[targets, uri_atom, gnome_atom])?;
                            true
                        } else if e.target == uri_atom || e.target == gnome_atom {
                            let data = if e.target == uri_atom { &uri_list } else { &gnome };
                            conn.change_property8(PropMode::REPLACE, e.requestor, property, e.target, data.as_bytes())?;
                            true
                        } else {
                            false
                        };
                        let notify = SelectionNotifyEvent {
                            response_type: SELECTION_NOTIFY_EVENT,
                            sequence: 0,
                            time: e.time,
                            requestor: e.requestor,
                            selection: e.selection,
                            target: e.target,
                            property: if answered { property } else { NONE },
                        };
                        conn.send_event(false, e.requestor, EventMask::NO_EVENT, notify)?;
                        conn.flush()?;
                    }
                    Event::SelectionClear(_) => return Ok(()), // someone copied something else
                    _ => {}
                }
            }
        };
        if let Err(e) = serve() {
            tracing::warn!("serving clipboard files: {e:#}");
        }
    })?;
    Ok(())
}

/// `file://` URI with the path percent-encoded.
fn file_uri(p: &std::path::Path) -> String {
    use std::os::unix::ffi::OsStrExt;
    let mut s = String::from("file://");
    for &b in p.as_os_str().as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => s.push(b as char),
            _ => s.push_str(&format!("%{b:02X}")),
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_uris_are_encoded() {
        assert_eq!(file_uri(std::path::Path::new("/home/a/My File#1.txt")), "file:///home/a/My%20File%231.txt");
        assert_eq!(file_uri(std::path::Path::new("/tmp/日")), "file:///tmp/%E6%97%A5");
    }
}
