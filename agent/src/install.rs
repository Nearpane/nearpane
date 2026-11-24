//! `rdesk-agent install` / `uninstall`: the agent installs itself, so users
//! need only this one file (the single-file build on Linux).
//!
//! Linux: the installer (deploy/agent/install.sh) and its systemd units and
//! X config are built into the binary; they're written to a private temporary
//! folder and the script runs from there with this file as `--binary`. When
//! started through the single-file launcher, "this file" is the launcher's
//! own (`RDESK_BUNDLE`), not the unpacked agent inside it.
//! Windows: runs install.ps1 from the package folder next to the exe.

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
    /// Service URL, if this build has none built in (wss://rdesk.example.com).
    #[arg(long)]
    signal: Option<String>,
    /// The service's own CA root certificate (server installed with --lan).
    #[arg(long)]
    ca_file: Option<PathBuf>,
    /// One-time token from the dashboard ("Add desktop"): adds this desktop
    /// to that account. Works on an existing install too.
    #[arg(long)]
    token: Option<String>,
}

#[cfg(target_os = "linux")]
const FILES: &[(&str, &str, u32)] = &[
    ("install.sh", include_str!("../../deploy/agent/install.sh"), 0o755),
    ("xorg-dummy.conf", include_str!("../../deploy/agent/xorg-dummy.conf"), 0o644),
    ("systemd/rdesk-agent@.service", include_str!("../../deploy/agent/systemd/rdesk-agent@.service"), 0o644),
    ("systemd/rdesk-desktop@.service", include_str!("../../deploy/agent/systemd/rdesk-desktop@.service"), 0o644),
    ("systemd/rdesk-xorg.service", include_str!("../../deploy/agent/systemd/rdesk-xorg.service"), 0o644),
];

/// The file to install: the single-file bundle if we run from one.
fn this_file() -> Result<PathBuf> {
    match std::env::var_os("RDESK_BUNDLE") {
        Some(p) => Ok(PathBuf::from(p)),
        None => std::env::current_exe().context("can't find my own file"),
    }
}

pub fn install(o: Opts) -> Result<()> {
    run(false, o)
}

pub fn uninstall(user: Option<String>) -> Result<()> {
    run(true, Opts { user, desktop: false, signal: None, ca_file: None, token: None })
}

#[cfg(target_os = "linux")]
fn run(uninstall: bool, o: Opts) -> Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    if std::fs::metadata("/proc/self")?.uid() != 0 {
        bail!("run it as root: sudo {} {}", this_file()?.display(), if uninstall { "uninstall" } else { "install" });
    }
    let dir = std::env::temp_dir().join(format!("rdesk-install-{}", std::process::id()));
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
        if uninstall {
            cmd.arg("--uninstall");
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
fn run(uninstall: bool, o: Opts) -> Result<()> {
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
    if uninstall {
        cmd.arg("-Uninstall");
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
    let status = cmd.status().context("run install.ps1")?;
    if !status.success() {
        bail!("installer failed ({status})");
    }
    Ok(())
}

#[cfg(not(any(target_os = "linux", windows)))]
fn run(_uninstall: bool, _o: Opts) -> Result<()> {
    bail!("install isn't supported on this OS yet")
}
