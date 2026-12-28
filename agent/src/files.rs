//! File transfer over the "file" data channel.
//!
//! Browser -> remote: uploads (drag and drop, upload button) land in
//! ~/Downloads. Pasted files go to a folder of their own under
//! <cache dir>/tabdoor/paste, and the remote clipboard then holds them as files, so
//! pasting in a file manager copies them to where you paste.
//!
//! Remote -> browser: copying files on the remote (the clipboard then holds a
//! file list) offers them to the browser, which fetches them on request. Only
//! files the remote clipboard offered can be fetched.
//!
//! Protocol: JSON text messages, plus binary messages carrying the data of the
//! transfer in progress. The channel is reliable and ordered, so there is one
//! transfer at a time in each direction.
//!
//!   browser -> agent  {t:"put", id, name, size, paste?: batch}  data…  {t:"put-end", id}
//!                     {t:"put-cancel", id}
//!                     {t:"paste-files", batch}                  -> {t:"paste-ready", batch, ok}
//!                     {t:"get", offer}   {t:"get-cancel"}
//!   agent -> browser  {t:"put-ok", id, path} | {t:"put-err", id, error}
//!                     {t:"offer", offer, files: [{name, size}], skipped}
//!                     {t:"file", id, name, size, n, of}  data…  {t:"file-end", id} | {t:"file-err", id, error}

use anyhow::{bail, Context, Result};
use gst::glib;
use gst::prelude::*;
use gst_webrtc::{WebRTCDataChannel, WebRTCDataChannelState};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::clipboard::ClipCmd;

/// Bytes per binary message (both directions).
pub const CHUNK: usize = 16 * 1024;
/// Pause sending while this much is queued on the channel.
const MAX_BUFFERED: u64 = 1 << 20;
/// Largest file accepted from the browser.
const MAX_FILE_BYTES: u64 = 4 << 30;
/// Pasted files are kept this long (they must outlive the paste itself).
const PASTE_KEEP: Duration = Duration::from_secs(24 * 3600);

/// Files the remote clipboard currently offers: (offer id, paths).
static OFFER: Mutex<Option<(u64, Vec<PathBuf>)>> = Mutex::new(None);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// Offer files the remote clipboard now holds to the browser.
pub fn offer(dc: &WebRTCDataChannel, paths: Vec<PathBuf>) {
    let mut files = Vec::new();
    let mut skipped = 0;
    for p in paths {
        match fs::metadata(&p) {
            Ok(m) if m.is_file() => files.push((p, m.len())),
            _ => skipped += 1, // folders (later), sockets, vanished files
        }
    }
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let list: Vec<Value> = files.iter().map(|(p, size)| json!({ "name": file_name(p), "size": size })).collect();
    *OFFER.lock().unwrap() = Some((id, files.into_iter().map(|(p, _)| p).collect()));
    send_json(dc, json!({ "t": "offer", "offer": id, "files": list, "skipped": skipped }));
}

struct Upload {
    id: u64,
    file: File,
    part: PathBuf,
    dir: PathBuf,
    name: String,
    size: u64,
    got: u64,
    paste: Option<String>,
}

/// Handles one session's "file" channel.
pub struct Transfers {
    sid: String,
    clip: Sender<ClipCmd>,
    upload: Option<Upload>,
    /// Pasted files received so far, per paste.
    batches: HashMap<String, Vec<PathBuf>>,
    /// Set to stop the download in progress.
    sending: Option<Arc<AtomicBool>>,
}

impl Transfers {
    pub fn new(sid: &str, clip: Sender<ClipCmd>) -> Self {
        Self { sid: sid.to_string(), clip, upload: None, batches: HashMap::new(), sending: None }
    }

    pub fn on_text(&mut self, dc: &WebRTCDataChannel, v: &Value) {
        let id = v.get("id").and_then(Value::as_u64).unwrap_or(0);
        match v.get("t").and_then(Value::as_str) {
            Some("put") => {
                self.abort_upload();
                let name = v.get("name").and_then(Value::as_str).unwrap_or_default();
                let size = v.get("size").and_then(Value::as_u64).unwrap_or(u64::MAX);
                let paste = v.get("paste").and_then(Value::as_str).map(str::to_string);
                if let Err(e) = self.start_upload(id, name, size, paste) {
                    tracing::warn!("[{}] upload {name:?}: {e:#}", self.sid);
                    send_json(dc, json!({ "t": "put-err", "id": id, "error": format!("{e:#}") }));
                }
            }
            Some("put-end") => match self.finish_upload(id) {
                Ok(path) => {
                    tracing::info!("[{}] received {}", self.sid, path.display());
                    send_json(dc, json!({ "t": "put-ok", "id": id, "path": display_path(&path) }));
                }
                Err(e) => {
                    tracing::warn!("[{}] upload failed: {e:#}", self.sid);
                    send_json(dc, json!({ "t": "put-err", "id": id, "error": format!("{e:#}") }));
                }
            },
            Some("put-cancel") => self.abort_upload(),
            Some("paste-files") => {
                let batch = v.get("batch").and_then(Value::as_str).unwrap_or_default();
                let paths = self.batches.remove(batch).unwrap_or_default();
                let ok = !paths.is_empty() && {
                    // Wait (briefly) until the clipboard holds them: the browser
                    // sends the paste keystroke when we answer.
                    let (done, applied) = std::sync::mpsc::channel();
                    self.clip.send(ClipCmd::SetFiles(paths, Some(done))).is_ok()
                        && applied.recv_timeout(Duration::from_secs(2)).is_ok()
                };
                send_json(dc, json!({ "t": "paste-ready", "batch": batch, "ok": ok }));
            }
            Some("get") => {
                let want = v.get("offer").and_then(Value::as_u64);
                let paths = match &*OFFER.lock().unwrap() {
                    Some((offer, paths)) if Some(*offer) == want => paths.clone(),
                    _ => return send_json(dc, json!({ "t": "file-err", "id": 0, "error": "no longer on the remote clipboard" })),
                };
                self.stop_sending();
                let cancel = Arc::new(AtomicBool::new(false));
                self.sending = Some(cancel.clone());
                let (dc, sid) = (dc.clone(), self.sid.clone());
                std::thread::spawn(move || send_files(&dc, &sid, &paths, &cancel));
            }
            Some("get-cancel") => self.stop_sending(),
            _ => {}
        }
    }

