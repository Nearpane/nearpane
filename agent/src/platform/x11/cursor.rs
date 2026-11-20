//! Cursor shape changes via XFixes.

use anyhow::{Context, Result};
use x11rb::connection::Connection;
use x11rb::protocol::xfixes::{ConnectionExt as _, CursorNotifyMask, GetCursorImageReply};
use x11rb::protocol::Event;

use crate::platform::CursorImage;

pub fn watch(display: &str, on_change: &mut dyn FnMut(CursorImage)) -> Result<()> {
    let (conn, screen) = x11rb::connect(Some(display)).context("connect to X")?;
    conn.xfixes_query_version(5, 0)?.reply().context("XFixes missing")?;
    let root = conn.setup().roots[screen].root;
    conn.xfixes_select_cursor_input(root, CursorNotifyMask::DISPLAY_CURSOR)?;
    conn.flush()?;

    on_change(image(&conn.xfixes_get_cursor_image()?.reply()?));
    loop {
        if let Event::XfixesCursorNotify(_) = conn.wait_for_event()? {
            on_change(image(&conn.xfixes_get_cursor_image()?.reply()?));
        }
    }
}

fn image(img: &GetCursorImageReply) -> CursorImage {
    let mut rgba = Vec::with_capacity(img.cursor_image.len() * 4);
    for &p in &img.cursor_image {
        // XFixes gives premultiplied ARGB; we hand out straight RGBA.
        let a = (p >> 24) as u8;
        let un = |c: u32| if a == 0 { 0 } else { ((c & 0xff) * 255 / a as u32).min(255) as u8 };
        rgba.extend_from_slice(&[un(p >> 16), un(p >> 8), un(p), a]);
    }
    CursorImage {
        serial: img.cursor_serial.into(),
        width: img.width.into(),
        height: img.height.into(),
        hot_x: img.xhot.into(),
        hot_y: img.yhot.into(),
        rgba,
    }
}
