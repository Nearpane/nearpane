//! Remote cursor shape tracking via XFixes.
//!
//! The pointer is left out of the video and the browser draws it locally with
//! the remote cursor's image, so pointer motion feels instant even at high RTT.
//! Each shape change is pushed as `{"t":"cursor","id","w","h","hx","hy","rgba"}`
//! (rgba = base64 of straight-alpha RGBA bytes).

use anyhow::{Context, Result};
use base64::Engine;
use serde_json::json;
use std::sync::{Arc, Mutex};
use x11rb::connection::Connection;
use x11rb::protocol::xfixes::{self, ConnectionExt as _, CursorNotifyMask};
use x11rb::protocol::Event;

/// Browsers ignore CSS cursor images bigger than 128x128.
const MAX_SIDE: u16 = 128;

/// Latest cursor message, so a newly opened channel can be sent the current shape.
pub type Latest = Arc<Mutex<Option<String>>>;

pub fn spawn(display: String, on_change: impl Fn(&str) + Send + 'static) -> Latest {
    let latest = Latest::default();
    let l = latest.clone();
    std::thread::Builder::new()
        .name("cursor".into())
        .spawn(move || {
            if let Err(e) = run(&display, &l, on_change) {
                tracing::warn!("cursor tracking unavailable: {e:#}");
            }
        })
        .expect("spawn cursor thread");
    latest
}

fn run(display: &str, latest: &Latest, on_change: impl Fn(&str)) -> Result<()> {
    let (conn, screen) = x11rb::connect(Some(display)).context("connect to X")?;
    conn.xfixes_query_version(5, 0)?.reply().context("XFixes missing")?;
    let root = conn.setup().roots[screen].root;
    conn.xfixes_select_cursor_input(root, CursorNotifyMask::DISPLAY_CURSOR)?;
    conn.flush()?;

    let publish =|| -> Result<()> {
        let img = conn.xfixes_get_cursor_image()?.reply()?;
        if let Some(msg) = encode(&img) {
            on_change(&msg);
            *latest.lock().unwrap() = Some(msg);
        }
        Ok(())
    };
    publish()?;
    loop {
        if let Event::XfixesCursorNotify(_) = conn.wait_for_event()? {
            publish()?;
        }
    }
}

fn encode(img: &xfixes::GetCursorImageReply) -> Option<String> {
    let (w, h) = (img.width, img.height);
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE {
        return None;
    }
    let mut rgba = Vec::with_capacity(img.cursor_image.len() * 4);
    for &p in &img.cursor_image {
        // XFixes gives premultiplied ARGB; canvas ImageData wants straight RGBA.
        let a = (p >> 24) as u8;
        let un = |c: u32| if a == 0 { 0 } else { ((c & 0xff) * 255 / a as u32).min(255) as u8 };
        rgba.extend_from_slice(&[un(p >> 16), un(p >> 8), un(p), a]);
    }
    let rgba = base64::engine::general_purpose::STANDARD.encode(rgba);
    Some(json!({ "t": "cursor", "id": img.cursor_serial, "w": w, "h": h, "hx": img.xhot, "hy": img.yhot, "rgba": rgba }).to_string())
}
