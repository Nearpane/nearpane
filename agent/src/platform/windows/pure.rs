//! The parts of the Windows backend that are plain data crunching (key table,
//! cursor bitmaps, display mode choice). Compiled on every OS so the tests run
//! in Linux CI too.

/// How to press a key with `SendInput`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Key {
    /// Set-1 scan code; `true` = extended (E0-prefixed). Scan codes name
    /// physical keys, like `KeyboardEvent.code`, so the remote keyboard layout
    /// decides what character comes out.
    Scan(u16, bool),
    /// Virtual-key code, for keys whose scan codes `SendInput` handles badly
    /// (Pause, Num Lock, media keys); `true` = extended.
    Vk(u16, bool),
}

/// KeyboardEvent.code -> key to press.
pub fn key(code: &str) -> Option<Key> {
    use Key::{Scan, Vk};
    let k = match code {
        "Escape" => Scan(0x01, false),
        "Digit1" => Scan(0x02, false), "Digit2" => Scan(0x03, false), "Digit3" => Scan(0x04, false),
        "Digit4" => Scan(0x05, false), "Digit5" => Scan(0x06, false), "Digit6" => Scan(0x07, false),
        "Digit7" => Scan(0x08, false), "Digit8" => Scan(0x09, false), "Digit9" => Scan(0x0A, false),
        "Digit0" => Scan(0x0B, false), "Minus" => Scan(0x0C, false), "Equal" => Scan(0x0D, false),
        "Backspace" => Scan(0x0E, false), "Tab" => Scan(0x0F, false),
        "KeyQ" => Scan(0x10, false), "KeyW" => Scan(0x11, false), "KeyE" => Scan(0x12, false),
        "KeyR" => Scan(0x13, false), "KeyT" => Scan(0x14, false), "KeyY" => Scan(0x15, false),
        "KeyU" => Scan(0x16, false), "KeyI" => Scan(0x17, false), "KeyO" => Scan(0x18, false),
        "KeyP" => Scan(0x19, false), "BracketLeft" => Scan(0x1A, false), "BracketRight" => Scan(0x1B, false),
        "Enter" => Scan(0x1C, false), "ControlLeft" => Scan(0x1D, false),
        "KeyA" => Scan(0x1E, false), "KeyS" => Scan(0x1F, false), "KeyD" => Scan(0x20, false),
        "KeyF" => Scan(0x21, false), "KeyG" => Scan(0x22, false), "KeyH" => Scan(0x23, false),
        "KeyJ" => Scan(0x24, false), "KeyK" => Scan(0x25, false), "KeyL" => Scan(0x26, false),
        "Semicolon" => Scan(0x27, false), "Quote" => Scan(0x28, false), "Backquote" => Scan(0x29, false),
        "ShiftLeft" => Scan(0x2A, false), "Backslash" => Scan(0x2B, false),
        "KeyZ" => Scan(0x2C, false), "KeyX" => Scan(0x2D, false), "KeyC" => Scan(0x2E, false),
        "KeyV" => Scan(0x2F, false), "KeyB" => Scan(0x30, false), "KeyN" => Scan(0x31, false),
        "KeyM" => Scan(0x32, false), "Comma" => Scan(0x33, false), "Period" => Scan(0x34, false),
        "Slash" => Scan(0x35, false), "ShiftRight" => Scan(0x36, false), "NumpadMultiply" => Scan(0x37, false),
        "AltLeft" => Scan(0x38, false), "Space" => Scan(0x39, false), "CapsLock" => Scan(0x3A, false),
        "F1" => Scan(0x3B, false), "F2" => Scan(0x3C, false), "F3" => Scan(0x3D, false),
        "F4" => Scan(0x3E, false), "F5" => Scan(0x3F, false), "F6" => Scan(0x40, false),
        "F7" => Scan(0x41, false), "F8" => Scan(0x42, false), "F9" => Scan(0x43, false),
        "F10" => Scan(0x44, false), "ScrollLock" => Scan(0x46, false),
        "Numpad7" => Scan(0x47, false), "Numpad8" => Scan(0x48, false), "Numpad9" => Scan(0x49, false),
        "NumpadSubtract" => Scan(0x4A, false), "Numpad4" => Scan(0x4B, false), "Numpad5" => Scan(0x4C, false),
        "Numpad6" => Scan(0x4D, false), "NumpadAdd" => Scan(0x4E, false), "Numpad1" => Scan(0x4F, false),
        "Numpad2" => Scan(0x50, false), "Numpad3" => Scan(0x51, false), "Numpad0" => Scan(0x52, false),
        "NumpadDecimal" => Scan(0x53, false), "IntlBackslash" => Scan(0x56, false),
        "F11" => Scan(0x57, false), "F12" => Scan(0x58, false), "NumpadEqual" => Scan(0x59, false),
        "KanaMode" => Scan(0x70, false), "IntlRo" => Scan(0x73, false), "Convert" => Scan(0x79, false),
        "NonConvert" => Scan(0x7B, false), "IntlYen" => Scan(0x7D, false), "NumpadComma" => Scan(0x7E, false),
        "NumpadEnter" => Scan(0x1C, true), "ControlRight" => Scan(0x1D, true),
        "NumpadDivide" => Scan(0x35, true), "PrintScreen" => Scan(0x37, true), "AltRight" => Scan(0x38, true),
        "Home" => Scan(0x47, true), "ArrowUp" => Scan(0x48, true), "PageUp" => Scan(0x49, true),
        "ArrowLeft" => Scan(0x4B, true), "ArrowRight" => Scan(0x4D, true), "End" => Scan(0x4F, true),
        "ArrowDown" => Scan(0x50, true), "PageDown" => Scan(0x51, true), "Insert" => Scan(0x52, true),
        "Delete" => Scan(0x53, true), "MetaLeft" => Scan(0x5B, true), "MetaRight" => Scan(0x5C, true),
        "ContextMenu" => Scan(0x5D, true),
        "Pause" => Vk(0x13, false),
        "NumLock" => Vk(0x90, true),
        "AudioVolumeMute" => Vk(0xAD, false), "AudioVolumeDown" => Vk(0xAE, false), "AudioVolumeUp" => Vk(0xAF, false),
        "Lang1" => Vk(0x15, false), // Hangul / Kana
        "Lang2" => Vk(0x19, false), // Hanja / Kanji
        _ => return None,
    };
    Some(k)
}

