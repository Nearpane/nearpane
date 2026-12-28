//! Agent identity and settings, stored per profile at
//! <config dir>/tabdoor/<profile>.json (see `platform::dirs`; mode 0600 on Unix).
//!
//! Profiles keep environments apart: a developer's local agent ("dev") and a
//! production install ("prod") never share a device id, key or service URL.

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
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
    /// Agent websocket endpoint, e.g. wss://tabdoor.example.com
    pub signal_url: String,
    /// Where the web client is served, e.g. https://tabdoor.example.com
    pub web_url: String,
    /// Root certificate (PEM) of the service's own CA, for services on a
    /// private network that can't get a public certificate. Trusted in
    /// addition to the public CAs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ca_cert: Option<String>,
    /// Set once this desktop has joined an account (`install --token`):
    /// passes signed with this server key let the account's members in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<Account>,
    /// Accept only the link's key, never server passes, even in an account:
    /// the server then can't let anyone in. Only changeable on this machine.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub link_only: bool,
    /// One-time token from the dashboard, used on the next connection to the
    /// server and then dropped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enroll_token: Option<String>,
    /// Sharing stopped from the tray icon: the agent stays off the service
    /// (across restarts) until the tray resumes it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub paused: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Account {
    /// The server's Ed25519 public key (raw, base64url).
    pub server_key: String,
    /// The workspace it joined (for display).
    pub workspace: String,
}

impl Config {
    pub fn new(signal_url: String, web_url: String) -> Self {
        Self {
            device_id: auth::random_b64(16),
            key: auth::random_b64(32),
            register_secret: auth::random_b64(32),
            signal_url,
            web_url,
            ca_cert: None,
            account: None,
            link_only: false,
            enroll_token: None,
            paused: false,
        }
    }

    pub fn key_bytes(&self) -> Result<Vec<u8>> {
        let k = auth::unb64(&self.key).context("key is not base64url")?;
        if k.len() != 32 {
            bail!("key must be 32 bytes");
        }
        Ok(k)
    }

    /// "account" if server passes are accepted, else "link".
    pub fn access(&self) -> &'static str {
        if self.account.is_some() && !self.link_only {
            "account"
        } else {
            "link"
        }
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
        // The Windows service keeps its settings machine-wide; commands run by
        // an administrator (link, enroll, access, …) find them there.
        #[cfg(windows)]
        {
            let machine = crate::platform::windows::service::data_dir().join(format!("{profile}.json"));
            if machine.exists() {
                return Ok(machine);
            }
        }
        let base = crate::platform::dirs::config()?;
        Ok(in_base(&base, &format!("{profile}.json")))
    }

    pub fn load(path: &Path) -> Result<Self> {
        let meta = fs::metadata(path).with_context(|| format!("no config at {} (run `tabdoor-agent init`)", path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if meta.permissions().mode() & 0o077 != 0 {
                tracing::warn!("{} is readable by other users; run: chmod 600 {}", path.display(), path.display());
            }
        }
        // On Windows the per-user profile folder is already private.
        #[cfg(not(unix))]
        let _ = meta;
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
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
        let mut f = opts.open(&tmp)?;
        f.write_all(serde_json::to_string_pretty(self)?.as_bytes())?;
        f.sync_all()?;
        fs::rename(&tmp, path)?;
        Ok(())
    }
}

/// `name` in the agent's settings folder; a file from before the rename to
/// Tabdoor stays in use where it is.
fn in_base(base: &Path, name: &str) -> PathBuf {
    use crate::platform::dirs::{APP, OLD_APP};
    let (new, old) = (base.join(APP).join(name), base.join(OLD_APP).join(name));
    if !new.exists() && old.exists() {
        return old;
    }
    new
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_from_before_the_rename() {
        let base = std::env::temp_dir().join(format!("tabdoor-config-test-{}", std::process::id()));
        for app in ["tabdoor", "rdesk"] {
            fs::create_dir_all(base.join(app)).unwrap();
        }
        assert_eq!(in_base(&base, "prod.json"), base.join("tabdoor/prod.json"));
        fs::write(base.join("rdesk/prod.json"), "").unwrap();
        assert_eq!(in_base(&base, "prod.json"), base.join("rdesk/prod.json"));
        fs::write(base.join("tabdoor/prod.json"), "").unwrap();
        assert_eq!(in_base(&base, "prod.json"), base.join("tabdoor/prod.json"));
        fs::remove_dir_all(&base).unwrap();
    }
}
