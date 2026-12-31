//! tabdoor-agent: runs on the user's machine and serves its desktop to browsers
//! over WebRTC. It only makes outbound connections (to the signaling server,
//! and WebRTC/TURN), so the machine needs no open ports. OS-specific parts
//! live behind `platform::Desktop` (Linux/X11 and Windows today).

// Until a macOS backend exists, the input events etc. go unread there.
#![cfg_attr(not(any(target_os = "linux", windows)), allow(dead_code))]

mod actions;
mod auth;
mod chan;
mod clipboard;
mod collab;
mod config;
mod cursor;
mod desktop_session;
mod display;
mod fallback;
mod files;
mod gather;
mod hwenc;
mod input;
mod install;
mod ipc;
mod machine;
mod media;
mod platform;
mod rate;
mod relay;
mod rtc;
mod status;
mod tls;
mod tray;
mod turns;
mod update;

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use config::Config;
use collab::Chan;
use media::{Encoder, IceServer, Links, MediaOpts, Peer, Transport};

#[derive(Parser)]
#[command(name = "tabdoor-agent", version, about = "Stream this machine's desktop to your browser")]
struct Cli {
    /// Environment profile; each has its own config ($XDG_CONFIG_HOME/tabdoor/<profile>.json)
    /// and default service. Debug builds default to "dev", release builds to "prod".
    #[arg(long, global = true, env = "RDESK_PROFILE", default_value = DEFAULT_PROFILE)]
    profile: String,
    /// Config file path, overriding the profile's.
    #[arg(long, global = true)]
    config: Option<PathBuf>,
    /// Append logs to this file instead of writing them to the terminal.
    #[arg(long, global = true, env = "RDESK_LOG_FILE")]
    log_file: Option<PathBuf>,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Create a device id and key, and print the connect link.
    Init {
        /// Signaling server base URL, e.g. wss://tabdoor.example.com
        /// (default: the profile's service; see `default_signal_url`).
        #[arg(long)]
        signal_url: Option<String>,
        /// Web client base URL (defaults to signal URL with http(s)).
        #[arg(long)]
        web_url: Option<String>,
        /// Overwrite an existing config.
        #[arg(long)]
        force: bool,
        /// Also trust this CA root certificate (PEM) for the service, when it
        /// uses its own CA (a server on a private network).
        #[arg(long)]
        ca_file: Option<PathBuf>,
        /// One-time token from the dashboard ("Add desktop"): the desktop joins
        /// that account the first time the agent connects.
        #[arg(long)]
        token: Option<String>,
    },
    /// Add this desktop to an account with a one-time token from the
    /// dashboard (restart the agent afterwards).
    Enroll { token: String },
    /// Who may connect: `account` (members of its account, via the dashboard,
    /// and the link) or `link-only` (only the link; the server can't let
    /// anyone in). Restart the agent afterwards.
    Access {
        #[arg(value_parser = ["account", "link-only"])]
        mode: String,
    },
    /// Trust the service's own CA root certificate (PEM), or stop with --none.
    TrustCa {
        #[arg(required_unless_present = "none")]
        file: Option<PathBuf>,
        #[arg(long, conflicts_with = "file")]
        none: bool,
    },
    /// Show how the agent on this machine is doing: online or not and why,
    /// who is connected, and how to restart or uninstall it. Exits with 0
    /// only if it's online.
    Status {
        /// Linux, with sudo: whose agent (default: the installed one).
        #[arg(long)]
        user: Option<String>,
        /// For scripts.
        #[arg(long)]
        json: bool,
    },
    /// Print the connect link.
    Link,
    /// Generate a new key (old links stop working).
    ResetKey,
    /// Install this agent as a service that starts with the machine (Linux:
    /// systemd, run with sudo; Windows: a logon task), create the device id
    /// and key, and print the connect link.
    Install(install::Opts),
    /// Remove the agent from this machine. The device id and key are kept, so
    /// installing again brings the same desktop back; --purge deletes them.
    Uninstall {
        /// Linux: the user it was installed for (default: the one running
        /// sudo, or the only one it's installed for).
        #[arg(long)]
        user: Option<String>,
        /// Also delete the device id, key and account link: old connect links
        /// never work again.
        #[arg(long)]
        purge: bool,
    },
    /// Windows: install the Virtual Display Driver from this package, or remove
    /// it if Tabdoor installed it (the "virtual display" setting does this itself).
    #[command(hide = true)]
    VirtualDisplay {
        #[arg(value_parser = ["install", "remove"])]
        action: String,
    },
    /// Check that GStreamer and every element the stream needs load (no
    /// config or desktop needed). Exits non-zero if something is missing.
    Check,
    /// Run the agent.
    Run {
        /// Display to share. Linux/X11: the X display name (default $DISPLAY, else :0).
        /// Windows: always the primary monitor.
        #[arg(long, env = "DISPLAY")]
        display: Option<String>,
        #[arg(long, value_enum, default_value_t = Encoder::Auto)]
        encoder: Encoder,
        /// What carries the stream to a new session. str0m is being
        /// built.
        #[arg(long, value_enum, default_value_t = Transport::Webrtcbin)]
        transport: Transport,
        /// Frame rate over the internet.
        #[arg(long, default_value_t = 30)]
        fps: u32,
        /// Bitrate cap over the internet; the rate controller adapts below it.
        #[arg(long, default_value_t = 4000)]
        bitrate_kbps: u32,
        /// Frame rate once the link proves to be a fast local network
        /// (RTT under 20 ms, no loss), up to 240 and never above the display's
        /// refresh rate where that's known; set it to --fps to stay put.
        #[arg(long, default_value_t = 60)]
        fast_fps: u32,
        /// Bitrate cap on a fast local network (up to 300000: 4K at 240 fps
        /// needs well over 100000).
        #[arg(long, default_value_t = 20000)]
        fast_bitrate_kbps: u32,
        /// Ignore browser requests to resize the screen.
        #[arg(long)]
        no_resize: bool,
        /// Windows: close the console window (for the logon task; use with --log-file).
        #[arg(long)]
        no_console: bool,
        /// Windows: started by the service in the console session (follows
        /// desktop switches by exiting; the service restarts it).
        #[arg(long, hide = true)]
        session_child: bool,
        /// Linux: start the desktop session with this shell command when a
        /// browser connects and none runs (a dummy display with no login
        /// screen). Logging out ends it and disconnects the browser; the next
        /// connection starts a new one. The command must run as long as the
        /// session (startxfce4, or `systemctl --user start --wait …`).
        #[arg(long)]
        session_cmd: Option<String>,
    },
    /// Show a tray icon for the agent on this machine: whether it's online,
    /// who's connected, and to stop sharing. Installs start it at login.
    Tray,
    /// Windows: the service entry point (started by the Service Control Manager).
    #[command(hide = true)]
    Service,
    /// Release tooling: make a release signing key pair (the private key goes
    /// to --out, the public key to stdout, for release-keys.txt).
    #[command(hide = true)]
    ReleaseKeygen {
        #[arg(long)]
        out: PathBuf,
    },
    /// Release tooling: write <platform>.json and its .sig for a build of this
    /// very binary, signed with the key in $TABDOOR_UPDATE_KEY.
    #[command(hide = true)]
    ReleaseManifest {
        #[arg(long)]
        file: PathBuf,
        #[arg(long, value_parser = ["linux-x86_64", "windows-x86_64"])]
        platform: String,
        #[arg(long)]
        out_dir: PathBuf,
    },
}

const DEFAULT_PROFILE: &str = if cfg!(debug_assertions) { "dev" } else { "prod" };

/// Production service URL, baked in at build time so end users never type it:
///   RDESK_PROD_SIGNAL_URL=wss://tabdoor.example.com cargo build --release
const PROD_SIGNAL_URL: Option<&str> = option_env!("RDESK_PROD_SIGNAL_URL");

