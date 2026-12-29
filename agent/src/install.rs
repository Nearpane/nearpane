//! `tabdoor-agent install` / `uninstall`: the agent installs itself, so users
//! need only this one file (the single-file build on Linux).
//!
//! Linux: the installer (deploy/agent/install.sh) and its systemd units and
//! X config are built into the binary; they're written to a private temporary
//! folder and the script runs from there with this file as `--binary`. When
//! started through the single-file launcher, "this file" is the launcher's
//! own (`RDESK_BUNDLE`), not the unpacked agent inside it.
//! Windows: runs install.ps1 from the package folder next to the exe.
//! macOS: copies itself to ~/Library/Application Support/tabdoor/agent and
//! registers a LaunchAgent (no sudo: the agent runs as the signed-in user).

use anyhow::{bail, Context, Result};
use std::path::PathBuf;

#[derive(clap::Args)]
pub struct Opts {
    /// Linux: the user whose desktop is shared (default: the one running sudo).
    #[arg(long)]
    user: Option<String>,
    /// Linux: also install a headless X server + XFCE (for servers without a desktop).
    #[arg(long)]
    desktop: bool,
    /// Service URL, if this build has none built in (wss://tabdoor.example.com).
    #[arg(long)]
    signal: Option<String>,
    /// The service's own CA root certificate (server installed with --lan).
    #[arg(long)]
    ca_file: Option<PathBuf>,
    /// One-time token from the dashboard ("Add desktop"): adds this desktop
    /// to that account. Works on an existing install too.
    #[arg(long)]
    token: Option<String>,
    /// Don't start the tray icon at login (`tabdoor-agent tray`); the agent
    /// still runs as a service. For servers and people who don't want it.
    #[arg(long)]
    no_tray: bool,
}

#[cfg(target_os = "linux")]
const FILES: &[(&str, &str, u32)] = &[
    ("install.sh", include_str!("../../deploy/agent/install.sh"), 0o755),
    ("xorg-dummy.conf", include_str!("../../deploy/agent/xorg-dummy.conf"), 0o644),
    ("desktop/session.sh", include_str!("../../deploy/agent/desktop/session.sh"), 0o755),
    ("desktop/single-instance", include_str!("../../deploy/agent/desktop/single-instance"), 0o755),
    ("systemd/tabdoor-agent@.service", include_str!("../../deploy/agent/systemd/tabdoor-agent@.service"), 0o644),
    ("systemd/tabdoor-desktop@.service", include_str!("../../deploy/agent/systemd/tabdoor-desktop@.service"), 0o644),
    ("systemd/tabdoor-xorg.service", include_str!("../../deploy/agent/systemd/tabdoor-xorg.service"), 0o644),
];

/// The file to install: the single-file bundle if we run from one.
#[cfg_attr(windows, allow(dead_code))]
fn this_file() -> Result<PathBuf> {
    match std::env::var_os("RDESK_BUNDLE") {
        Some(p) => Ok(PathBuf::from(p)),
        None => std::env::current_exe().context("can't find my own file"),
    }
}

pub fn install(o: Opts) -> Result<()> {
    run(None, o)
}

/// What to remove: `run`'s first argument (None: install).
struct Uninstall {
    /// The device id and key too.
    purge: bool,
}

pub fn uninstall(user: Option<String>, purge: bool) -> Result<()> {
    run(Some(Uninstall { purge }), Opts { user, desktop: false, signal: None, ca_file: None, token: None, no_tray: false })
}

#[cfg(target_os = "linux")]
fn run(uninstall: Option<Uninstall>, o: Opts) -> Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    if std::fs::metadata("/proc/self")?.uid() != 0 {
        bail!("run it as root: sudo {} {}", this_file()?.display(), if uninstall.is_some() { "uninstall" } else { "install" });
    }
    let dir = std::env::temp_dir().join(format!("tabdoor-install-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir(&dir)?;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
    let result = (|| -> Result<std::process::ExitStatus> {
        for (name, text, mode) in FILES {
            let path = dir.join(name);
            std::fs::create_dir_all(path.parent().unwrap())?;
            std::fs::write(&path, text)?;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(*mode))?;
        }
        // System programs (apt-get, systemctl, …) must not see the bundle's libraries.
        let mut cmd = crate::platform::system_command("bash");
        cmd.arg(dir.join("install.sh"));
        if let Some(u) = &uninstall {
            cmd.arg("--uninstall");
            if u.purge {
                cmd.arg("--purge");
            }
        } else {
            cmd.arg("--binary").arg(this_file()?);
        }
        if let Some(u) = &o.user {
            cmd.args(["--user", u]);
        }
        if o.desktop {
            cmd.arg("--desktop");
        }
        if let Some(s) = &o.signal {
            cmd.args(["--signal", s]);
        }
        if let Some(ca) = &o.ca_file {
            cmd.arg("--ca-file").arg(std::path::absolute(ca)?);
        }
        if let Some(t) = &o.token {
            cmd.args(["--token", t]);
        }
        if o.no_tray {
            cmd.arg("--no-tray");
        }
        cmd.status().context("run the installer (bash)")
    })();
    let _ = std::fs::remove_dir_all(&dir);
    let status = result?;
    if !status.success() {
        bail!("installer failed ({status})");
    }
    Ok(())
}

