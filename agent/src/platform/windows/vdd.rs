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
//!
//! The driver ships in the agent's package (`vdd\`, see
//! packaging/windows/build-package.ps1). Turning the setting on installs it if
//! the machine has none; turning it off removes it again, but only when Tabdoor
//! installed it (a driver someone installed themselves stays).

use anyhow::{bail, Context, Result};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows_sys::Win32::Devices::DeviceAndDriverInstallation::*;
use windows_sys::Win32::Devices::Display::{SetDisplayConfig, SDC_APPLY, SDC_TOPOLOGY_EXTEND};
use windows_sys::Win32::Foundation::{GetLastError, CRYPT_E_EXISTS};
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::Security::Cryptography::*;
use windows_sys::Win32::System::Registry::{RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_LOCAL_MACHINE, REG_SZ, RRF_RT_REG_SZ};

use super::pure::{vdd_add_mode, vdd_has_mode};

/// The desktop's "virtual display" setting.
static ENABLED: AtomicBool = AtomicBool::new(false);
/// Bumped whenever this module changes the display layout.
static CHANGES: AtomicU64 = AtomicU64::new(0);
/// How long to leave the driver alone after it failed (kept in a file, since
/// the agent restarts after every resize).
const BROKEN_PAUSE: Duration = Duration::from_secs(10 * 60);
/// How long to leave it alone when its monitor shows no modes even after a
/// fresh install: seen after many driver crashes and disable/enable cycles,
/// which only removing the driver and restarting Windows cleared. Turning
/// the setting off clears the pause.
const NO_MONITOR_PAUSE: Duration = Duration::from_secs(6 * 60 * 60);
/// The pause's reason for a monitor without modes (see `notice`).
const NO_MONITOR: &str = "no-monitor";
/// Sizes Tabdoor keeps listed in the driver's settings.
const KEEP: usize = 12;
/// How long a driver reload (or a restart of its device) may take before
/// giving up.
const RELOAD_WAIT: Duration = Duration::from_secs(20);
/// A reload that shows no monitor by then has crashed the driver (seen as
/// CM_PROB_FAILED_POST_START): restart its device.
const RELOAD_STUCK: Duration = Duration::from_secs(8);
/// The adapter name EnumDisplayDevices reports for the driver's monitors.
const ADAPTER: &str = "Virtual Display Driver";
const PIPE: &str = r"\\.\pipe\MTTVirtualDisplayPipe";
/// The driver's hardware id (MttVDD.inf).
const HWID: &str = r"Root\MttVDD";
/// Where the driver looks up its settings folder (value VDDPATH).
const VDD_KEY: &str = r"SOFTWARE\MikeTheTech\VirtualDisplayDriver";
/// One install or removal at a time.
static INSTALL: Mutex<()> = Mutex::new(());

/// Apply the setting. On: install the driver now if there is none, so the
/// first resize is quick. Off: bring the other displays back, and remove the
/// driver if Tabdoor installed it.
pub fn set_enabled(on: bool) {
    let was = ENABLED.swap(on, Relaxed);
    // Turned off: a pause (and its notice) ends with it, so turning it back
    // on tries again at once.
    if !on && was {
        let _ = std::fs::remove_file(paused_file());
    }
    if on && !was && adapter().is_none() && package().is_some() && !device_present() {
        std::thread::spawn(|| {
            if let Err(e) = install() {
                tracing::warn!("virtual display: {e:#}");
            }
        });
    } else if !on && (was || ours()) {
        std::thread::spawn(|| {
            if !ours() {
                restore();
            } else if let Err(e) = remove() {
                tracing::warn!("virtual display: {e:#}");
            }
        });
    }
}

/// The setting is on, and the driver is installed or can be.
pub fn active() -> bool {
    ENABLED.load(Relaxed) && !broken() && (adapter().is_some() || device_present() || package().is_some())
}

