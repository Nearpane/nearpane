//! `tabdoor-agent status`: how the agent on this machine is doing, in words.
//!
//! What it's doing comes from the running agent over its local channel
//! (src/ipc.rs); whether it's installed, and running at all, from the
//! system's service manager; the service's address and account from the
//! config, where this user may read it. The connect link is never printed: it
//! grants full access, and people paste this output into bug reports.
//!
//! Exits with 0 only when the agent is online, so scripts can use it.

use crate::config::Config;
use crate::ipc::{State, Status};
use anyhow::Result;
use std::fmt::Write as _;
use std::path::Path;

/// The installed service, as the system sees it.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Service {
    NotInstalled,
    Running,
    /// It keeps failing and being started again.
    #[cfg_attr(windows, allow(dead_code))]
    Restarting,
    Stopped,
}

/// The parts of the config worth showing.
struct Desktop {
    id: String,
    web_url: String,
    account: Option<String>,
    link_only: bool,
}

struct Report {
    service: Service,
    starts_with_machine: bool,
    /// None: no running agent answered.
    agent: Option<Status>,
    desktop: Option<Desktop>,
}

/// Commands to suggest, for this OS and install.
struct Hints {
    link: String,
    start: String,
    restart: String,
    logs: String,
    uninstall: String,
}

