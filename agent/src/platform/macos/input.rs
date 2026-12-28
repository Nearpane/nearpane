//! Keyboard and mouse injection with CGEvent, posted at the HID level (as if
//! from real devices). Needs the Accessibility permission. Coordinates arrive
//! in captured pixels and are posted in points (Retina screens have two or
//! three pixels per point).

use anyhow::Result;
use std::collections::{HashMap, HashSet};
use std::sync::mpsc::{Receiver, Sender};
use std::time::Instant;

use super::ffi::*;
use super::keys::{keycode, modifier_mask, Clicks};
use crate::input::InputEvent;

pub fn spawn() -> Result<Sender<InputEvent>> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new().name("input".into()).spawn(move || run(rx))?;
    Ok(tx)
}

struct Injector {
    source: CGEventSourceRef,
    /// Pointer position in points.
    pos: CGPoint,
    buttons: HashSet<u8>,
    keys: HashSet<u16>,
    /// Held modifier keys and their flag masks (left and right count separately).
    modifiers: HashMap<u16, u64>,
    clicks: Clicks,
}

fn run(rx: Receiver<InputEvent>) {
    // SAFETY: creates a CF object we keep for the thread's life.
    let source = unsafe { CGEventSourceCreate(kCGEventSourceStateHIDSystemState) };
    let mut inj = Injector { source, pos: CGPoint::default(), buttons: HashSet::new(), keys: HashSet::new(), modifiers: HashMap::new(), clicks: Clicks::default() };
    let mut warned = false;
    while let Ok(ev) = rx.recv() {
        // SAFETY: plain query.
        if !warned && !unsafe { AXIsProcessTrusted() } {
            tracing::warn!("input is ignored until tabdoor-agent has the Accessibility permission (System Settings > Privacy & Security > Accessibility)");
            warned = true;
        }
        inj.handle(ev);
    }
}

impl Injector {
    fn flags(&self) -> u64 {
        self.modifiers.values().fold(0, |a, m| a | m)
    }

    fn post(&self, event: CGEventRef) {
        if event.is_null() {
            return;
        }
        // SAFETY: a fresh event we own, released after posting.
        unsafe {
            CGEventSetFlags(event, self.flags());
            CGEventPost(kCGHIDEventTap, event);
            CFRelease(event as CFTypeRef);
        }
    }

    fn mouse(&self, kind: u32, button: u32, browser_button: u8, click_state: i64) {
        // SAFETY: plain constructor; the event goes to post().
        let e = unsafe { CGEventCreateMouseEvent(self.source, kind, self.pos, button) };
        if !e.is_null() {
            // SAFETY: e is a valid event.
            unsafe {
                if click_state > 0 {
                    CGEventSetIntegerValueField(e, kCGMouseEventClickState, click_state);
                }
                if button == kCGMouseButtonCenter {
                    CGEventSetIntegerValueField(e, kCGMouseEventButtonNumber, i64::from(other_button_number(browser_button)));
                }
            }
        }
        self.post(e);
    }

    fn handle(&mut self, ev: InputEvent) {
        match ev {
            InputEvent::MouseMove { x, y } => {
                self.pos = to_points(x, y);
                // While a button is held, moves are drags (apps only follow those).
                let (kind, button) = match self.buttons.iter().next() {
                    Some(0) => (kCGEventLeftMouseDragged, kCGMouseButtonLeft),
                    Some(2) => (kCGEventRightMouseDragged, kCGMouseButtonRight),
                    Some(_) => (kCGEventOtherMouseDragged, kCGMouseButtonCenter),
                    None => (kCGEventMouseMoved, kCGMouseButtonLeft),
                };
                let b = self.buttons.iter().next().copied().unwrap_or(0);
                self.mouse(kind, button, b, 0);
            }
            InputEvent::MouseDown { b } => {
                let Some((down, _, button)) = button_events(b) else { return };
                self.buttons.insert(b);
                let n = self.clicks.press(b, self.pos.x, self.pos.y, Instant::now());
                self.mouse(down, button, b, n);
            }
            InputEvent::MouseUp { b } => {
                let Some((_, up, button)) = button_events(b) else { return };
                self.buttons.remove(&b);
                self.mouse(up, button, b, self.clicks.current());
            }
            InputEvent::Wheel { dx, dy } => {
                // Browser: positive = down / right. macOS: positive = up / left.
                // SAFETY: plain constructor; the event goes to post().
                let e = unsafe { CGEventCreateScrollWheelEvent2(self.source, kCGScrollEventUnitLine, 2, -dy.clamp(-20, 20), -dx.clamp(-20, 20), 0) };
                self.post(e);
            }
            InputEvent::KeyDown { code } => self.key(&code, true),
            InputEvent::KeyUp { code } => self.key(&code, false),
            // Ctrl+Alt+Del means nothing on a Mac.
            InputEvent::Sas => {}
            InputEvent::Text { s } => self.type_text(&s),
            InputEvent::Reset => {
                for k in std::mem::take(&mut self.keys) {
                    self.key_code(k, false);
                }
                self.modifiers.clear();
                for b in std::mem::take(&mut self.buttons) {
                    if let Some((_, up, button)) = button_events(b) {
                        self.mouse(up, button, b, 1);
                    }
                }
            }
        }
    }

