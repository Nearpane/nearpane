//! Remote actions from the dashboard (admins only; the server checks):
//! show a message, lock the screen, restart the agent, restart the computer.
//! `available` lists what this platform and install can do, so the dashboard
//! only offers those.

use anyhow::{bail, Result};

pub const MESSAGE: &str = "message";
pub const LOCK: &str = "lock";
pub const RESTART_AGENT: &str = "restart-agent";
pub const REBOOT: &str = "reboot";

/// What this agent can do.
pub fn available() -> Vec<&'static str> {
    let mut a = vec![MESSAGE, LOCK];
    // Restarting means exiting; only when something starts us again.
    if crate::update::supervised() {
        a.push(RESTART_AGENT);
    }
    // Linux agents run as the desktop user, who can't restart the machine.
    if cfg!(windows) && crate::update::supervised() {
        a.push(REBOOT);
    }
    a
}

/// Run an action (blocking). `from` is who asked, for the message title.
/// RESTART_AGENT is handled by the caller (it has to answer first).
pub fn run(action: &str, text: &str, from: &str) -> Result<()> {
    match action {
        MESSAGE => message(from, text),
        LOCK => lock(),
        REBOOT => reboot(from),
        _ => bail!("this agent can't do {action:?}"),
    }
}

#[cfg(target_os = "linux")]
fn message(from: &str, text: &str) -> Result<()> {
    use crate::platform::system_command;
    let title = format!("Message from {from}");
    // A desktop notification needs the user's session bus; under systemd the
    // agent isn't in the session, but the bus lives at a known place.
    let bus = std::env::var("DBUS_SESSION_BUS_ADDRESS")
        .ok()
        .or_else(|| uid().map(|u| format!("unix:path=/run/user/{u}/bus")).filter(|a| std::path::Path::new(&a[10..]).exists()));
    let mut notify = system_command("notify-send");
    notify.args(["--urgency=critical", "--app-name=Tabdoor", &title, text]);
    if let Some(bus) = &bus {
        notify.env("DBUS_SESSION_BUS_ADDRESS", bus);
    }
    if notify.output().is_ok_and(|o| o.status.success()) {
        return Ok(());
    }
    // No notification daemon: a dialog, left open until dismissed.
    for (program, args) in [
        ("zenity", vec!["--info".to_string(), format!("--title={title}"), format!("--text={text}"), "--no-markup".into()]),
        ("xmessage", vec!["-center".into(), format!("{title}:\n\n{text}")]),
    ] {
        if system_command(program).args(&args).spawn().is_ok() {
            return Ok(());
        }
    }
    bail!("no way to show a message on this desktop (install libnotify-bin, zenity or x11-utils)")
}

#[cfg(target_os = "linux")]
fn uid() -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata("/proc/self").ok().map(|m| m.uid())
}

#[cfg(target_os = "linux")]
fn lock() -> Result<()> {
    use crate::platform::system_command;
    let display = std::env::var("DISPLAY").unwrap_or_default();
    // The agent runs as a service, outside the desktop session: lockers find
    // their daemon on the session's bus, which only the session's processes know.
    let session = session_env(&display);
    let run = |args: &[&str]| {
        let mut cmd = system_command(args[0]);
        cmd.args(&args[1..]);
        if let Some(bus) = &session.bus {
            cmd.env("DBUS_SESSION_BUS_ADDRESS", bus);
        }
        cmd.output().is_ok_and(|o| o.status.success())
    };
    // Lockers that fail when nothing locked (no daemon running, say).
    let lockers: [&[&str]; 5] = [
        &["xfce4-screensaver-command", "--lock"],
        &["light-locker-command", "--lock"],
        &["xscreensaver-command", "-lock"],
        &["gnome-screensaver-command", "--lock"],
        &["xflock4"],
    ];
    if lockers.iter().any(|cmd| run(cmd)) {
        return Ok(());
    }
    // logind asks the desktop to lock, and succeeds whether or not anything
    // listens; desktops that lock on it (GNOME, KDE) say so in LockedHint.
    // Lock exactly the session showing our display: a bare `loginctl
    // lock-session` from a service picks the user's main one, maybe another.
    if let Some(id) = session.id.or_else(|| session_for_display(&display)) {
        if run(&["loginctl", "lock-session", &id]) && locked_within(&id, std::time::Duration::from_secs(3)) {
            return Ok(());
        }
    }
    bail!("no screen locker answered on display {display} (install xfce4-screensaver or xscreensaver)")
}

