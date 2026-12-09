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
use x11rb::protocol::xkb::{self, ConnectionExt as _};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::protocol::Event;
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
    let mut keymap = Keymap::load(&conn);
    let mut keys_down: HashSet<u8> = HashSet::new();
    let mut buttons_down: HashSet<u8> = HashSet::new();

    let fake = |kind: u8, detail: u8, x: i16, y: i16| conn.xtest_fake_input(kind, detail, CURRENT_TIME, root, x, y, 0);

    while let Ok(ev) = rx.recv() {
        // A changed keymap (setxkbmap, the desktop's keyboard settings) may
        // move keys to other keycodes: every client gets MappingNotify.
        let mut remapped = false;
        while let Some(xev) = conn.poll_for_event()? {
            remapped |= matches!(xev, Event::MappingNotify(_) | Event::XkbNewKeyboardNotify(_) | Event::XkbMapNotify(_));
        }
        if remapped {
            keymap = Keymap::load(&conn);
        }
        let x_keycode = |code: &str| keymap.keycode(code);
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
        let shift = 50; // <LFSH> in both the evdev and xfree86 keycode sets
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

/// KeyboardEvent.code -> X keycode, read from the server's keymap.
///
/// `code` names a physical key, and so does an XKB key name (<LEFT>, <AC01>),
/// whatever the layout. Which keycode carries that name depends on the
/// server's keycode set: evdev on servers with real input devices, but a
/// server without them (e.g. Xorg with the dummy driver and AutoAddDevices
/// off) can be on the old xfree86 set, where evdev's Left (113) is Alt_R.
struct Keymap {
    /// XKB key name -> keycode, aliases included. None: no XKB, assume evdev.
    names: Option<std::collections::HashMap<[u8; 4], u8>>,
}

impl Keymap {
    fn load(conn: &impl Connection) -> Self {
        let names = match Self::names(conn) {
            Ok(n) => Some(n),
            Err(e) => {
                tracing::warn!("no XKB key names ({e:#}); assuming evdev keycodes");
                None
            }
        };
        Keymap { names }
    }

    fn names(conn: &impl Connection) -> Result<std::collections::HashMap<[u8; 4], u8>> {
        let ver = conn.xkb_use_extension(1, 0)?.reply()?;
        anyhow::ensure!(ver.supported, "XKB not supported");
        // An XKB client gets XKB's notifications in place of MappingNotify.
        let events = xkb::EventType::NEW_KEYBOARD_NOTIFY | xkb::EventType::MAP_NOTIFY;
        let parts = xkb::MapPart::KEY_TYPES | xkb::MapPart::KEY_SYMS;
        conn.xkb_select_events(xkb::ID::USE_CORE_KBD.into(), 0u16.into(), events, parts, parts, &xkb::SelectEventsAux::new())?;
        let which = xkb::NameDetail::KEY_NAMES | xkb::NameDetail::KEY_ALIASES;
        let reply = conn.xkb_get_names(xkb::ID::USE_CORE_KBD.into(), which)?.reply()?;
        let mut map = std::collections::HashMap::new();
        for (i, k) in reply.value_list.key_names.unwrap_or_default().iter().enumerate() {
            if k.name != [0; 4] {
                map.entry(k.name).or_insert(reply.first_key.wrapping_add(i as u8));
            }
        }
        for a in reply.value_list.key_aliases.unwrap_or_default() {
            if let Some(&kc) = map.get(&a.real) {
                map.entry(a.alias).or_insert(kc);
            }
        }
        anyhow::ensure!(!map.is_empty(), "keymap has no key names");
        Ok(map)
    }

    fn keycode(&self, code: &str) -> Option<u8> {
        let Some(names) = &self.names else { return x_keycode(code) };
        xkb_names(code).iter().find_map(|n| {
            let mut key = [0u8; 4];
            key[..n.len()].copy_from_slice(n.as_bytes());
            names.get(&key).copied()
        })
    }
}

/// KeyboardEvent.code -> XKB key names (the first one the keymap has wins).
fn xkb_names(code: &str) -> &'static [&'static str] {
    match code {
        "Escape" => &["ESC"],
        "Digit1" => &["AE01"], "Digit2" => &["AE02"], "Digit3" => &["AE03"], "Digit4" => &["AE04"],
        "Digit5" => &["AE05"], "Digit6" => &["AE06"], "Digit7" => &["AE07"], "Digit8" => &["AE08"],
        "Digit9" => &["AE09"], "Digit0" => &["AE10"], "Minus" => &["AE11"], "Equal" => &["AE12"],
        "IntlYen" => &["AE13"], "Backspace" => &["BKSP"], "Tab" => &["TAB"],
        "KeyQ" => &["AD01"], "KeyW" => &["AD02"], "KeyE" => &["AD03"], "KeyR" => &["AD04"],
        "KeyT" => &["AD05"], "KeyY" => &["AD06"], "KeyU" => &["AD07"], "KeyI" => &["AD08"],
        "KeyO" => &["AD09"], "KeyP" => &["AD10"], "BracketLeft" => &["AD11"], "BracketRight" => &["AD12"],
        "Enter" => &["RTRN"], "CapsLock" => &["CAPS"],
        "KeyA" => &["AC01"], "KeyS" => &["AC02"], "KeyD" => &["AC03"], "KeyF" => &["AC04"],
        "KeyG" => &["AC05"], "KeyH" => &["AC06"], "KeyJ" => &["AC07"], "KeyK" => &["AC08"],
        "KeyL" => &["AC09"], "Semicolon" => &["AC10"], "Quote" => &["AC11"], "Backslash" => &["BKSL", "AC12"],
        "Backquote" => &["TLDE"], "IntlBackslash" => &["LSGT"],
        "KeyZ" => &["AB01"], "KeyX" => &["AB02"], "KeyC" => &["AB03"], "KeyV" => &["AB04"],
        "KeyB" => &["AB05"], "KeyN" => &["AB06"], "KeyM" => &["AB07"], "Comma" => &["AB08"],
        "Period" => &["AB09"], "Slash" => &["AB10"], "IntlRo" => &["AB11"],
        "ShiftLeft" => &["LFSH"], "ShiftRight" => &["RTSH"], "ControlLeft" => &["LCTL"],
        "ControlRight" => &["RCTL"], "AltLeft" => &["LALT"], "AltRight" => &["RALT"],
        "MetaLeft" => &["LWIN"], "MetaRight" => &["RWIN"], "ContextMenu" => &["COMP", "MENU"],
        "Space" => &["SPCE"],
        "F1" => &["FK01"], "F2" => &["FK02"], "F3" => &["FK03"], "F4" => &["FK04"],
        "F5" => &["FK05"], "F6" => &["FK06"], "F7" => &["FK07"], "F8" => &["FK08"],
        "F9" => &["FK09"], "F10" => &["FK10"], "F11" => &["FK11"], "F12" => &["FK12"],
        "PrintScreen" => &["PRSC"], "ScrollLock" => &["SCLK"], "Pause" => &["PAUS"],
        "Insert" => &["INS"], "Home" => &["HOME"], "PageUp" => &["PGUP"],
        "Delete" => &["DELE"], "End" => &["END"], "PageDown" => &["PGDN"],
        "ArrowUp" => &["UP"], "ArrowLeft" => &["LEFT"], "ArrowDown" => &["DOWN"], "ArrowRight" => &["RGHT"],
        "NumLock" => &["NMLK"], "NumpadDivide" => &["KPDV"], "NumpadMultiply" => &["KPMU"],
        "NumpadSubtract" => &["KPSU"], "NumpadAdd" => &["KPAD"], "NumpadEnter" => &["KPEN"],
        "NumpadDecimal" => &["KPDL"], "NumpadEqual" => &["KPEQ"], "NumpadComma" => &["KPPT", "I129"],
        "Numpad0" => &["KP0"], "Numpad1" => &["KP1"], "Numpad2" => &["KP2"], "Numpad3" => &["KP3"],
        "Numpad4" => &["KP4"], "Numpad5" => &["KP5"], "Numpad6" => &["KP6"], "Numpad7" => &["KP7"],
        "Numpad8" => &["KP8"], "Numpad9" => &["KP9"],
        "AudioVolumeMute" => &["MUTE"], "AudioVolumeDown" => &["VOL-"], "AudioVolumeUp" => &["VOL+"],
        "Lang1" => &["HNGL"], "Lang2" => &["HJCV"],
        _ => &[],
    }
}