fn default_signal_url(profile: &str) -> Result<String> {
    match profile {
        "dev" => Ok("ws://127.0.0.1:8080".into()),
        "prod" => PROD_SIGNAL_URL.map(str::to_string).context(
            "this build has no production service URL; rebuild with RDESK_PROD_SIGNAL_URL=wss://… or pass --signal-url",
        ),
        other => anyhow::bail!("profile {other:?} has no default service; pass --signal-url"),
    }
}

/// Elements the pipeline and webrtcbin create on every OS (webrtcbin builds
/// some internally, e.g. appsrc for data channels). Capture elements are
/// per platform (`platform::CAPTURE_ELEMENTS`); encoders are checked apart.
const REQUIRED_ELEMENTS: &[&str] = &[
    "queue", "capsfilter", "videoconvert", "h264parse", "rtph264pay", "webrtcbin", "appsrc", "appsink",
    "nicesrc", "nicesink", "dtlssrtpenc", "dtlssrtpdec", "srtpenc", "srtpdec", "sctpenc", "sctpdec",
    "rtpbin", "rtpfunnel", "rtprtxsend", "rtpstorage", "rtpulpfecenc", "rtpredenc",
];

/// Encrypts one RTP packet with srtpenc, as every call does once it connects.
/// Elements can be present while their crypto library can't start (libsrtp
/// built on NSS, whose softoken module is loaded at run time), which only
/// shows up here or as a "stream error" in the first call.
fn srtp_self_test() -> Result<()> {
    use gst::prelude::*;
    let pipeline = gst::parse::launch(
        "appsrc name=src caps=\"application/x-rtp,media=video,clock-rate=90000,encoding-name=H264,payload=96,ssrc=(uint)1\" \
         ! srtpenc name=enc ! appsink name=sink",
    )?
    .downcast::<gst::Pipeline>()
    .map_err(|_| anyhow::anyhow!("not a pipeline"))?;
    let src = pipeline.by_name("src").context("no appsrc")?;
    let sink = pipeline.by_name("sink").context("no appsink")?;
    // AES-128-ICM: a 16-byte key and a 14-byte salt.
    pipeline.by_name("enc").context("no srtpenc")?.set_property("key", gst::Buffer::from_slice(vec![0u8; 30]));
    pipeline.set_state(gst::State::Playing)?;
    // RTP version 2, payload type 96, sequence 1, timestamp 0, SSRC 1.
    let mut packet = vec![0x80, 96, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1];
    packet.extend_from_slice(&[0u8; 32]);
    let _ = src.emit_by_name::<gst::FlowReturn>("push-buffer", &[&gst::Buffer::from_slice(packet)]);
    let sample = sink.emit_by_name::<Option<gst::Sample>>("try-pull-sample", &[&gst::ClockTime::from_seconds(5).nseconds()]);
    let error = pipeline.bus().and_then(|b| b.pop_filtered(&[gst::MessageType::Error])).and_then(|m| match m.view() {
        gst::MessageView::Error(e) => Some(e.error().to_string()),
        _ => None,
    });
    let _ = pipeline.set_state(gst::State::Null);
    match (sample, error) {
        (_, Some(e)) => anyhow::bail!("{e}"),
        (None, None) => anyhow::bail!("srtpenc produced nothing"),
        (Some(_), None) => Ok(()),
    }
}

/// Dashboard tokens look like `rdt_` + 32 base64url characters.
fn check_token(t: &str) -> Result<String> {
    let t = t.trim();
    if !t.starts_with("rdt_") || t.len() > 100 || !t[4..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        anyhow::bail!("that isn't a dashboard token (they start with rdt_)");
    }
    Ok(t.to_string())
}

fn hostname() -> String {
    #[cfg(windows)]
    let h = std::env::var("COMPUTERNAME").ok();
    #[cfg(not(windows))]
    let h = std::fs::read_to_string("/proc/sys/kernel/hostname").ok().or_else(|| std::env::var("HOSTNAME").ok());
    h.map(|h| h.trim().to_string()).filter(|h| !h.is_empty()).unwrap_or_else(|| "unknown".into())
}

/// A CA root certificate file, checked.
fn read_ca(path: &std::path::Path) -> Result<String> {
    let pem = std::fs::read_to_string(path).with_context(|| format!("read {}", path.display()))?;
    tls::parse_pem(&pem).with_context(|| format!("{} isn't a PEM certificate", path.display()))?;
    Ok(pem)
}

/// Most a fast local network may use: 4K at 240 Hz, given a GPU encoder (and
/// a browser) that keep up.
const MAX_FAST_FPS: u32 = 240;
const MAX_FAST_KBPS: u32 = 300_000;

/// A second capture failure within this long restarts the agent.
const CAPTURE_RETRY_WINDOW: Duration = Duration::from_secs(180);

