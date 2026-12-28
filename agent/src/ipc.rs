//! The agent's local control channel, for the tray icon (`tabdoor-agent tray`,
//! src/tray) and `tabdoor-agent status` (src/status.rs) on the same machine.
//!
//! One JSON object per line. On connecting, a client gets the current
//! [`Status`] and then every change. It may send commands (`{"cmd":"pause"}`,
//! see [`Command`]); the tray sends each on a connection of its own, since a
//! Windows pipe opened for blocking I/O can't write while a read waits.
//!
//! Where:
//! - Linux/macOS: a Unix socket only its owner can open. Under systemd it's in
//!   the unit's RuntimeDirectory (/run/tabdoor-<user>), else in
//!   $XDG_RUNTIME_DIR/tabdoor, else in the cache folder ([`socket_candidates`]).
//! - Windows: the named pipe `\\.\pipe\tabdoor-agent-<profile>`, open to SYSTEM,
//!   Administrators and interactive users (the people at this computer). It
//!   never carries the connect link there: the service keeps the key from
//!   non-administrators.

use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::sync::{mpsc, watch};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    #[default]
    Connecting,
    Online,
    /// The service can't be reached; `Status::error` says why.
    Offline,
    /// Sharing stopped from the tray: not connected to the service at all.
    Paused,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Viewer {
    /// Who connected: the account member's name, or "link".
    pub who: String,
    /// Unix time it started.
    pub since: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Status {
    pub state: State,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewer: Option<Viewer>,
    /// Everyone connected, longest first (`viewer` is the latest).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub viewers: Vec<Viewer>,
    #[serde(default)]
    pub version: String,
    /// The connect link (Unix only: the socket is the user's own).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Command {
    /// End the current viewer's session.
    Disconnect,
    /// Stop sharing (also across restarts) until `Resume`.
    Pause,
    Resume,
}

#[derive(Deserialize)]
struct Line {
    cmd: Command,
}

/// The agent's side of the status: every change goes to connected trays.
#[derive(Clone)]
pub struct Publisher(Arc<watch::Sender<Status>>);

impl Status {
    pub fn set_viewers(&mut self, mut viewers: Vec<Viewer>) {
        viewers.sort_by_key(|v| v.since);
        self.viewer = viewers.last().cloned();
        self.viewers = viewers;
    }
}

impl Publisher {
    pub fn set(&self, f: impl FnOnce(&mut Status)) {
        self.0.send_if_modified(|s| {
            let before = s.clone();
            f(s);
            *s != before
        });
    }
}

/// Starts listening (in the background; a failure is logged and the agent
/// runs on without a tray). Commands from trays arrive on the receiver.
pub fn serve(profile: &str, initial: Status) -> (Publisher, mpsc::UnboundedReceiver<Command>) {
    let (status, _) = watch::channel(initial);
    let status = Arc::new(status);
    let (tx, commands) = mpsc::unbounded_channel();
    let st = status.clone();
    let profile = profile.to_string();
    tokio::spawn(async move {
        if let Err(e) = listen(&profile, st, tx).await {
            tracing::warn!("tray channel: {e:#}");
        }
    });
    (Publisher(status), commands)
}

/// Serves one client: status out, commands in, until either side closes.
async fn client<S>(stream: S, status: Arc<watch::Sender<Status>>, tx: mpsc::UnboundedSender<Command>)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + 'static,
{
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let (r, mut w) = tokio::io::split(stream);
    let mut lines = BufReader::new(r).lines();
    let mut rx = status.subscribe();
    loop {
        let s = rx.borrow_and_update().clone();
        let mut out = serde_json::to_string(&s).unwrap_or_default();
        out.push('\n');
        if w.write_all(out.as_bytes()).await.is_err() {
            return;
        }
        loop {
            tokio::select! {
                changed = rx.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    break;
                }
                line = lines.next_line() => match line {
                    Ok(Some(l)) => match serde_json::from_str::<Line>(&l) {
                        Ok(Line { cmd }) => {
                            tracing::info!("tray: {cmd:?}");
                            let _ = tx.send(cmd);
                        }
                        Err(_) => tracing::debug!("tray channel: ignoring {l:?}"),
                    },
                    _ => return,
                },
            }
        }
    }
}

#[cfg(unix)]
async fn listen(profile: &str, status: Arc<watch::Sender<Status>>, tx: mpsc::UnboundedSender<Command>) -> anyhow::Result<()> {
    use anyhow::Context;
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    let path = socket_path(profile)?;
    let dir = path.parent().context("socket folder")?;
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    // A socket left by an earlier run.
    let _ = std::fs::remove_file(&path);
    let listener = tokio::net::UnixListener::bind(&path).with_context(|| format!("listen on {}", path.display()))?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    tracing::info!("tray channel: {}", path.display());
    loop {
        let (stream, _) = listener.accept().await?;
        // Only the agent's own user (the socket's mode already says so; this
        // also covers folders others can enter).
        let own = stream.peer_cred().is_ok_and(|c| c.uid() == current_uid());
        if !own {
            continue;
        }
        tokio::spawn(client(stream, status.clone(), tx.clone()));
    }
}

