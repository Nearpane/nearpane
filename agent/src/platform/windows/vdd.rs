//! Exact-size screens through the Virtual Display Driver
//! (github.com/VirtualDrivers/Virtual-Display-Driver, MIT, signed).
//!
//! Windows can only switch a real (or VM) display between the modes its
//! driver offers. With this driver installed and the desktop's "virtual
//! display" setting on, a resize instead:
//!   1. makes sure the driver offers the browser's size: if not, adds it to
//!      `vdd_settings.xml` and reloads the driver (a few seconds; the
//!      monitor comes back under a new GDI name);
//!   2. makes the virtual monitor the only one, at that size.
//! Sizes added once stay listed (up to `KEEP`), so going back is quick.
//! Turning the setting off extends the desktop over every display again.

use anyhow::{bail, Context, Result};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::time::{Duration, Instant};
use windows_sys::Win32::Devices::Display::{SetDisplayConfig, SDC_APPLY, SDC_TOPOLOGY_EXTEND};
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

use super::pure::{vdd_add_mode, vdd_has_mode};

/// The desktop's "virtual display" setting.
static ENABLED: AtomicBool = AtomicBool::new(false);
/// Bumped whenever this module changes the display layout.
static CHANGES: AtomicU64 = AtomicU64::new(0);
/// Sizes rdesk keeps listed in the driver's settings.
const KEEP: usize = 12;
/// How long a driver reload may take before giving up.
const RELOAD_WAIT: Duration = Duration::from_secs(25);
/// The adapter name EnumDisplayDevices reports for the driver's monitors.
const ADAPTER: &str = "Virtual Display Driver";
const PIPE: &str = r"\\.\pipe\MTTVirtualDisplayPipe";

/// Apply the setting; turning it off brings the other displays back.
pub fn set_enabled(on: bool) {
    let was = ENABLED.swap(on, Relaxed);
    if was && !on {
        restore();
    }
}

/// The setting is on and the driver is installed.
pub fn active() -> bool {
    ENABLED.load(Relaxed) && settings_file().is_some() && adapter().is_some()
}

/// Layout changes made so far (a resize to the same size can still switch screens).
pub fn changes() -> u64 {
    CHANGES.load(Relaxed)
}

/// Make the virtual monitor the only one, at `w`x`h`. Returns the size set.
pub fn resize(w: u32, h: u32, hz: u32) -> Result<(u32, u32)> {
    let file = settings_file().context("Virtual Display Driver settings not found")?;
    let (mut name, flags) = adapter().context("no Virtual Display Driver monitor")?;
    let alone = displays().iter().all(|d| d.0 == name || d.2 & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP == 0);
    if flags & DISPLAY_DEVICE_PRIMARY_DEVICE != 0 && alone && current(&name) == Some((w, h)) {
        return Ok((w, h));
    }
    if !modes(&name).iter().any(|m| (m.0, m.1) == (w, h)) {
        let xml = std::fs::read_to_string(&file).with_context(|| format!("reading {}", file.display()))?;
        if !vdd_has_mode(&xml, w, h) {
            let new = vdd_add_mode(&xml, w, h, KEEP).context("vdd_settings.xml has no <resolutions> list")?;
            std::fs::write(&file, new).with_context(|| format!("writing {}", file.display()))?;
        }
        tracing::info!("virtual display: adding {w}x{h}, reloading the driver");
        CHANGES.fetch_add(1, Relaxed);
        let started = Instant::now();
        reload()?;
        name = loop {
            std::thread::sleep(Duration::from_millis(500));
            if let Some((n, _)) = adapter().filter(|(n, _)| modes(n).iter().any(|m| (m.0, m.1) == (w, h))) {
                break n;
            }
            if started.elapsed() > RELOAD_WAIT {
                bail!("the Virtual Display Driver didn't offer {w}x{h} after reloading");
            }
        };
        tracing::info!("virtual display: reloaded in {:.1} s", started.elapsed().as_secs_f32());
    }
    // The wanted refresh rate if offered, else the closest one.
    let rate = modes(&name)
        .into_iter()
        .filter(|m| (m.0, m.1) == (w, h))
        .map(|m| m.2)
        .min_by_key(|r| r.abs_diff(hz))
        .unwrap_or(60);
    CHANGES.fetch_add(1, Relaxed);
    only(&name, w, h, rate)?;
    tracing::info!("virtual display: {name} at {w}x{h} {rate} Hz, the only screen");
    Ok((w, h))
}

/// Extend the desktop over every display again (the setting was turned off).
pub fn restore() {
    CHANGES.fetch_add(1, Relaxed);
    // SAFETY: no arrays: apply the extend topology from the database.
    let r = unsafe { SetDisplayConfig(0, std::ptr::null(), 0, std::ptr::null(), SDC_APPLY | SDC_TOPOLOGY_EXTEND) };
    if r != 0 {
        tracing::warn!("virtual display: restoring the other displays failed ({r})");
    } else {
        tracing::info!("virtual display: off; the other displays are back");
    }
}

/// `vdd_settings.xml`: in the folder the driver's installer recorded, else the default.
fn settings_file() -> Option<PathBuf> {
    let dir = reg_string(r"SOFTWARE\MikeTheTech\VirtualDisplayDriver", "VDDPATH").unwrap_or_else(|| r"C:\VirtualDisplayDriver".into());
    Some(PathBuf::from(dir).join("vdd_settings.xml")).filter(|p| p.is_file())
}

