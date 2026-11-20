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

/// Base for disposable files (the agent adds `rdesk/`).
pub fn cache() -> Result<PathBuf> {
    if cfg!(windows) {
        return env_dir("LOCALAPPDATA");
    }
    if cfg!(target_os = "macos") {
        return Ok(home()?.join("Library/Caches"));
    }
    env_dir("XDG_CACHE_HOME").or_else(|_| Ok(home()?.join(".cache")))
}

/// Where uploads from the browser land.
pub fn downloads() -> Result<PathBuf> {
    Ok(home()?.join("Downloads"))
}

/// An absolute directory from an environment variable.
fn env_dir(var: &str) -> Result<PathBuf> {
    std::env::var_os(var).map(PathBuf::from).filter(|p| p.is_absolute()).with_context(|| format!("{var} not set"))
}