/// The driver failed a little while ago: leave it alone for now.
fn broken() -> bool {
    pause().is_some()
}

/// The pause in force: (until, reason). The file holds "until [reason]".
fn pause() -> Option<(u64, String)> {
    let text = std::fs::read_to_string(paused_file()).ok()?;
    let mut parts = text.trim().splitn(2, ' ');
    let until = parts.next()?.parse::<u64>().ok()?;
    (unix_now() < until).then(|| (until, parts.next().unwrap_or("").trim().to_string()))
}

/// For the dashboard, while the setting is on but the virtual display rests.
pub fn notice() -> Option<String> {
    if !ENABLED.load(Relaxed) {
        return None;
    }
    let (until, reason) = pause()?;
    let minutes = until.saturating_sub(unix_now()).div_ceil(60);
    let when = if minutes > 90 { format!("{} h", minutes.div_ceil(60)) } else { format!("{minutes} min") };
    Some(if reason == NO_MONITOR {
        format!(
            "Virtual display unavailable: its driver shows no monitor, even after a reinstall. Using the computer's own \
             screen sizes; trying again in {when}. What brought it back on a test PC: turn this setting off, restart \
             the computer, then turn it on again."
        )
    } else {
        format!("Virtual display failed; using the computer's own screen sizes, trying again in {when}.")
    })
}

/// Rest the virtual display for `pause`, saying why (`notice`).
fn rest(pause: Duration, reason: &str) {
    if let Err(e) = std::fs::write(paused_file(), format!("{} {reason}", unix_now() + pause.as_secs())) {
        tracing::warn!("virtual display: {e}");
    }
}

/// Until when resizes use the real display (seconds since 1970).
fn paused_file() -> PathBuf {
    super::service::data_dir().join("virtual-display-paused-until")
}

fn unix_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Layout changes made so far (a resize to the same size can still switch screens).
pub fn changes() -> u64 {
    CHANGES.load(Relaxed)
}

/// Make the virtual monitor the only one, at `w`x`h`. Returns the size set.
///
/// If that fails even after restarting the driver's device and (when Tabdoor
/// installed it) reinstalling the driver, the other displays come back and the virtual display rests for
/// `BROKEN_PAUSE`: the caller then uses the real display's modes, so the
/// desktop stays reachable.
pub fn resize(w: u32, h: u32, hz: u32) -> Result<(u32, u32)> {
    let mut r = try_resize(w, h, hz);
    if let Err(e) = &r {
        if ours() {
            // Some states only a fresh install clears (seen after the device
            // was disabled and enabled: running, but no monitor at all).
            tracing::warn!("virtual display: {e:#}; reinstalling the driver");
            r = reinstall().and_then(|()| try_resize(w, h, hz));
        }
    }
    if let Err(e) = &r {
        // Still no modes after all that: not something a retry next session fixes.
        let no_monitor = adapter().is_some_and(|(n, _)| modes(&n).is_empty());
        let (pause, reason) = if no_monitor { (NO_MONITOR_PAUSE, NO_MONITOR) } else { (BROKEN_PAUSE, "failed") };
        tracing::warn!("virtual display: {e:#}; using this computer's own display for {} min", pause.as_secs() / 60);
        rest(pause, reason);
        restore();
    }
    r
}