pub fn run(profile: &str, config: &Path, user: Option<String>, json: bool) -> Result<()> {
    #[cfg(target_os = "linux")]
    if let Some(code) = linux::as_the_agents_user(profile, user.as_deref(), json)? {
        std::process::exit(code);
    }
    #[cfg(not(target_os = "linux"))]
    if user.is_some() {
        anyhow::bail!("--user is for Linux");
    }

    // Installs always use the "prod" profile; others are run by hand.
    let (service, starts_with_machine) = if profile == "prod" { service() } else { (Service::NotInstalled, false) };
    let report = Report {
        service,
        starts_with_machine,
        agent: crate::tray::query(profile).ok(),
        // Unreadable is normal: on Windows only administrators may.
        desktop: Config::load(config).ok().map(|c| Desktop {
            id: c.device_id,
            web_url: c.web_url,
            account: c.account.map(|a| a.workspace),
            link_only: c.link_only,
        }),
    };
    if json {
        println!("{}", serde_json::to_string_pretty(&report.json())?);
    } else {
        use std::io::IsTerminal;
        let color = cfg!(unix) && std::io::stdout().is_terminal() && std::env::var_os("NO_COLOR").is_none();
        print!("{}", report.text(&hints(), now(), color));
        #[cfg(target_os = "linux")]
        if report.service == Service::NotInstalled && report.agent.is_none() {
            linux::point_to_other_installs();
        }
    }
    std::process::exit(if report.online() { 0 } else { 1 });
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

const GREEN: &str = "32";
const YELLOW: &str = "33";
const RED: &str = "31";
const GREY: &str = "90";

impl Report {
    fn online(&self) -> bool {
        self.agent.as_ref().is_some_and(|a| a.state == State::Online)
    }

    /// The state in one line, and its color.
    fn headline(&self) -> (&'static str, &'static str) {
        match (&self.agent, self.service) {
            (Some(a), _) => match a.state {
                State::Online if !a.viewers.is_empty() => (GREEN, "Online, being viewed"),
                State::Online => (GREEN, "Online, ready for connections"),
                State::Connecting => (YELLOW, "Connecting to the service…"),
                State::Offline => (RED, "Offline: can't reach the service (retrying)"),
                State::Paused => (YELLOW, "Paused: sharing was stopped from the tray icon"),
            },
            (None, Service::Running) => (YELLOW, "Starting: the service runs, but doesn't answer yet"),
            (None, Service::Restarting) => (RED, "Failing: the service keeps stopping and restarting"),
            (None, Service::Stopped) => (RED, "Stopped: installed, but not running"),
            (None, Service::NotInstalled) => (GREY, "Not installed, and not running"),
        }
    }

    fn text(&self, hints: &Hints, now: u64, color: bool) -> String {
        let mut out = String::new();
        let (code, headline) = self.headline();
        if color {
            let _ = writeln!(out, "\x1b[{code}m●\x1b[0m Tabdoor agent: \x1b[1m{headline}\x1b[0m");
        } else {
            let _ = writeln!(out, "● Tabdoor agent: {headline}");
        }
        let mut row = |name: &str, value: &str| {
            let _ = writeln!(out, "  {name:<11}{value}");
        };
        if let Some(a) = &self.agent {
            if let Some(e) = &a.error {
                row("Reason", e);
            }
            for v in &a.viewers {
                let who = if v.who == "link" { "someone with the connect link" } else { &v.who };
                row("Viewer", &format!("{who}, for {}", ago(now.saturating_sub(v.since))));
            }
        }
        if self.agent.is_some() || self.service != Service::NotInstalled {
            if let Some(d) = &self.desktop {
                row("Service", &d.web_url);
                row("Account", &match (&d.account, d.link_only) {
                    (Some(w), false) => format!("{w} (its members can connect from the dashboard)"),
                    (Some(w), true) => format!("{w} (link only: the dashboard can't connect)"),
                    (None, _) => "none (only the connect link works)".to_string(),
                });
                row("Desktop id", &d.id);
            }
            if let Some(a) = &self.agent {
                row("Version", &a.version);
            }
            row("At startup", match (self.service, self.starts_with_machine) {
                (Service::NotInstalled, _) => "no (started by hand, not installed)",
                (_, true) => "starts by itself",
                (_, false) => "doesn't start by itself",
            });
        }

        let _ = writeln!(out);
        let mut row = |name: &str, value: &str| {
            let _ = writeln!(out, "  {name:<11}{value}");
        };
        if self.service == Service::NotInstalled {
            if self.agent.is_none() {
                row("Install", "use \"Add desktop\" in the dashboard; it shows the command");
            }
            return out;
        }
        match self.agent {
            Some(_) => {
                row("Link", &hints.link);
                row("Restart", &hints.restart);
            }
            None if self.service == Service::Stopped => row("Start", &hints.start),
            None => row("Restart", &hints.restart),
        }
        row("Logs", &hints.logs);
        row("Uninstall", &hints.uninstall);
        out
    }

    fn json(&self) -> serde_json::Value {
        let a = self.agent.as_ref();
        let d = self.desktop.as_ref();
        serde_json::json!({
            "state": a.map_or("stopped".into(), |a| serde_json::to_value(&a.state).unwrap_or_default()),
            "online": self.online(),
            "installed": self.service != Service::NotInstalled,
            "starts_with_machine": self.starts_with_machine,
            "error": a.and_then(|a| a.error.clone()),
            "viewers": a.map_or(vec![], |a| a.viewers.clone()),
            "version": a.map(|a| a.version.clone()),
            "desktop_id": d.map(|d| d.id.clone()),
            "service": d.map(|d| d.web_url.clone()),
            "account": d.and_then(|d| d.account.clone()),
            "link_only": d.map(|d| d.link_only),
        })
    }
}

fn ago(secs: u64) -> String {
    match secs {
        0..=59 => "less than a minute".into(),
        60..=3599 => format!("{} min", secs / 60),
        _ => format!("{} h {} min", secs / 3600, secs % 3600 / 60),
    }
}

/// Runs a system tool; its output if it succeeded.
#[cfg_attr(not(any(target_os = "linux", windows, target_os = "macos")), allow(dead_code))]
fn output(program: &str, args: &[&str]) -> Option<String> {
    let o = crate::platform::system_command(program).args(args).output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).into_owned())
}

