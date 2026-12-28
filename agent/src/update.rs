//! Automatic updates.
//!
//! CI publishes each build with a small manifest per platform
//! (`linux-x86_64.json`: version, build number, file name, size, SHA-256) and
//! signs it with the release key; the matching public keys are compiled in
//! (release-keys.txt). The agent fetches `<web url>/updates/<platform>.json`
//! and its `.sig` from its own Tabdoor server, but trusts only the signature: a
//! compromised server can withhold updates, never push its own code.
//!
//! A newer build is downloaded and checked into `<updates>/<build>/`:
//! - Linux: `~/.local/share/tabdoor/updates/<build>/tabdoor-agent` (the
//!   single-file build). The agent runs as the desktop user and can't replace
//!   /usr/local/bin/tabdoor-agent, so `run` hands over to the newest staged
//!   build when it starts (`forward_to_staged`), and the agent exits once
//!   nobody is connected so systemd starts it again.
//! - Windows: `%ProgramData%\tabdoor\updates\<build>\` (the unzipped package).
//!   The session child exits with EXIT_FOR_UPDATE once idle; the service then
//!   starts the child from there (`choose_exe`) and switches itself to it.
//!
//! A staged build that keeps failing to start (never marked `.good`, which a
//! build does after running for a while) is set aside, so a bad release can't
//! leave a desktop crash-looping.

use anyhow::{bail, Context, Result};
use ring::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::auth;
use crate::config::Config;

/// The update channel this build follows, e.g. "linux-x86_64".
pub const PLATFORM: Option<&str> = if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
    Some("linux-x86_64")
} else if cfg!(all(windows, target_arch = "x86_64")) {
    Some("windows-x86_64")
} else {
    None
};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Exit code asking the supervisor (systemd, the Windows service) to start
/// the agent again, now from the staged build.
pub const EXIT_FOR_UPDATE: i32 = 13;
/// Screen capture is broken in this process (it failed again on a new session,
/// e.g. after a resolution change on Windows); a fresh one works.
pub const EXIT_CAPTURE_BROKEN: i32 = 14;
/// Start again now, on the same desktop (e.g. after a resize on Windows,
/// where only a fresh process captures the new display mode).
pub const EXIT_RESTART: i32 = 15;

/// Build number: the commit time (Unix seconds) CI built from, so later
/// builds have larger numbers. 0 for local builds, which never update.
pub fn build() -> u64 {
    option_env!("RDESK_BUILD").and_then(|b| b.trim().parse().ok()).unwrap_or(0)
}

pub fn commit() -> &'static str {
    option_env!("RDESK_COMMIT").unwrap_or("local")
}

/// Domain separation: these signatures mean nothing anywhere else.
const SIG_CONTEXT: &[u8] = b"rdesk-update-v1.";
const MAX_MANIFEST: u64 = 16 * 1024;
const MAX_FILE: u64 = 1 << 30;
/// Starts without becoming `.good` before a staged build is set aside.
const MAX_TRIES: u32 = 5;
/// Running this long marks a staged build as good.
pub const GOOD_AFTER: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Manifest {
    pub platform: String,
    pub version: String,
    pub build: u64,
    pub commit: String,
    /// File name next to the manifest.
    pub file: String,
    pub size: u64,
    /// Hex.
    pub sha256: String,
}

/// The compiled-in release keys (raw Ed25519 public keys, base64url).
pub fn release_keys() -> Vec<Vec<u8>> {
    parse_keys(include_str!("../release-keys.txt"))
}

fn parse_keys(text: &str) -> Vec<Vec<u8>> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(auth::unb64)
        .filter(|k| k.len() == 32)
        .collect()
}

/// A plain file name: no paths, no hidden files.
fn safe_name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && !s.starts_with('.') && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

/// Check a manifest's signature against `keys`, then its contents.
pub fn verify_manifest(body: &[u8], sig: &str, keys: &[Vec<u8>]) -> Result<Manifest> {
    let sig = auth::unb64(sig.trim()).context("the signature isn't base64url")?;
    let msg = [SIG_CONTEXT, body].concat();
    if !keys.iter().any(|k| UnparsedPublicKey::new(&ED25519, k).verify(&msg, &sig).is_ok()) {
        bail!("the manifest isn't signed by a release key");
    }
    let m: Manifest = serde_json::from_slice(body).context("read the manifest")?;
    if !safe_name(&m.file) {
        bail!("the manifest names an odd file: {:?}", m.file);
    }
    if m.sha256.len() != 64 || !m.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("the manifest's sha256 isn't a SHA-256");
    }
    if m.size == 0 || m.size > MAX_FILE {
        bail!("the manifest's size is out of range: {}", m.size);
    }
    Ok(m)
}