/// RGBA from a colour cursor: `bgra` is its 32-bit colour bitmap (top-down),
/// `mask` its AND mask read as 32-bit (any non-zero byte = bit set), used for
/// transparency when the colour bitmap has no alpha channel.
pub fn color_cursor(bgra: &[u8], mask: &[u8], w: usize, h: usize) -> Vec<u8> {
    let n = w * h;
    let has_alpha = bgra[..n * 4].as_chunks::<4>().0.iter().any(|p| p[3] != 0);
    let mut out = Vec::with_capacity(n * 4);
    for i in 0..n {
        let p = &bgra[i * 4..i * 4 + 4];
        let a = if has_alpha {
            p[3]
        } else if mask.get(i * 4..i * 4 + 3).is_some_and(|m| m.iter().any(|&b| b != 0)) {
            0
        } else {
            255
        };
        out.extend_from_slice(&[p[2], p[1], p[0], a]);
    }
    out
}

/// RGBA from a monochrome cursor: `mask` is the AND mask (rows 0..h) over the
/// XOR mask (rows h..2h), read as 32-bit. AND/XOR: 0/0 black, 0/1 white,
/// 1/0 transparent, 1/1 "invert the screen", which a browser can't do: those
/// pixels become black with a white outline, so e.g. the text I-beam stays
/// visible on both light and dark backgrounds.
pub fn mono_cursor(mask: &[u8], w: usize, h: usize) -> Vec<u8> {
    let bit = |row: usize, x: usize| mask[(row * w + x) * 4..(row * w + x) * 4 + 3].iter().any(|&b| b != 0);
    let mut out = vec![0u8; w * h * 4];
    let mut invert = vec![false; w * h];
    for y in 0..h {
        for x in 0..w {
            let (and, xor) = (bit(y, x), bit(y + h, x));
            let px = match (and, xor) {
                (false, false) => [0, 0, 0, 255],
                (false, true) => [255, 255, 255, 255],
                (true, false) => [0, 0, 0, 0],
                (true, true) => {
                    invert[y * w + x] = true;
                    [0, 0, 0, 255]
                }
            };
            out[(y * w + x) * 4..(y * w + x) * 4 + 4].copy_from_slice(&px);
        }
    }
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if out[i * 4 + 3] != 0 {
                continue;
            }
            let near = |dx: isize, dy: isize| {
                let (nx, ny) = (x as isize + dx, y as isize + dy);
                nx >= 0 && ny >= 0 && (nx as usize) < w && (ny as usize) < h && invert[ny as usize * w + nx as usize]
            };
            if near(-1, 0) || near(1, 0) || near(0, -1) || near(0, 1) {
                out[i * 4..i * 4 + 4].copy_from_slice(&[255, 255, 255, 255]);
            }
        }
    }
    out
}

