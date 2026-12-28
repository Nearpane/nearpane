//! Where the agent keeps things, by each OS's conventions.
//!
//! |            | Linux                         | Windows          | macOS                           |
//! |------------|-------------------------------|------------------|---------------------------------|
//! | config     | `$XDG_CONFIG_HOME` or `~/.config` | `%APPDATA%`  | `~/Library/Application Support` |
//! | cache      | `$XDG_CACHE_HOME` or `~/.cache`   | `%LOCALAPPDATA%` | `~/Library/Caches`          |
//! | downloads  | `~/Downloads`                 | `%USERPROFILE%\Downloads` | `~/Downloads`          |

use anyhow::{Context, Result};
use std::path::{Path, PathBuf};

/// The agent's own folder in each of the places below.
pub const APP: &str = "tabdoor";
/// What it, and everything else about the agent, was called before the rename
/// to Tabdoor. An agent installed then updates itself but can't rename its
/// service or folders (on Linux it isn't root and may write only the old
/// ones), so it goes on under the old names until someone installs it again;
/// the installers then move everything over.
pub const OLD_APP: &str = "rdesk";

/// The agent's folder in `base` (created on Unix): the old one where only
/// that may be written, as in the service of an install from before the rename.
pub fn app(base: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        base.join(super::windows::service::app_name())
    }
    #[cfg(not(windows))]
    {
        let new = base.join(APP);
        let old = base.join(OLD_APP);
        if !writable(&new) && old.is_dir() && writable(&old) {
            return old;
        }
        new
    }
}

/// Whether files can be made in `dir`, which is created if missing. Tried out
/// rather than read from the mode: systemd mounts folders read-only.
#[cfg(not(windows))]
fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".probe-{}", std::process::id()));
    let ok = std::fs::create_dir_all(dir).is_ok() && std::fs::write(&probe, "").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

pub fn home() -> Result<PathBuf> {
    std::env::home_dir().context("can't find the home directory")
}

/// Base for per-user settings (see [`app`]).
pub fn config() -> Result<PathBuf> {
    if cfg!(windows) {
        return env_dir("APPDATA");
    }
    if cfg!(target_os = "macos") {
        return Ok(home()?.join("Library/Application Support"));
    }
    env_dir("XDG_CONFIG_HOME").or_else(|_| Ok(home()?.join(".config")))
}

/// Base for per-user data that isn't settings (see [`app`]):
/// staged updates on Linux.
#[cfg_attr(windows, allow(dead_code))]
pub fn data() -> Result<PathBuf> {
    if cfg!(windows) {
        return env_dir("LOCALAPPDATA");
    }
    if cfg!(target_os = "macos") {
        return Ok(home()?.join("Library/Application Support"));
    }
    env_dir("XDG_DATA_HOME").or_else(|_| Ok(home()?.join(".local/share")))
}

/// Base for disposable files (see [`app`]). For the Windows
/// service's SYSTEM agent: the signed-in user's, so files pasted to the remote
/// clipboard are ones Explorer (running as that user) can read.
pub fn cache() -> Result<PathBuf> {
    #[cfg(windows)]
    {
        use super::windows::session;
        if session::is_session_child() {
            if let Some(p) = session::user_folder(&session::FOLDERID_LocalAppData) {
                return Ok(p);
            }
        }
        env_dir("LOCALAPPDATA")
    }
    #[cfg(not(windows))]
    {
        if cfg!(target_os = "macos") {
            return Ok(home()?.join("Library/Caches"));
        }
        env_dir("XDG_CACHE_HOME").or_else(|_| Ok(home()?.join(".cache")))
    }
}

/// Where uploads from the browser land: the user's Downloads (on Windows the
/// signed-in user's, also for the service's SYSTEM agent).
pub fn downloads() -> Result<PathBuf> {
    #[cfg(windows)]
    {
        use super::windows::session;
        if let Some(p) = session::user_folder(&session::FOLDERID_Downloads) {
            return Ok(p);
        }
        if session::is_session_child() {
            anyhow::bail!("nobody is signed in on this computer, so there's no Downloads folder to put files in");
        }
    }
    Ok(home()?.join("Downloads"))
}

/// An absolute directory from an environment variable.
fn env_dir(var: &str) -> Result<PathBuf> {
    std::env::var_os(var).map(PathBuf::from).filter(|p| p.is_absolute()).with_context(|| format!("{var} not set"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn old_folder_only_where_the_new_one_is_barred() {
        let base = std::env::temp_dir().join(format!("tabdoor-dirs-test-{}", std::process::id()));
        std::fs::create_dir_all(base.join(OLD_APP)).unwrap();
        let mode = |p: &Path, m| std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
        // The old service's view: the parent is read-only, the old folder isn't.
        mode(&base, 0o555);
        let as_root = std::fs::write(base.join("x"), "").is_ok();
        if !as_root {
            assert_eq!(app(&base), base.join(OLD_APP));
        }
        mode(&base, 0o755);
        assert_eq!(app(&base), base.join(APP));
        // There, but read-only (made by a command run outside the service).
        mode(&base.join(APP), 0o555);
        if !as_root {
            assert_eq!(app(&base), base.join(OLD_APP));
        }
        mode(&base.join(APP), 0o755);
        std::fs::remove_dir_all(&base).unwrap();
    }
}
