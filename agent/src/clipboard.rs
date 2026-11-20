//! Clipboard sync with the remote desktop: text, images and files.
//!
//! Contents go through arboard (all OSes); the platform backend reports when
//! something new is copied and puts pasted files on the clipboard.
//!
//! Remote -> browser: text is polled every 500 ms (cheap). Images are
//! expensive to read (the owner converts to PNG and we decode it), so they are
//! read only when something new is copied (`Desktop::watch_clipboard`). When a
//! copy offers both text and an image (e.g. cells from a spreadsheet), text
//! wins. Files copied on the remote (a file list on the clipboard) are offered
//! to the browser for download; see `files.rs`.
//!
//! Browser -> remote: set the selection; arboard keeps serving it in the
//! background for as long as the `Clipboard` lives.

use anyhow::{bail, Result};
use std::borrow::Cow;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender};
use std::sync::Arc;
use std::time::Duration;

use crate::platform::Desktop;

const MAX_CLIP_BYTES: usize = 1 << 20;
/// Largest image (encoded PNG) sent either way. Bigger ones would hog the
/// connection for many seconds on a slow link.
pub const MAX_IMAGE_BYTES: usize = 10 << 20;
/// Largest image accepted, in pixels (8K x 8K).
const MAX_IMAGE_PIXELS: usize = 8192 * 8192;

/// RGBA pixels, row-major, 4 bytes per pixel.
pub struct Image {
    pub width: usize,
    pub height: usize,
    pub rgba: Vec<u8>,
}

pub enum ClipCmd {
    /// Text from the browser. The sender, if any, is signalled once the text
    /// is in the clipboard, so a paste keystroke that follows can't race
    /// ahead of it.
    Set(String, Option<Sender<()>>),
    /// An image from the browser; signalled like `Set`.
    SetImage(Image, Option<Sender<()>>),
    /// Files pasted from the browser (already on disk); signalled like `Set`.
    SetFiles(Vec<PathBuf>, Option<Sender<()>>),
    /// The CLIPBOARD owner changed (someone copied).
    Changed,
}

/// New remote clipboard content.
pub enum ClipData {
    Text(String),
    /// PNG-encoded image.
    Png(Vec<u8>),
    /// Files copied on the remote.
    Files(Vec<PathBuf>),
}

/// `on_change` is called with new remote clipboard content.
pub fn spawn(desktop: Arc<dyn Desktop>, on_change: impl Fn(ClipData) + Send + 'static) -> Sender<ClipCmd> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("clipboard".into())
        .spawn({
            let desktop = desktop.clone();
            move || run(rx, &*desktop, on_change)
        })
        .expect("spawn clipboard thread");
    let watch_tx = tx.clone();
    std::thread::Builder::new()
        .name("clipboard-watch".into())
        .spawn(move || {
            let result = desktop.watch_clipboard(&mut || {
                let _ = watch_tx.send(ClipCmd::Changed);
            });
            if let Err(e) = result {
                tracing::warn!("clipboard change events unavailable (images and files won't sync to the browser): {e:#}");
            }
        })
        .expect("spawn clipboard watch thread");
    tx
}