/// Sign a manifest (for `release-manifest` in CI): the signature, base64url.
pub fn sign(body: &[u8], pkcs8: &[u8]) -> Result<String> {
    let key = Ed25519KeyPair::from_pkcs8(pkcs8).map_err(|e| anyhow::anyhow!("not an Ed25519 PKCS#8 key: {e}"))?;
    Ok(auth::b64(key.sign(&[SIG_CONTEXT, body].concat()).as_ref()))
}

/// A new release key: (PKCS#8 private key, raw public key), both base64url.
pub fn keygen() -> Result<(String, String)> {
    let rng = ring::rand::SystemRandom::new();
    let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).map_err(|_| anyhow::anyhow!("key generation failed"))?;
    let key = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).map_err(|_| anyhow::anyhow!("key generation failed"))?;
    Ok((auth::b64(pkcs8.as_ref()), auth::b64(key.public_key().as_ref())))
}

/// The manifest for `file`, as built by this binary.
pub fn manifest_for(file: &Path, platform: &str) -> Result<Manifest> {
    if build() == 0 {
        bail!("this binary has no build number (build it with RDESK_BUILD set)");
    }
    let name = file.file_name().and_then(|n| n.to_str()).filter(|n| safe_name(n)).context("odd file name")?.to_string();
    let mut f = fs::File::open(file).with_context(|| format!("open {}", file.display()))?;
    let mut hash = Sha256::new();
    let size = std::io::copy(&mut f, &mut hash)?;
    Ok(Manifest {
        platform: platform.into(),
        version: VERSION.into(),
        build: build(),
        commit: commit().into(),
        file: name,
        size,
        sha256: hex(&hash.finalize()),
    })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Where updates are staged.
pub fn updates_dir() -> Result<PathBuf> {
    #[cfg(windows)]
    {
        Ok(crate::platform::windows::service::data_dir().join("updates"))
    }
    #[cfg(not(windows))]
    {
        Ok(crate::platform::dirs::app(&crate::platform::dirs::data()?).join("updates"))
    }
}

const EXE: &str = if cfg!(windows) { "tabdoor-agent.exe" } else { "tabdoor-agent" };
/// Its name before the rename to Tabdoor. On machines installed then, an old
/// agent (/usr/local/bin/rdesk-agent, or the Windows service until it
/// restarts) picks the staged build and knows only this name, so staged
/// builds carry both.
const OLD_EXE: &str = if cfg!(windows) { "rdesk-agent.exe" } else { "rdesk-agent" };

/// Staged builds in `dir`, newest first: (build, its agent executable).
fn staged(dir: &Path) -> Vec<(u64, PathBuf)> {
    let mut out: Vec<(u64, PathBuf)> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let b: u64 = e.file_name().to_str()?.parse().ok()?;
            let exe = [EXE, OLD_EXE].map(|n| e.path().join(n)).into_iter().find(|p| p.is_file())?;
            Some((b, exe))
        })
        .collect();
    out.sort_by_key(|s| std::cmp::Reverse(s.0));
    out
}

/// The newest staged build newer than this one that hasn't failed too often,
/// counting this as one more start of it. Builds that kept failing are moved
/// aside (to `.bad-<build>`).
pub fn choose_staged(dir: &Path) -> Option<(u64, PathBuf)> {
    choose_staged_over(dir, build())
}

fn choose_staged_over(dir: &Path, own: u64) -> Option<(u64, PathBuf)> {
    for (b, exe) in staged(dir) {
        if b <= own {
            return None;
        }
        let home = exe.parent()?.to_path_buf();
        if home.join(".good").exists() {
            return Some((b, exe));
        }
        let tries: u32 = fs::read_to_string(home.join(".tries")).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
        if tries >= MAX_TRIES {
            tracing::warn!("staged build {b} failed to start {tries} times; setting it aside");
            let _ = fs::rename(&home, dir.join(format!(".bad-{b}")));
            continue;
        }
        let _ = fs::write(home.join(".tries"), (tries + 1).to_string());
        return Some((b, exe));
    }
    None
}

/// Mark this build good, if it is a staged one (called once it has run a while).
pub fn mark_good() {
    if build() == 0 {
        return;
    }
    if let Ok(dir) = updates_dir() {
        let home = dir.join(build().to_string());
        if home.is_dir() && !home.join(".good").exists() {
            let _ = fs::write(home.join(".good"), "");
        }
    }
}