/// Internal control messages from GStreamer/data-channel threads to the main loop.
pub enum Ctl {
    EndSession { sid: String, reason: String },
    /// The shared stream failed: every session ends. If capture failed and
    /// keeps failing, the agent restarts (see `Agent::stream_failed`).
    StreamFailed { capture: bool, reason: &'static str },
    /// The screen was resized where only a new agent process captures the
    /// new size (`Desktop::restarts_after_resize`): end the session, restart.
    RestartAfterResize { sid: String },
    /// The screen was sized for an authenticated browser before streaming
    /// (`media::fit_before_stream`): start its stream, or restart first.
    Fitted { sid: String, restart: bool },
    /// A while after the last session ended: see `Agent::recycle_when_idle`.
    Recycle,
    /// The desktop session (`--session-cmd`) ended: end viewing with this reason.
    DesktopEnded { reason: &'static str },
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    let filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,arboard=warn,turn_client_proto=error".into());
    match &cli.log_file {
        Some(path) => {
            if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
                std::fs::create_dir_all(dir)?;
            }
            let file = std::fs::OpenOptions::new().create(true).append(true).open(path).with_context(|| format!("open log file {}", path.display()))?;
            tracing_subscriber::fmt().with_env_filter(filter).with_ansi(false).with_writer(Mutex::new(file)).init();
        }
        // Its output is read by people and scripts; warnings go beside it.
        None if matches!(cli.cmd, Cmd::Status { .. }) => tracing_subscriber::fmt().with_env_filter(filter).with_writer(std::io::stderr).init(),
        None => tracing_subscriber::fmt().with_env_filter(filter).init(),
    }
    let path = match cli.config {
        Some(p) => p,
        None => Config::path_for(&cli.profile)?,
    };

    match cli.cmd {
        Cmd::Init { signal_url, web_url, force, ca_file, token } => {
            if path.exists() && !force {
                anyhow::bail!("{} already exists (use --force to replace it, or `link` to show it)", path.display());
            }
            let signal_url = match signal_url {
                Some(u) => u,
                None => default_signal_url(&cli.profile)?,
            };
            let web_url = web_url.unwrap_or_else(|| signal_url.replacen("wss://", "https://", 1).replacen("ws://", "http://", 1));
            let mut cfg = Config::new(signal_url, web_url);
            cfg.ca_cert = ca_file.as_deref().map(read_ca).transpose()?;
            cfg.enroll_token = token.map(|t| check_token(&t)).transpose()?;
            cfg.save(&path)?;
            println!("Saved {}\n\nConnect link (keep it secret, it grants full access):\n\n  {}\n", path.display(), cfg.connect_link());
        }
        Cmd::TrustCa { file, none: _ } => {
            let mut cfg = Config::load(&path)?;
            cfg.ca_cert = file.as_deref().map(read_ca).transpose()?;
            cfg.save(&path)?;
            match cfg.ca_cert {
                Some(_) => println!("Saved; the agent now also trusts that CA. Restart the agent."),
                None => println!("Saved; the agent trusts only public CAs. Restart the agent."),
            }
        }
        Cmd::Enroll { token } => {
            let mut cfg = Config::load(&path)?;
            cfg.enroll_token = Some(check_token(&token)?);
            cfg.save(&path)?;
            println!("Saved; the desktop joins the account when the agent next connects. Restart the agent.");
        }
        Cmd::Access { mode } => {
            let mut cfg = Config::load(&path)?;
            cfg.link_only = mode == "link-only";
            cfg.save(&path)?;
            match (cfg.link_only, cfg.account.is_some()) {
                (true, _) => println!("Link only: only the connect link works; the dashboard shows status but can't connect. Restart the agent."),
                (false, true) => println!("Members of the account can connect from the dashboard (the link works too). Restart the agent."),
                (false, false) => println!("Saved. This desktop isn't in an account yet (`tabdoor-agent enroll <token>`), so only the link works."),
            }
        }
        Cmd::Install(o) => install::install(o)?,
        Cmd::Uninstall { user, purge } => install::uninstall(user, purge)?,
        Cmd::Status { user, json } => status::run(&cli.profile, &path, user, json)?,
        Cmd::VirtualDisplay { action } => {
            #[cfg(windows)]
            platform::windows::virtual_display_driver(action == "install")?;
            #[cfg(not(windows))]
            anyhow::bail!("the virtual display driver is Windows only ({action})");
        }
        Cmd::Check => {
            gst::init()?;
            println!("{}", gst::version_string());
            let missing: Vec<&str> = REQUIRED_ELEMENTS
                .iter()
                .chain(platform::CAPTURE_ELEMENTS)
                .copied()
                .filter(|e| gst::ElementFactory::find(e).is_none())
                .collect();
            let encoders: Vec<&str> = ["x264enc", "openh264enc"].into_iter().filter(|e| gst::ElementFactory::find(e).is_some()).collect();
            println!("H.264 encoders: {}", if encoders.is_empty() { "none".to_string() } else { encoders.join(", ") });
            for line in hwenc::report() {
                println!("  {line}");
            }
            println!("hardware H.264 encoder: {}", hwenc::pick().map_or("none that works", |h| h.element));
            if !missing.is_empty() || encoders.is_empty() {
                anyhow::bail!("missing GStreamer elements: {}", missing.join(" "));
            }
            println!("all {} required elements present", REQUIRED_ELEMENTS.len() + platform::CAPTURE_ELEMENTS.len());
            srtp_self_test().context("SRTP doesn't work (libsrtp's crypto library failed to start)")?;
            println!("SRTP encryption works");
            #[cfg(target_os = "macos")]
            {
                let p = platform::macos::permissions();
                let yes = |b: bool| if b { "granted" } else { "NOT granted (System Settings > Privacy & Security)" };
                println!("Screen Recording: {}\nAccessibility: {}", yes(p.screen), yes(p.input));
            }
        }
        Cmd::Link => println!("{}", Config::load(&path)?.connect_link()),
        Cmd::ResetKey => {
            let mut cfg = Config::load(&path)?;
            cfg.key = auth::random_b64(32);
            cfg.save(&path)?;
            println!("New key saved; old links no longer work. Restart the agent, then use:\n\n  {}\n", cfg.connect_link());
        }
        Cmd::Tray => tray::run(&cli.profile)?,
        Cmd::Service => {
            #[cfg(windows)]
            platform::windows::service::run()?;
            #[cfg(not(windows))]
            anyhow::bail!("`service` is the Windows service entry point; on Linux use `install`");
        }
        Cmd::ReleaseKeygen { out } => {
            if out.exists() {
                anyhow::bail!("{} exists; not overwriting a key", out.display());
            }
            let (private, public) = update::keygen()?;
            let mut f = std::fs::OpenOptions::new();
            f.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut f, 0o600);
            std::io::Write::write_all(&mut f.open(&out)?, format!("{private}\n").as_bytes())?;
            println!("{public}");
        }
        Cmd::ReleaseManifest { file, platform, out_dir } => {
            let key = std::env::var("TABDOOR_UPDATE_KEY").context("set TABDOOR_UPDATE_KEY to the release signing key")?;
            let key = auth::unb64(key.trim()).context("TABDOOR_UPDATE_KEY isn't base64url")?;
            let m = update::manifest_for(&file, &platform)?;
            let body = serde_json::to_vec_pretty(&m)?;
            let sig = update::sign(&body, &key)?;
            // The key must be one this build trusts, or no agent would accept it.
            update::verify_manifest(&body, &sig, &update::release_keys()).context("the key isn't in release-keys.txt")?;
            std::fs::create_dir_all(&out_dir)?;
            std::fs::write(out_dir.join(format!("{platform}.json")), &body)?;
            std::fs::write(out_dir.join(format!("{platform}.json.sig")), &sig)?;
            println!("{platform}: version {} build {} ({}), {} bytes", m.version, m.build, m.commit, m.size);
        }
        Cmd::Run { display, encoder, transport, fps, bitrate_kbps, fast_fps, fast_bitrate_kbps, no_resize, no_console, session_child, session_cmd } => {
            // Linux: a newer build may be waiting in ~/.local/share/tabdoor/updates.
            #[cfg(unix)]
            update::forward_to_staged();
            #[cfg(windows)]
            if session_child {
                platform::windows::session::start_session_child();
            }
            #[cfg(not(windows))]
            let _ = session_child;
            #[cfg(windows)]
            if no_console {
                // SAFETY: detaching from our console has no preconditions; the
                // window closes if no other process uses it.
                unsafe { windows_sys::Win32::System::Console::FreeConsole() };
            }
            #[cfg(not(windows))]
            let _ = no_console;
            // System tools the agent starts (notify-send, screen lockers) need it too.
            #[cfg(target_os = "linux")]
            if let Some(d) = &display {
                std::env::set_var("DISPLAY", d);
            }
            let cfg = Config::load(&path)?;
            let display_name = display.clone().unwrap_or_else(|| ":0".into());
            let opts = MediaOpts {
                desktop: platform::open(display)?,
                encoder,
                transport,
                fps: fps.clamp(5, 60),
                bitrate_kbps: bitrate_kbps.clamp(300, 50_000),
                fast_fps: fast_fps.clamp(5, MAX_FAST_FPS),
                fast_bitrate_kbps: fast_bitrate_kbps.clamp(300, MAX_FAST_KBPS),
                allow_resize: !no_resize,
            };
            tokio::runtime::Builder::new_multi_thread().enable_all().build()?.block_on(run(cfg, path, opts, &cli.profile, session_cmd.map(|c| (c, display_name))))?;
        }
    }
    Ok(())
}