#[cfg(target_os = "linux")]
use linux::{hints, service};

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use anyhow::{bail, Context};
    use std::os::unix::fs::MetadataExt;

    const UNITS: &str = "/etc/systemd/system";

    fn is_root() -> bool {
        std::fs::metadata("/proc/self").is_ok_and(|m| m.uid() == 0)
    }

    fn me() -> String {
        let name = std::env::var("USER").or_else(|_| std::env::var("LOGNAME")).unwrap_or_default();
        if name.is_empty() && is_root() { "root".into() } else { name }
    }

    /// Whom the agent is installed for (deploy/agent/install.sh makes a
    /// drop-in folder for each).
    fn installed_for(units: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(units)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| Some(user_of(e.file_name().to_str()?)?.to_string()))
            .collect();
        v.sort();
        v.dedup();
        v
    }

    /// The service's name, and the command's; the second is for installs from
    /// before the rename to Tabdoor.
    const NAMES: [&str; 2] = ["tabdoor-agent", "rdesk-agent"];

    /// The user in a drop-in folder's name, `tabdoor-agent@alice.service.d`.
    fn user_of(dropin: &str) -> Option<&str> {
        NAMES.iter().find_map(|n| dropin.strip_prefix(n)?.strip_prefix('@')?.strip_suffix(".service.d"))
    }

    /// What the agent installed for `user` is called.
    fn name_for(units: &Path, user: &str) -> &'static str {
        NAMES.into_iter().find(|n| units.join(format!("{n}@{user}.service.d")).is_dir()).unwrap_or(NAMES[0])
    }

    /// Root can't talk to the agent (its channel takes only its own user), so
    /// `sudo tabdoor-agent status` asks as that user. None: go on as we are.
    pub fn as_the_agents_user(profile: &str, user: Option<&str>, json: bool) -> Result<Option<i32>> {
        if !is_root() {
            match user {
                Some(u) if u != me() => bail!("to see {u}'s agent, use sudo"),
                _ => return Ok(None),
            }
        }
        let installed = installed_for(Path::new(UNITS));
        let sudo_user = std::env::var("SUDO_USER").ok().filter(|u| u != "root");
        let user = match (user, sudo_user) {
            (Some(u), _) => u.to_string(),
            (None, Some(u)) if installed.is_empty() || installed.contains(&u) => u,
            (None, _) if installed.len() == 1 => installed[0].clone(),
            (None, _) if installed.is_empty() => return Ok(None),
            (None, _) => bail!("installed for several users ({}); add --user <name>", installed.join(", ")),
        };
        if user == "root" {
            return Ok(None);
        }
        let entry = output("getent", &["passwd", &user]).with_context(|| format!("no such user: {user}"))?;
        let home = entry.trim().split(':').nth(5).context("no home folder")?;
        let exe = std::env::var_os("RDESK_BUNDLE").map_or_else(std::env::current_exe, |p| Ok(p.into()))?;
        let mut cmd = crate::platform::system_command("runuser");
        cmd.args(["-u", &user, "--", "env", "-u", "XDG_RUNTIME_DIR", "-u", "XDG_CONFIG_HOME", "-u", "XDG_CACHE_HOME"]);
        cmd.args([format!("HOME={home}"), format!("USER={user}"), format!("LOGNAME={user}")]);
        cmd.arg(exe).args(["--profile", profile, "status"]);
        if json {
            cmd.arg("--json");
        }
        // Not a folder the user may be barred from.
        let status = cmd.current_dir("/").status().context("run as the agent's user (runuser)")?;
        Ok(Some(status.code().unwrap_or(1)))
    }

    pub fn point_to_other_installs() {
        let others = installed_for(Path::new(UNITS));
        if !others.is_empty() {
            println!("  It is installed for: {} (sudo {} status --user {})", others.join(", "), name_for(Path::new(UNITS), &others[0]), others[0]);
        }
    }

    pub fn service() -> (Service, bool) {
        let user = me();
        let has_files = installed_for(Path::new(UNITS)).contains(&user);
        let out = output("systemctl", &["show", &format!("{}@{user}.service", name_for(Path::new(UNITS), &user)), "-p", "ActiveState,UnitFileState"]);
        parse(has_files, &out.unwrap_or_default())
    }

    pub fn parse(has_files: bool, show: &str) -> (Service, bool) {
        let get = |k: &str| show.lines().find_map(|l| l.strip_prefix(k)?.strip_prefix('=')).unwrap_or_default();
        let enabled = get("UnitFileState") == "enabled";
        let service = match get("ActiveState") {
            "active" | "reloading" => Service::Running,
            // Restart=always: between two starts.
            "activating" => Service::Restarting,
            _ if has_files || enabled => Service::Stopped,
            _ => Service::NotInstalled,
        };
        (service, enabled)
    }

    pub fn hints() -> Hints {
        let user = me();
        let name = name_for(Path::new(UNITS), &user);
        let unit = format!("{name}@{user}");
        let which = if installed_for(Path::new(UNITS)).len() > 1 { format!(" --user {user}") } else { String::new() };
        Hints {
            link: format!("{name} link   (prints it; keep it secret)"),
            start: format!("sudo systemctl start {unit}"),
            restart: format!("sudo systemctl restart {unit}"),
            logs: format!("journalctl -u {unit} -e"),
            uninstall: format!("sudo {name} uninstall{which}"),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn reads_systemd() {
            assert_eq!(parse(true, "ActiveState=active\nUnitFileState=enabled\n"), (Service::Running, true));
            assert_eq!(parse(true, "UnitFileState=enabled\nActiveState=activating\n"), (Service::Restarting, true));
            assert_eq!(parse(true, "ActiveState=inactive\nUnitFileState=disabled\n"), (Service::Stopped, false));
            assert_eq!(parse(true, "ActiveState=failed\nUnitFileState=enabled\n"), (Service::Stopped, true));
            // The template alone (someone else's install), or no systemd.
            assert_eq!(parse(false, "ActiveState=inactive\nUnitFileState=disabled\n"), (Service::NotInstalled, false));
            assert_eq!(parse(false, ""), (Service::NotInstalled, false));
        }

        #[test]
        fn finds_installs() {
            let dir = std::env::temp_dir().join(format!("tabdoor-status-test-{}", std::process::id()));
            for d in ["tabdoor-agent@bob.service.d", "rdesk-agent@bob.service.d", "rdesk-agent@alice.service.d", "tabdoor-desktop@carol.service.d", "ssh.service.d"] {
                std::fs::create_dir_all(dir.join(d)).unwrap();
            }
            assert_eq!(installed_for(&dir), ["alice", "bob"]);
            assert_eq!(["alice", "bob", "dave"].map(|u| name_for(&dir, u)), ["rdesk-agent", "tabdoor-agent", "tabdoor-agent"]);
            std::fs::remove_dir_all(&dir).unwrap();
            assert!(installed_for(&dir).is_empty());
        }
    }
}