/// Linux: hand over to a newer staged build, if there is one. Returns only if
/// there's none (or it couldn't be started).
#[cfg(unix)]
pub fn forward_to_staged() {
    use std::os::unix::process::CommandExt;
    if build() == 0 {
        return;
    }
    let Ok(dir) = updates_dir() else { return };
    let Some((b, exe)) = choose_staged(&dir) else { return };
    tracing::info!("starting the newer build {b} ({})", exe.display());
    let mut cmd = std::process::Command::new(&exe);
    cmd.args(std::env::args_os().skip(1));
    // Leave library paths to the new build's own launcher.
    match std::env::var_os("RDESK_SYSTEM_LD_LIBRARY_PATH") {
        Some(p) if !p.is_empty() => cmd.env("LD_LIBRARY_PATH", p),
        Some(_) => cmd.env_remove("LD_LIBRARY_PATH"),
        None => &mut cmd,
    };
    let err = cmd.exec();
    tracing::error!("starting {}: {err}; staying on build {}", exe.display(), build());
}

/// Whether something restarts the agent when it exits (systemd, the Windows
/// service), so it can exit to switch to a staged build.
pub fn supervised() -> bool {
    #[cfg(windows)]
    {
        crate::platform::windows::session::is_session_child()
    }
    #[cfg(target_os = "macos")]
    {
        // launchd names the job it started (install.rs: KeepAlive restarts it).
        std::env::var("XPC_SERVICE_NAME").is_ok_and(|label| label == crate::install::LABEL || label == crate::install::OLD_LABEL)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        std::env::var_os("INVOCATION_ID").is_some()
    }
}

/// What a check found.
#[derive(Debug)]
pub enum Outcome {
    /// Nothing newer than this build.
    Current,
    /// A newer build is ready (just downloaded, or earlier).
    Ready { version: String, build: u64 },
}

/// Fetch the manifest, and download and stage a newer build if there is one.
/// Blocking; run it off the async runtime.
pub fn check(cfg: &Config) -> Result<Outcome> {
    if build() == 0 {
        bail!("this is a development build, which doesn't update itself");
    }
    let platform = PLATFORM.context("there are no updates for this platform")?;
    #[cfg(windows)]
    if !crate::platform::windows::session::is_session_child() {
        bail!("on Windows, only the service (install.ps1) updates the agent");
    }
    let dir = updates_dir()?;
    let url = format!("{}/updates/{platform}.json", cfg.web_url.trim_end_matches('/'));
    let http = ureq::AgentBuilder::new()
        .tls_config(crate::tls::client_config(cfg.ca_cert.as_deref())?)
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(60))
        .user_agent(&format!("tabdoor-agent/{VERSION}"))
        .build();
    let body = get(&http, &url, MAX_MANIFEST).map_err(|e| match e.downcast_ref::<ureq::Error>() {
        Some(ureq::Error::Status(404, _)) => anyhow::anyhow!("the server offers no updates ({url} not found)"),
        _ => e,
    })?;
    let sig = get(&http, &format!("{url}.sig"), 1024)?;
    let m = verify_manifest(&body, &String::from_utf8_lossy(&sig), &release_keys())?;
    if m.platform != platform {
        bail!("the manifest is for {}, not {platform}", m.platform);
    }
    if m.build <= build() {
        return Ok(Outcome::Current);
    }
    if dir.join(format!(".bad-{}", m.build)).exists() {
        bail!("version {} (build {}) failed to start here before; waiting for a newer one", m.version, m.build);
    }
    if let Some((b, _)) = staged(&dir).into_iter().next().filter(|(b, _)| *b >= m.build) {
        return Ok(Outcome::Ready { version: m.version, build: b });
    }

    tracing::info!("downloading version {} (build {})", m.version, m.build);
    fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
    let base = url.rsplit_once('/').map(|(b, _)| b).unwrap_or(&url);
    let part = dir.join(format!(".{}.part", m.build));
    let result = download(&http, &format!("{base}/{}", m.file), &part, &m).and_then(|()| stage(&dir, &part, &m));
    let _ = fs::remove_file(&part);
    result?;
    prune(&dir, m.build);
    tracing::info!("version {} (build {}) is ready", m.version, m.build);
    Ok(Outcome::Ready { version: m.version, build: m.build })
}

fn get(http: &ureq::Agent, url: &str, max: u64) -> Result<Vec<u8>> {
    let resp = http.get(url).call()?;
    let mut buf = Vec::new();
    resp.into_reader().take(max + 1).read_to_end(&mut buf).with_context(|| format!("read {url}"))?;
    if buf.len() as u64 > max {
        bail!("{url} is larger than expected");
    }
    Ok(buf)
}