/// Of the display modes the adapter offers, the one that fills most of the
/// browser window (`want`), allowing a mode a little larger than the window
/// (the browser scales it down, by at most `MIN_SCALE`); on a tie, the one
/// scaled least. If none qualifies, the smallest. Windows can't make up
/// arbitrary sizes the way an X server with the dummy driver can, and a
/// basic adapter offers only a few (1440x900 but no 1280x800, say).
pub fn pick_mode(modes: &[(u32, u32)], want: (u32, u32)) -> Option<(u32, u32)> {
    const MIN_SCALE: f64 = 0.88;
    let (ww, wh) = (f64::from(want.0.max(1)), f64::from(want.1.max(1)));
    // (percent of the window filled, scale) once fitted into the window.
    let fit = |m: &(u32, u32)| {
        let s = (ww / f64::from(m.0.max(1))).min(wh / f64::from(m.1.max(1))).min(1.0);
        let filled = f64::from(m.0) * s * f64::from(m.1) * s / (ww * wh);
        ((filled * 100.0).round() as u32, s)
    };
    let area = |m: &&(u32, u32)| u64::from(m.0) * u64::from(m.1);
    modes
        .iter()
        .filter(|m| fit(m).1 >= MIN_SCALE)
        .max_by(|a, b| {
            let (fa, sa) = fit(a);
            let (fb, sb) = fit(b);
            fa.cmp(&fb).then(sa.total_cmp(&sb))
        })
        .or_else(|| modes.iter().min_by_key(area))
        .copied()
}

/// Marks the resolutions Tabdoor added to the Virtual Display Driver's
/// `vdd_settings.xml` (the others are the user's own and stay).
const VDD_MARK: &str = "<!--tabdoor-->";
/// The same, from before the rename to Tabdoor.
const OLD_VDD_MARK: &str = "<!--rdesk-->";

/// The `<resolution>` blocks of a `vdd_settings.xml`, as (start, end) byte ranges.
fn vdd_blocks(xml: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(s) = xml[at..].find("<resolution>").map(|i| at + i) {
        let Some(e) = xml[s..].find("</resolution>").map(|i| s + i + "</resolution>".len()) else { break };
        out.push((s, e));
        at = e;
    }
    out
}

fn tag_num(block: &str, tag: &str) -> Option<u32> {
    let open = format!("<{tag}>");
    let s = block.find(&open)? + open.len();
    let e = s + block[s..].find(&format!("</{tag}>"))?;
    block[s..e].trim().parse().ok()
}

/// Whether the driver's settings list `w`x`h` (at any refresh rate).
pub fn vdd_has_mode(xml: &str, w: u32, h: u32) -> bool {
    vdd_blocks(xml).iter().any(|&(s, e)| tag_num(&xml[s..e], "width") == Some(w) && tag_num(&xml[s..e], "height") == Some(h))
}