    fn key(&mut self, code: &str, down: bool) {
        let Some(k) = keycode(code) else {
            return tracing::debug!("unmapped key code {code}");
        };
        // Modifiers change the flags every later event carries.
        if let Some(mask) = modifier_mask(code) {
            if down {
                self.modifiers.insert(k, mask);
            } else {
                self.modifiers.remove(&k);
            }
        }
        if down {
            self.keys.insert(k);
        } else {
            self.keys.remove(&k);
        }
        self.key_code(k, down);
    }

    /// Text as itself, whatever the keyboard layout: each character rides on a
    /// key event as its Unicode string; line breaks are the Return key.
    fn type_text(&self, text: &str) {
        for c in text.chars() {
            if c == '\r' {
                continue;
            }
            if c == '\n' {
                self.key_code(0x24, true);
                self.key_code(0x24, false);
                continue;
            }
            let mut buf = [0u16; 2];
            let units = c.encode_utf16(&mut buf);
            for down in [true, false] {
                // SAFETY: a fresh event; the string is copied by the call.
                unsafe {
                    let e = CGEventCreateKeyboardEvent(self.source, 0, down);
                    if e.is_null() {
                        continue;
                    }
                    CGEventKeyboardSetUnicodeString(e, units.len(), units.as_ptr());
                    CGEventPost(kCGHIDEventTap, e);
                    CFRelease(e as CFTypeRef);
                }
            }
        }
    }

    fn key_code(&self, k: u16, down: bool) {
        // SAFETY: plain constructor; the event goes to post().
        let e = unsafe { CGEventCreateKeyboardEvent(self.source, k, down) };
        self.post(e);
    }
}

/// Browser button -> (down event, up event, CGMouseButton).
fn button_events(b: u8) -> Option<(u32, u32, u32)> {
    Some(match b {
        0 => (kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGMouseButtonLeft),
        2 => (kCGEventRightMouseDown, kCGEventRightMouseUp, kCGMouseButtonRight),
        1 | 3 | 4 => (kCGEventOtherMouseDown, kCGEventOtherMouseUp, kCGMouseButtonCenter),
        _ => return None,
    })
}

/// macOS button numbers: 2 middle, 3 back, 4 forward.
fn other_button_number(b: u8) -> u8 {
    match b {
        1 => 2,
        other => other,
    }
}

/// Captured pixels -> global points on the main display.
fn to_points(x: i32, y: i32) -> CGPoint {
    let (bounds, (pw, ph)) = super::main_display();
    let sx = if pw > 0 { bounds.size.width / pw as f64 } else { 1.0 };
    let sy = if ph > 0 { bounds.size.height / ph as f64 } else { 1.0 };
    CGPoint {
        x: bounds.origin.x + (f64::from(x) * sx).clamp(0.0, bounds.size.width - 1.0),
        y: bounds.origin.y + (f64::from(y) * sy).clamp(0.0, bounds.size.height - 1.0),
    }
}

/// Lock the screen: the Ctrl+Cmd+Q shortcut, posted like the user's keys.
pub fn lock_screen() -> Result<()> {
    // SAFETY: plain queries and event constructors; events are released by post().
    unsafe {
        if !AXIsProcessTrusted() {
            anyhow::bail!("tabdoor-agent needs the Accessibility permission to lock the screen");
        }
        let source = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
        let flags = kCGEventFlagMaskControl | kCGEventFlagMaskCommand;
        for down in [true, false] {
            let e = CGEventCreateKeyboardEvent(source, 0x0C /* Q */, down);
            if !e.is_null() {
                CGEventSetFlags(e, flags);
                CGEventPost(kCGHIDEventTap, e);
                CFRelease(e as CFTypeRef);
            }
        }
        if !source.is_null() {
            CFRelease(source as CFTypeRef);
        }
    }
    Ok(())
}