/// Download to `to`, checking size and hash.
fn download(http: &ureq::Agent, url: &str, to: &Path, m: &Manifest) -> Result<()> {
    let resp = http.get(url).call().with_context(|| format!("download {url}"))?;
    let mut src = resp.into_reader().take(m.size + 1);
    let mut out = fs::File::create(to).with_context(|| format!("write {}", to.display()))?;
    let mut hash = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut n = 0u64;
    loop {
        let k = src.read(&mut buf).with_context(|| format!("download {url}"))?;
        if k == 0 {
            break;
        }
        n += k as u64;
        if n > m.size {
            bail!("{url} is larger than the manifest says");
        }
        hash.update(&buf[..k]);
        out.write_all(&buf[..k])?;
    }
    out.sync_all()?;
    if n != m.size || hex(&hash.finalize()) != m.sha256.to_ascii_lowercase() {
        bail!("{url} doesn't match the manifest (size or SHA-256)");
    }
    Ok(())
}

/// Move a checked download into `<dir>/<build>/`, complete or not at all.
fn stage(dir: &Path, file: &Path, m: &Manifest) -> Result<()> {
    let tmp = dir.join(format!(".{}.tmp", m.build));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir(&tmp).with_context(|| format!("create {}", tmp.display()))?;
    let unpacked = (|| -> Result<()> {
        if m.file.ends_with(".zip") {
            unzip(file, &tmp)?;
        } else {
            fs::copy(file, tmp.join(EXE))?;
        }
        let exe = tmp.join(EXE);
        if !exe.is_file() {
            bail!("the update has no {EXE}");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o755))?;
        }
        let old = tmp.join(OLD_EXE);
        if !old.exists() && fs::hard_link(&exe, &old).is_err() {
            fs::copy(&exe, &old)?;
        }
        Ok(())
    })();
    let home = dir.join(m.build.to_string());
    let result = unpacked.and_then(|()| {
        let _ = fs::remove_dir_all(&home);
        fs::rename(&tmp, &home).with_context(|| format!("move into {}", home.display()))
    });
    if result.is_err() {
        let _ = fs::remove_dir_all(&tmp);
    }
    result
}

/// Unpack a zip into `to` (entries escaping it are refused).
pub fn unzip(file: &Path, to: &Path) -> Result<()> {
    let mut zip = zip::ZipArchive::new(fs::File::open(file)?).context("read the zip")?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        let rel = entry.enclosed_name().with_context(|| format!("unsafe path in the zip: {}", entry.name()))?;
        let path = to.join(rel);
        if entry.is_dir() {
            fs::create_dir_all(&path)?;
            continue;
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out = fs::File::create(&path).with_context(|| format!("write {}", path.display()))?;
        std::io::copy(&mut entry, &mut out)?;
    }
    Ok(())
}

/// Remove staged builds older than `keep` except the one before it (on
/// Windows the service may still run from that one), and leftovers of
/// interrupted downloads. Builds still in use stay until next time.
fn prune(dir: &Path, keep: u64) {
    let mut older: Vec<u64> = Vec::new();
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        match name.parse::<u64>() {
            Ok(b) if b < keep => older.push(b),
            Ok(_) => {}
            Err(_) if name.starts_with('.') && !name.starts_with(".bad-") => remove(&e.path()),
            Err(_) => {}
        }
    }
    older.sort_unstable_by(|a, b| b.cmp(a));
    for b in older.into_iter().skip(1) {
        remove(&dir.join(b.to_string()));
    }
}

