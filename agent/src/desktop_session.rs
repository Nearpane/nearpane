//! Linux: a desktop session started on demand (`run --session-cmd`).
//!
//! On a display that is only there to be shared (a dummy Xorg), nobody sits at
//! a login screen, so the agent opens the desktop itself: when a browser has
//! signed in and no session runs, it starts the command (startxfce4, a script
//! around it, `systemctl --user start --wait …`), whose lifetime is the
//! session's. When it ends (the user logged out), the agent ends viewing with
//! "signed out", and ends what the session left behind (its process group);
//! the next connection starts a fresh one. The X server stays: the agent's
//! input, clipboard and cursor are bound to it, and an empty one costs little.
//!
//! The session outlives the agent (restarts, updates): a pid file lets the next
//! agent process find it, and follow it from there.

use anyhow::{bail, Context, Result};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Sent to viewers when the session ends; the browser offers to start a new one.
pub const SIGNED_OUT: &str = "signed out";
/// Sent instead when the command ends right after it started: it's broken, and
/// starting it again on every connection won't help.
pub const FAILED: &str = "the desktop session ended as it started";
/// A session shorter than this didn't really start.
const FAILED_WITHIN: Duration = Duration::from_secs(5);

enum Running {
    Child { child: Child, since: Instant },
    /// Started by an earlier agent process; told apart from a reused pid by
    /// its start time.
    Adopted { pid: u32, start: u64 },
}

pub struct DesktopSession {
    cmd: String,
    pidfile: PathBuf,
    running: Mutex<Option<Running>>,
}

impl DesktopSession {
    /// Follow (or later start) the session for `display`; `on_end` gets the
    /// reason to give viewers when it ends.
    pub fn new(cmd: String, display: &str, on_end: impl Fn(&'static str) + Send + 'static) -> Result<Arc<Self>> {
        if !cfg!(target_os = "linux") {
            bail!("--session-cmd is for Linux");
        }
        let dir = crate::platform::dirs::app(&crate::platform::dirs::cache()?);
        std::fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
        let name: String = display.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        let pidfile = dir.join(format!("desktop-session{name}.pid"));
        let adopted = read_pidfile(&pidfile).filter(|&(pid, start)| alive(pid, start));
        match adopted {
            Some((pid, _)) => tracing::info!("desktop session already running (pid {pid}); following it"),
            None => {
                let _ = std::fs::remove_file(&pidfile);
                tracing::info!("no desktop session yet; one starts when a browser connects");
            }
        }
        let me = Arc::new(Self { cmd, pidfile, running: Mutex::new(adopted.map(|(pid, start)| Running::Adopted { pid, start })) });
        let watch = me.clone();
        std::thread::Builder::new().name("desktop-session".into()).spawn(move || loop {
            std::thread::sleep(Duration::from_millis(500));
            if let Some((pid, quick)) = watch.ended() {
                end_group(pid);
                if quick {
                    tracing::error!("the desktop session ended right after it started; check {:?}", watch.cmd);
                    on_end(FAILED);
                } else {
                    tracing::info!("the desktop session ended (logged out)");
                    on_end(SIGNED_OUT);
                }
            }
        })?;
        Ok(me)
    }

    /// A session runs (false: signed out, or none started yet).
    pub fn running(&self) -> bool {
        self.running.lock().unwrap().is_some()
    }

    /// Start the session unless one runs; true if it was started now.
    pub fn ensure(&self) -> Result<bool> {
        let mut running = self.running.lock().unwrap();
        if running.is_some() {
            return Ok(false);
        }
        let mut cmd = Command::new("/bin/sh");
        cmd.arg("-c").arg(&self.cmd).stdin(Stdio::null());
        // Its own process group: what it leaves behind is ended with it, and
        // signals for the agent don't reach it.
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
        let child = cmd.spawn().with_context(|| format!("start {:?}", self.cmd))?;
        let pid = child.id();
        if let Some((start, _)) = stat(pid) {
            if let Err(e) = std::fs::write(&self.pidfile, format!("{pid} {start}\n")) {
                tracing::warn!("{}: {e}", self.pidfile.display());
            }
        }
        tracing::info!("desktop session started (pid {pid})");
        *running = Some(Running::Child { child, since: Instant::now() });
        Ok(true)
    }

    /// If the session has ended: its pid (its process group's id), and
    /// whether it ended right after starting.
    fn ended(&self) -> Option<(u32, bool)> {
        let mut running = self.running.lock().unwrap();
        let ended = match running.as_mut()? {
            Running::Child { child, since } => match child.try_wait() {
                Ok(None) => return None,
                _ => (child.id(), since.elapsed() < FAILED_WITHIN),
            },
            Running::Adopted { pid, start } => {
                if alive(*pid, *start) {
                    return None;
                }
                (*pid, false)
            }
        };
        *running = None;
        let _ = std::fs::remove_file(&self.pidfile);
        Some(ended)
    }
}

/// End what is left of the session's process group: apps that outlived it.
fn end_group(pgid: u32) {
    let signal = |sig: &str| {
        let _ = Command::new("kill").args([sig, "--", &format!("-{pgid}")]).stderr(Stdio::null()).status();
    };
    signal("-TERM");
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        let _ = Command::new("kill").args(["-KILL", "--", &format!("-{pgid}")]).stderr(Stdio::null()).status();
    });
}

fn read_pidfile(path: &std::path::Path) -> Option<(u32, u64)> {
    let s = std::fs::read_to_string(path).ok()?;
    let mut it = s.split_whitespace();
    Some((it.next()?.parse().ok()?, it.next()?.parse().ok()?))
}

/// Running (not a zombie), and the same process that started at `start`.
fn alive(pid: u32, start: u64) -> bool {
    stat(pid).is_some_and(|(s, state)| s == start && state != 'Z' && state != 'X')
}

/// A process's start time (clock ticks after boot) and state, from /proc.
fn stat(pid: u32) -> Option<(u64, char)> {
    let s = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The name (field 2) may hold spaces and parentheses; the rest follows the last ')'.
    let mut rest = s.get(s.rfind(')')? + 1..)?.split_whitespace();
    let state = rest.next()?.chars().next()?;
    // Field 22 (starttime) is the 20th after the state.
    Some((rest.nth(18)?.parse().ok()?, state))
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn own_process_is_alive() {
        let me = std::process::id();
        let (start, _) = stat(me).unwrap();
        assert!(alive(me, start));
        assert!(!alive(me, start + 1));
    }

    #[test]
    fn reads_pidfile() {
        let dir = std::env::temp_dir().join(format!("tabdoor-ds-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("p");
        std::fs::write(&f, "123 456\n").unwrap();
        assert_eq!(read_pidfile(&f), Some((123, 456)));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
