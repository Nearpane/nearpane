//! Cursor shapes: poll `GetCursorInfo` and convert the cursor's bitmaps when
//! the handle changes. Windows has no "cursor changed" event for other
//! processes' cursors; a 30 ms poll is cheap and feels instant.

use anyhow::Result;
use std::time::Duration;
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorInfo, GetIconInfo, CURSORINFO, CURSOR_SHOWING, HCURSOR, ICONINFO};

use super::pure::{color_cursor, mono_cursor};
use crate::platform::CursorImage;

pub fn watch(on_change: &mut dyn FnMut(CursorImage)) -> Result<()> {
    let mut last: Option<usize> = None;
    loop {
        // SAFETY: CURSORINFO is plain data; cbSize set as the API requires.
        let mut ci: CURSORINFO = unsafe { std::mem::zeroed() };
        ci.cbSize = std::mem::size_of::<CURSORINFO>() as u32;
        if unsafe { GetCursorInfo(&mut ci) } != 0 {
            let shown = ci.flags & CURSOR_SHOWING != 0 && !ci.hCursor.is_null();
            let id = if shown { ci.hCursor as usize } else { 0 };
            if last != Some(id) {
                last = Some(id);
                let img = if shown { image(ci.hCursor) } else { Some(hidden()) };
                match img {
                    Some(img) => on_change(img),
                    None => tracing::debug!("couldn't read cursor {id:#x}"),
                }
            }
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

/// A fully transparent cursor (applications hid the pointer).
fn hidden() -> CursorImage {
    CursorImage { serial: 0, width: 1, height: 1, hot_x: 0, hot_y: 0, rgba: vec![0; 4] }
}

fn image(cursor: HCURSOR) -> Option<CursorImage> {
    // SAFETY: ICONINFO is plain data; GetIconInfo fills it and hands us two
    // bitmaps (the colour one may be null) that we must delete.
    let mut info: ICONINFO = unsafe { std::mem::zeroed() };
    if unsafe { GetIconInfo(cursor, &mut info) } == 0 {
        return None;
    }
    let result = convert(&info);
    unsafe {
        if !info.hbmMask.is_null() {
            DeleteObject(info.hbmMask);
        }
        if !info.hbmColor.is_null() {
            DeleteObject(info.hbmColor);
        }
    }
    let (width, height, rgba) = result?;
    Some(CursorImage { serial: cursor as u64, width, height, hot_x: info.xHotspot, hot_y: info.yHotspot, rgba })
}

fn convert(info: &ICONINFO) -> Option<(u32, u32, Vec<u8>)> {
    let (mw, mh) = size(info.hbmMask)?;
    if info.hbmColor.is_null() {
        // Monochrome: the mask bitmap holds AND over XOR, twice as tall.
        let h = mh / 2;
        let mask = bits(info.hbmMask, mw, mh)?;
        Some((mw as u32, h as u32, mono_cursor(&mask, mw, h)))
    } else {
        let (w, h) = size(info.hbmColor)?;
        let color = bits(info.hbmColor, w, h)?;
        let mask = if (mw, mh) == (w, h) { bits(info.hbmMask, w, h)? } else { Vec::new() };
        Some((w as u32, h as u32, color_cursor(&color, &mask, w, h)))
    }
}

fn size(bitmap: HBITMAP) -> Option<(usize, usize)> {
    // SAFETY: BITMAP is plain data and the size passed matches it.
    let mut bm: BITMAP = unsafe { std::mem::zeroed() };
    let n = unsafe { GetObjectW(bitmap, std::mem::size_of::<BITMAP>() as i32, (&mut bm as *mut BITMAP).cast()) };
    (n != 0 && bm.bmWidth > 0 && bm.bmHeight > 0 && bm.bmWidth <= 512 && bm.bmHeight <= 1024)
        .then_some((bm.bmWidth as usize, bm.bmHeight as usize))
}

/// The bitmap as top-down 32-bit BGRA (monochrome bitmaps come out black/white).
fn bits(bitmap: HBITMAP, w: usize, h: usize) -> Option<Vec<u8>> {
    let mut buf = vec![0u8; w * h * 4];
    // SAFETY: the header describes a buffer of exactly `buf`'s size; the
    // screen DC is released below.
    unsafe {
        let mut bi: BITMAPINFO = std::mem::zeroed();
        bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bi.bmiHeader.biWidth = w as i32;
        bi.bmiHeader.biHeight = -(h as i32); // negative = top-down
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        bi.bmiHeader.biCompression = BI_RGB;
        let dc = GetDC(std::ptr::null_mut());
        let lines = GetDIBits(dc, bitmap, 0, h as u32, buf.as_mut_ptr().cast(), &mut bi, DIB_RGB_COLORS);
        ReleaseDC(std::ptr::null_mut(), dc);
        (lines == h as i32).then_some(buf)
    }
}
