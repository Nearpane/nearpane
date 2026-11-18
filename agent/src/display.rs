//! Resize the X screen to match the browser window, using `xrandr` + `cvt`.
//! Works with the Xorg dummy driver (see deploy/xorg-dummy.conf) and most
//! virtual displays. Shelling out keeps this simple for the MVP.

use anyhow::{bail, Context, Result};
use std::process::Command;

pub const MIN: (u32, u32) = (640, 480);
pub const MAX: (u32, u32) = (3840, 2160);

/// Clamp and round to a multiple of 8 (encoders and cvt both prefer it).
pub fn normalize(w: u32, h: u32) -> (u32, u32) {
    let r = |v: u32, lo: u32, hi: u32| (v.clamp(lo, hi) / 8) * 8;
    (r(w, MIN.0, MAX.0), r(h, MIN.1, MAX.1))
}

fn run(display: &str, args: &[&str]) -> Result<String> {
    let out = Command::new(args[0]).args(&args[1..]).env("DISPLAY", display).output().with_context(|| format!("run {}", args[0]))?;
    if !out.status.success() {
        bail!("{} failed: {}", args.join(" "), String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

pub fn current_size(display: &str) -> Result<(u32, u32)> {
    let q = run(display, &["xrandr", "--current"])?;
    // "Screen 0: minimum 8 x 8, current 1280 x 800, maximum 32767 x 32767"
    let cur = q.lines().next().and_then(|l| l.split("current ").nth(1)).context("parse xrandr")?;
    let mut it = cur.split(|c: char| !c.is_ascii_digit()).filter(|s| !s.is_empty());
    let w = it.next().context("width")?.parse()?;
    let h = it.next().context("height")?.parse()?;
    Ok((w, h))
}

pub fn resize(display: &str, w: u32, h: u32) -> Result<(u32, u32)> {
    let (w, h) = normalize(w, h);
    let q = run(display, &["xrandr", "--current"])?;
    let output = q
        .lines()
        .find(|l| l.contains(" connected"))
        .and_then(|l| l.split_whitespace().next())
        .context("no connected xrandr output")?
        .to_string();

    // `cvt -r` (reduced blanking) gives a modeline the dummy driver accepts.
    let cvt = run(display, &["cvt", "-r", &w.to_string(), &h.to_string(), "60"])?;
    let line = cvt.lines().find(|l| l.starts_with("Modeline")).context("parse cvt")?;
    let params: Vec<&str> = line.split_whitespace().skip(2).collect(); // drop `Modeline "name"`
    let name = format!("{w}x{h}_rd");

    let mut newmode = vec!["xrandr", "--newmode", name.as_str()];
    newmode.extend(params.iter().copied());
    let _ = run(display, &newmode); // already exists is fine
    let _ = run(display, &["xrandr", "--addmode", &output, &name]);
    run(display, &["xrandr", "--output", &output, "--mode", &name])?;
    let dpy = display; // `display` collides with an ident tracing's macros import
    tracing::info!("resized {} ({}) to {}x{}", dpy, output, w, h);
    Ok((w, h))
}

#[cfg(test)]
mod tests {
    use super::normalize;

    #[test]
    fn normalizes() {
        assert_eq!(normalize(1366, 705), (1360, 704));
        assert_eq!(normalize(10, 10), (640, 480));
        assert_eq!(normalize(9999, 9999), (3840, 2160));
    }
}