#[cfg(windows)]
fn service() -> (Service, bool) {
    let name = crate::platform::windows::service::service_name();
    // The state's name isn't translated, unlike the labels around it.
    let Some(q) = output("sc.exe", &["query", name]) else { return (Service::NotInstalled, false) };
    let auto = output("sc.exe", &["qc", name]).is_some_and(|c| c.contains("AUTO_START"));
    (if q.contains("RUNNING") { Service::Running } else { Service::Stopped }, auto)
}

#[cfg(windows)]
fn hints() -> Hints {
    // Not on PATH. `&` and quotes: for PowerShell.
    use crate::platform::windows::service::{app_name, service_name};
    let (app, name) = (app_name(), service_name());
    let exe = format!(r#"& "$env:ProgramFiles\{app}\{name}.exe""#);
    Hints {
        link: format!("{exe} link   (as Administrator; keep it secret)"),
        start: format!("Start-Service {name}   (as Administrator)"),
        restart: format!("Restart-Service {name}   (as Administrator)"),
        logs: format!(r"%ProgramData%\{app}\agent.log and service.log"),
        uninstall: format!("{exe} uninstall   (as Administrator)"),
    }
}

#[cfg(target_os = "macos")]
fn service() -> (Service, bool) {
    let label = crate::install::LABEL;
    let installed = crate::platform::dirs::home().is_ok_and(|h| h.join(format!("Library/LaunchAgents/{label}.plist")).exists());
    if !installed {
        return (Service::NotInstalled, false);
    }
    match output("launchctl", &["print", &format!("gui/{}/{label}", crate::ipc::current_uid())]) {
        Some(p) if p.contains("state = running") => (Service::Running, true),
        Some(_) => (Service::Restarting, true), // KeepAlive: between two starts
        None => (Service::Stopped, true),
    }
}

#[cfg(target_os = "macos")]
fn hints() -> Hints {
    let label = crate::install::LABEL;
    let exe = r#""$HOME/Library/Application Support/tabdoor/agent/tabdoor-agent""#;
    Hints {
        link: format!("{exe} link   (prints it; keep it secret)"),
        start: format!("launchctl bootstrap gui/$UID ~/Library/LaunchAgents/{label}.plist"),
        restart: format!("launchctl kickstart -k gui/$UID/{label}"),
        logs: "~/Library/Logs/tabdoor/agent.log".into(),
        uninstall: format!("{exe} uninstall"),
    }
}

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
fn service() -> (Service, bool) {
    (Service::NotInstalled, false)
}

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
fn hints() -> Hints {
    let s = String::new;
    Hints { link: s(), start: s(), restart: s(), logs: s(), uninstall: s() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::Viewer;

    fn hints() -> Hints {
        Hints { link: "LINK".into(), start: "START".into(), restart: "RESTART".into(), logs: "LOGS".into(), uninstall: "UNINSTALL".into() }
    }

    fn report(service: Service, agent: Option<Status>) -> Report {
        let desktop = Desktop { id: "dev1".into(), web_url: "https://tabdoor.example.com".into(), account: Some("Acme".into()), link_only: false };
        Report { service, starts_with_machine: true, agent, desktop: Some(desktop) }
    }

    #[test]
    fn online_with_viewers() {
        let viewer = |who: &str, since| Viewer { who: who.into(), since };
        let agent = Status {
            state: State::Online,
            viewers: vec![viewer("Ann", 1000), viewer("link", 4540)],
            link: Some("https://secret".into()),
            version: "0.1.0".into(),
            ..Default::default()
        };
        let r = report(Service::Running, Some(agent));
        let t = r.text(&hints(), 4600, false);
        assert!(t.starts_with("● Tabdoor agent: Online, being viewed\n"), "{t}");
        assert!(t.contains("Ann, for 1 h 0 min") && t.contains("someone with the connect link, for 1 min"), "{t}");
        assert!(t.contains("Acme") && t.contains("UNINSTALL") && t.contains("RESTART"), "{t}");
        assert!(r.online());
        // The link grants access: never in the output.
        assert!(!t.contains("secret") && !r.json().to_string().contains("secret"));
    }

    #[test]
    fn offline_says_why() {
        let agent = Status { state: State::Offline, error: Some("connection refused".into()), ..Default::default() };
        let r = report(Service::Running, Some(agent));
        let t = r.text(&hints(), 0, false);
        assert!(t.contains("Offline") && t.contains("connection refused"), "{t}");
        assert!(!r.online());
        assert_eq!(r.json()["state"], "offline");
    }

    #[test]
    fn not_running() {
        let stopped = report(Service::Stopped, None).text(&hints(), 0, false);
        assert!(stopped.contains("Stopped") && stopped.contains("START") && stopped.contains("UNINSTALL"), "{stopped}");
        let failing = report(Service::Restarting, None).text(&hints(), 0, false);
        assert!(failing.contains("Failing") && failing.contains("LOGS"), "{failing}");
        let none = report(Service::NotInstalled, None).text(&hints(), 0, false);
        assert!(none.contains("Not installed") && !none.contains("UNINSTALL"), "{none}");
    }
}
