//! Injects keyboard and mouse events into the X server with XTEST.
//!
//! Runs on its own thread with its own X connection; the WebRTC data-channel
//! callbacks just push `InputEvent`s into a channel.

use anyhow::{Context, Result};
use serde::Deserialize;
use std::collections::HashSet;
use std::sync::mpsc::{Receiver, Sender};
use x11rb::connection::Connection;
use x11rb::protocol::xproto;
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::CURRENT_TIME;

/// Messages on the "input" (reliable) and "mouse" (unreliable) data channels.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "t")]
pub enum InputEvent {
    /// Absolute pointer position in remote screen pixels.
    #[serde(rename = "mm")]
    MouseMove { x: i32, y: i32 },
    /// Browser button numbering: 0 left, 1 middle, 2 right, 3 back, 4 forward.
    #[serde(rename = "md")]
    MouseDown { b: u8 },
    #[serde(rename = "mu")]
    MouseUp { b: u8 },
    /// Wheel in notches (positive = down / right).
    #[serde(rename = "wh")]
    Wheel { dx: i32, dy: i32 },
    /// KeyboardEvent.code, e.g. "KeyA", "ShiftLeft".
    #[serde(rename = "kd")]
    KeyDown { code: String },
    #[serde(rename = "ku")]
    KeyUp { code: String },
    /// Release everything (sent on blur and on session end).
    #[serde(rename = "reset")]
    Reset,
}

pub fn spawn(display: String) -> Result<Sender<InputEvent>> {
    let (tx, rx) = std::sync::mpsc::channel();
    let (conn, screen) = x11rb::connect(Some(&display)).with_context(|| format!("connect to X display {display}"))?;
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
    fn parses_wire_format() {
        let e: InputEvent = serde_json::from_str(r#"{"t":"mm","x":10,"y":20}"#).unwrap();
        assert!(matches!(e, InputEvent::MouseMove { x: 10, y: 20 }));
        let e: InputEvent = serde_json::from_str(r#"{"t":"kd","code":"KeyA"}"#).unwrap();
        assert!(matches!(e, InputEvent::KeyDown { .. }));
        let e: InputEvent = serde_json::from_str(r#"{"t":"reset"}"#).unwrap();
        assert!(matches!(e, InputEvent::Reset));
    }
}
