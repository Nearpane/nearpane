//! `tabdoor-agent service`: the Windows service (LocalSystem, session 0).
//!
//! Services can't see any desktop, so this one runs the actual agent as a
//! child process inside the console session, as SYSTEM, on the desktop that
//! has the input. That covers what a per-user agent can't: the login and lock
//! screens, UAC prompts, switching users, and RDP taking the session away from
//! the console (the console then shows the login screen, and the child follows
//! it). The child exits with a code naming the next desktop when the input
//! desktop changes (session.rs); this loop restarts it there, and restarts it
//! in the new session when the console session changes.
//!
//! Settings: C:\ProgramData\tabdoor\prod.json (readable by SYSTEM and
//! Administrators only); logs: agent.log and service.log next to it.

use anyhow::{bail, Context, Result};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use windows_service::service::{
    ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus, ServiceType,
};
use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
use windows_service::{define_windows_service, service_dispatcher};
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE, WAIT_OBJECT_0};
use windows_sys::Win32::Security::{DuplicateTokenEx, SecurityImpersonation, SetTokenInformation, TokenPrimary, TokenSessionId, TOKEN_ALL_ACCESS};
use windows_sys::Win32::System::Environment::{CreateEnvironmentBlock, DestroyEnvironmentBlock};
use windows_sys::Win32::System::RemoteDesktop::WTSGetActiveConsoleSessionId;
use windows_sys::Win32::System::SystemServices::MAXIMUM_ALLOWED;
use windows_sys::Win32::System::Threading::{
    CreateProcessAsUserW, GetCurrentProcess, GetExitCodeProcess, OpenProcessToken, TerminateProcess, WaitForSingleObject,
    CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT, PROCESS_INFORMATION, STARTUPINFOW,
};

use super::super::dirs::{APP, OLD_APP};
use super::session::{EXIT_TO_DEFAULT, EXIT_TO_SCREENSAVER, EXIT_TO_WINLOGON};
use crate::update::{self, EXIT_CAPTURE_BROKEN, EXIT_FOR_UPDATE, EXIT_RESTART};

/// Whether this machine's install dates from before the rename to Tabdoor:
/// then the service and folders keep their old names until install.ps1 runs
/// again. Judged by Program Files, where only administrators can put things;
/// anyone may make folders in ProgramData.
fn old_install() -> bool {
    static OLD: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *OLD.get_or_init(|| {
        let programs = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
        !programs.join(APP).exists() && programs.join(OLD_APP).join("rdesk-agent.exe").exists()
    })
}

/// The agent's folder name in ProgramData and AppData.
pub fn app_name() -> &'static str {
    if old_install() { OLD_APP } else { APP }
}

/// The service's name, also that of its firewall rule and (with the profile) its pipe.
pub fn service_name() -> &'static str {
    if old_install() { "rdesk-agent" } else { "tabdoor-agent" }
}

const NO_SESSION: u32 = 0xFFFF_FFFF;

/// C:\ProgramData\tabdoor: the service's settings and logs.
pub fn data_dir() -> PathBuf {
    std::env::var_os("ProgramData")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"))
        .join(app_name())
}

/// The service's settings file.
pub fn config_path() -> PathBuf {
    data_dir().join("prod.json")
}

define_windows_service!(ffi_service_main, service_main);

/// Entry point for `tabdoor-agent service` (started by the Service Control Manager).
pub fn run() -> Result<()> {
    service_dispatcher::start(service_name(), ffi_service_main).context("not started as a service (use install)")?;
    Ok(())
}

fn service_main(_args: Vec<OsString>) {
    if let Err(e) = run_service() {
        tracing::error!("service failed: {e:#}");
    }
}

