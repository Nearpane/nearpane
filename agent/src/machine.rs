//! What the dashboard shows about the machine: OS, CPU, memory, disk, uptime,
//! local addresses and who is signed in (`status` → info.system), plus small
//! screen previews (`preview`) for desktops whose settings allow them.

use anyhow::{Context, Result};
use gst::prelude::*;
use serde_json::{json, Value};
use std::net::IpAddr;
use sysinfo::{Disks, Networks, System};

use crate::platform::Desktop;

/// A snapshot for info.system. Blocking but quick (no CPU sampling).
pub fn snapshot() -> Value {
    // Each part on its own: a platform without one still reports the rest.
    let sys = System::new().ok().map(|mut s| {
        s.refresh_memory();
        s.refresh_cpu_list(sysinfo::CpuRefreshKind::nothing());
        s
    });
    let cpu = sys.as_ref().and_then(|s| s.cpus().first()).map(|c| c.brand().trim().to_string()).filter(|b| !b.is_empty());

    // The disk the system runs from: "/" on Linux, the system drive on Windows.
    let system_mount = if cfg!(windows) {
        std::env::var("SystemDrive").map(|d| format!("{d}\\")).unwrap_or_else(|_| "C:\\".into())
    } else {
        "/".into()
    };
    let disk = Disks::new_with_refreshed_list().ok().and_then(|disks| {
        disks
            .iter()
            .find(|d| d.mount_point().to_string_lossy().eq_ignore_ascii_case(&system_mount))
            .map(|d| (d.total_space(), d.available_space()))
    });

    let mut ips: Vec<String> = Networks::new_with_refreshed_list()
        .map(|networks| {
            networks
                .values()
                .flat_map(|n| n.ip_networks().iter().map(|ip| ip.addr))
                .filter(|ip| !ip.is_loopback() && !is_link_local(ip))
                .map(|ip| ip.to_string())
                .collect()
        })
        .unwrap_or_default();
    ips.sort_by_key(|ip| (ip.contains(':'), ip.clone())); // IPv4 first
    ips.dedup();
    ips.truncate(8);

    json!({
        "osName": System::name().ok(),
        "osVersion": System::os_version().ok(),
        "kernel": System::kernel_version().ok(),
        "cpu": cpu,
        "cores": sys.as_ref().map(|s| s.cpus().len()),
        "memTotal": sys.as_ref().map(|s| s.total_memory()),
        "memUsed": sys.as_ref().map(|s| s.used_memory()),
        "diskTotal": disk.map(|d| d.0),
        "diskFree": disk.map(|d| d.1),
        "uptime": System::uptime().ok(),
        "ips": ips,
        "user": signed_in_user(),
    })
}

fn is_link_local(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_link_local(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xffc0) == 0xfe80,
    }
}

/// Who is signed in at the shared desktop.
fn signed_in_user() -> Option<String> {
    #[cfg(windows)]
    {
        crate::platform::windows::session::console_user()
    }
    #[cfg(not(windows))]
    {
        std::env::var("USER").ok().filter(|u| !u.is_empty())
    }
}

/// Preview width in pixels (height keeps the screen's shape).
const PREVIEW_WIDTH: i32 = 320;

/// A small PNG of the screen right now. Blocking (a second or so).
pub fn preview(desktop: &dyn Desktop) -> Result<Vec<u8>> {
    let launch = format!(
        "{} ! videoconvert ! videoscale ! video/x-raw,format=RGB,width={PREVIEW_WIDTH},pixel-aspect-ratio=1/1 ! appsink name=sink sync=false",
        desktop.capture_source()
    );
    let pipeline = gst::parse::launch(&launch)?.downcast::<gst::Pipeline>().map_err(|_| anyhow::anyhow!("not a pipeline"))?;
    // A few frames: the first one from some capture paths is still blank.
    pipeline.by_name("src").context("no capture element")?.set_property("num-buffers", 3i32);
    let sink = pipeline.by_name("sink").context("no sink")?;
    pipeline.set_state(gst::State::Playing)?;
    let mut last = None;
    // appsink's action signal; returns None at the end of the stream or on timeout.
    while let Some(sample) = sink.emit_by_name::<Option<gst::Sample>>("try-pull-sample", &[&gst::ClockTime::from_seconds(5).nseconds()]) {
        last = Some(sample);
    }
    let _ = pipeline.set_state(gst::State::Null);
    let sample = last.context("no frame captured")?;
    let s = sample.caps().and_then(|c| c.structure(0)).context("frame without caps")?;
    let (w, h) = (s.get::<i32>("width")? as u32, s.get::<i32>("height")? as u32);
    let buffer = sample.buffer().context("empty frame")?;
    let map = buffer.map_readable()?;
    // GStreamer pads RGB rows to 4 bytes; PNG wants them packed.
    let stride = ((w * 3 + 3) & !3) as usize;
    if map.len() < stride * h as usize {
        anyhow::bail!("frame smaller than {w}x{h}");
    }
    let mut rgb = Vec::with_capacity((w * h * 3) as usize);
    for row in map.chunks(stride).take(h as usize) {
        rgb.extend_from_slice(&row[..(w * 3) as usize]);
    }
    let mut png_bytes = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut png_bytes, w, h);
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Best);
        enc.write_header()?.write_image_data(&rgb)?;
    }
    Ok(png_bytes)
}

#[cfg(test)]
mod tests {
    #[test]
    fn snapshot_has_the_basics() {
        let s = super::snapshot();
        assert!(s["memTotal"].as_u64().unwrap_or(0) > 0, "{s}");
        assert!(s["cores"].as_u64().unwrap_or(0) > 0, "{s}");
        assert!(s["uptime"].as_u64().is_some(), "{s}");
        assert!(s["ips"].is_array());
    }
}
