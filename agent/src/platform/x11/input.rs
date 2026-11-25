//! Keyboard and mouse injection with XTEST.
//!
//! Runs on its own thread with its own X connection; the data-channel
//! callbacks just push `InputEvent`s into a channel.

use anyhow::{Context, Result};
use std::collections::HashSet;
use std::sync::mpsc::{Receiver, Sender};
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{self, ConnectionExt as _};
use x11rb::wrapper::ConnectionExt as _;
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::CURRENT_TIME;

use crate::input::InputEvent;

pub fn spawn(display: &str) -> Result<Sender<InputEvent>> {
    let (tx, rx) = std::sync::mpsc::channel();
    let (conn, screen) = x11rb::connect(Some(display)).with_context(|| format!("connect to X display {display}"))?;
    std::thread::Builder::new()
        .name("input".into())
        .spawn(move || {
            if let Err(e) = run(conn, screen, rx) {
                tracing::error!("input thread stopped: {e:#}");
            }
        })?;
    Ok(tx)
}

fn run(conn: impl Connection, screen: usize, rx: Receiver<InputEvent>) -> Result<()> {
    let root = conn.setup().roots[screen].root;
    let mut typist = Typist::default();
    let mut keys_down: HashSet<u8> = HashSet::new();
    let mut buttons_down: HashSet<u8> = HashSet::new();

    let fake = |kind: u8, detail: u8, x: i16, y: i16| conn.xtest_fake_input(kind, detail, CURRENT_TIME, root, x, y, 0);

    while let Ok(ev) = rx.recv() {
        match ev {
            InputEvent::MouseMove { x, y } => {
                let clamp = |v: i32| v.clamp(0, i16::MAX as i32) as i16;
                fake(xproto::MOTION_NOTIFY_EVENT, 0, clamp(x), clamp(y))?;
            }
            InputEvent::MouseDown { b } => {
                if let Some(btn) = x_button(b) {
                    buttons_down.insert(btn);
                    fake(xproto::BUTTON_PRESS_EVENT, btn, 0, 0)?;
                }
            }
            InputEvent::MouseUp { b } => {
                if let Some(btn) = x_button(b) {
                    buttons_down.remove(&btn);
                    fake(xproto::BUTTON_RELEASE_EVENT, btn, 0, 0)?;
                }
            }
            InputEvent::Wheel { dx, dy } => {
                // X11 wheel = buttons 4/5 (vertical), 6/7 (horizontal).
                let clicks = |n: i32, neg: u8, pos: u8| (0..n.unsigned_abs().min(20)).map(move |_| if n < 0 { neg } else { pos });
                for btn in clicks(dy, 4, 5).chain(clicks(dx, 6, 7)) {
                    fake(xproto::BUTTON_PRESS_EVENT, btn, 0, 0)?;
                    fake(xproto::BUTTON_RELEASE_EVENT, btn, 0, 0)?;
                }
            }
            InputEvent::KeyDown { code } => {
                if let Some(kc) = x_keycode(&code) {
                    keys_down.insert(kc);
                    fake(xproto::KEY_PRESS_EVENT, kc, 0, 0)?;
                } else {
                    tracing::debug!("unmapped key code {code}");
                }
            }
            InputEvent::KeyUp { code } => {
                if let Some(kc) = x_keycode(&code) {
                    keys_down.remove(&kc);
                    fake(xproto::KEY_RELEASE_EVENT, kc, 0, 0)?;
                }
            }
            InputEvent::Sas => {
                // No secure attention sequence on X11: just press the keys.
                let keys: Vec<u8> = ["ControlLeft", "AltLeft", "Delete"].iter().filter_map(|c| x_keycode(c)).collect();
                for &kc in &keys {
                    fake(xproto::KEY_PRESS_EVENT, kc, 0, 0)?;
                }
                for &kc in keys.iter().rev() {
                    fake(xproto::KEY_RELEASE_EVENT, kc, 0, 0)?;
                }
            }
            InputEvent::Text { s } => typist.type_text(&conn, root, &s)?,
            InputEvent::Reset => {
                for kc in keys_down.drain() {
                    fake(xproto::KEY_RELEASE_EVENT, kc, 0, 0)?;
                }
                for btn in buttons_down.drain() {
                    fake(xproto::BUTTON_RELEASE_EVENT, btn, 0, 0)?;
                }
            }
        }
        conn.flush()?;
    }
    Ok(())
}

