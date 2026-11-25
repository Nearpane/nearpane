//! Input events from the browser. The platform backend injects them
//! (`platform::Desktop::spawn_input`).

use serde::Deserialize;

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
    /// Ctrl+Alt+Del (Windows: the secure attention sequence, which a browser
    /// can't send as keys).
    #[serde(rename = "sas")]
    Sas,
    /// Type this text, whatever the keyboard layout (phone keyboards, IMEs).
    /// The agent says it understands this with `{"t":"caps","text":true}`.
    #[serde(rename = "text")]
    Text { s: String },
}

/// Longest text one message types (an IME commit or a pasted line is short).
pub const MAX_TEXT: usize = 2000;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wire_format() {
        let e: InputEvent = serde_json::from_str(r#"{"t":"mm","x":10,"y":20}"#).unwrap();
        assert!(matches!(e, InputEvent::MouseMove { x: 10, y: 20 }));
        let e: InputEvent = serde_json::from_str(r#"{"t":"kd","code":"KeyA"}"#).unwrap();
        assert!(matches!(e, InputEvent::KeyDown { .. }));
        let e: InputEvent = serde_json::from_str(r#"{"t":"reset"}"#).unwrap();
        assert!(matches!(e, InputEvent::Reset));
        let e: InputEvent = serde_json::from_str(r#"{"t":"sas"}"#).unwrap();
        assert!(matches!(e, InputEvent::Sas));
        let e: InputEvent = serde_json::from_str(r#"{"t":"text","s":"你好"}"#).unwrap();
        assert!(matches!(e, InputEvent::Text { s } if s == "你好"));
    }
}
