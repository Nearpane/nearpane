//! The agent as a session child of the Windows service (service.rs): it runs
//! as SYSTEM inside the console session, on one desktop of that session
//! ("Default" for the user's desktop, "Winlogon" for the lock screen, login
//! screen and UAC prompts). Every thread of a process works on the desktop it
//! started on, and capture (DXGI) and input (SendInput) only reach that one,
//! so when Windows switches the input desktop, the agent exits with a code
//! naming the new desktop and the service starts it again there; the browser
//! reconnects by itself.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::RemoteDesktop::{WTSGetActiveConsoleSessionId, WTSQueryUserToken};
use windows_sys::Win32::System::StationsAndDesktops::{
    CloseDesktop, GetThreadDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_READOBJECTS, HDESK, UOI_NAME,
};
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Shell::{SHGetKnownFolderPath, KF_FLAG_DEFAULT};

pub use windows_sys::Win32::UI::Shell::{FOLDERID_Downloads, FOLDERID_LocalAppData};

static SESSION_CHILD: AtomicBool = AtomicBool::new(false);

/// Exit codes that tell the service which desktop to start the agent on next.
pub const EXIT_TO_DEFAULT: i32 = 10;
pub const EXIT_TO_WINLOGON: i32 = 11;
pub const EXIT_TO_SCREENSAVER: i32 = 12;

/// Started by the service (run --session-child)?
pub fn is_session_child() -> bool {
    SESSION_CHILD.load(Ordering::Relaxed)
}

/// Called once at startup by `run --session-child`: follow desktop switches.
pub fn start_session_child() {
    SESSION_CHILD.store(true, Ordering::Relaxed);
    let spawned = std::thread::Builder::new().name("desktop-watch".into()).spawn(|| {
        // SAFETY: plain queries; a thread's desktop is the process's start-up desktop.
        let mine = unsafe { desktop_name(GetThreadDesktop(GetCurrentThreadId())) }.unwrap_or_else(|| "Default".into());
        tracing::info!("on desktop {mine:?} of console session {}", unsafe { WTSGetActiveConsoleSessionId() });
        let mut streak = 0;
        loop {
            std::thread::sleep(Duration::from_millis(300));
            let Some(input) = input_desktop() else { continue };
            if input.eq_ignore_ascii_case(&mine) {
                streak = 0;
                continue;
            }
            streak += 1;
            // Twice in a row: ignore a desktop that flashes by.
            if streak >= 2 {
                tracing::info!("input desktop is now {input:?}; restarting there");
                let code = match input.to_ascii_lowercase().as_str() {
                    "winlogon" => EXIT_TO_WINLOGON,
                    "screen-saver" => EXIT_TO_SCREENSAVER,
                    _ => EXIT_TO_DEFAULT,
                };
                std::process::exit(code);
            }
        }
    });
    if let Err(e) = spawned {
        tracing::warn!("can't follow desktop switches: {e}");
    }
}

/// The desktop that receives input now ("Default", "Winlogon", …).
fn input_desktop() -> Option<String> {
    // SAFETY: the handle is closed below; failure returns null.
    unsafe {
        let h = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if h.is_null() {
            return None;
        }
        let name = desktop_name(h);
        CloseDesktop(h);
        name
    }
}

/// SAFETY: `h` must be a valid desktop handle (or null).
unsafe fn desktop_name(h: HDESK) -> Option<String> {
    if h.is_null() {
        return None;
    }
    let mut buf = [0u16; 256];
    let mut needed = 0u32;
    // SAFETY: the buffer is as large as we say.
    let ok = unsafe { GetUserObjectInformationW(h as HANDLE, UOI_NAME, buf.as_mut_ptr().cast(), (buf.len() * 2) as u32, &mut needed) };
    if ok == 0 {
        return None;
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Some(String::from_utf16_lossy(&buf[..len]))
}

/// A known folder (Downloads, LocalAppData, …) of the user signed in at the
/// console. Needs SYSTEM (the session child); None otherwise or with nobody
/// signed in.
pub fn user_folder(id: &GUID) -> Option<PathBuf> {
    // SAFETY: token and string are released below; failures return None.
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if WTSQueryUserToken(WTSGetActiveConsoleSessionId(), &mut token) == 0 {
            return None;
        }
        let mut path: windows_sys::core::PWSTR = std::ptr::null_mut();
        let hr = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT as u32, token, &mut path);
        CloseHandle(token);
        if hr < 0 || path.is_null() {
            return None;
        }
        let len = (0..).take_while(|&i| *path.add(i) != 0).count();
        let s = String::from_utf16_lossy(std::slice::from_raw_parts(path, len));
        CoTaskMemFree(path.cast());
        Some(PathBuf::from(s))
    }
}