fn run_service() -> Result<()> {
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let handler = move |control| match control {
        ServiceControl::Stop | ServiceControl::Shutdown => {
            let _ = stop_tx.send(());
            ServiceControlHandlerResult::NoError
        }
        ServiceControl::Interrogate | ServiceControl::SessionChange(_) => ServiceControlHandlerResult::NoError,
        _ => ServiceControlHandlerResult::NotImplemented,
    };
    let status = service_control_handler::register(service_name(), handler)?;
    let set = |state: ServiceState, accept: ServiceControlAccept| {
        status.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: state,
            controls_accepted: accept,
            exit_code: ServiceExitCode::Win32(0),
            checkpoint: 0,
            wait_hint: Duration::default(),
            process_id: None,
        })
    };
    set(ServiceState::Running, ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN | ServiceControlAccept::SESSION_CHANGE)?;
    tracing::info!("service started");
    supervise(&stop_rx);
    tracing::info!("service stopping");
    set(ServiceState::Stopped, ServiceControlAccept::empty())?;
    Ok(())
}

struct Child {
    process: HANDLE,
    session: u32,
}

impl Child {
    fn kill(self) {
        // SAFETY: we own the handle; terminating an exited process is harmless.
        unsafe {
            TerminateProcess(self.process, 1);
            WaitForSingleObject(self.process, 5000);
            CloseHandle(self.process);
        }
    }

    /// The exit code, if it has exited (the handle is then closed).
    fn exited(&self) -> Option<u32> {
        // SAFETY: we own the handle.
        unsafe {
            if WaitForSingleObject(self.process, 0) != WAIT_OBJECT_0 {
                return None;
            }
            let mut code = 0u32;
            GetExitCodeProcess(self.process, &mut code);
            CloseHandle(self.process);
            Some(code)
        }
    }
}