/// Whether logind reports session `id` locked, within `wait`.
#[cfg(target_os = "linux")]
fn locked_within(id: &str, wait: std::time::Duration) -> bool {
    use crate::platform::system_command;
    let until = std::time::Instant::now() + wait;
    loop {
        let locked = system_command("loginctl")
            .args(["show-session", id, "-p", "LockedHint", "--value"])
            .output()
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "yes");
        if locked || std::time::Instant::now() >= until {
            return locked;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

/// What the desktop session on a display knows that a service doesn't.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Default, PartialEq)]
struct SessionEnv {
    /// Its logind session (XDG_SESSION_ID).
    id: Option<String>,
    /// Its D-Bus session bus (DBUS_SESSION_BUS_ADDRESS).
    bus: Option<String>,
}

/// Read from the environment of this user's processes on `display` (the
/// session's own, such as xfce4-session; each process only sees its owner's).
#[cfg(target_os = "linux")]
fn session_env(display: &str) -> SessionEnv {
    use std::os::unix::fs::MetadataExt;
    let (Some(me), Ok(dir)) = (uid(), std::fs::read_dir("/proc")) else { return SessionEnv::default() };
    let mut found = SessionEnv::default();
    for entry in dir.flatten() {
        let name = entry.file_name();
        let Some(pid) = name.to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
        if pid == std::process::id() || !entry.metadata().is_ok_and(|m| m.uid() == me) {
            continue;
        }
        let Ok(environ) = std::fs::read(entry.path().join("environ")) else { continue };
        let Some(s) = session_vars(&environ, display) else { continue };
        if s.id.is_some() && s.bus.is_some() {
            return s;
        }
        found.id = found.id.or(s.id);
        found.bus = found.bus.or(s.bus);
    }
    found
}

/// A process environment (/proc/PID/environ) on `display`: its session's
/// id and bus. None for one on another display, or none.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn session_vars(environ: &[u8], display: &str) -> Option<SessionEnv> {
    let base = |d: &str| d.split('.').next().unwrap_or(d).to_string(); // ":0.0" -> ":0"
    let mut on_display = false;
    let mut s = SessionEnv::default();
    for var in environ.split(|&b| b == 0) {
        let var = String::from_utf8_lossy(var);
        let Some((k, v)) = var.split_once('=') else { continue };
        match k {
            "DISPLAY" => on_display = !v.is_empty() && base(v) == base(display),
            "XDG_SESSION_ID" if !v.is_empty() => s.id = Some(v.to_string()),
            "DBUS_SESSION_BUS_ADDRESS" if !v.is_empty() => s.bus = Some(v.to_string()),
            _ => {}
        }
    }
    on_display.then_some(s)
}

/// The logind session (of this user) whose X display is `display`.
#[cfg(target_os = "linux")]
fn session_for_display(display: &str) -> Option<String> {
    use crate::platform::system_command;
    let base = |d: &str| d.split('.').next().unwrap_or(d).to_string(); // ":0.0" -> ":0"
    let want = base(display);
    let list = system_command("loginctl").args(["list-sessions", "--no-legend"]).output().ok()?;
    let me = uid()?.to_string();
    String::from_utf8_lossy(&list.stdout)
        .lines()
        .filter_map(|l| {
            let mut f = l.split_whitespace();
            Some((f.next()?.to_string(), f.next()?.to_string()))
        })
        .filter(|(_, uid)| *uid == me)
        .map(|(id, _)| id)
        .find(|id| {
            system_command("loginctl")
                .args(["show-session", id, "-p", "Display", "--value"])
                .output()
                .is_ok_and(|o| base(String::from_utf8_lossy(&o.stdout).trim()) == want)
        })
}

#[cfg(target_os = "linux")]
fn reboot(_from: &str) -> Result<()> {
    bail!("the Linux agent runs without the rights to restart the computer")
}

#[cfg(windows)]
fn message(from: &str, text: &str) -> Result<()> {
    crate::platform::windows::session::show_message(&format!("Message from {from}"), text)
}

#[cfg(windows)]
fn lock() -> Result<()> {
    crate::platform::windows::session::lock()
}

#[cfg(windows)]
fn reboot(from: &str) -> Result<()> {
    crate::platform::windows::session::reboot(&format!("Restart requested by {from} (Tabdoor)"))
}

#[cfg(target_os = "macos")]
fn message(from: &str, text: &str) -> Result<()> {
    // A dialog that stays until dismissed; the texts go in as arguments, never as script.
    std::process::Command::new("osascript")
        .args([
            "-e",
            "on run argv",
            "-e",
            "display dialog (item 2 of argv) with title (item 1 of argv) buttons {\"OK\"} default button 1 with icon note giving up after 3600",
            "-e",
            "end run",
        ])
        .arg(format!("Message from {from}"))
        .arg(text)
        .spawn()
        .map(|_| ())
        .map_err(|e| anyhow::anyhow!("showing the message (osascript): {e}"))
}

#[cfg(target_os = "macos")]
fn lock() -> Result<()> {
    crate::platform::macos::lock_screen()
}

#[cfg(target_os = "macos")]
fn reboot(_from: &str) -> Result<()> {
    bail!("the macOS agent runs without the rights to restart the computer")
}

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
fn message(_: &str, _: &str) -> Result<()> {
    bail!("not supported on this platform")
}
#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
fn lock() -> Result<()> {
    bail!("not supported on this platform")
}
#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
fn reboot(_: &str) -> Result<()> {
    bail!("not supported on this platform")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_vars_reads_the_session_on_our_display() {
        let env = b"HOME=/home/u\0DISPLAY=:0.0\0XDG_SESSION_ID=c4\0DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-x\0";
        assert_eq!(
            session_vars(env, ":0"),
            Some(SessionEnv { id: Some("c4".into()), bus: Some("unix:path=/tmp/dbus-x".into()) })
        );
        // Another display, or none: not ours.
        assert_eq!(session_vars(env, ":1"), None);
        assert_eq!(session_vars(b"XDG_SESSION_ID=c4\0", ":0"), None);
        assert_eq!(session_vars(b"DISPLAY=\0", ""), None);
        // On our display without a session (the agent's own children): empty.
        assert_eq!(session_vars(b"DISPLAY=:0\0XDG_SESSION_ID=\0", ":0"), Some(SessionEnv::default()));
    }
}