    pub fn on_data(&mut self, dc: &WebRTCDataChannel, data: &[u8]) {
        let Some(up) = self.upload.as_mut() else { return };
        let result = if up.got + data.len() as u64 > up.size {
            Err(anyhow::anyhow!("more data than announced"))
        } else {
            up.file.write_all(data).context("write")
        };
        match result {
            Ok(()) => up.got += data.len() as u64,
            Err(e) => {
                let id = up.id;
                tracing::warn!("[{}] upload {:?}: {e:#}", self.sid, up.name);
                self.abort_upload();
                send_json(dc, json!({ "t": "put-err", "id": id, "error": format!("{e:#}") }));
            }
        }
    }

    fn start_upload(&mut self, id: u64, name: &str, size: u64, paste: Option<String>) -> Result<()> {
        let name = safe_name(name);
        if size > MAX_FILE_BYTES {
            bail!("file too large (limit {} GB)", MAX_FILE_BYTES >> 30);
        }
        let dir = match &paste {
            Some(batch) => paste_dir(batch)?,
            None => downloads_dir()?,
        };
        fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
        let part = dir.join(format!(".{name}.{id}.tabdoor-part"));
        let file = File::create(&part).with_context(|| format!("create {}", part.display()))?;
        self.upload = Some(Upload { id, file, part, dir, name, size, got: 0, paste });
        Ok(())
    }

    fn finish_upload(&mut self, id: u64) -> Result<PathBuf> {
        let up = self.upload.take().context("no upload in progress")?;
        if up.id != id || up.got != up.size {
            let _ = fs::remove_file(&up.part);
            bail!("incomplete ({} of {} bytes)", up.got, up.size);
        }
        up.file.sync_all().ok();
        let path = unique_path(&up.dir, &up.name);
        fs::rename(&up.part, &path).context("rename")?;
        if let Some(batch) = up.paste {
            self.batches.entry(batch).or_default().push(path.clone());
        }
        Ok(path)
    }

    fn abort_upload(&mut self) {
        if let Some(up) = self.upload.take() {
            let _ = fs::remove_file(&up.part);
        }
    }

    fn stop_sending(&mut self) {
        if let Some(c) = self.sending.take() {
            c.store(true, Ordering::Relaxed);
        }
    }
}

impl Drop for Transfers {
    fn drop(&mut self) {
        self.abort_upload();
        self.stop_sending();
    }
}

fn send_files(dc: &WebRTCDataChannel, sid: &str, paths: &[PathBuf], cancel: &AtomicBool) {
    let of = paths.len();
    for (n, path) in paths.iter().enumerate() {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        match send_file(dc, id, n, of, path, cancel) {
            Ok(()) => {
                send_json(dc, json!({ "t": "file-end", "id": id }));
                tracing::info!("[{sid}] sent {}", path.display());
            }
            Err(e) => {
                send_json(dc, json!({ "t": "file-err", "id": id, "error": format!("{e:#}") }));
                if cancel.load(Ordering::Relaxed) || dc.ready_state() != WebRTCDataChannelState::Open {
                    return;
                }
            }
        }
    }
}