fn remove(p: &Path) {
    let _ = if p.is_dir() { fs::remove_dir_all(p) } else { fs::remove_file(p) };
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> Manifest {
        Manifest {
            platform: "linux-x86_64".into(),
            version: "0.1.0".into(),
            build: 1_800_000_000,
            commit: "abc1234".into(),
            file: "tabdoor-agent-linux-x86_64".into(),
            size: 3,
            sha256: hex(&Sha256::digest(b"new")),
        }
    }

    #[test]
    fn signed_manifests_verify_and_tampered_ones_dont() {
        let (private, public) = keygen().unwrap();
        let keys = parse_keys(&format!("# release key\n{public}\n"));
        let body = serde_json::to_vec(&manifest()).unwrap();
        let sig = sign(&body, &auth::unb64(&private).unwrap()).unwrap();
        assert_eq!(verify_manifest(&body, &sig, &keys).unwrap(), manifest());

        let mut tampered = body.clone();
        let at = tampered.iter().position(|&b| b == b'3').unwrap(); // the size
        tampered[at] = b'4';
        assert!(verify_manifest(&tampered, &sig, &keys).is_err());
        let (_, other) = keygen().unwrap();
        assert!(verify_manifest(&body, &sig, &parse_keys(&other)).is_err());
        // A signature over the bare body (no context) is not accepted.
        let key = Ed25519KeyPair::from_pkcs8(&auth::unb64(&private).unwrap()).unwrap();
        assert!(verify_manifest(&body, &auth::b64(key.sign(&body).as_ref()), &keys).is_err());
    }

    #[test]
    fn manifests_naming_paths_are_refused() {
        let (private, public) = keygen().unwrap();
        let keys = parse_keys(&public);
        for file in ["../evil", "a/b", ".hidden", ""] {
            let body = serde_json::to_vec(&Manifest { file: file.into(), ..manifest() }).unwrap();
            let sig = sign(&body, &auth::unb64(&private).unwrap()).unwrap();
            assert!(verify_manifest(&body, &sig, &keys).is_err(), "{file:?}");
        }
    }

    #[test]
    fn staging_and_choosing() {
        let dir = std::env::temp_dir().join(format!("tabdoor-update-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(".dl");
        fs::write(&file, b"new").unwrap();
        stage(&dir, &file, &manifest()).unwrap();
        fs::write(&file, b"old").unwrap();
        stage(&dir, &file, &Manifest { build: 1_700_000_000, ..manifest() }).unwrap();
        assert_eq!(staged(&dir).iter().map(|s| s.0).collect::<Vec<_>>(), [1_800_000_000, 1_700_000_000]);
        assert_eq!(fs::read(dir.join("1800000000").join(EXE)).unwrap(), b"new");
        // An agent from before the rename finds it too, and one it staged is found.
        assert_eq!(fs::read(dir.join("1800000000").join(OLD_EXE)).unwrap(), b"new");
        fs::remove_file(dir.join("1700000000").join(EXE)).unwrap();
        assert_eq!(staged(&dir)[1].1, dir.join("1700000000").join(OLD_EXE));

        // As build 1 (CI test builds carry a real build number, so not build()).
        assert!(choose_staged_over(&dir, 1_800_000_000).is_none(), "nothing newer than itself");
        let (b, _) = choose_staged_over(&dir, 1).unwrap();
        assert_eq!(b, 1_800_000_000);
        for _ in 1..MAX_TRIES {
            choose_staged_over(&dir, 1).unwrap();
        }
        // Never marked good after MAX_TRIES starts: set aside, the older one is next.
        assert_eq!(choose_staged_over(&dir, 1).unwrap().0, 1_700_000_000);
        assert!(dir.join(".bad-1800000000").is_dir());

        fs::write(&file, b"older").unwrap();
        stage(&dir, &file, &Manifest { build: 1_600_000_000, ..manifest() }).unwrap();
        fs::create_dir(dir.join(".1900000000.tmp")).unwrap();
        prune(&dir, 1_800_000_000);
        // The newest and the one before it stay; older ones and leftovers go.
        assert_eq!(staged(&dir).iter().map(|s| s.0).collect::<Vec<_>>(), [1_700_000_000]);
        assert!(!dir.join("1600000000").exists() && !dir.join(".1900000000.tmp").exists());
        assert!(dir.join(".bad-1800000000").is_dir(), "kept so it isn't fetched again");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unzip_refuses_escaping_entries() {
        let dir = std::env::temp_dir().join(format!("tabdoor-unzip-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let zip_path = dir.join("p.zip");
        {
            let mut w = zip::ZipWriter::new(fs::File::create(&zip_path).unwrap());
            let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            w.start_file("tabdoor-agent.exe", opts).unwrap();
            w.write_all(b"exe").unwrap();
            w.start_file("lib/gstreamer-1.0/plugin.dll", opts).unwrap();
            w.write_all(b"dll").unwrap();
            w.finish().unwrap();
        }
        let out = dir.join("out");
        unzip(&zip_path, &out).unwrap();
        assert_eq!(fs::read(out.join("lib/gstreamer-1.0/plugin.dll")).unwrap(), b"dll");

        let bad = dir.join("bad.zip");
        {
            let mut w = zip::ZipWriter::new(fs::File::create(&bad).unwrap());
            let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            w.start_file("../escape.txt", opts).unwrap();
            w.write_all(b"x").unwrap();
            w.finish().unwrap();
        }
        assert!(unzip(&bad, &dir.join("out2")).is_err());
        assert!(!dir.join("escape.txt").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