async fn run(mut cfg: Config, cfg_path: PathBuf, opts: MediaOpts, profile: &str, session_cmd: Option<(String, String)>) -> Result<()> {
    gst::init()?;
    match opts.desktop.screen_size() {
        Ok((w, h)) => tracing::info!("sharing {} at {w}x{h}", opts.desktop.describe()),
        Err(_) => tracing::info!("sharing {}", opts.desktop.describe()),
    }

    let key = Arc::new(cfg.key_bytes()?);
    let gates = Arc::new(media::Gates::new(opts.allow_resize));
    let room: Arc<collab::Room> = Arc::new(collab::Room::new(opts.desktop.spawn_input()?));
    let stream: Arc<Mutex<std::sync::Weak<media::Stream>>> = Arc::default();
    // What's copied on the remote goes to whoever controls it.
    let clip = {
        let room = room.clone();
        let gates = gates.clone();
        clipboard::spawn(opts.desktop.clone(), move |data| {
            let allowed = match data {
                clipboard::ClipData::Files(_) => gates.files(),
                _ => gates.clipboard(),
            };
            if !allowed {
                return;
            }
            let Some(chans) = room.holder_chans() else { return };
            if let clipboard::ClipData::Files(paths) = data {
                files::offer(&chans.file, paths);
                return;
            }
            let dc = chans.input;
            match data {
                clipboard::ClipData::Text(text) => {
                    dc.send(&json!({ "t": "clip", "text": text }).to_string());
                }
                // Images take a while to send; don't hold up the clipboard thread.
                clipboard::ClipData::Png(png) => {
                    std::thread::spawn(move || media::send_image(&dc, &png));
                }
                clipboard::ClipData::Files(_) => unreachable!("handled above"),
            }
        })
    };

    let cursor = {
        let room = room.clone();
        cursor::spawn(opts.desktop.clone(), move |msg| room.broadcast(msg))
    };

    tracing::info!(
        "tabdoor-agent {} (build {}, {}); device {}; signaling {}",
        update::VERSION,
        update::build(),
        update::commit(),
        cfg.device_id,
        cfg.signal_url
    );
    let (upd_tx, mut upd_rx) = mpsc::unbounded_channel();
    let mut upd = Updates::new();
    // Messages from background tasks (action results, previews) for the server;
    // they wait here while the agent is reconnecting.
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Value>();
    let shared = Arc::new(Shared::default());
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let (ctl_tx, mut ctl_rx) = mpsc::unbounded_channel();
    let desktop_session = match session_cmd {
        Some((cmd, display)) => {
            let ctl = ctl_tx.clone();
            Some(desktop_session::DesktopSession::new(cmd, &display, move |reason| {
                let _ = ctl.send(Ctl::DesktopEnded { reason });
            })?)
        }
        None => None,
    };
    spawn_previews(opts.desktop.clone(), shared.clone(), out_tx.clone(), desktop_session.clone());
    spawn_updater(cfg.clone(), upd_tx, upd.now.clone(), upd.auto.clone());
    // A staged build that has run this long isn't crash-looping (update.rs).
    tokio::spawn(async {
        tokio::time::sleep(update::GOOD_AFTER).await;
        let _ = tokio::task::spawn_blocking(update::mark_good).await;
    });
    let (tray, mut tray_rx) = ipc::serve(
        profile,
        ipc::Status {
            version: update::VERSION.into(),
            // The Windows service keeps the key from non-administrators.
            link: cfg!(unix).then(|| cfg.connect_link()),
            ..Default::default()
        },
    );
    let mut backoff = Duration::from_secs(1);
    let mut lockout = Lockout::default();
    let mut fallback = fallback::Fallback::load(cfg_path.with_extension("transport.json"));
    // Settings from the dashboard override the command line while connected.
    let mut current_opts = opts.clone();
    let mut capture_failed_at = None;
    // Sessions and the channels their peers report through outlive a
    // connection to the server: a connected session is peer to peer, and
    // carries on while the agent reconnects (a server restart, a dropped link).
    let mut sessions: HashMap<String, Session> = HashMap::new();
    loop {
        if cfg.paused {
            tray.set(|s| {
                s.state = ipc::State::Paused;
                s.error = None;
                s.set_viewers(vec![]);
            });
            tracing::info!("sharing is paused (from the tray icon); not connecting until it resumes");
            loop {
                match tray_rx.recv().await {
                    Some(ipc::Command::Resume) => break,
                    Some(_) => {}
                    // No tray channel: nothing can resume us but a restart.
                    None => std::future::pending::<()>().await,
                }
            }
            cfg.paused = false;
            if let Err(e) = cfg.save(&cfg_path) {
                tracing::error!("saving {}: {e:#}", cfg_path.display());
            }
            tracing::info!("sharing resumed");
            backoff = Duration::from_secs(1);
        }
        tray.set(|s| s.state = ipc::State::Connecting);
        let started = Instant::now();
        // Whatever was queued for the old connection (ICE for sessions long
        // set up) means nothing to the new one.
        while ws_rx.try_recv().is_ok() {}
        let links = Links {
            key: key.clone(),
            ws: ws_tx.clone(),
            ctl: ctl_tx.clone(),
            clip: clip.clone(),
            room: room.clone(),
            cursor: cursor.clone(),
            gates: gates.clone(),
            ca_cert: cfg.ca_cert.clone(),
            stream: stream.clone(),
        };
        let mut agent = Agent {
            opts: current_opts.clone(),
            base_opts: &opts,
            links,
            sessions: &mut sessions,
            lockout: &mut lockout,
            fallback: &mut fallback,
            cfg: &mut cfg,
            cfg_path: &cfg_path,
            upd: &mut upd,
            capture_failed_at: &mut capture_failed_at,
            shared: shared.clone(),
            out: out_tx.clone(),
            tray: tray.clone(),
            desktop_session: desktop_session.clone(),
        };
        let result = connection(&mut agent, &mut ws_rx, &mut ctl_rx, &mut upd_rx, &mut out_rx, &mut tray_rx).await;
        current_opts = agent.opts.clone();
        if agent.cfg.paused {
            agent.end_all();
        } else {
            agent.end_unconnected();
        }
        if cfg.paused {
            continue;
        }
        let error = match result {
            Ok(()) => {
                tracing::warn!("signaling connection closed");
                "connection closed".to_string()
            }
            Err(e) => {
                tracing::warn!("signaling error: {e:#}");
                format!("{e:#}")
            }
        };
        tray.set(|s| {
            s.state = ipc::State::Offline;
            s.error = Some(error);
        });
        if started.elapsed() > Duration::from_secs(60) {
            backoff = Duration::from_secs(1);
        }
        // Wait before reconnecting; the tray may pause sharing meanwhile.
        let wait = tokio::time::sleep(backoff);
        tokio::pin!(wait);
        loop {
            tokio::select! {
                _ = &mut wait => break,
                // A session carrying on without the server ended (the browser
                // left, the link broke): clean up now, not at the next connect.
                Some(c) = ctl_rx.recv() => {
                    // Logged out: no session carries on (the browser can't be
                    // told why without the server; it shows "Reconnecting…").
                    if let Ctl::DesktopEnded { .. } = c {
                        if !sessions.is_empty() {
                            sessions.clear();
                            room.clear();
                            shared.viewer_left();
                            tray.set(|s| s.set_viewers(vec![]));
                            tracing::info!("desktop session ended; sessions ended");
                        }
                        continue;
                    }
                    // An idle recycle only with no session carrying on peer to peer.
                    let restart = matches!(c, Ctl::RestartAfterResize { .. } | Ctl::Fitted { restart: true, .. })
                        || (matches!(c, Ctl::Recycle) && sessions.is_empty());
                    let sids = match c {
                        Ctl::EndSession { sid, .. } | Ctl::RestartAfterResize { sid } | Ctl::Fitted { sid, .. } => vec![sid],
                        Ctl::StreamFailed { .. } => sessions.keys().cloned().collect(),
                        Ctl::Recycle | Ctl::DesktopEnded { .. } => Vec::new(),
                    };
                    if restart {
                        tracing::info!("screen resized; restarting the agent so capture follows");
                        std::process::exit(update::EXIT_RESTART);
                    }
                    for sid in sids {
                        if sessions.remove(&sid).is_some() {
                            room.leave(&sid);
                            tracing::info!("[{sid}] session ended");
                        }
                    }
                    if sessions.is_empty() {
                        shared.viewer_left();
                        tray.set(|s| s.set_viewers(vec![]));
                    }
                },
                Some(c) = tray_rx.recv() => if c == ipc::Command::Pause {
                    cfg.paused = true;
                    if let Err(e) = cfg.save(&cfg_path) {
                        tracing::error!("saving {}: {e:#}", cfg_path.display());
                    }
                    break;
                },
            }
        }
        backoff = (backoff * 2).min(Duration::from_secs(30));
    }
}

