//! Single-file tabdoor-agent for Linux.
//!
//! This small program carries the real agent and the GStreamer runtime it
//! needs (plugins and libraries) as a gzipped tar appended to itself:
//!
//!   [launcher ELF][payload.tar.gz][id: 16 hex][payload length: 20 digits]["RDESKPK1"]
//!
//! On first run it unpacks the payload to
//! `$XDG_CACHE_HOME/tabdoor/runtime/<id>/` (id = hash of the payload, so each
//! build gets its own folder), then runs `bin/tabdoor-agent` from there with
//! library and plugin search paths pointing only into that folder, so the
//! system's own GStreamer (if any) is never mixed in. Arguments, stdin/stdout
//! and the exit status pass straight through (the launcher execs the agent).

use std::ffi::OsString;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const MAGIC: &[u8; 8] = b"RDESKPK1";
const TRAILER: usize = 16 + 20 + 8;
/// Runtimes of other builds unused for this long are removed.
const KEEP_OLD: Duration = Duration::from_secs(7 * 24 * 3600);

fn main() {
    if let Err(e) = run() {
        eprintln!("tabdoor-agent: {e}");
        std::process::exit(127);
    }
}

fn run() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("can't find myself: {e}"))?;
    let mut f = File::open(&exe).map_err(|e| format!("open {}: {e}", exe.display()))?;
    let (id, offset, len) = read_trailer(&mut f).map_err(|e| format!("{}: {e}", exe.display()))?;

    let base = runtime_base()?;
    let dir = base.join(&id);
    if !dir.join(".complete").exists() {
        unpack(&mut f, offset, len, &base, &id)?;
    }
    // Mark it used, so cleanup by other builds leaves it alone.
    if let Ok(marker) = File::options().write(true).open(dir.join(".complete")) {
        let _ = marker.set_modified(std::time::SystemTime::now());
    }
    remove_old_runtimes(&base, &id);

    let lib = dir.join("lib");
    let system_ld_path = std::env::var_os("LD_LIBRARY_PATH").unwrap_or_default();
    let mut ld_path = OsString::from(&lib);
    if !system_ld_path.is_empty() {
        ld_path.push(":");
        ld_path.push(&system_ld_path);
    }
    let agent = dir.join("bin/tabdoor-agent");
    let mut args = std::env::args_os();
    let arg0 = args.next().unwrap_or_else(|| "tabdoor-agent".into());
    let err = Command::new(&agent)
        .arg0(arg0)
        .args(args)
        // Bundled libraries first; plugins and GIO modules only from the bundle.
        .env("LD_LIBRARY_PATH", ld_path)
        .env("GST_PLUGIN_SYSTEM_PATH_1_0", lib.join("gstreamer-1.0"))
        .env_remove("GST_PLUGIN_PATH_1_0")
        .env_remove("GST_PLUGIN_PATH")
        .env("GST_REGISTRY_1_0", dir.join("registry.bin"))
        // Scan plugins in-process: no separate gst-plugin-scanner to ship.
        .env("GST_REGISTRY_FORK", "no")
        .env("GIO_MODULE_DIR", lib.join("gio/modules"))
        .env("RDESK_RUNTIME_DIR", &dir)
        // This file, for `tabdoor-agent install` to copy (not the unpacked agent).
        .env("RDESK_BUNDLE", &exe)
        // So the agent can start system tools (xrandr, …) with their own
        // libraries rather than the bundled ones.
        .env("RDESK_SYSTEM_LD_LIBRARY_PATH", system_ld_path)
        .exec(); // only returns on failure
    Err(format!("run {}: {err}", agent.display()))
}

