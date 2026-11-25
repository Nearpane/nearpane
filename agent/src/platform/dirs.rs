//! Where the agent keeps things, by each OS's conventions.
//!
//! |            | Linux                         | Windows          | macOS                           |
//! |------------|-------------------------------|------------------|---------------------------------|
//! | config     | `$XDG_CONFIG_HOME` or `~/.config` | `%APPDATA%`  | `~/Library/Application Support` |
//! | cache      | `$XDG_CACHE_HOME` or `~/.cache`   | `%LOCALAPPDATA%` | `~/Library/Caches`          |
//! | downloads  | `~/Downloads`                 | `%USERPROFILE%\Downloads` | `~/Downloads`          |

use anyhow::{Context, Result};
use std::path::PathBuf;

pub fn home() -> Result<PathBuf> {
    std::env::home_dir().context("can't find the home directory")
}

/// Base for per-user settings (the agent adds `rdesk/`).
pub fn config() -> Result<PathBuf> {
    if cfg!(windows) {
        return env_dir("APPDATA");
    }
    if cfg!(target_os = "macos") {
        return Ok(home()?.join("Library/Application Support"));
    }
    env_dir("XDG_CONFIG_HOME").or_else(|_| Ok(home()?.join(".config")))
}

/// Base for per-user data that isn't settings (the agent adds `rdesk/`):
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

/// Base for disposable files (the agent adds `rdesk/`). For the Windows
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