/// Ctrl+Alt+Del (the secure attention sequence). Only works for SYSTEM with
/// the SoftwareSASGeneration policy set, which install.ps1 does.
pub fn send_sas() {
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    type SendSas = unsafe extern "system" fn(as_user: i32);
    let name: Vec<u16> = "sas.dll\0".encode_utf16().collect();
    // SAFETY: sas.dll's SendSAS has this signature; the library stays loaded.
    unsafe {
        let lib = LoadLibraryW(name.as_ptr());
        if lib.is_null() {
            return tracing::warn!("Ctrl+Alt+Del: sas.dll not available");
        }
        match GetProcAddress(lib, c"SendSAS".as_ptr().cast()) {
            Some(f) => {
                let send: SendSas = std::mem::transmute(f);
                send(0); // FALSE: the caller is a service (SYSTEM)
                tracing::info!("sent Ctrl+Alt+Del");
            }
            None => tracing::warn!("Ctrl+Alt+Del: SendSAS not found"),
        }
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The user signed in at the console (DOMAIN\name is shortened to name).
pub fn console_user() -> Option<String> {
    use windows_sys::Win32::System::RemoteDesktop::{WTSFreeMemory, WTSQuerySessionInformationW, WTSUserName};
    // SAFETY: the buffer is freed below; failures return None.
    unsafe {
        let mut buf: windows_sys::core::PWSTR = std::ptr::null_mut();
        let mut bytes = 0u32;
        if WTSQuerySessionInformationW(std::ptr::null_mut(), WTSGetActiveConsoleSessionId(), WTSUserName, &mut buf, &mut bytes) == 0 || buf.is_null() {
            return None;
        }
        let len = (0..).take_while(|&i| *buf.add(i) != 0).count();
        let name = String::from_utf16_lossy(std::slice::from_raw_parts(buf, len));
        WTSFreeMemory(buf.cast());
        Some(name).filter(|n| !n.is_empty())
    }
}

/// A message box in the console session (returns without waiting for it).
pub fn show_message(title: &str, text: &str) -> anyhow::Result<()> {
    use windows_sys::Win32::System::RemoteDesktop::WTSSendMessageW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONINFORMATION, MB_OK, MB_SETFOREGROUND, MB_TOPMOST};
    let (t, m): (Vec<u16>, Vec<u16>) = (title.encode_utf16().collect(), text.encode_utf16().collect());
    let mut response = 0;
    // SAFETY: lengths are in bytes, as WTSSendMessageW wants; nothing is kept.
    let ok = unsafe {
        WTSSendMessageW(
            std::ptr::null_mut(),
            WTSGetActiveConsoleSessionId(),
            t.as_ptr(),
            (t.len() * 2) as u32,
            m.as_ptr(),
            (m.len() * 2) as u32,
            MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND | MB_TOPMOST,
            0,
            &mut response,
            0,
        )
    };
    if ok == 0 {
        anyhow::bail!("showing the message failed: {}", std::io::Error::last_os_error());
    }
    Ok(())
}

/// Lock the console session: LockWorkStation from its desktop, else disconnect
/// the session (which shows the lock screen too).
pub fn lock() -> anyhow::Result<()> {
    use windows_sys::Win32::System::RemoteDesktop::WTSDisconnectSession;
    use windows_sys::Win32::System::Shutdown::LockWorkStation;
    // SAFETY: no arguments / plain session id.
    unsafe {
        if LockWorkStation() != 0 || WTSDisconnectSession(std::ptr::null_mut(), WTSGetActiveConsoleSessionId(), 0) != 0 {
            return Ok(());
        }
    }
    anyhow::bail!("locking failed: {}", std::io::Error::last_os_error())
}

/// Restart the computer in 10 seconds, closing apps (SYSTEM only).
pub fn reboot(message: &str) -> anyhow::Result<()> {
    use windows_sys::Win32::Foundation::LUID;
    use windows_sys::Win32::Security::{
        AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Shutdown::{InitiateSystemShutdownExW, SHTDN_REASON_FLAG_PLANNED, SHTDN_REASON_MAJOR_OTHER};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    // SAFETY: the token handle is closed; structures are fully initialised.
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &mut token) == 0 {
            anyhow::bail!("OpenProcessToken: {}", std::io::Error::last_os_error());
        }
        let mut luid = LUID { LowPart: 0, HighPart: 0 };
        let name = wide("SeShutdownPrivilege");
        let looked_up = LookupPrivilegeValueW(std::ptr::null(), name.as_ptr(), &mut luid);
        let tp = TOKEN_PRIVILEGES { PrivilegeCount: 1, Privileges: [LUID_AND_ATTRIBUTES { Luid: luid, Attributes: SE_PRIVILEGE_ENABLED }] };
        let adjusted = looked_up != 0 && AdjustTokenPrivileges(token, 0, &tp, 0, std::ptr::null_mut(), std::ptr::null_mut()) != 0;
        CloseHandle(token);
        if !adjusted {
            anyhow::bail!("can't get the shutdown privilege: {}", std::io::Error::last_os_error());
        }
        let msg = wide(message);
        if InitiateSystemShutdownExW(std::ptr::null(), msg.as_ptr(), 10, 1, 1, SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_FLAG_PLANNED) == 0 {
            anyhow::bail!("restart failed: {}", std::io::Error::last_os_error());
        }
    }
    Ok(())
}