fn run(rx: Receiver<ClipCmd>, desktop: &dyn Desktop, on_change: impl Fn(ClipData)) {
    let mut cb = match arboard::Clipboard::new() {
        Ok(cb) => cb,
        Err(e) => {
            tracing::warn!("clipboard unavailable: {e}");
            return;
        }
    };
    // What the clipboard last held, so we don't echo our own writes back and
    // don't resend unchanged content. None = "not text" / "not an image".
    let mut last_text: Option<String> = cb.get_text().ok();
    let mut last_image: Option<u64> = None;
    let mut last_files: Option<u64> = None;
    loop {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(ClipCmd::Set(text, done)) => {
                if text.len() <= MAX_CLIP_BYTES && last_text.as_deref() != Some(text.as_str()) {
                    if let Err(e) = cb.set_text(text.clone()) {
                        tracing::warn!("set clipboard: {e}");
                    }
                    last_text = Some(text);
                    last_image = None;
                }
                signal(done);
            }
            Ok(ClipCmd::SetImage(img, done)) => {
                let hash = hash_rgba(&img.rgba);
                if last_image != Some(hash) {
                    let data = arboard::ImageData { width: img.width, height: img.height, bytes: Cow::Owned(img.rgba) };
                    if let Err(e) = cb.set_image(data) {
                        tracing::warn!("set clipboard image: {e}");
                    }
                    last_image = Some(hash);
                    last_text = None;
                }
                signal(done);
            }
            Ok(ClipCmd::SetFiles(paths, done)) => {
                if let Err(e) = desktop.set_clipboard_files(&paths) {
                    tracing::warn!("set clipboard files: {e:#}");
                }
                // Don't offer the browser's own files back to it.
                last_files = Some(hash_paths(&paths));
                last_text = None;
                signal(done);
            }
            Ok(ClipCmd::Changed) => {
                check_files(&mut cb, &mut last_files, &on_change);
                if !check_text(&mut cb, &mut last_text, &on_change) {
                    check_image(&mut cb, &mut last_image, &mut last_text, &on_change);
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                check_text(&mut cb, &mut last_text, &on_change);
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
        }
    }
}

fn signal(done: Option<Sender<()>>) {
    if let Some(done) = done {
        let _ = done.send(());
    }
}

/// Push new text; returns whether the clipboard currently holds text.
fn check_text(cb: &mut arboard::Clipboard, last: &mut Option<String>, on_change: &impl Fn(ClipData)) -> bool {
    match cb.get_text() {
        Ok(text) if !text.is_empty() => {
            if last.as_deref() != Some(text.as_str()) && text.len() <= MAX_CLIP_BYTES {
                *last = Some(text.clone());
                on_change(ClipData::Text(text));
            }
            true
        }
        _ => false,
    }
}

fn check_image(
    cb: &mut arboard::Clipboard,
    last: &mut Option<u64>,
    last_text: &mut Option<String>,
    on_change: &impl Fn(ClipData),
) {
    let Ok(img) = cb.get_image() else { return };
    let hash = hash_rgba(&img.bytes);
    if *last == Some(hash) {
        return;
    }
    *last = Some(hash);
    *last_text = None; // so copying the earlier text again is sent again
    match encode_png(img.width, img.height, &img.bytes) {
        Ok(png) if png.len() <= MAX_IMAGE_BYTES => on_change(ClipData::Png(png)),
        Ok(png) => tracing::info!("clipboard image too large to send ({} KB)", png.len() / 1024),
        Err(e) => tracing::warn!("encode clipboard image: {e:#}"),
    }
}

/// Offer newly copied files. File managers also put the paths on the
/// clipboard as text, which still syncs as text.
fn check_files(cb: &mut arboard::Clipboard, last: &mut Option<u64>, on_change: &impl Fn(ClipData)) {
    match cb.get().file_list() {
        Ok(paths) if !paths.is_empty() => {
            let hash = hash_paths(&paths);
            if *last != Some(hash) {
                *last = Some(hash);
                on_change(ClipData::Files(paths));
            }
        }
        // Copying something else makes copying the same files again count.
        _ => *last = None,
    }
}

fn hash_paths(paths: &[PathBuf]) -> u64 {
    let mut h = DefaultHasher::new();
    paths.hash(&mut h);
    h.finish()
}

fn hash_rgba(bytes: &[u8]) -> u64 {
    let mut h = DefaultHasher::new();
    bytes.hash(&mut h);
    h.finish()
}

pub fn encode_png(width: usize, height: usize, rgba: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut enc = png::Encoder::new(&mut out, width as u32, height as u32);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.set_compression(png::Compression::Default); // smaller beats faster on slow links
    enc.write_header()?.write_image_data(rgba)?;
    Ok(out)
}

/// Decode a PNG (any color type / bit depth) to RGBA.
pub fn decode_png(bytes: &[u8]) -> Result<Image> {
    let mut dec = png::Decoder::new(std::io::Cursor::new(bytes));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = dec.read_info()?;
    let (w, h) = (reader.info().width as usize, reader.info().height as usize);
    if w == 0 || h == 0 || w * h > MAX_IMAGE_PIXELS {
        bail!("image size {w}x{h} out of range");
    }
    let mut buf = vec![0; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut buf)?;
    let px = &buf[..frame.buffer_size()];
    let rgba = match frame.color_type {
        png::ColorType::Rgba => px.to_vec(),
        png::ColorType::Rgb => px.as_chunks::<3>().0.iter().flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        png::ColorType::GrayscaleAlpha => px.as_chunks::<2>().0.iter().flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        png::ColorType::Grayscale => px.iter().flat_map(|&g| [g, g, g, 255]).collect(),
        png::ColorType::Indexed => bail!("unexpanded palette image"),
    };
    Ok(Image { width: w, height: h, rgba })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_roundtrip() {
        let (w, h) = (3, 2);
        let rgba: Vec<u8> = (0..w * h * 4).map(|i| (i * 7 % 256) as u8).collect();
        let png = encode_png(w, h, &rgba).unwrap();
        let img = decode_png(&png).unwrap();
        assert_eq!((img.width, img.height), (w, h));
        assert_eq!(img.rgba, rgba);
    }

    #[test]
    fn rejects_garbage() {
        assert!(decode_png(b"not a png").is_err());
    }
}