/// Returns (id, payload offset, payload length).
fn read_trailer(f: &mut File) -> io::Result<(String, u64, u64)> {
    let size = f.seek(SeekFrom::End(0))?;
    let bad = || io::Error::new(io::ErrorKind::InvalidData, "no bundled runtime (not a packaged tabdoor-agent?)");
    if size < TRAILER as u64 {
        return Err(bad());
    }
    let mut t = [0u8; TRAILER];
    f.seek(SeekFrom::End(-(TRAILER as i64)))?;
    f.read_exact(&mut t)?;
    if &t[36..] != MAGIC {
        return Err(bad());
    }
    let id = std::str::from_utf8(&t[..16]).ok().filter(|s| s.bytes().all(|b| b.is_ascii_hexdigit())).ok_or_else(bad)?;
    let len: u64 = std::str::from_utf8(&t[16..36]).ok().and_then(|s| s.parse().ok()).ok_or_else(bad)?;
    let offset = (size - TRAILER as u64).checked_sub(len).ok_or_else(bad)?;
    Ok((id.to_string(), offset, len))
}

/// `$XDG_CACHE_HOME/tabdoor/runtime`, else `~/.cache/tabdoor/runtime`, else a
/// private folder under /tmp (services without a home directory).
fn runtime_base() -> Result<PathBuf, String> {
    let cache = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")).filter(|p| p.is_absolute()));
    if let Some(cache) = cache {
        // The second is for a service installed before the rename to Tabdoor,
        // which may write only there (dirs.rs in the agent does the same).
        for app in ["tabdoor", "rdesk"] {
            let base = cache.join(app).join("runtime");
            if writable(&base) {
                return Ok(base);
            }
        }
    }
    let uid = fs::metadata("/proc/self").map(|m| m.uid()).map_err(|e| e.to_string())?;
    let base = std::env::temp_dir().join(format!("tabdoor-runtime-{uid}"));
    match fs::create_dir(&base) {
        Ok(()) => fs::set_permissions(&base, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(format!("create {}: {e}", base.display())),
    }
    // Someone else could have created it first to plant libraries for us.
    let m = fs::symlink_metadata(&base).map_err(|e| e.to_string())?;
    if !m.is_dir() || m.uid() != uid || m.mode() & 0o022 != 0 {
        return Err(format!("{} isn't a private folder of ours; set XDG_CACHE_HOME", base.display()));
    }
    Ok(base)
}

/// Whether files can be made in `dir`, which is created if missing.
fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".probe-{}", std::process::id()));
    let ok = fs::create_dir_all(dir).is_ok() && File::create(&probe).is_ok();
    let _ = fs::remove_file(&probe);
    ok
}

/// Unpack into a temporary sibling and rename it into place, so a crash or a
/// second launcher starting at the same time never sees a half-written runtime.
fn unpack(f: &mut File, offset: u64, len: u64, base: &Path, id: &str) -> Result<(), String> {
    let tmp = base.join(format!(".{id}.{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    let result = (|| -> io::Result<()> {
        fs::create_dir(&tmp)?;
        f.seek(SeekFrom::Start(offset))?;
        let gz = flate2::read::GzDecoder::new(io::BufReader::new(f.take(len)));
        let mut archive = tar::Archive::new(gz);
        archive.set_preserve_permissions(true);
        archive.unpack(&tmp)?; // refuses entries that would land outside `tmp`
        File::create(tmp.join(".complete"))?;
        Ok(())
    })();
    if let Err(e) = result {
        let _ = fs::remove_dir_all(&tmp);
        return Err(format!("unpack runtime into {}: {e}", base.display()));
    }
    match fs::rename(&tmp, base.join(id)) {
        Ok(()) => Ok(()),
        // Another launcher won the race; use its copy.
        Err(_) if base.join(id).join(".complete").exists() => {
            let _ = fs::remove_dir_all(&tmp);
            Ok(())
        }
        Err(e) => Err(format!("install runtime: {e}")),
    }
}

/// Drop runtimes of other builds nobody has started for a while (judged by
/// their `.complete` marker, which every start touches; leftovers of
/// interrupted unpacks by the folder's own age).
fn remove_old_runtimes(base: &Path, current: &str) {
    let Ok(entries) = fs::read_dir(base) else { return };
    for e in entries.flatten() {
        if e.file_name() == current {
            continue;
        }
        let marker = e.path().join(".complete");
        let used = fs::metadata(&marker).or_else(|_| e.metadata()).and_then(|m| m.modified());
        let old = used.ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > KEEP_OLD);
        if old {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}
