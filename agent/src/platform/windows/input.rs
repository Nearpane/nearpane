//! Keyboard and mouse injection with `SendInput`.
//!
//! Keys go in as scan codes, so (like `KeyboardEvent.code`) they name physical
//! keys and the remote keyboard layout picks the character. Windows refuses
//! injected input into windows of more privileged processes (UIPI), so the
//! logon task runs the agent with the user's full (elevated) token where it can.

use anyhow::Result;
use std::collections::HashSet;
use std::sync::mpsc::{Receiver, Sender};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN, WHEEL_DELTA, XBUTTON1, XBUTTON2};

use super::pure::{key, Key};
use crate::input::InputEvent;

pub fn spawn() -> Result<Sender<InputEvent>> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new().name("input".into()).spawn(move || run(rx))?;
    Ok(tx)
}

fn run(rx: Receiver<InputEvent>) {
    let mut keys_down: HashSet<Key> = HashSet::new();
    let mut buttons_down: HashSet<u8> = HashSet::new();
    let mut warned = false;
    while let Ok(ev) = rx.recv() {
        let sent = match ev {
            InputEvent::MouseMove { x, y } => {
                // Absolute coordinates are 0..65535 across the primary monitor.
                // SAFETY: plain metric queries.
                let (w, h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
                let norm = |v: i32, size: i32| (i64::from(v.clamp(0, (size - 1).max(0))) * 65535 / i64::from((size - 1).max(1))) as i32;
                send(&[mouse(norm(x, w), norm(y, h), 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE)])
            }
            InputEvent::MouseDown { b } => match button(b, true) {
                Some((flags, data)) => {
                    buttons_down.insert(b);
                    send(&[mouse(0, 0, data, flags)])
                }
                None => true,
            },
            InputEvent::MouseUp { b } => match button(b, false) {
                Some((flags, data)) => {
                    buttons_down.remove(&b);
                    send(&[mouse(0, 0, data, flags)])
                }
                None => true,
            },
            InputEvent::Wheel { dx, dy } => {
                // Browser: positive = down/right. Windows: positive vertical = up.
                let notch = |n: i32| (n.clamp(-20, 20) * WHEEL_DELTA as i32) as u32;
                let mut events = Vec::new();
                if dy != 0 {
                    events.push(mouse(0, 0, notch(-dy), MOUSEEVENTF_WHEEL));
                }
                if dx != 0 {
                    events.push(mouse(0, 0, notch(dx), MOUSEEVENTF_HWHEEL));
                }
                send(&events)
            }
            InputEvent::KeyDown { code } => match key(&code) {
                Some(k) => {
                    keys_down.insert(k);
                    send(&[keyboard(k, false)])
                }
                None => {
                    tracing::debug!("unmapped key code {code}");
                    true
                }
            },
            InputEvent::KeyUp { code } => match key(&code) {
                Some(k) => {
                    keys_down.remove(&k);
                    send(&[keyboard(k, true)])
                }
                None => true,
            },
            InputEvent::Sas => {
                super::session::send_sas();
                true
            }
            InputEvent::Text { s } => {
                // UTF-16 units as "Unicode packets"; line breaks as the Enter key.
                let mut events = Vec::new();
                for unit in s.encode_utf16() {
                    if unit == u16::from(b'\n') || unit == u16::from(b'\r') {
                        if unit == u16::from(b'\n') {
                            events.push(keyboard(Key::Vk(VK_RETURN, false), false));
                            events.push(keyboard(Key::Vk(VK_RETURN, false), true));
                        }
                        continue;
                    }
                    events.push(unicode(unit, false));
                    events.push(unicode(unit, true));
                }
                send(&events)
            }
            InputEvent::Reset => {
                let mut events: Vec<INPUT> = keys_down.drain().map(|k| keyboard(k, true)).collect();
                events.extend(buttons_down.drain().filter_map(|b| button(b, false)).map(|(f, d)| mouse(0, 0, d, f)));
                send(&events)
            }
        };
        // Fails while another desktop has the input (UAC prompt, lock screen).
        if !sent && !warned {
            tracing::warn!("input blocked (secure desktop or a more privileged window has focus)");
            warned = true;
        } else if sent {
            warned = false;
        }
    }
}

/// Browser button -> (flags, mouseData).
fn button(b: u8, down: bool) -> Option<(MOUSE_EVENT_FLAGS, u32)> {
    let pick = |d, u| if down { d } else { u };
    Some(match b {
        0 => (pick(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP), 0),
        1 => (pick(MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP), 0),
        2 => (pick(MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP), 0),
        3 => (pick(MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP), u32::from(XBUTTON1)),
        4 => (pick(MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP), u32::from(XBUTTON2)),
        _ => return None,
    })
}

fn mouse(dx: i32, dy: i32, data: u32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    }
}

fn keyboard(k: Key, up: bool) -> INPUT {
    let up_flag = if up { KEYEVENTF_KEYUP } else { 0 };
    let ki = match k {
        Key::Scan(scan, ext) => KEYBDINPUT {
            wVk: 0,
            wScan: scan,
            dwFlags: KEYEVENTF_SCANCODE | up_flag | if ext { KEYEVENTF_EXTENDEDKEY } else { 0 },
            time: 0,
            dwExtraInfo: 0,
        },
        Key::Vk(vk, ext) => KEYBDINPUT {
            wVk: vk,
            // SAFETY: pure table lookup.
            wScan: unsafe { MapVirtualKeyW(u32::from(vk), MAPVK_VK_TO_VSC) } as u16,
            dwFlags: up_flag | if ext { KEYEVENTF_EXTENDEDKEY } else { 0 },
            time: 0,
            dwExtraInfo: 0,
        },
    };
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki } }
}

/// One UTF-16 unit typed as itself, whatever the keyboard layout.
fn unicode(unit: u16, up: bool) -> INPUT {
    let ki = KEYBDINPUT { wVk: 0, wScan: unit, dwFlags: KEYEVENTF_UNICODE | if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: 0 };
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki } }
}

/// Returns whether Windows took all the events.
fn send(events: &[INPUT]) -> bool {
    if events.is_empty() {
        return true;
    }
    // SAFETY: `events` is a valid slice of INPUT for the duration of the call.
    let n = unsafe { SendInput(events.len() as u32, events.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    n as usize == events.len()
}