/// KeyboardEvent.code -> evdev X keycode, for servers without XKB. X keycodes on evdev-based servers are the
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
    fn every_key_has_an_xkb_name() {
        for code in ["Escape", "KeyA", "ArrowLeft", "ArrowUp", "AltRight", "NumpadEnter", "ContextMenu", "MetaLeft", "Delete", "Pause"] {
            assert!(!xkb_names(code).is_empty(), "{code}");
        }
        // Every code in the evdev table has a name too.
        let src = include_str!("input.rs");
        let table = &src[src.find("pub fn x_keycode").unwrap()..];
        let table = &table[..table.find("_ => return None").unwrap()];
        let codes: Vec<&str> = table.split('"').skip(1).step_by(2).collect();
        assert!(codes.len() > 100);
        for code in codes {
            assert!(x_keycode(code).is_some() && !xkb_names(code).is_empty(), "{code}");
        }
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

/// Prints the keycodes the live keymap of $RDESK_TEST_DISPLAY gives.
/// `cargo test -- --ignored keymap_on --nocapture`.
#[cfg(test)]
#[test]
#[ignore]
fn keymap_on_a_real_display() {
    let display = std::env::var("RDESK_TEST_DISPLAY").expect("set RDESK_TEST_DISPLAY");
    let (conn, _) = x11rb::connect(Some(&display)).unwrap();
    let keymap = Keymap::load(&conn);
    for code in ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown", "AltRight", "KeyA", "Home", "NumpadEnter", "ContextMenu"] {
        println!("{code}: {:?} (evdev {:?})", keymap.keycode(code), x_keycode(code));
    }
}