async fn connection(
    agent: &mut Agent<'_>,
    ws_rx: &mut mpsc::UnboundedReceiver<Value>,
    ctl_rx: &mut mpsc::UnboundedReceiver<Ctl>,
    upd_rx: &mut mpsc::UnboundedReceiver<Result<update::Outcome, String>>,
    out_rx: &mut mpsc::UnboundedReceiver<Value>,
    tray_rx: &mut mpsc::UnboundedReceiver<ipc::Command>,
) -> Result<()> {
    let tls = tls::connector(agent.cfg.ca_cert.as_deref()).context("CA certificate in the config")?;
    let (ws, _) = tokio_tungstenite::connect_async_tls_with_config(agent.cfg.agent_ws_url(), None, false, tls)
        .await
        .context("connect to signaling server")?;
    let (mut sink, mut stream) = ws.split();
    sink.send(Message::Text(json!({ "type": "register", "secret": agent.cfg.register_secret }).to_string())).await?;
    // Queued now, sent right after the register message.
    agent.report_status();
    // A session that carried on while the server was away.
    if agent.sessions.values().any(|s| matches!(s.state, State::Active(_))) {
        agent.send(json!({ "type": "status", "active": true }));
    }
    if let Some(token) = agent.cfg.enroll_token.clone() {
        agent.send(json!({ "type": "enroll", "token": token }));
    }
    // The last session may have ended while the server was away, where nothing
    // switched to a staged build.
    agent.restart_if_ready();
    let mut keepalive = tokio::time::interval(Duration::from_secs(25));
    // Memory, disk and uptime change; report them now and then.
    let mut system = tokio::time::interval(Duration::from_secs(300));
    system.tick().await; // the first tick is immediate; status was just sent
    loop {
        tokio::select! {
            msg = stream.next() => match msg {
                Some(Ok(Message::Text(t))) => agent.handle(&t),
                Some(Ok(Message::Close(_))) | None => return Ok(()),
                Some(Err(e)) => return Err(e.into()),
                _ => {}
            },
            Some(v) = ws_rx.recv() => sink.send(Message::Text(v.to_string())).await?,
            Some(c) = ctl_rx.recv() => agent.handle_ctl(c),
            Some(r) = upd_rx.recv() => agent.update_result(r),
            Some(v) = out_rx.recv() => sink.send(Message::Text(v.to_string())).await?,
            Some(c) = tray_rx.recv() => match c {
                ipc::Command::Disconnect => agent.end_viewing("disconnected at the remote computer"),
                ipc::Command::Pause => {
                    tracing::info!("pausing sharing, as asked from the tray icon");
                    agent.end_viewing("sharing was stopped at the remote computer");
                    agent.cfg.paused = true;
                    agent.save_config();
                    // Let the goodbyes out before closing.
                    while let Ok(v) = ws_rx.try_recv() {
                        sink.send(Message::Text(v.to_string())).await?;
                    }
                    let _ = sink.close().await;
                    return Ok(());
                }
                ipc::Command::Resume => {}
            },
            _ = system.tick() => agent.report_status(),
            // Writing regularly also flushes queued pongs to the server's pings.
            _ = keepalive.tick() => sink.send(Message::Text(json!({ "type": "keepalive" }).to_string())).await?,
        }
    }
}

/// State background tasks share with the main loop.
#[derive(Default)]
struct Shared {
    /// The "thumbnails" setting: send a screen preview every minute.
    previews: AtomicBool,
    /// A browser is streaming (no previews then where capture is busy:
    /// `Desktop::previews_while_streaming`).
    viewing: AtomicBool,
    /// Take a preview now (the setting was just turned on, a viewer left).
    preview_now: tokio::sync::Notify,
}

impl Shared {
    /// The viewer left: a fresh preview for the dashboard, once the stream's
    /// capture has let go of the screen.
    fn viewer_left(self: &Arc<Self>) {
        self.viewing.store(false, Relaxed);
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if !me.viewing.load(Relaxed) {
                me.preview_now.notify_one();
            }
        });
    }
}

/// Every minute while previews are on (and nobody is viewing, where capture
/// can't run twice): capture a small PNG of the screen for the dashboard.
fn spawn_previews(
    desktop: Arc<dyn platform::Desktop>,
    shared: Arc<Shared>,
    out: mpsc::UnboundedSender<Value>,
    session: Option<Arc<desktop_session::DesktopSession>>,
) {
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                _ = shared.preview_now.notified() => {}
            }
            // Signed out: an empty screen; the dashboard says so instead.
            let busy = shared.viewing.load(Relaxed) && !desktop.previews_while_streaming();
            if !shared.previews.load(Relaxed) || busy || session.as_ref().is_some_and(|s| !s.running()) {
                continue;
            }
            let desktop = desktop.clone();
            match tokio::task::spawn_blocking(move || machine::preview(desktop.as_ref())).await {
                Ok(Ok(png)) => {
                    use base64::Engine;
                    let _ = out.send(json!({ "type": "thumbnail", "png": base64::engine::general_purpose::STANDARD.encode(png) }));
                }
                Ok(Err(e)) => tracing::debug!("screen preview: {e:#}"),
                Err(e) => tracing::debug!("screen preview: {e}"),
            }
        }
    });
}

/// Update state that outlives signaling connections.
struct Updates {
    /// Check now (the dashboard's "Update now").
    now: Arc<tokio::sync::Notify>,
    /// Check periodically (the "autoUpdate" setting).
    auto: Arc<AtomicBool>,
    /// A newer version is staged, waiting for the viewer to leave.
    ready: Option<String>,
    /// Why the last check failed.
    error: Option<String>,
    /// Logged that a restart is needed (when nothing restarts us).
    told: bool,
}

impl Updates {
    fn new() -> Self {
        Self { now: Arc::default(), auto: Arc::new(AtomicBool::new(true)), ready: None, error: None, told: false }
    }
}

/// Checks for updates 2 minutes after start, then every 30-45 minutes (if the
/// setting allows), and whenever asked. A check with nothing new fetches only
/// the small manifest and its signature. (On Windows the agent also starts
/// afresh after most sessions, so there it checks soon after each one.)
fn spawn_updater(
    cfg: Config,
    tx: mpsc::UnboundedSender<Result<update::Outcome, String>>,
    now: Arc<tokio::sync::Notify>,
    auto: Arc<AtomicBool>,
) {
    tokio::spawn(async move {
        let mut wait = Duration::from_secs(120);
        loop {
            let asked = tokio::select! {
                _ = tokio::time::sleep(wait) => false,
                _ = now.notified() => true,
            };
            if !asked {
                wait = Duration::from_secs(30 * 60 + rand::random::<u64>() % (15 * 60));
                if update::build() == 0 || !auto.load(Relaxed) {
                    continue;
                }
            }
            let cfg = cfg.clone();
            let r = match tokio::task::spawn_blocking(move || update::check(&cfg)).await {
                Ok(Ok(o)) => Ok(o),
                Ok(Err(e)) => Err(format!("{e:#}")),
                Err(e) => Err(e.to_string()),
            };
            if tx.send(r).is_err() {
                return;
            }
        }
    });
}

/// Brute-force guard: after 5 failed auths in 10 minutes, refuse for 5 minutes.
#[derive(Default)]
struct Lockout {
    failures: VecDeque<Instant>,
    until: Option<Instant>,
}

impl Lockout {
    fn locked(&self) -> bool {
        self.until.is_some_and(|t| Instant::now() < t)
    }
    fn fail(&mut self) {
        let now = Instant::now();
        self.failures.push_back(now);
        while self.failures.front().is_some_and(|t| now.duration_since(*t) > Duration::from_secs(600)) {
            self.failures.pop_front();
        }
        if self.failures.len() >= 5 {
            tracing::warn!("too many failed connection attempts; refusing new ones for 5 minutes");
            self.until = Some(now + Duration::from_secs(300));
            self.failures.clear();
        }
    }
}

fn unix_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

enum State {
    Joined,
    Challenged { nonce: String },
    /// Authenticated; the screen is being sized for the browser first.
    Fitting,
    Active(Peer),
}

struct Session {
    ice: Vec<IceServer>,
    state: State,
    /// The handshake key: the device key, or the session key of a server pass.
    key: Arc<Vec<u8>>,
    /// Who it is, for the tray icon and the other browsers: the account
    /// member, or "link".
    who: String,
    /// For the tray icon, once streaming.
    viewer: ipc::Viewer,
    /// What it streams over and since when, once it does.
    over: Option<(Transport, Instant)>,
}

