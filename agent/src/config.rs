//! Agent identity and settings, stored per profile at
//! $XDG_CONFIG_HOME/rdesk/<profile>.json (mode 0600).
//!
//! Profiles keep environments apart: a developer's local agent ("dev") and a
//! production install ("prod") never share a device id, key or service URL.

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use crate::auth;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Config {
    /// Public routing id (safe to share; useless without the key).
    pub device_id: String,
    /// 32-byte secret, base64url. Never sent to the signaling server.
    pub key: String,
    /// Proves to the signaling server that this agent owns `device_id`
    /// (the server keeps only a hash). Separate from `key` so the server never
    /// learns the key, and so `reset-key` keeps the device id.
    #[serde(default)]
    pub register_secret: String,
    /// Agent websocket endpoint, e.g. wss://rdesk.example.com
    pub signal_url: String,
    /// Where the web client is served, e.g. https://rdesk.example.com
    pub web_url: String,
}

impl Config {
    pub fn new(signal_url: String, web_url: String) -> Self {
        Self {
            device_id: auth::random_b64(16),
            key: auth::random_b64(32),
            register_secret: auth::random_b64(32),
            signal_url,
            web_url,
        }
    }

    pub fn key_bytes(&self) -> Result<Vec<u8>> {
        let k = auth::unb64(&self.key).context("key is not base64url")?;
        if k.len() != 32 {
            bail!("key must be 32 bytes");
        }
        Ok(k)
    }

    pub fn connect_link(&self) -> String {
        format!("{}/c/{}#k={}", self.web_url.trim_end_matches('/'), self.device_id, self.key)
    }

    pub fn agent_ws_url(&self) -> String {
        format!("{}/ws/agent?id={}", self.signal_url.trim_end_matches('/'), self.device_id)
    }

    pub fn path_for(profile: &str) -> Result<PathBuf> {
        if profile.is_empty() || !profile.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
            bail!("profile must be lowercase letters, digits and '-': {profile:?}");
        }
        let base = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
            .unwrap_or_else(|| PathBuf::from("/etc"));
        Ok(base.join("rdesk").join(format!("{profile}.json")))
    }

    pub fn load(path: &Path) -> Result<Self> {
        let meta = fs::metadata(path).with_context(|| format!("no config at {} (run `rdesk-agent init`)", path.display()))?;
        if meta.permissions().mode() & 0o077 != 0 {
            tracing::warn!("{} is readable by other users; run: chmod 600 {}", path.display(), path.display());
        }
        let mut cfg: Config = serde_json::from_slice(&fs::read(path)?)?;
        cfg.key_bytes()?;
        if cfg.register_secret.is_empty() {
            // Configs from before registration secrets existed.
            cfg.register_secret = auth::random_b64(32);
            cfg.save(path)?;
        }
        Ok(cfg)
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        let mut f = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
        f.write_all(serde_json::to_string_pretty(self)?.as_bytes())?;
        f.sync_all()?;
        fs::rename(&tmp, path)?;
        Ok(())
    }
}