#[cfg(windows)]
fn run(uninstall: Option<Uninstall>, o: Opts) -> Result<()> {
    let exe = std::env::current_exe()?;
    let script = exe.with_file_name("install.ps1");
    if !script.exists() {
        bail!("{} not found; run this from the unzipped package", script.display());
    }
    if o.user.is_some() || o.desktop {
        tracing::warn!("--user and --desktop are for Linux; Windows installs for the signed-in user");
    }
    let mut cmd = std::process::Command::new("powershell");
    cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]).arg(&script);
    if let Some(u) = &uninstall {
        cmd.arg("-Uninstall");
        if u.purge {
            cmd.arg("-Purge");
        }
    }
    if let Some(s) = &o.signal {
        cmd.args(["-SignalUrl", s]);
    }
    if let Some(ca) = &o.ca_file {
        cmd.arg("-CaFile").arg(std::path::absolute(ca)?);
    }
    if let Some(t) = &o.token {
        cmd.args(["-Token", t]);
    }
    if o.no_tray {
        cmd.arg("-NoTray");
    }
    let status = cmd.status().context("run install.ps1")?;
    if !status.success() {
        bail!("installer failed ({status})");
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub const LABEL: &str = "com.tabdoor.agent";
/// Its name before the rename to Tabdoor.
#[cfg(target_os = "macos")]
pub const OLD_LABEL: &str = "com.rdesk.agent";

#[cfg(target_os = "macos")]
fn run(uninstall: Option<Uninstall>, o: Opts) -> Result<()> {
    use std::process::Command;
    if std::env::var("USER").as_deref() == Ok("root") {
        bail!("run it as the user whose screen is shared, without sudo");
    }
    if o.user.is_some() || o.desktop {
        tracing::warn!("--user and --desktop are for Linux; macOS installs for the signed-in user");
    }
    // No tray icon on macOS yet, so nothing to leave out.
    let _ = o.no_tray;
    let home = crate::platform::dirs::home()?;
    let dir = home.join("Library/Application Support/tabdoor/agent");
    let plist = home.join(format!("Library/LaunchAgents/{LABEL}.plist"));
    let logs = home.join("Library/Logs/tabdoor");
    // SAFETY: getuid has no preconditions.
    let domain = format!("gui/{}", unsafe { libc_getuid() });
    // Stop a running copy (fine if there is none).
    let _ = Command::new("launchctl").args(["bootout", &format!("{domain}/{LABEL}")]).output();

    // An install from before the rename to Tabdoor: remove it, except for its
    // settings (device id, key and account), which move to the new folder.
    let _ = Command::new("launchctl").args(["bootout", &format!("{domain}/{OLD_LABEL}")]).output();
    let support = home.join("Library/Application Support");
    let old = |p: &str| home.join(p).join(crate::platform::dirs::OLD_APP);
    let _ = std::fs::remove_file(home.join(format!("Library/LaunchAgents/{OLD_LABEL}.plist")));
    for d in [old("Library/Application Support").join("agent"), old("Library/Caches"), old("Library/Logs")] {
        let _ = std::fs::remove_dir_all(d);
    }
    let (from, to) = (old("Library/Application Support").join("prod.json"), support.join(crate::platform::dirs::APP).join("prod.json"));
    if from.exists() && !to.exists() {
        std::fs::create_dir_all(to.parent().unwrap())?;
        std::fs::rename(&from, &to).context("take over the settings")?;
    }

    if let Some(u) = uninstall {
        let _ = std::fs::remove_file(&plist);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(home.join("Library/Caches/tabdoor"));
        let _ = std::fs::remove_dir_all(&logs);
        let config = crate::config::Config::path_for("prod")?;
        if u.purge {
            let _ = std::fs::remove_file(&config);
            let _ = std::fs::remove_file(config.with_extension("transport.json"));
            println!("Removed, with the device id and key.");
        } else {
            println!("Removed. The device id and key are kept in {}, for installing again (uninstall --purge deletes them).", config.display());
        }
        println!("The desktop stays in your dashboard, offline, until you remove it there.");
        return Ok(());
    }

    // The agent, and the GStreamer it came with (a package's lib/), if any.
    let exe = this_file()?;
    let src = exe.parent().context("agent folder")?;
    std::fs::create_dir_all(&dir)?;
    let installed = dir.join("tabdoor-agent");
    if exe != installed {
        std::fs::copy(&exe, &installed).context("copy the agent")?;
        if src.join("lib").is_dir() {
            let _ = std::fs::remove_dir_all(dir.join("lib"));
            copy_dir(&src.join("lib"), &dir.join("lib"))?;
        }
    }
    std::fs::create_dir_all(&logs)?;

    // Device id, key and account, like the other installers.
    let config = crate::config::Config::path_for("prod")?;
    let agent = |args: &[&std::ffi::OsStr]| -> Result<()> {
        let status = Command::new(&installed).args(["--profile", "prod"]).args(args).stdout(std::process::Stdio::null()).status()?;
        if !status.success() {
            bail!("tabdoor-agent {:?} failed", args);
        }
        Ok(())
    };
    let ca = o.ca_file.as_ref().map(std::path::absolute).transpose()?;
    if !config.exists() {
        let mut args: Vec<std::ffi::OsString> = vec!["init".into()];
        if let Some(s) = &o.signal {
            args.extend(["--signal-url".into(), s.into()]);
        }
        if let Some(c) = &ca {
            args.extend(["--ca-file".into(), c.into()]);
        }
        if let Some(t) = &o.token {
            args.extend(["--token".into(), t.into()]);
        }
        agent(&args.iter().map(|a| a.as_os_str()).collect::<Vec<_>>())?;
    } else {
        if let Some(c) = &ca {
            agent(&["trust-ca".as_ref(), c.as_os_str()])?;
        }
        if let Some(t) = &o.token {
            agent(&["enroll".as_ref(), t.as_ref()])?;
        }
    }

    // Start at login, restart if it stops; in the user's GUI session, so it
    // can see the screen.
    let xml = |s: &std::path::Path| s.display().to_string().replace('&', "&amp;").replace('<', "&lt;");
    std::fs::create_dir_all(plist.parent().unwrap())?;
    std::fs::write(
        &plist,
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{exe}</string>
    <string>--profile</string><string>prod</string>
    <string>--log-file</string><string>{log}</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict>
</plist>
"#,
            exe = xml(&installed),
            log = xml(&logs.join("agent.log")),
        ),
    )?;
    let status = Command::new("launchctl").args(["bootstrap", &domain]).arg(&plist).status()?;
    if !status.success() {
        bail!("launchctl bootstrap failed ({status})");
    }

    println!("Installed to {} (starts at login).", dir.display());
    println!("Logs: {}", logs.join("agent.log").display());
    println!();
    println!("macOS asks for two permissions the first time; allow tabdoor-agent in");
    println!("System Settings > Privacy & Security > Screen Recording and > Accessibility,");
    println!("then restart it: launchctl kickstart -k {domain}/{LABEL}");
    println!();
    println!("Connect link (keep it secret, it grants full access):\n");
    let link = Command::new(&installed).args(["--profile", "prod", "link"]).output()?;
    print!("{}", String::from_utf8_lossy(&link.stdout));
    Ok(())
}

#[cfg(target_os = "macos")]
extern "C" {
    #[link_name = "getuid"]
    fn libc_getuid() -> u32;
}

#[cfg(target_os = "macos")]
fn copy_dir(from: &std::path::Path, to: &std::path::Path) -> Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let target = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_dir(&e.path(), &target)?;
        } else {
            std::fs::copy(e.path(), &target)?;
        }
    }
    Ok(())
}

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
fn run(_uninstall: Option<Uninstall>, _o: Opts) -> Result<()> {
    bail!("install isn't supported on this OS yet")
}