/// Keep one agent running in the console session, on the input desktop.
fn supervise(stop: &mpsc::Receiver<()>) {
    let mut child: Option<Child> = None;
    let mut adopted: Option<PathBuf> = None;
    let mut desktop = "Default";
    let mut failures = 0u32;
    let mut retry_at = Instant::now();
    loop {
        if stop.recv_timeout(Duration::from_millis(500)).is_ok() {
            if let Some(c) = child.take() {
                c.kill();
            }
            return;
        }
        // SAFETY: no arguments.
        let session = unsafe { WTSGetActiveConsoleSessionId() };
        if let Some(c) = &child {
            if session != c.session {
                tracing::info!("console session changed {} -> {session}", c.session);
                child.take().unwrap().kill();
                desktop = "Default";
                continue;
            }
            match c.exited() {
                None => continue,
                Some(code) => {
                    child = None;
                    desktop = match code as i32 {
                        EXIT_FOR_UPDATE => {
                            tracing::info!("agent exited to switch to an update");
                            desktop
                        }
                        EXIT_RESTART => {
                            tracing::info!("agent asked to be started again");
                            desktop
                        }
                        EXIT_TO_DEFAULT => "Default",
                        EXIT_TO_WINLOGON => "Winlogon",
                        EXIT_TO_SCREENSAVER => "Screen-saver",
                        // A fresh process captures again; same desktop, with
                        // backoff in case it doesn't.
                        EXIT_CAPTURE_BROKEN => {
                            failures += 1;
                            let wait = Duration::from_secs((1u64 << failures.min(5)).min(30));
                            tracing::warn!("screen capture broke; restarting the agent in {wait:?}");
                            retry_at = Instant::now() + wait;
                            desktop
                        }
                        _ => {
                            // Crashed or quit: back off, up to 30 s.
                            failures += 1;
                            let wait = Duration::from_secs((1u64 << failures.min(5)).min(30));
                            tracing::warn!("agent exited with code {code}; restarting in {wait:?}");
                            retry_at = Instant::now() + wait;
                            "Default"
                        }
                    };
                    if matches!(code as i32, EXIT_TO_DEFAULT | EXIT_TO_WINLOGON | EXIT_TO_SCREENSAVER | EXIT_FOR_UPDATE | EXIT_RESTART) {
                        failures = 0;
                    }
                }
            }
        }
        if child.is_some() || session == NO_SESSION || Instant::now() < retry_at {
            continue;
        }
        let exe = agent_exe(&mut adopted);
        match launch(&exe, session, desktop) {
            Ok(c) => child = Some(c),
            Err(e) => {
                tracing::warn!("starting the agent in session {session} on {desktop}: {e:#}");
                retry_at = Instant::now() + Duration::from_secs(5);
            }
        }
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The agent to start: the newest staged update (update.rs) if it's newer than
/// this service, else the service's own executable.
fn agent_exe(adopted: &mut Option<PathBuf>) -> PathBuf {
    let own = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("tabdoor-agent.exe"));
    let Some((build, exe)) = update::updates_dir().ok().and_then(|dir| update::choose_staged(&dir)) else { return own };
    if adopted.as_ref() != Some(&exe) {
        adopt(&exe, build);
        *adopted = Some(exe.clone());
    }
    exe
}

/// Switch to a staged build: let it through the firewall, as install.ps1 does
/// for the installed copy, and start the service itself from it from now on.
fn adopt(exe: &Path, build: u64) {
    tracing::info!("switching to build {build} ({})", exe.display());
    let rule = Command::new("netsh")
        .args(["advfirewall", "firewall", "add", "rule", &format!("name={}", service_name()), "dir=in", "action=allow", "protocol=UDP", "enable=yes"])
        .arg(format!("program={}", exe.display()))
        .output();
    let bin = format!("\"{}\" --log-file \"{}\" service", exe.display(), data_dir().join("service.log").display());
    let config = Command::new("sc.exe").args(["config", service_name(), "binPath="]).arg(&bin).output();
    for (what, r) in [("firewall rule", rule), ("service path", config)] {
        match r {
            Ok(o) if o.status.success() => {}
            Ok(o) => tracing::warn!("{what}: {}", String::from_utf8_lossy(&o.stdout).trim()),
            Err(e) => tracing::warn!("{what}: {e}"),
        }
    }
}

/// Start `tabdoor-agent run --session-child` as SYSTEM in `session`, on `desktop`.
fn launch(exe: &Path, session: u32, desktop: &str) -> Result<Child> {
    let dir = data_dir();
    let cmdline = format!(
        "\"{}\" --config \"{}\" --log-file \"{}\" run --session-child",
        exe.display(),
        config_path().display(),
        dir.join("agent.log").display()
    );
    // SAFETY: every handle and the environment block are released below;
    // the wide strings outlive the CreateProcessAsUserW call.
    unsafe {
        let mut own: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mut own) == 0 {
            bail!("OpenProcessToken: error {}", GetLastError());
        }
        let mut token: HANDLE = std::ptr::null_mut();
        let dup = DuplicateTokenEx(own, MAXIMUM_ALLOWED, std::ptr::null(), SecurityImpersonation, TokenPrimary, &mut token);
        CloseHandle(own);
        if dup == 0 {
            bail!("DuplicateTokenEx: error {}", GetLastError());
        }
        // Our SYSTEM token, moved into the console session.
        if SetTokenInformation(token, TokenSessionId, (&session as *const u32).cast(), 4) == 0 {
            let e = GetLastError();
            CloseHandle(token);
            bail!("SetTokenInformation(session {session}): error {e}");
        }
        let mut env: *mut core::ffi::c_void = std::ptr::null_mut();
        if CreateEnvironmentBlock(&mut env, token, 0) == 0 {
            env = std::ptr::null_mut();
        }
        let mut desk = wide(&format!("winsta0\\{desktop}"));
        let mut cmd = wide(&cmdline);
        let mut si: STARTUPINFOW = std::mem::zeroed();
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        si.lpDesktop = desk.as_mut_ptr();
        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
        let ok = CreateProcessAsUserW(
            token,
            std::ptr::null(),
            cmd.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            env,
            std::ptr::null(),
            &si,
            &mut pi,
        );
        let err = GetLastError();
        if !env.is_null() {
            DestroyEnvironmentBlock(env);
        }
        CloseHandle(token);
        if ok == 0 {
            bail!("CreateProcessAsUserW: error {err}");
        }
        CloseHandle(pi.hThread);
        tracing::info!("agent started in session {session} on desktop {desktop} (pid {})", pi.dwProcessId);
        Ok(Child { process: pi.hProcess, session })
    }
}
