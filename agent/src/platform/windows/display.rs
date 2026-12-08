//! Screen size of the primary monitor, changed through the display modes the
//! graphics driver offers (the closest one that fits the browser window).
//! Changes are not saved: signing out restores the configured resolution.

use anyhow::{bail, Result};
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

use super::pure::pick_mode;

pub fn current_size() -> Result<(u32, u32)> {
    // SAFETY: plain metric queries.
    let (w, h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    if w <= 0 || h <= 0 {
        bail!("no primary monitor");
    }
    Ok((w as u32, h as u32))
}

pub fn resize(w: u32, h: u32) -> Result<(u32, u32)> {
    let mut modes = Vec::new();
    let mut i = 0;
    loop {
        let mut dm = devmode();
        // SAFETY: dm is a properly sized DEVMODEW; null = the primary display.
        if unsafe { EnumDisplaySettingsW(std::ptr::null(), i, &mut dm) } == 0 {
            break;
        }
        if dm.dmBitsPerPel == 32 {
            modes.push((dm.dmPelsWidth, dm.dmPelsHeight));
        }
        i += 1;
    }
    let Some((mw, mh)) = pick_mode(&modes, (w, h)) else { bail!("the display offers no modes") };
    let current = current_size()?;
    if (mw, mh) == current {
        return Ok(current);
    }
    let mut dm = devmode();
    dm.dmPelsWidth = mw;
    dm.dmPelsHeight = mh;
    dm.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT;
    // SAFETY: dm is valid for the call; 0 = change now, don't save it.
    let r = unsafe { ChangeDisplaySettingsExW(std::ptr::null(), &dm, std::ptr::null_mut(), 0, std::ptr::null()) };
    if r != DISP_CHANGE_SUCCESSFUL {
        bail!("ChangeDisplaySettingsEx({mw}x{mh}) failed: {r}");
    }
    tracing::info!("resized primary monitor to {mw}x{mh} (asked for {w}x{h})");
    Ok((mw, mh))
}

/// The primary display's refresh rate now (Hz); None if the driver says "default" (0 or 1).
pub fn refresh_rate() -> Option<u32> {
    let mut dm = devmode();
    // SAFETY: dm is a properly sized DEVMODEW; null = the primary display.
    if unsafe { EnumDisplaySettingsW(std::ptr::null(), ENUM_CURRENT_SETTINGS, &mut dm) } == 0 {
        return None;
    }
    Some(dm.dmDisplayFrequency).filter(|hz| *hz > 1)
}

fn devmode() -> DEVMODEW {
    // SAFETY: DEVMODEW is plain data; dmSize tells Windows which version it is.
    let mut dm: DEVMODEW = unsafe { std::mem::zeroed() };
    dm.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
    dm
}