fn reg_string(key: &str, value: &str) -> Option<String> {
    let (key, value) = (wide(key), wide(value));
    let mut buf = [0u16; 520];
    let mut len = (buf.len() * 2) as u32;
    // SAFETY: the buffer is as large as we say; strings are NUL-terminated.
    let r = unsafe {
        RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut len)
    };
    if r != 0 {
        return None;
    }
    let s = from_wide(&buf);
    (!s.is_empty()).then_some(s)
}

/// Ask the driver to read its settings again.
fn reload() -> Result<()> {
    let mut pipe = std::fs::OpenOptions::new().read(true).write(true).open(PIPE).context("opening the Virtual Display Driver's pipe")?;
    let cmd: Vec<u8> = "RELOAD_DRIVER".encode_utf16().flat_map(u16::to_le_bytes).collect();
    pipe.write_all(&cmd).context("writing to the Virtual Display Driver's pipe")?;
    Ok(())
}

/// The driver's monitor: (GDI name, state flags).
fn adapter() -> Option<(String, u32)> {
    displays().into_iter().find(|d| d.1 == ADAPTER).map(|d| (d.0, d.2))
}

/// Every display: (GDI name, adapter string, state flags).
fn displays() -> Vec<(String, String, u32)> {
    let mut out = Vec::new();
    for i in 0.. {
        // SAFETY: DISPLAY_DEVICEW is plain data; cb tells Windows its size.
        let mut d: DISPLAY_DEVICEW = unsafe { std::mem::zeroed() };
        d.cb = std::mem::size_of::<DISPLAY_DEVICEW>() as u32;
        // SAFETY: d is valid for the call; null = the display adapters.
        if unsafe { EnumDisplayDevicesW(std::ptr::null(), i, &mut d, 0) } == 0 {
            break;
        }
        out.push((from_wide(&d.DeviceName), from_wide(&d.DeviceString), d.StateFlags));
    }
    out
}

/// The modes a display offers: (width, height, refresh rate).
fn modes(name: &str) -> Vec<(u32, u32, u32)> {
    let name = wide(name);
    let mut out = Vec::new();
    for i in 0.. {
        let mut dm = devmode();
        // SAFETY: dm is a properly sized DEVMODEW; name is NUL-terminated.
        if unsafe { EnumDisplaySettingsW(name.as_ptr(), i, &mut dm) } == 0 {
            break;
        }
        out.push((dm.dmPelsWidth, dm.dmPelsHeight, dm.dmDisplayFrequency));
    }
    out
}

/// A display's current size.
fn current(name: &str) -> Option<(u32, u32)> {
    let name = wide(name);
    let mut dm = devmode();
    // SAFETY: dm is a properly sized DEVMODEW; name is NUL-terminated.
    (unsafe { EnumDisplaySettingsW(name.as_ptr(), ENUM_CURRENT_SETTINGS, &mut dm) } != 0).then_some((dm.dmPelsWidth, dm.dmPelsHeight))
}

/// Detach every other display, and put `name` at the origin as the primary.
fn only(name: &str, w: u32, h: u32, hz: u32) -> Result<()> {
    for (other, _, flags) in displays() {
        if other == name || flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP == 0 {
            continue;
        }
        let mut dm = devmode();
        dm.dmFields = DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT; // 0x0 at 0,0: detach
        change(Some(&other), Some(&dm), CDS_UPDATEREGISTRY | CDS_NORESET).with_context(|| format!("detaching {other}"))?;
    }
    let mut dm = devmode();
    dm.dmPelsWidth = w;
    dm.dmPelsHeight = h;
    dm.dmDisplayFrequency = hz;
    // SAFETY: writing the display variant of the union (position 0,0).
    unsafe { dm.Anonymous1.Anonymous2.dmPosition = std::mem::zeroed() };
    dm.dmFields = DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY;
    change(Some(name), Some(&dm), CDS_UPDATEREGISTRY | CDS_NORESET | CDS_SET_PRIMARY).with_context(|| format!("attaching {name}"))?;
    // Apply everything staged above at once.
    change(None, None, 0).context("applying the display layout")
}

fn change(name: Option<&str>, dm: Option<&DEVMODEW>, flags: CDS_TYPE) -> Result<()> {
    let name = name.map(wide);
    // SAFETY: the name is NUL-terminated and dm a valid DEVMODEW, or null.
    let r = unsafe {
        ChangeDisplaySettingsExW(
            name.as_ref().map_or(std::ptr::null(), |n| n.as_ptr()),
            dm.map_or(std::ptr::null(), |d| d as *const DEVMODEW),
            std::ptr::null_mut(),
            flags,
            std::ptr::null(),
        )
    };
    if r != DISP_CHANGE_SUCCESSFUL {
        bail!("ChangeDisplaySettingsEx: {r}");
    }
    Ok(())
}

fn devmode() -> DEVMODEW {
    // SAFETY: DEVMODEW is plain data; dmSize tells Windows which version it is.
    let mut dm: DEVMODEW = unsafe { std::mem::zeroed() };
    dm.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
    dm
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn from_wide(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}