fn try_resize(w: u32, h: u32, hz: u32) -> Result<(u32, u32)> {
    if adapter().is_none() {
        if device_present() {
            // Installed but no monitor: the driver crashed (a reload can do that).
            tracing::warn!("virtual display: the driver isn't running; restarting its device");
            restart_device();
        } else {
            // Turned on a moment ago: the install may still be running (or failed).
            install()?;
        }
        let started = Instant::now();
        while adapter().is_none() {
            if started.elapsed() > RELOAD_WAIT {
                bail!("the Virtual Display Driver is installed, but no virtual monitor appeared");
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }
    let file = settings_file().context("Virtual Display Driver settings not found")?;
    let (mut name, flags) = attached(adapter().context("no Virtual Display Driver monitor")?)?;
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
        let mut restarted = false;
        name = loop {
            std::thread::sleep(Duration::from_millis(500));
            // A monitor off the desktop lists only some of its modes: attach it first.
            if let Some((n, _)) = adapter().and_then(|a| attached(a).ok()).filter(|(n, _)| modes(n).iter().any(|m| (m.0, m.1) == (w, h))) {
                break n;
            }
            if !restarted && started.elapsed() > RELOAD_STUCK {
                // Restarting the device also makes it read the settings again.
                tracing::warn!("virtual display: no monitor after reloading; restarting the driver's device");
                restart_device();
                restarted = true;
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

/// The virtual monitor, made part of the desktop if it isn't (Windows leaves
/// it off after its device is re-enabled, and then it lists only some of its
/// modes and refuses others): attached at the largest mode it lists, to the
/// right of the primary display.
fn attached((name, flags): (String, u32)) -> Result<(String, u32)> {
    if flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP != 0 {
        return Ok((name, flags));
    }
    let (mw, mh, hz) = modes(&name).into_iter().max_by_key(|m| (m.0 * m.1, m.2 == 60)).context("the virtual monitor lists no modes")?;
    let right = displays()
        .iter()
        .find(|d| d.2 & DISPLAY_DEVICE_PRIMARY_DEVICE != 0)
        .and_then(|d| current(&d.0))
        .map_or(0, |(pw, _)| pw as i32);
    tracing::info!("virtual display: {name} isn't part of the desktop; attaching it at {mw}x{mh}");
    CHANGES.fetch_add(1, Relaxed);
    let mut dm = devmode();
    dm.dmPelsWidth = mw;
    dm.dmPelsHeight = mh;
    dm.dmDisplayFrequency = hz;
    // SAFETY: writing the display variant of the union.
    unsafe { dm.Anonymous1.Anonymous2.dmPosition = windows_sys::Win32::Foundation::POINTL { x: right, y: 0 } };
    dm.dmFields = DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY;
    change(Some(&name), Some(&dm), CDS_UPDATEREGISTRY | CDS_NORESET).with_context(|| format!("attaching {name}"))?;
    change(None, None, 0).context("applying the display layout")?;
    let started = Instant::now();
    loop {
        if let Some(a) = adapter().filter(|(_, f)| f & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP != 0) {
            return Ok(a);
        }
        if started.elapsed() > Duration::from_secs(5) {
            bail!("{name} didn't join the desktop");
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Extend the desktop over every display again (the setting was turned off).
pub fn restore() {
    // A virtual monitor that isn't on the desktop (or has none) leaves the
    // other displays as they are: extending then fails (ERROR_GEN_FAILURE)
    // for want of a second display.
    if adapter().is_some_and(|(n, f)| f & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP == 0 || modes(&n).is_empty()) {
        tracing::debug!("virtual display: not on the desktop; nothing to restore");
        return;
    }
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
    let dir = reg_string(VDD_KEY, "VDDPATH").unwrap_or_else(|| r"C:\VirtualDisplayDriver".into());
    Some(PathBuf::from(dir).join("vdd_settings.xml")).filter(|p| p.is_file())
}

/// The driver files in this agent's package (`vdd\` next to tabdoor-agent.exe).
fn package() -> Option<PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.join("vdd");
    dir.join("MttVDD.inf").is_file().then_some(dir)
}

/// The settings folder when Tabdoor installs the driver. Not under
/// %ProgramData%\tabdoor, which only SYSTEM and Administrators may read: the
/// driver runs as LOCAL SERVICE.
fn own_dir() -> PathBuf {
    let data = PathBuf::from(std::env::var_os("ProgramData").unwrap_or_else(|| r"C:\ProgramData".into()));
    // A driver installed before the rename to Tabdoor stays where it is: its
    // settings folder is recorded in the registry.
    let old = data.join("rdesk-display");
    if old.join(OLD_MARK).is_file() {
        return old;
    }
    data.join("tabdoor-display")
}

/// The file in it that says we installed the driver.
const MARK: &str = "installed-by-tabdoor";
const OLD_MARK: &str = "installed-by-rdesk";

/// Tabdoor installed the driver (so it removes it again).
fn ours() -> bool {
    let dir = own_dir();
    [MARK, OLD_MARK].iter().any(|m| dir.join(m).is_file())
}

/// Install the driver from the package, unless the machine has it already.
/// Needs SYSTEM or Administrator. The driver is signed by the SignPath
/// Foundation, which Windows asks about before installing; its certificate is
/// trusted for the moment of the install only.
pub fn install() -> Result<()> {
    let _one = INSTALL.lock().unwrap_or_else(|e| e.into_inner());
    if device_present() {
        return Ok(());
    }
    let pkg = package().context("this agent package has no Virtual Display Driver (vdd folder)")?;
    let started = Instant::now();
    tracing::info!("virtual display: installing the Virtual Display Driver");
    let dir = own_dir();
    std::fs::create_dir_all(&dir).with_context(|| format!("creating {}", dir.display()))?;
    let xml = dir.join("vdd_settings.xml");
    if !xml.is_file() {
        std::fs::copy(pkg.join("vdd_settings.xml"), &xml).context("copying vdd_settings.xml")?;
    }
    if settings_file().is_none() {
        set_reg_string(VDD_KEY, "VDDPATH", &dir.to_string_lossy()).context("recording the driver's settings folder")?;
    }
    let trust = Trust::add(&pkg.join("signer.cer"))?;
    create_device()?;
    let mut reboot = 0;
    let (hwid, inf) = (wide(HWID), wide(&pkg.join("MttVDD.inf").to_string_lossy()));
    // SAFETY: NUL-terminated strings; reboot is a valid out pointer.
    let ok = unsafe { UpdateDriverForPlugAndPlayDevicesW(std::ptr::null_mut(), hwid.as_ptr(), inf.as_ptr(), INSTALLFLAG_FORCE | INSTALLFLAG_NONINTERACTIVE, &mut reboot) };
    let err = std::io::Error::last_os_error();
    drop(trust);
    if ok == 0 {
        remove_devices();
        bail!("installing the Virtual Display Driver: {err}");
    }
    std::fs::write(dir.join(MARK), b"").context("marking the driver as Tabdoor's")?;
    tracing::info!("virtual display: driver installed in {:.1} s{}", started.elapsed().as_secs_f32(), if reboot != 0 { " (Windows asks for a restart)" } else { "" });
    Ok(())
}

/// Remove the driver's device and install it again (Tabdoor's own install only).
fn reinstall() -> Result<()> {
    {
        let _one = INSTALL.lock().unwrap_or_else(|e| e.into_inner());
        remove_devices();
    }
    install()
}

/// Bring the other displays back and remove the driver, if Tabdoor installed it.
pub fn remove() -> Result<()> {
    let _one = INSTALL.lock().unwrap_or_else(|e| e.into_inner());
    if !ours() {
        return Ok(());
    }
    restore();
    let removed = remove_devices();
    if let Some(pkg) = package() {
        let inf = wide(&pkg.join("MttVDD.inf").to_string_lossy());
        let mut reboot = 0;
        // SAFETY: NUL-terminated path; reboot is a valid out pointer.
        if unsafe { DiUninstallDriverW(std::ptr::null_mut(), inf.as_ptr(), 0, &mut reboot) } == 0 {
            tracing::warn!("virtual display: removing the driver package: {}", std::io::Error::last_os_error());
        }
    }
    let dir = own_dir();
    if reg_string(VDD_KEY, "VDDPATH").is_some_and(|p| PathBuf::from(p) == dir) {
        let (key, value) = (wide(VDD_KEY), wide("VDDPATH"));
        // SAFETY: NUL-terminated strings.
        unsafe { RegDeleteKeyValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), value.as_ptr()) };
    }
    std::fs::remove_dir_all(&dir).with_context(|| format!("removing {}", dir.display()))?;
    tracing::info!("virtual display: removed the Virtual Display Driver ({removed} device{})", if removed == 1 { "" } else { "s" });
    Ok(())
}

/// A device with the driver's hardware id is plugged in (installed by anyone).
fn device_present() -> bool {
    devices(DIGCF_PRESENT, |_, _| ()) > 0
}

/// Restart the driver's device, as disabling and enabling it in Device
/// Manager does (`pnputil /restart-device`): brings a crashed driver back.
fn restart_device() {
    devices(DIGCF_PRESENT, |set, d| {
        // SAFETY: set and d come from the enumeration; p is a sized, initialised struct.
        unsafe {
            let mut p: SP_PROPCHANGE_PARAMS = std::mem::zeroed();
            p.ClassInstallHeader.cbSize = std::mem::size_of::<SP_CLASSINSTALL_HEADER>() as u32;
            p.ClassInstallHeader.InstallFunction = DIF_PROPERTYCHANGE;
            p.StateChange = DICS_PROPCHANGE;
            p.Scope = DICS_FLAG_CONFIGSPECIFIC;
            let ok = SetupDiSetClassInstallParamsW(set, d, &p.ClassInstallHeader, std::mem::size_of::<SP_PROPCHANGE_PARAMS>() as u32) != 0
                && SetupDiCallClassInstaller(DIF_PROPERTYCHANGE, set, d) != 0;
            if !ok {
                tracing::warn!("virtual display: restarting the device: {}", std::io::Error::last_os_error());
            }
        }
    });
}

/// Create the root-enumerated device the driver binds to.
fn create_device() -> Result<()> {
    // SAFETY: the set is destroyed below; d is sized; the hardware id is a
    // double-NUL-terminated UTF-16 list and its byte length is passed.
    unsafe {
        let set = SetupDiCreateDeviceInfoList(&GUID_DEVCLASS_DISPLAY, std::ptr::null_mut());
        if set == -1 {
            bail!("SetupDiCreateDeviceInfoList: {}", std::io::Error::last_os_error());
        }
        let mut d: SP_DEVINFO_DATA = std::mem::zeroed();
        d.cbSize = std::mem::size_of::<SP_DEVINFO_DATA>() as u32;
        let ids: Vec<u16> = HWID.encode_utf16().chain([0, 0]).collect();
        let class = wide("Display");
        let ok = SetupDiCreateDeviceInfoW(set, class.as_ptr(), &GUID_DEVCLASS_DISPLAY, std::ptr::null(), std::ptr::null_mut(), DICD_GENERATE_ID, &mut d) != 0
            && SetupDiSetDeviceRegistryPropertyW(set, &mut d, SPDRP_HARDWAREID, ids.as_ptr().cast(), (ids.len() * 2) as u32) != 0
            && SetupDiCallClassInstaller(DIF_REGISTERDEVICE, set, &d) != 0;
        let err = std::io::Error::last_os_error();
        SetupDiDestroyDeviceInfoList(set);
        if !ok {
            bail!("creating the virtual display device: {err}");
        }
    }
    Ok(())
}

/// Uninstall every device with the driver's hardware id; returns how many.
fn remove_devices() -> usize {
    devices(0, |set, d| {
        let mut reboot = 0;
        // SAFETY: set and d come from the enumeration and are still valid.
        if unsafe { DiUninstallDevice(std::ptr::null_mut(), set, d, 0, &mut reboot) } == 0 {
            tracing::warn!("virtual display: removing a device: {}", std::io::Error::last_os_error());
        }
    })
}

/// Call `f` for each display-class device with the driver's hardware id.
fn devices(flags: SETUP_DI_GET_CLASS_DEVS_FLAGS, mut f: impl FnMut(HDEVINFO, &SP_DEVINFO_DATA)) -> usize {
    let mut n = 0;
    // SAFETY: the set is destroyed below; d and buf are sized as declared.
    unsafe {
        let set = SetupDiGetClassDevsW(&GUID_DEVCLASS_DISPLAY, std::ptr::null(), std::ptr::null_mut(), flags);
        if set == -1 {
            return 0;
        }
        for i in 0.. {
            let mut d: SP_DEVINFO_DATA = std::mem::zeroed();
            d.cbSize = std::mem::size_of::<SP_DEVINFO_DATA>() as u32;
            if SetupDiEnumDeviceInfo(set, i, &mut d) == 0 {
                break;
            }
            let mut buf = [0u16; 512];
            let got = SetupDiGetDeviceRegistryPropertyW(set, &d, SPDRP_HARDWAREID, std::ptr::null_mut(), buf.as_mut_ptr().cast(), (buf.len() * 2) as u32, std::ptr::null_mut()) != 0;
            if got && buf.split(|&c| c == 0).any(|id| String::from_utf16_lossy(id).eq_ignore_ascii_case(HWID)) {
                n += 1;
                f(set, &d);
            }
        }
        SetupDiDestroyDeviceInfoList(set);
    }
    n
}

/// The driver's signer in the machine's Trusted Publishers while this lives
/// (unless it was there already, then it stays).
struct Trust {
    store: HCERTSTORE,
    added: *const CERT_CONTEXT,
}

impl Trust {
    fn add(cer: &std::path::Path) -> Result<Self> {
        let der = std::fs::read(cer).with_context(|| format!("reading {}", cer.display()))?;
        let name = wide("TrustedPublisher");
        // SAFETY: a system store opened by name; closed in drop.
        let store = unsafe { CertOpenStore(CERT_STORE_PROV_SYSTEM_W, 0, 0, CERT_SYSTEM_STORE_LOCAL_MACHINE, name.as_ptr().cast()) };
        if store.is_null() {
            bail!("opening the Trusted Publishers store: {}", std::io::Error::last_os_error());
        }
        let mut ctx = std::ptr::null_mut();
        // SAFETY: der is the certificate's bytes; ctx receives our copy.
        if unsafe { CertAddEncodedCertificateToStore(store, X509_ASN_ENCODING | PKCS_7_ASN_ENCODING, der.as_ptr(), der.len() as u32, CERT_STORE_ADD_NEW, &mut ctx) } == 0 {
            // SAFETY: plain call.
            let e = unsafe { GetLastError() };
            if e != CRYPT_E_EXISTS as u32 {
                // SAFETY: opened above.
                unsafe { CertCloseStore(store, 0) };
                bail!("trusting the driver's publisher: {}", std::io::Error::from_raw_os_error(e as i32));
            }
            ctx = std::ptr::null_mut();
        }
        Ok(Trust { store, added: ctx })
    }
}

impl Drop for Trust {
    fn drop(&mut self) {
        // SAFETY: added is the context CertAdd returned (deleting frees it); store is open.
        unsafe {
            if !self.added.is_null() && CertDeleteCertificateFromStore(self.added) == 0 {
                tracing::warn!("virtual display: removing the driver's publisher from Trusted Publishers failed");
            }
            CertCloseStore(self.store, 0);
        }
    }
}

fn set_reg_string(key: &str, value: &str, data: &str) -> Result<()> {
    let (key, value, data) = (wide(key), wide(value), wide(data));
    // SAFETY: NUL-terminated strings; the size includes the NUL.
    let r = unsafe { RegSetKeyValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), value.as_ptr(), REG_SZ, data.as_ptr().cast(), (data.len() * 2) as u32) };
    if r != 0 {
        bail!("{}", std::io::Error::from_raw_os_error(r as i32));
    }
    Ok(())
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
