//! Text clipboard sync with the X server.
//!
//! Remote -> browser: poll the CLIPBOARD selection and push changes.
//! Browser -> remote: set the selection (arboard keeps serving it in the
//! background for as long as the `Clipboard` lives).

use std::sync::mpsc::{Receiver, Sender};
use std::time::Duration;

const MAX_CLIP_BYTES: usize = 1 << 20;

pub enum ClipCmd {
    /// Text that arrived from the browser.
    Set(String),
}

/// `on_change` is called with new remote clipboard text.
pub fn spawn(on_change: impl Fn(String) + Send + 'static) -> Sender<ClipCmd> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("clipboard".into())
        .spawn(move || run(rx, on_change))
        .expect("spawn clipboard thread");
    tx
}

fn run(rx: Receiver<ClipCmd>, on_change: impl Fn(String)) {
    let mut cb = match arboard::Clipboard::new() {
        Ok(cb) => cb,
        Err(e) => {
            tracing::warn!("clipboard unavailable: {e}");
            return;
        }
    };
    let mut last = cb.get_text().unwrap_or_default();
    loop {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(ClipCmd::Set(text)) => {
                if text.len() <= MAX_CLIP_BYTES && text != last {
                    if let Err(e) = cb.set_text(text.clone()) {
                        tracing::warn!("set clipboard: {e}");
                    }
                    last = text; // don't echo it back
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(text) = cb.get_text() {
                    if text != last && text.len() <= MAX_CLIP_BYTES {
                        last = text.clone();
                        on_change(text);
                    }
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
        }
    }
}