struct Agent<'a> {
    /// Options for new sessions: the command line's, overridden by dashboard settings.
    opts: MediaOpts,
    base_opts: &'a MediaOpts,
    links: Links,
    sessions: &'a mut HashMap<String, Session>,
    lockout: &'a mut Lockout,
    /// Who str0m couldn't reach.
    fallback: &'a mut fallback::Fallback,
    /// When screen capture last failed (across reconnects to the server).
    capture_failed_at: &'a mut Option<std::time::Instant>,
    cfg: &'a mut Config,
    cfg_path: &'a std::path::Path,
    upd: &'a mut Updates,
    shared: Arc<Shared>,
    /// For answers sent from background tasks.
    out: mpsc::UnboundedSender<Value>,
    tray: ipc::Publisher,
    /// Started on demand (`--session-cmd`).
    desktop_session: Option<Arc<desktop_session::DesktopSession>>,
}

impl Agent<'_> {
    fn send(&self, v: Value) {
        let _ = self.links.ws.send(v);
    }

    fn bye(&mut self, sid: &str, reason: &str) {
        self.send(json!({ "type": "bye", "sid": sid, "reason": reason }));
        self.drop_session(sid);
    }

    /// Sessions streaming now.
    fn active(&self) -> impl Iterator<Item = (&String, &Session)> {
        self.sessions.iter().filter(|(_, s)| matches!(s.state, State::Active(_)))
    }

    fn drop_session(&mut self, sid: &str) {
        if let Some(s) = self.sessions.remove(sid) {
            if matches!(s.state, State::Active(_)) {
                // Its pressed keys are released if it had control.
                self.links.room.leave(sid);
                drop(s); // its peer leaves the stream (the last one stops it)
                tracing::info!("[{sid}] session ended");
                self.publish_viewers();
                if self.active().next().is_none() {
                    self.send(json!({ "type": "status", "active": false }));
                    self.shared.viewer_left();
                    self.restart_if_ready();
                    self.recycle_when_idle(true);
                }
            }
        }
    }

    /// Where the screen can only be resized by restarting the agent (Windows),
    /// start a fresh process a little after the last session ends: the next
    /// browser's size is then set before anything is captured, so it streams
    /// at once instead of reconnecting. `first`: schedule the check.
    fn recycle_when_idle(&mut self, first: bool) {
        let worth = self.opts.desktop.restarts_after_resize() && self.links.gates.resize() && media::CAPTURED.load(Relaxed);
        if !worth || !self.sessions.is_empty() || media::RESIZING.load(Relaxed) {
            return;
        }
        if first {
            let ctl = self.links.ctl.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(3)).await;
                let _ = ctl.send(Ctl::Recycle);
            });
            return;
        }
        tracing::info!("idle: restarting the agent so the next browser's screen size needs no reconnect");
        std::process::exit(update::EXIT_RESTART);
    }

    /// Tell the server what to show on the dashboard.
    fn report_status(&self) {
        let screen = self.opts.desktop.screen_size().ok().map(|(w, h)| [w, h]);
        self.send(json!({ "type": "status", "info": {
            "hostname": hostname(),
            "os": std::env::consts::OS,
            "desktop": self.opts.desktop.describe(),
            "version": update::VERSION,
            "build": update::build(),
            "commit": update::commit(),
            "platform": update::PLATFORM,
            "update": match (&self.upd.ready, &self.upd.error) {
                (Some(v), _) => json!({ "ready": v }),
                (None, Some(e)) => json!({ "error": e }),
                (None, None) => json!({}),
            },
            "screen": screen,
            "notice": platform::screen_notice(),
            "access": self.cfg.access(),
            "actions": actions::available(),
            "transports": Transport::ALL.map(Transport::name),
            "system": machine::snapshot(),
            // No desktop session (--session-cmd): one starts on connecting.
            "signedOut": self.desktop_session.as_ref().map(|s| !s.running()),
        }}));
    }

    fn save_config(&self) {
        if let Err(e) = self.cfg.save(self.cfg_path) {
            tracing::error!("saving {}: {e:#}", self.cfg_path.display());
        }
    }

    /// Dashboard settings: each present key overrides the command line.
    fn apply_settings(&mut self, s: &Value) {
        use std::sync::atomic::Ordering::Relaxed;
        let num = |k: &str, lo: u32, hi: u32| s.get(k).and_then(Value::as_u64).map(|v| (v as u32).clamp(lo, hi));
        let flag = |k: &str| s.get(k).and_then(Value::as_bool);
        let base = self.base_opts;
        self.opts.fps = num("fps", 5, 60).unwrap_or(base.fps);
        self.opts.bitrate_kbps = num("bitrateKbps", 300, 50_000).unwrap_or(base.bitrate_kbps);
        self.opts.fast_fps = num("fastFps", 5, MAX_FAST_FPS).unwrap_or(base.fast_fps);
        self.opts.fast_bitrate_kbps = num("fastBitrateKbps", 300, MAX_FAST_KBPS).unwrap_or(base.fast_bitrate_kbps);
        self.opts.allow_resize = flag("allowResize").unwrap_or(base.allow_resize);
        // For new sessions; the running ones keep theirs.
        self.opts.transport = s.get("transport").and_then(Value::as_str).and_then(Transport::named).unwrap_or(base.transport);
        if self.fallback.chosen(self.opts.transport.name()) {
            tracing::info!("new sessions go over {}", self.opts.transport.name());
        }
        self.links.gates.resize.store(self.opts.allow_resize, Relaxed);
        let virtual_display = flag("virtualDisplay").unwrap_or(false);
        platform::set_virtual_display(virtual_display);
        self.links.gates.clipboard.store(flag("clipboard").unwrap_or(true), Relaxed);
        self.links.gates.files.store(flag("fileTransfer").unwrap_or(true), Relaxed);
        self.upd.auto.store(flag("autoUpdate").unwrap_or(true), Relaxed);
        let previews = flag("thumbnails").unwrap_or(false);
        if previews && !self.shared.previews.swap(true, Relaxed) {
            self.shared.preview_now.notify_one();
        }
        self.shared.previews.store(previews, Relaxed);
        tracing::info!(
            "settings: {} fps / {} kbps ({} fps / {} kbps on a LAN), resize {}{}, clipboard {}, files {}",
            self.opts.fps,
            self.opts.bitrate_kbps,
            self.opts.fast_fps,
            self.opts.fast_bitrate_kbps,
            self.opts.allow_resize,
            if virtual_display { " (virtual display)" } else { "" },
            self.links.gates.clipboard(),
            self.links.gates.files()
        );
    }

    /// A remote action from the dashboard; the answer goes back with its id.
    fn action(&mut self, v: &Value) {
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let (id, action, text, from) = (s("id"), s("action"), s("text"), s("from"));
        tracing::info!("dashboard action {action:?} from {from}");
        let reply = move |ok: bool, error: Option<String>| json!({ "type": "action-result", "id": id, "ok": ok, "error": error });
        if !actions::available().contains(&action.as_str()) {
            return self.send(reply(false, Some(format!("this agent can't do {action:?}"))));
        }
        if action == actions::RESTART_AGENT {
            // Answer first, then go; the supervisor starts us again.
            self.send(reply(true, None));
            tokio::spawn(async {
                tokio::time::sleep(Duration::from_millis(500)).await;
                tracing::info!("restarting, as asked from the dashboard");
                std::process::exit(update::EXIT_FOR_UPDATE);
            });
            return;
        }
        let out = self.out.clone();
        tokio::task::spawn_blocking(move || {
            let r = actions::run(&action, &text, &from);
            if let Err(e) = &r {
                tracing::warn!("action {action:?}: {e:#}");
            }
            let _ = out.send(reply(r.is_ok(), r.err().map(|e| format!("{e:#}"))));
        });
    }

    fn update_result(&mut self, r: Result<update::Outcome, String>) {
        match r {
            Ok(update::Outcome::Current) => {
                tracing::info!("up to date (version {}, build {})", update::VERSION, update::build());
                self.upd.error = None;
            }
            Ok(update::Outcome::Ready { version, build }) => {
                self.upd.error = None;
                if self.upd.ready.is_none() {
                    tracing::info!("version {version} (build {build}) is ready; switching once nobody is connected");
                }
                self.upd.ready = Some(version);
            }
            Err(e) => {
                tracing::warn!("update check: {e}");
                self.upd.error = Some(e.chars().take(200).collect());
            }
        }
        self.report_status();
        self.restart_if_ready();
    }

    /// Exit to switch to a staged build, if one is ready and nobody is viewing.
    fn restart_if_ready(&mut self) {
        let Some(version) = self.upd.ready.clone() else { return };
        if self.sessions.values().any(|s| matches!(s.state, State::Active(_))) {
            return;
        }
        if !update::supervised() {
            if !self.upd.told {
                tracing::info!("restart the agent to switch to version {version}");
                self.upd.told = true;
            }
            return;
        }
        tracing::info!("restarting to switch to version {version}");
        self.end_all();
        std::process::exit(update::EXIT_FOR_UPDATE);
    }

    /// Ends the streaming session, if any (from the tray icon).
    fn end_viewing(&mut self, reason: &str) {
        let active: Vec<String> = self.sessions.iter().filter(|(_, v)| matches!(v.state, State::Active(_))).map(|(k, _)| k.clone()).collect();
        for sid in active {
            tracing::info!("[{sid}] {reason}");
            self.bye(&sid, reason);
        }
    }

    /// The server connection is gone: end the sessions that still needed it
    /// (being set up); connected ones carry on peer to peer.
    fn end_unconnected(&mut self) {
        let sids: Vec<String> =
            self.sessions.iter().filter(|(_, s)| !matches!(&s.state, State::Active(p) if p.connected())).map(|(k, _)| k.clone()).collect();
        for sid in sids {
            self.drop_session(&sid);
        }
        if !self.sessions.is_empty() {
            tracing::info!("lost the server; {} connected session(s) carry on peer to peer", self.sessions.len());
        }
    }

    fn publish_viewers(&self) {
        let viewers = self.active().map(|(_, s)| s.viewer.clone()).collect();
        self.tray.set(|s| s.set_viewers(viewers));
    }

    fn end_all(&mut self) {
        let sids: Vec<String> = self.sessions.keys().cloned().collect();
        for sid in sids {
            self.drop_session(&sid);
        }
    }

    /// The transport a new session gets: the one chosen on the dashboard or the
    /// command line, unless it failed for them. The one place that decides.
    fn transport_for(&self, sid: &str) -> Transport {
        if self.opts.transport == Transport::Str0m {
            if let Some(why) = self.fallback.why(&self.fallback_id(&self.sessions[sid].who), unix_now()) {
                tracing::info!("[{sid}] webrtcbin instead of str0m, which failed for {} before ({why})", self.sessions[sid].who);
                return Transport::Webrtcbin;
            }
        }
        self.opts.transport
    }

    /// `who` for `fallback`'s file, which is to name nobody.
    fn fallback_id(&self, who: &str) -> String {
        auth::mac(&self.links.key, "transport", "", who)
    }

    /// Before a session is dropped: whether its transport failed.
    fn judge_transport(&mut self, sid: &str, reason: &str) {
        let Some(Session { state: State::Active(peer), over: Some((transport, since)), who, .. }) = self.sessions.get(sid) else { return };
        let outcome = fallback::outcome(peer.reached(), since.elapsed(), reason);
        let who = who.clone();
        if *transport != Transport::Str0m {
            if outcome == fallback::Outcome::Unreached && self.opts.transport == Transport::Str0m {
                tracing::warn!("[{sid}] webrtcbin didn't reach {who} either ({reason}): the network is in the way, or no relay works");
            }
            return;
        }
        match self.fallback.ended(&self.fallback_id(&who), outcome, reason, unix_now()) {
            Some(time) => tracing::warn!(
                "[{sid}] str0m failed for {who} ({outcome:?}: {reason}): new sessions get webrtcbin for the next {} h",
                time.as_secs() / 3600
            ),
            None if outcome == fallback::Outcome::Dropped => tracing::info!("[{sid}] str0m lost its connection ({reason}); once more soon, and {who} gets webrtcbin"),
            None => {}
        }
    }

    /// Start the stream for an authenticated session.
    fn start_stream(&mut self, sid: &str) {
        let sid = sid.to_string();
        let key = self.sessions[&sid].key.clone();
        let ice = self.sessions[&sid].ice.clone();
        // The offer is MACed with this session's handshake key.
        let links = Links { key, ..self.links.clone() };
        let mut transport = self.transport_for(&sid);
        let mut peer = media::start_peer(transport, &sid, &self.opts, &ice, &links);
        if let (Err(e), Transport::Str0m) = (&peer, transport) {
            tracing::warn!("[{sid}] str0m could not start: {e:#}; webrtcbin instead");
            transport = Transport::Webrtcbin;
            peer = media::start_peer(transport, &sid, &self.opts, &ice, &links);
        }
        match peer {
            Ok(peer) => {
                let first = self.active().next().is_none();
                let sess = self.sessions.get_mut(&sid).unwrap();
                tracing::info!("[{sid}] authenticated; streaming to {} over {}", sess.who, transport.name());
                self.links.room.join(&sid, &sess.who, peer.chans().clone());
                sess.state = State::Active(peer);
                sess.over = Some((transport, Instant::now()));
                sess.viewer = ipc::Viewer {
                    who: sess.who.clone(),
                    since: unix_now(),
                };
                self.publish_viewers();
                if first {
                    self.send(json!({ "type": "status", "active": true }));
                }
                self.shared.viewing.store(true, Relaxed);
            }
            Err(e) => {
                tracing::error!("[{sid}] could not start stream: {e:#}");
                self.bye(&sid, "agent could not start the stream");
            }
        }
    }

    fn handle_ctl(&mut self, c: Ctl) {
        match c {
            Ctl::EndSession { sid, reason } => {
                if self.sessions.contains_key(&sid) {
                    self.judge_transport(&sid, &reason);
                    self.bye(&sid, &reason);
                }
            }
            Ctl::StreamFailed { capture, reason } => self.stream_failed(capture, reason),
            Ctl::Fitted { sid, restart: false } => {
                if matches!(self.sessions.get(&sid), Some(Session { state: State::Fitting, .. })) {
                    self.start_stream(&sid);
                }
            }
            Ctl::Recycle => self.recycle_when_idle(false),
            Ctl::DesktopEnded { reason } => {
                self.end_viewing(reason);
                self.report_status();
            }
            Ctl::Fitted { sid, restart: true } | Ctl::RestartAfterResize { sid } => {
                // The browsers reconnect at once on "resize", and keep
                // retrying while the new process signs in. Restart even if
                // the session is gone (capture often breaks first, which ends
                // it): until then, new sessions are held off.
                let sids: Vec<String> = self.sessions.keys().cloned().collect();
                for s in sids {
                    self.bye(&s, "resize");
                }
                tracing::info!("[{sid}] screen resized; restarting the agent so capture follows");
                tokio::spawn(async {
                    // Let the goodbye go out first.
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    std::process::exit(update::EXIT_RESTART);
                });
            }
        }
    }

    /// The shared stream failed: every session ends (the browsers reconnect
    /// to a new one). Capture failing again soon after means this process
    /// can't capture any more, so a supervised agent restarts.
    fn stream_failed(&mut self, capture: bool, reason: &str) {
        let sids: Vec<String> = self.active().map(|(k, _)| k.clone()).collect();
        if sids.is_empty() {
            return;
        }
        // Expected while the screen changes; the agent restarts after.
        let resizing = capture && media::RESIZING.load(Relaxed);
        for sid in &sids {
            self.bye(sid, if resizing { "resize" } else { reason });
        }
        if !capture || resizing {
            return;
        }
        let again = self.capture_failed_at.is_some_and(|t| t.elapsed() < CAPTURE_RETRY_WINDOW);
        *self.capture_failed_at = Some(std::time::Instant::now());
        if !again {
            return;
        }
        if !update::supervised() {
            tracing::error!("screen capture keeps failing; restart the agent");
            return;
        }
        tracing::error!("screen capture keeps failing; restarting the agent");
        tokio::spawn(async {
            // Let the goodbye go out first.
            tokio::time::sleep(Duration::from_millis(500)).await;
            std::process::exit(update::EXIT_CAPTURE_BROKEN);
        });
    }

    fn handle(&mut self, text: &str) {
        let Ok(v) = serde_json::from_str::<Value>(text) else { return };
        let ty = v.get("type").and_then(Value::as_str).unwrap_or_default();
        let sid = v.get("sid").and_then(Value::as_str).unwrap_or_default().to_string();
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default();

        match ty {
            "registered" => {
                self.tray.set(|s| {
                    s.state = ipc::State::Online;
                    s.error = None;
                });
                match &self.cfg.account {
                    Some(a) if !self.cfg.link_only => tracing::info!("registered; in account workspace {:?}; waiting for browsers", a.workspace),
                    Some(_) => tracing::info!("registered; link only (the dashboard can't connect); waiting for browsers"),
                    None => tracing::info!("registered with signaling server; waiting for browsers"),
                }
            }
            "enrolled" => {
                let (Some(key), Some(ws)) = (v.get("serverKey").and_then(Value::as_str), v.get("workspace").and_then(Value::as_str)) else { return };
                if auth::unb64(key).is_none_or(|k| k.len() != 32) {
                    return tracing::error!("enrollment: the server sent a malformed key");
                }
                tracing::info!("joined account workspace {ws:?}; its members can connect from the dashboard");
                self.cfg.account = Some(config::Account { server_key: key.to_string(), workspace: ws.to_string() });
                self.cfg.enroll_token = None;
                self.save_config();
                self.report_status();
            }
            "unenrolled" => {
                if self.cfg.account.take().is_some() {
                    tracing::info!("removed from its account; only the connect link works now");
                    self.save_config();
                    self.report_status();
                }
            }
            "settings" => self.apply_settings(v.get("settings").unwrap_or(&Value::Null)),
            "update" => {
                tracing::info!("update check requested from the dashboard");
                self.upd.now.notify_one();
            }
            "action" => self.action(&v),
            "error" if s("code") == "enroll" => {
                tracing::error!("enrollment failed: {}", s("message"));
                self.cfg.enroll_token = None;
                self.save_config();
            }
            "error" if s("code") == "taken" => tracing::error!(
                "the signaling server says another agent owns this device id; \
                 if this config was copied from another machine, run `tabdoor-agent init --force` for a new id"
            ),
            "client-joined" => {
                if media::RESIZING.load(Relaxed) {
                    // The browser retries; the restarted agent answers.
                    tracing::info!("[{sid}] resizing the screen; this session waits for the restart");
                    return;
                }
                let ice = serde_json::from_value(v.get("iceServers").cloned().unwrap_or_default()).unwrap_or_default();
                self.sessions.insert(sid, Session { ice, state: State::Joined, key: self.links.key.clone(), who: "link".into(), viewer: ipc::Viewer::default(), over: None });
            }
            // The browser's link to the server closed. A connected session
            // doesn't need it (the browser says goodbye on the data channel,
            // and a closed tab breaks the connection); one being set up does.
            "client-left" => match self.sessions.get(&sid) {
                Some(Session { state: State::Active(p), .. }) if p.connected() => {
                    tracing::info!("[{sid}] the browser lost the server; the session carries on peer to peer");
                }
                _ => {
                    self.judge_transport(&sid, "the browser left");
                    self.drop_session(&sid);
                }
            },
            // Ended by the browser, or by the server: the dashboard
            // disconnected it, a share link was revoked.
            "bye" => {
                self.judge_transport(&sid, s("reason"));
                self.drop_session(&sid);
            }
            "hello" => {
                let cnonce = s("cnonce");
                let pass = s("pass");
                // A server pass, if this desktop accepts them (in an account, not link-only).
                let server_key = self.cfg.account.as_ref().filter(|_| !self.cfg.link_only).map(|a| a.server_key.clone());
                let device_id = self.cfg.device_id.clone();
                let Some(sess) = self.sessions.get_mut(&sid) else { return };
                if !matches!(sess.state, State::Joined) || cnonce.is_empty() || cnonce.len() > 128 {
                    return;
                }
                if !pass.is_empty() {
                    let Some(server_key) = server_key else {
                        return self.bye(&sid, "this desktop accepts only its connect link");
                    };
                    let now = unix_now();
                    match auth::verify_pass(&server_key, pass, &device_id, &sid, now) {
                        Ok(p) => {
                            tracing::info!("[{sid}] connect pass for {}", p.user);
                            sess.key = Arc::new(p.session_key);
                            sess.who = p.user;
                        }
                        Err(e) => {
                            tracing::warn!("[{sid}] rejected connect pass: {e}");
                            return self.bye(&sid, "connect pass rejected");
                        }
                    }
                }
                let nonce = auth::random_b64(16);
                let proof = auth::mac(&sess.key, "agent", &sid, cnonce);
                sess.state = State::Challenged { nonce: nonce.clone() };
                self.send(json!({ "type": "challenge", "sid": sid, "nonce": nonce, "proof": proof }));
            }
            "auth" => {
                let (nonce, key) = match self.sessions.get(&sid) {
                    Some(Session { state: State::Challenged { nonce }, key, .. }) => (nonce.clone(), key.clone()),
                    _ => return,
                };
                if self.lockout.locked() {
                    return self.bye(&sid, "too many failed attempts; try again later");
                }
                if !auth::verify(&key, "client", &sid, &nonce, s("mac")) {
                    tracing::warn!("[{sid}] authentication failed");
                    self.lockout.fail();
                    return self.bye(&sid, "authentication failed");
                }
                // Several may watch at once (collab::Room), up to a point.
                let others = self.sessions.iter().filter(|(k, v)| **k != sid && matches!(v.state, State::Active(_) | State::Fitting)).count();
                if others >= collab::MAX_VIEWERS {
                    return self.bye(&sid, "too many people are viewing this desktop");
                }
                // Nobody signed in at this display: open the desktop now.
                if let Some(ds) = self.desktop_session.clone() {
                    match ds.ensure() {
                        Ok(true) => self.report_status(),
                        Ok(false) => {}
                        Err(e) => {
                            tracing::error!("[{sid}] {e:#}");
                            return self.bye(&sid, desktop_session::FAILED);
                        }
                    }
                }
                // The browser's window size: size the screen before the
                // stream starts, off this thread (a driver reload takes seconds).
                // Only for the first one: the others see the screen as it is.
                let fit = v.get("fit").and_then(|f| Some((f.get("w")?.as_u64()?, f.get("h")?.as_u64()?)));
                if let Some((w, h)) = fit.filter(|_| self.links.gates.resize() && others == 0) {
                    self.sessions.get_mut(&sid).unwrap().state = State::Fitting;
                    let (desktop, ctl, sid) = (self.opts.desktop.clone(), self.links.ctl.clone(), sid.to_string());
                    std::thread::spawn(move || {
                        let restart = media::fit_before_stream(desktop.as_ref(), w.min(10_000) as u32, h.min(10_000) as u32);
                        let _ = ctl.send(Ctl::Fitted { sid, restart });
                    });
                    return;
                }
                self.start_stream(&sid);
            }
            "answer" => {
                let sdp = s("sdp");
                let Some(key) = self.sessions.get(&sid).map(|s| s.key.clone()) else { return };
                if !auth::verify(&key, "answer", &sid, sdp, s("mac")) {
                    return self.bye(&sid, "answer failed integrity check");
                }
                let res = match self.sessions.get(&sid) {
                    Some(Session { state: State::Active(peer), .. }) => peer.set_answer(sdp),
                    _ => return,
                };
                if let Err(e) = res {
                    tracing::warn!("[{sid}] {e:#}");
                    self.judge_transport(&sid, "bad answer");
                    self.bye(&sid, "bad answer");
                }
            }
            "ice" => {
                if let Some(Session { state: State::Active(peer), .. }) = self.sessions.get(&sid) {
                    let mline = v.get("sdpMLineIndex").and_then(Value::as_u64).unwrap_or(0) as u32;
                    peer.add_ice(mline, s("candidate"));
                }
            }
            _ => {}
        }
    }
}