/// Add `w`x`h` to the driver's settings (the global refresh rates apply to
/// it too), keeping at most `keep` of the sizes Tabdoor added: the oldest go.
/// None if the file has no `<resolutions>` list.
pub fn vdd_add_mode(xml: &str, w: u32, h: u32, keep: usize) -> Option<String> {
    let close = xml.find("</resolutions>")?;
    let block = format!("<resolution>{VDD_MARK}<width>{w}</width><height>{h}</height><refresh_rate>60</refresh_rate></resolution>\n    ");
    let mut out = format!("{}{block}{}", &xml[..close], &xml[close..]);
    loop {
        let ours: Vec<_> = vdd_blocks(&out).into_iter().filter(|&(s, e)| [VDD_MARK, OLD_VDD_MARK].iter().any(|m| out[s..e].contains(m))).collect();
        if ours.len() <= keep.max(1) {
            return Some(out);
        }
        let (s, mut e) = ours[0];
        // Take the whitespace after it along.
        e += out[e..].len() - out[e..].trim_start().len();
        out.replace_range(s..e, "");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys() {
        assert_eq!(key("KeyA"), Some(Key::Scan(0x1E, false)));
        assert_eq!(key("ArrowUp"), Some(Key::Scan(0x48, true)));
        assert_eq!(key("MetaLeft"), Some(Key::Scan(0x5B, true)));
        assert_eq!(key("NumLock"), Some(Key::Vk(0x90, true)));
        assert_eq!(key("Nope"), None);
        // Same physical keys as the X11 table (evdev = set-1 scan code for the basic block).
        #[cfg(target_os = "linux")]
        for code in ["KeyQ", "Digit0", "F10", "Numpad3", "Space", "F12"] {
            let Some(Key::Scan(sc, false)) = key(code) else { panic!("{code}") };
            assert_eq!(Some(sc as u8 + 8), crate::platform::x11::input::x_keycode(code), "{code}");
        }
    }

    fn mask32(bits: &[u8]) -> Vec<u8> {
        bits.iter().flat_map(|&b| if b == 1 { [255, 255, 255, 0] } else { [0, 0, 0, 0] }).collect()
    }

    #[test]
    fn mono() {
        // 3x1: transparent, invert, white. AND row then XOR row.
        let rgba = mono_cursor(&mask32(&[1, 1, 0, /* xor */ 0, 1, 1]), 3, 1);
        assert_eq!(&rgba[0..4], &[255, 255, 255, 255], "outline next to the inverted pixel");
        assert_eq!(&rgba[4..8], &[0, 0, 0, 255]);
        assert_eq!(&rgba[8..12], &[255, 255, 255, 255]);
        let rgba = mono_cursor(&mask32(&[1, 0, /* xor */ 0, 0]), 2, 1);
        assert_eq!(rgba, vec![0, 0, 0, 0, 0, 0, 0, 255]);
    }

    #[test]
    fn color() {
        // With alpha: kept, channels swapped.
        assert_eq!(color_cursor(&[1, 2, 3, 128], &mask32(&[1]), 1, 1), vec![3, 2, 1, 128]);
        // Without alpha: the mask decides.
        assert_eq!(color_cursor(&[1, 2, 3, 0, 4, 5, 6, 0], &mask32(&[1, 0]), 2, 1), vec![3, 2, 1, 0, 6, 5, 4, 255]);
    }

    #[test]
    fn modes() {
        let m = [(1024, 768), (1280, 720), (1280, 1024), (1920, 1080)];
        assert_eq!(pick_mode(&m, (1600, 900)), Some((1280, 720)));
        assert_eq!(pick_mode(&m, (1920, 1200)), Some((1920, 1080)));
        assert_eq!(pick_mode(&m, (800, 600)), Some((1024, 768)));
        assert_eq!(pick_mode(&[], (800, 600)), None);
        // A basic display adapter's list: a slightly larger mode, scaled down a
        // little, beats a much smaller one.
        let basic = [(640, 480), (800, 600), (1024, 768), (1280, 1024), (1600, 1200), (1280, 960), (1440, 900), (1680, 1050), (1920, 1200), (1920, 1080)];
        assert_eq!(pick_mode(&basic, (1440, 896)), Some((1440, 900)));
        assert_eq!(pick_mode(&basic, (1280, 800)), Some((1440, 900)));
        assert_eq!(pick_mode(&basic, (1280, 720)), Some((1024, 768)));
        assert_eq!(pick_mode(&basic, (1024, 768)), Some((1024, 768)));
        assert_eq!(pick_mode(&basic, (1920, 1080)), Some((1920, 1080)));
        assert_eq!(pick_mode(&basic, (640, 480)), Some((640, 480)));
    }

    #[test]
    fn vdd_settings_get_our_sizes_and_drop_the_oldest() {
        let xml = "<vdd_settings>\n<resolutions>\n    <resolution>\n        <width>1920</width>\n        <height>1080</height>\n        <refresh_rate>30</refresh_rate>\n    </resolution>\n</resolutions>\n</vdd_settings>";
        assert!(vdd_has_mode(xml, 1920, 1080));
        assert!(!vdd_has_mode(xml, 1700, 1000));
        let a = vdd_add_mode(xml, 1700, 1000, 2).unwrap();
        assert!(vdd_has_mode(&a, 1700, 1000) && vdd_has_mode(&a, 1920, 1080));
        let b = vdd_add_mode(&a, 1280, 720, 2).unwrap();
        let c = vdd_add_mode(&b, 2000, 1100, 2).unwrap();
        // The oldest of ours went; the user's own stayed.
        assert!(!vdd_has_mode(&c, 1700, 1000));
        assert!(vdd_has_mode(&c, 1280, 720) && vdd_has_mode(&c, 2000, 1100) && vdd_has_mode(&c, 1920, 1080));
        assert!(c.ends_with("</resolutions>\n</vdd_settings>"));
        assert_eq!(vdd_add_mode("<vdd_settings/>", 1, 1, 2), None);
    }
}