#[cfg(unix)]
pub fn current_uid() -> u32 {
    extern "C" {
        fn getuid() -> u32;
    }
    // SAFETY: getuid has no preconditions.
    unsafe { getuid() }
}

/// Where the agent listens.
#[cfg(unix)]
fn socket_path(profile: &str) -> anyhow::Result<std::path::PathBuf> {
    let name = format!("{profile}.sock");
    // systemd: RuntimeDirectory= in tabdoor-agent@.service.
    if let Some(d) = std::env::var_os("RUNTIME_DIRECTORY").map(std::path::PathBuf::from).filter(|p| p.is_absolute()) {
        return Ok(d.join(name));
    }
    if let Some(d) = std::env::var_os("XDG_RUNTIME_DIR").map(std::path::PathBuf::from).filter(|p| p.is_absolute()) {
        return Ok(d.join(crate::platform::dirs::APP).join(name));
    }
    Ok(crate::platform::dirs::app(&crate::platform::dirs::cache()?).join(name))
}

/// Where the tray looks, in order (it can't know which the agent used); the
/// last ones are those of an agent installed before the rename to Tabdoor.
#[cfg(unix)]
pub fn socket_candidates(profile: &str) -> Vec<std::path::PathBuf> {
    let name = format!("{profile}.sock");
    use crate::platform::dirs::{APP, OLD_APP};
    [APP, OLD_APP].iter().flat_map(|app| candidates_for(app, &name)).collect()
}

#[cfg(unix)]
fn candidates_for(app: &str, name: &str) -> Vec<std::path::PathBuf> {
    let mut v = Vec::new();
    if let Some(user) = std::env::var("USER").ok().or_else(|| std::env::var("LOGNAME").ok()).filter(|u| !u.is_empty() && !u.contains('/')) {
        v.push(std::path::PathBuf::from(format!("/run/{app}-{user}")).join(name));
    }
    if let Some(d) = std::env::var_os("XDG_RUNTIME_DIR").map(std::path::PathBuf::from).filter(|p| p.is_absolute()) {
        v.push(d.join(app).join(name));
    }
    if let Ok(d) = crate::platform::dirs::cache() {
        v.push(d.join(app).join(name));
    }
    v
}

#[cfg(windows)]
pub fn pipe_name(profile: &str) -> String {
    format!(r"\\.\pipe\{}-{profile}", crate::platform::windows::service::service_name())
}

#[cfg(windows)]
async fn listen(profile: &str, status: Arc<watch::Sender<Status>>, tx: mpsc::UnboundedSender<Command>) -> anyhow::Result<()> {
    use anyhow::Context;
    use tokio::net::windows::named_pipe::ServerOptions;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
    use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;

    let name = pipe_name(profile);
    // SYSTEM and Administrators: full; interactive users: read and write.
    let sddl: Vec<u16> = "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;IU)".encode_utf16().chain([0]).collect();
    struct Sd(*mut core::ffi::c_void);
    // SAFETY: the descriptor is only read, by CreateNamedPipe.
    unsafe impl Send for Sd {}
    unsafe impl Sync for Sd {}
    impl Sd {
        // A method, so closures capture the whole (Send) Sd, not the pointer.
        fn ptr(&self) -> *mut core::ffi::c_void {
            self.0
        }
    }
    impl Drop for Sd {
        fn drop(&mut self) {
            // SAFETY: allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
            unsafe { LocalFree(self.0) };
        }
    }
    let sd = {
        let mut sd = std::ptr::null_mut();
        // SAFETY: sddl is NUL-terminated; sd receives a LocalAlloc'd descriptor,
        // freed below, after the last pipe instance that uses it.
        if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, std::ptr::null_mut()) } == 0 {
            anyhow::bail!("pipe security descriptor: {}", std::io::Error::last_os_error());
        }
        Sd(sd)
    };
    let create = |first: bool| {
        let mut attrs = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: sd.ptr(), bInheritHandle: 0 };
        // SAFETY: attrs is a valid SECURITY_ATTRIBUTES for the call, and its
        // descriptor outlives it.
        unsafe { ServerOptions::new().first_pipe_instance(first).create_with_security_attributes_raw(&name, &mut attrs as *mut _ as *mut _) }
    };
    let mut server = create(true).with_context(|| format!("create {name}"))?;
    tracing::info!("tray channel: {name}");
    loop {
        server.connect().await?;
        let connected = server;
        server = create(false)?;
        tokio::spawn(client(connected, status.clone(), tx.clone()));
    }
}

#[cfg(not(any(unix, windows)))]
async fn listen(_: &str, _: Arc<watch::Sender<Status>>, _: mpsc::UnboundedSender<Command>) -> anyhow::Result<()> {
    anyhow::bail!("not supported on this OS")
}
