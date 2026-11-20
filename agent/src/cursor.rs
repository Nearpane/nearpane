//! Remote cursor shape, drawn locally by the browser.
//!
//! The pointer is left out of the video and the browser draws it with the
//! remote cursor's image, so pointer motion feels instant even at high RTT.
//! Each shape change is pushed as `{"t":"cursor","id","w","h","hx","hy","rgba"}`
//! (rgba = base64 of straight-alpha RGBA bytes). The platform backend reports
//! the shape changes (`Desktop::watch_cursor`).

use base64::Engine;
use serde_json::json;
use std::sync::{Arc, Mutex};

use crate::platform::{CursorImage, Desktop};

/// Browsers ignore CSS cursor images bigger than 128x128.
const MAX_SIDE: u32 = 128;

/// Latest cursor message, so a newly opened channel can be sent the current shape.
pub type Latest = Arc<Mutex<Option<String>>>;

pub fn spawn(desktop: Arc<dyn Desktop>, on_change: impl Fn(&str) + Send + 'static) -> Latest {
    let latest = Latest::default();
    let l = latest.clone();
    std::thread::Builder::new()
        .name("cursor".into())
        .spawn(move || {
            let result = desktop.watch_cursor(&mut |img| {
                if let Some(msg) = encode(&img) {
                    on_change(&msg);
                    *l.lock().unwrap() = Some(msg);
                }
            });
            if let Err(e) = result {
                tracing::warn!("cursor tracking unavailable: {e:#}");
            }
        })
        .expect("spawn cursor thread");
    latest
}

fn encode(img: &CursorImage) -> Option<String> {
    let (w, h) = (img.width, img.height);
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE || img.rgba.len() != (w * h * 4) as usize {
        return None;
    }
    let rgba = base64::engine::general_purpose::STANDARD.encode(&img.rgba);
    Some(json!({ "t": "cursor", "id": img.serial, "w": w, "h": h, "hx": img.hot_x, "hy": img.hot_y, "rgba": rgba }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_rejects_bad_sizes() {
        let img = |w, h, len| CursorImage { serial: 7, width: w, height: h, hot_x: 1, hot_y: 2, rgba: vec![255; len] };
        let msg: serde_json::Value = serde_json::from_str(&encode(&img(2, 2, 16)).unwrap()).unwrap();
        assert_eq!((msg["id"].as_u64(), msg["w"].as_u64(), msg["hy"].as_u64()), (Some(7), Some(2), Some(2)));
        assert!(encode(&img(0, 2, 0)).is_none());
        assert!(encode(&img(200, 2, 1600)).is_none());
        assert!(encode(&img(2, 2, 15)).is_none(), "buffer must match the size");
    }
}