/// The keysym that types `c` (X11 keysyms: Latin-1 as is, the rest
/// 0x01000000 + code point).
pub fn keysym_for(c: char) -> u32 {
    match c {
        '\n' | '\r' => 0xff0d, // Return
        '\t' => 0xff09,        // Tab
        '\u{8}' => 0xff08,     // BackSpace
        ' '..='~' | '\u{a0}'..='\u{ff}' => c as u32,
        _ => 0x0100_0000 + c as u32,
    }
}

/// Types text whatever the remote's keyboard layout, like xdotool: a
/// character on the current keymap is pressed there (with Shift for the
/// second level); any other is mapped onto a spare keycode for the moment.
#[derive(Default)]
struct Typist {
    /// A keycode with no symbols, borrowed for characters not on the keymap.
    spare: Option<u8>,
}

impl Typist {
    fn type_text(&mut self, conn: &impl Connection, root: xproto::Window, text: &str) -> Result<()> {
        let setup = conn.setup();
        let (min, max) = (setup.min_keycode, setup.max_keycode);
        let map = conn.get_keyboard_mapping(min, max - min + 1)?.reply()?;
        let per = usize::from(map.keysyms_per_keycode.max(1));
        let shift = x_keycode("ShiftLeft").unwrap_or(50);
        let fake = |kind: u8, detail: u8| conn.xtest_fake_input(kind, detail, CURRENT_TIME, root, 0, 0, 0);
        let mut borrowed = false;
        for c in text.chars() {
            let sym = keysym_for(c);
            // On the keymap already? Level 0 plain, level 1 with Shift.
            let found = map.keysyms.chunks(per).enumerate().find_map(|(i, syms)| {
                let kc = min + i as u8;
                if syms.first() == Some(&sym) {
                    Some((kc, false))
                } else if syms.get(1) == Some(&sym) {
                    Some((kc, true))
                } else {
                    None
                }
            });
            let (kc, shifted) = match found {
                Some(f) => f,
                None => {
                    let Some(kc) = self.spare_keycode(&map.keysyms, per, min) else {
                        tracing::debug!("no spare keycode to type {c:?}");
                        continue;
                    };
                    conn.change_keyboard_mapping(1, kc, 2, &[sym, sym])?;
                    conn.sync()?;
                    borrowed = true;
                    (kc, false)
                }
            };
            if shifted {
                fake(xproto::KEY_PRESS_EVENT, shift)?;
            }
            fake(xproto::KEY_PRESS_EVENT, kc)?;
            fake(xproto::KEY_RELEASE_EVENT, kc)?;
            if shifted {
                fake(xproto::KEY_RELEASE_EVENT, shift)?;
            }
            conn.flush()?;
            if found.is_none() {
                // Let clients read the key before the mapping changes again.
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
        }
        if let (true, Some(kc)) = (borrowed, self.spare) {
            std::thread::sleep(std::time::Duration::from_millis(50));
            conn.change_keyboard_mapping(1, kc, 2, &[0, 0])?;
            conn.flush()?;
        }
        Ok(())
    }

    /// The highest keycode without any symbols, found once.
    fn spare_keycode(&mut self, keysyms: &[u32], per: usize, min: u8) -> Option<u8> {
        if self.spare.is_none() {
            self.spare = keysyms
                .chunks(per)
                .enumerate()
                .rev()
                .find(|(_, syms)| syms.iter().all(|&s| s == 0))
                .map(|(i, _)| min + i as u8);
        }
        self.spare
    }
}

fn x_button(browser: u8) -> Option<u8> {
    match browser {
        0 => Some(1),
        1 => Some(2),
        2 => Some(3),
        3 => Some(8),
        4 => Some(9),
        _ => None,
    }
}

/// KeyboardEvent.code -> X keycode. X keycodes on evdev-based servers are the
/// Linux evdev scancode + 8, and `code` names physical keys, so this is a fixed
/// table that works regardless of the remote keyboard layout setting.
pub fn x_keycode(code: &str) -> Option<u8> {
    let evdev: u16 = match code {
        "Escape" => 1,
        "Digit1" => 2, "Digit2" => 3, "Digit3" => 4, "Digit4" => 5, "Digit5" => 6,
        "Digit6" => 7, "Digit7" => 8, "Digit8" => 9, "Digit9" => 10, "Digit0" => 11,
        "Minus" => 12, "Equal" => 13, "Backspace" => 14, "Tab" => 15,
        "KeyQ" => 16, "KeyW" => 17, "KeyE" => 18, "KeyR" => 19, "KeyT" => 20,
        "KeyY" => 21, "KeyU" => 22, "KeyI" => 23, "KeyO" => 24, "KeyP" => 25,
        "BracketLeft" => 26, "BracketRight" => 27, "Enter" => 28, "ControlLeft" => 29,
        "KeyA" => 30, "KeyS" => 31, "KeyD" => 32, "KeyF" => 33, "KeyG" => 34,
        "KeyH" => 35, "KeyJ" => 36, "KeyK" => 37, "KeyL" => 38,
        "Semicolon" => 39, "Quote" => 40, "Backquote" => 41, "ShiftLeft" => 42, "Backslash" => 43,
        "KeyZ" => 44, "KeyX" => 45, "KeyC" => 46, "KeyV" => 47, "KeyB" => 48,
        "KeyN" => 49, "KeyM" => 50, "Comma" => 51, "Period" => 52, "Slash" => 53,
        "ShiftRight" => 54, "NumpadMultiply" => 55, "AltLeft" => 56, "Space" => 57, "CapsLock" => 58,
        "F1" => 59, "F2" => 60, "F3" => 61, "F4" => 62, "F5" => 63,
        "F6" => 64, "F7" => 65, "F8" => 66, "F9" => 67, "F10" => 68,
        "NumLock" => 69, "ScrollLock" => 70,
        "Numpad7" => 71, "Numpad8" => 72, "Numpad9" => 73, "NumpadSubtract" => 74,
        "Numpad4" => 75, "Numpad5" => 76, "Numpad6" => 77, "NumpadAdd" => 78,
        "Numpad1" => 79, "Numpad2" => 80, "Numpad3" => 81, "Numpad0" => 82, "NumpadDecimal" => 83,
        "IntlBackslash" => 86, "F11" => 87, "F12" => 88, "IntlRo" => 89,
        "NumpadEnter" => 96, "ControlRight" => 97, "NumpadDivide" => 98, "PrintScreen" => 99,
        "AltRight" => 100, "Home" => 102, "ArrowUp" => 103, "PageUp" => 104,
        "ArrowLeft" => 105, "ArrowRight" => 106, "End" => 107, "ArrowDown" => 108,
        "PageDown" => 109, "Insert" => 110, "Delete" => 111,
        "AudioVolumeMute" => 113, "AudioVolumeDown" => 114, "AudioVolumeUp" => 115,
        "NumpadEqual" => 117, "Pause" => 119, "NumpadComma" => 121,
        "Lang1" => 122, "Lang2" => 123, "IntlYen" => 124,
        "MetaLeft" => 125, "MetaRight" => 126, "ContextMenu" => 127,
        _ => return None,
    };
    u8::try_from(evdev + 8).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keymap_matches_evdev_plus_8() {
        assert_eq!(x_keycode("KeyA"), Some(38));
        assert_eq!(x_keycode("Escape"), Some(9));
        assert_eq!(x_keycode("Enter"), Some(36));
        assert_eq!(x_keycode("ArrowUp"), Some(111));
        assert_eq!(x_keycode("MetaLeft"), Some(133));
        assert_eq!(x_keycode("NotAKey"), None);
    }

    #[test]
    fn keysyms_for_text() {
        assert_eq!(keysym_for('a'), 0x61);
        assert_eq!(keysym_for('é'), 0xe9);
        assert_eq!(keysym_for('\n'), 0xff0d);
        assert_eq!(keysym_for('你'), 0x0100_4f60);
        assert_eq!(keysym_for('😀'), 0x0101_f600);
    }
}

/// Types into whatever has focus on $RDESK_TEST_DISPLAY (an X server with,
/// say, an xterm running `cat > file`). `cargo test -- --ignored types_text`.
#[cfg(test)]
#[test]
#[ignore]
fn types_text_on_a_real_display() {
    let display = std::env::var("RDESK_TEST_DISPLAY").expect("set RDESK_TEST_DISPLAY");
    let tx = spawn(&display).unwrap();
    tx.send(InputEvent::Text { s: std::env::var("RDESK_TEST_TEXT").unwrap_or_else(|_| "Hello, wörld 你好 😀\n".into()) }).unwrap();
    std::thread::sleep(std::time::Duration::from_secs(1));
}