fn send_file(dc: &WebRTCDataChannel, id: u64, n: usize, of: usize, path: &Path, cancel: &AtomicBool) -> Result<()> {
    let mut f = File::open(path).with_context(|| format!("open {}", path.display()))?;
    let size = f.metadata()?.len();
    send_json(dc, json!({ "t": "file", "id": id, "name": file_name(path), "size": size, "n": n, "of": of }));
    let mut buf = vec![0u8; CHUNK];
    let mut sent = 0u64;
    while sent < size {
        while dc.property::<u64>("buffered-amount") > MAX_BUFFERED {
            if cancel.load(Ordering::Relaxed) {
                bail!("cancelled");
            }
            if dc.ready_state() != WebRTCDataChannelState::Open {
                bail!("connection closed");
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        if cancel.load(Ordering::Relaxed) {
            bail!("cancelled");
        }
        // Never send more than announced, even if the file grew meanwhile.
        let want = CHUNK.min((size - sent) as usize);
        let got = f.read(&mut buf[..want])?;
        if got == 0 {
            bail!("file shrank while sending");
        }
        dc.send_data(Some(&glib::Bytes::from(&buf[..got])));
        sent += got as u64;
    }
    Ok(())
}

fn send_json(dc: &WebRTCDataChannel, v: Value) {
    if dc.ready_state() == WebRTCDataChannelState::Open {
        dc.send_string(Some(&v.to_string()));
    }
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// A browser-supplied name reduced to a plain file name: no directories, no
/// "." / "..", no control characters, at most 200 bytes; on Windows also none
/// of the characters it forbids (a ':' would write an NTFS alternate data
/// stream) and no device names like `CON` or `nul.txt`.
fn safe_name(name: &str) -> String {
    safe_name_for(name, cfg!(windows))
}

fn safe_name_for(name: &str, windows: bool) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let mut s: String = base
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if windows && matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') { '_' } else { c })
        .collect();
    s = s.trim().to_string();
    if windows {
        // Windows drops trailing dots and spaces, so "a.txt." would become "a.txt".
        s = s.trim_end_matches(['.', ' ']).to_string();
        let stem = s.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
        let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit());
        if device {
            s.insert(0, '_');
        }
    }
    while s.len() > 200 {
        s.pop();
    }
    if s.is_empty() || s == "." || s == ".." {
        "file".into()
    } else {
        s
    }
}

/// `dir/name`, or `dir/stem (2).ext`, … if that exists.
fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (2..)
        .map(|n| dir.join(format!("{stem} ({n}){ext}")))
        .find(|p| !p.exists())
        .expect("some free name")
}

use crate::platform::dirs::{self, home};

fn downloads_dir() -> Result<PathBuf> {
    dirs::downloads()
}

/// A fresh folder for one paste; old ones are cleaned up on the way.
fn paste_dir(batch: &str) -> Result<PathBuf> {
    if batch.is_empty() || batch.len() > 64 || !batch.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        bail!("bad paste id");
    }
    let base = dirs::app(&dirs::cache()?).join("paste");
    if let Ok(entries) = fs::read_dir(&base) {
        for e in entries.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > PASTE_KEEP);
            if old && e.file_name() != batch {
                let _ = fs::remove_dir_all(e.path());
            }
        }
    }
    Ok(base.join(batch))
}

/// `~/x` for paths under the home directory.
fn display_path(p: &Path) -> String {
    match home().ok().and_then(|h| p.strip_prefix(h).ok().map(Path::to_path_buf)) {
        Some(rel) => format!("~/{}", rel.display()),
        None => p.display().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_made_safe() {
        assert_eq!(safe_name("report.pdf"), "report.pdf");
        assert_eq!(safe_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_name("C:\\Users\\a\\x.txt"), "x.txt");
        assert_eq!(safe_name(".."), "file");
        assert_eq!(safe_name("dir/"), "file");
        assert_eq!(safe_name("a\nb\0c"), "abc");
        assert_eq!(safe_name(".bashrc"), ".bashrc");
        assert!(safe_name(&"é".repeat(300)).len() <= 200);
    }

    #[test]
    fn names_are_made_safe_for_windows() {
        let w = |n| safe_name_for(n, true);
        assert_eq!(w("a:b.txt"), "a_b.txt");
        assert_eq!(w("what?<>|*\"x\".md"), "what______x_.md");
        assert_eq!(w("CON"), "_CON");
        assert_eq!(w("nul.txt"), "_nul.txt");
        assert_eq!(w("com1.log"), "_com1.log");
        assert_eq!(w("console.txt"), "console.txt");
        assert_eq!(w("a.txt. "), "a.txt");
        assert_eq!(w("..."), "file");
        assert_eq!(safe_name_for("a:b", false), "a:b");
    }

    #[test]
    fn unique_names() {
        let dir = std::env::temp_dir().join(format!("tabdoor-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(unique_path(&dir, "a.txt"), dir.join("a.txt"));
        fs::write(dir.join("a.txt"), "").unwrap();
        assert_eq!(unique_path(&dir, "a.txt"), dir.join("a (2).txt"));
        fs::write(dir.join("a (2).txt"), "").unwrap();
        assert_eq!(unique_path(&dir, "a.txt"), dir.join("a (3).txt"));
        fs::write(dir.join("Makefile"), "").unwrap();
        assert_eq!(unique_path(&dir, "Makefile"), dir.join("Makefile (2)"));
        fs::write(dir.join(".env"), "").unwrap();
        assert_eq!(unique_path(&dir, ".env"), dir.join(".env (2)"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn paste_ids_are_checked() {
        assert!(paste_dir("../x").is_err());
        assert!(paste_dir("").is_err());
        assert!(paste_dir("abc-123_X").is_ok());
    }
}
