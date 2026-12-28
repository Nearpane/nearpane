//! `tabdoor-agent tray`: a tray icon for the agent running on this machine.
//!
//! It's a separate process from the agent (which runs as a service, often
//! with no one looking, and on Windows restarts on every desktop switch). It
//! talks to the agent over its local channel (src/ipc.rs) and shows:
//! whether the agent is online, who is connected, and lets the person at the
//! computer disconnect them, pause sharing, or stop sharing and quit.
//!
//! Installs start it at login (`install --no-tray` doesn't). Starting it
//! resumes sharing that was stopped from it, so "quit" lasts until the next
//! login.
//!
//! Front ends: Linux uses StatusNotifierItem over D-Bus (ksni, no GTK),
//! Windows a notification-area icon (tray-icon).

use crate::ipc::{self, Command, State, Status};
use anyhow::Result;
use std::io::{BufRead, BufReader, Write};
use std::time::Duration;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod windows;

pub fn run(profile: &str) -> Result<()> {
    #[cfg(target_os = "linux")]
    return linux::run(profile.to_string());
    #[cfg(windows)]
    return windows::run(profile.to_string());
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        let _ = profile;
        anyhow::bail!("the tray icon isn't available on this OS yet")
    }
}

/// What the tray knows: the agent's status, or `None` if it can't reach it.
pub type View = Option<Status>;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Action {
    CopyLink,
    Disconnect,
    Pause,
    Resume,
    /// Stop sharing (if the agent is there) and close the tray.
    Quit,
}

pub enum Entry {
    /// Text only.
    Label(String),
    Item(String, Action),
    Separator,
}

/// Simplified Chinese if the user's language is Chinese, else English.
fn zh() -> bool {
    #[cfg(windows)]
    {
        // SAFETY: no preconditions.
        let lang = unsafe { ::windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
        lang & 0x3ff == 0x04
    }
    #[cfg(not(windows))]
    {
        ["LC_ALL", "LC_MESSAGES", "LANG"]
            .iter()
            .filter_map(|v| std::env::var(v).ok())
            .find(|v| !v.is_empty())
            .is_some_and(|v| v.starts_with("zh"))
    }
}

fn t(zh_text: &'static str, en: &'static str) -> &'static str {
    use std::sync::OnceLock;
    static ZH: OnceLock<bool> = OnceLock::new();
    if *ZH.get_or_init(zh) {
        zh_text
    } else {
        en
    }
}

/// One line on the state, for the menu header and the tooltip.
pub fn headline(view: &View) -> String {
    let Some(s) = view else { return t("Tabdoor：后台服务未运行", "Tabdoor: the agent isn't running").into() };
    if let Some(v) = &s.viewer {
        let who = if v.who == "link" { t("通过连接链接", "via the connect link").to_string() } else { v.who.clone() };
        return format!("{}{who}", t("Tabdoor：正在被远程控制 — ", "Tabdoor: being controlled — "));
    }
    match s.state {
        State::Online => t("Tabdoor：在线，等待连接", "Tabdoor: online, waiting for connections").into(),
        State::Connecting => t("Tabdoor：正在连接服务…", "Tabdoor: connecting…").into(),
        State::Offline => t("Tabdoor：离线，正在重试", "Tabdoor: offline, retrying").into(),
        State::Paused => t("Tabdoor：已暂停共享", "Tabdoor: sharing paused").into(),
    }
}

pub fn entries(view: &View) -> Vec<Entry> {
    let mut v = vec![Entry::Label(headline(view))];
    let Some(s) = view else {
        v.extend([Entry::Separator, Entry::Item(t("退出", "Quit").into(), Action::Quit)]);
        return v;
    };
    if let (State::Offline, Some(e)) = (&s.state, &s.error) {
        v.push(Entry::Label(shorten(e, 60)));
    }
    v.push(Entry::Separator);
    if s.link.is_some() {
        v.push(Entry::Item(t("复制连接链接", "Copy connect link").into(), Action::CopyLink));
    }
    if s.viewer.is_some() {
        v.push(Entry::Item(t("断开当前连接", "Disconnect").into(), Action::Disconnect));
    }
    v.push(match s.state {
        State::Paused => Entry::Item(t("恢复共享", "Resume sharing").into(), Action::Resume),
        _ => Entry::Item(t("暂停共享", "Pause sharing").into(), Action::Pause),
    });
    v.push(Entry::Separator);
    v.push(Entry::Item(t("停止共享并退出", "Stop sharing and quit").into(), Action::Quit));
    v
}

fn shorten(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        s.chars().take(n).chain(['…']).collect()
    }
}

/// The icon: a screen in the state's color, 32×32 RGBA.
pub fn icon_rgba(view: &View) -> Vec<u8> {
    let color: [u8; 3] = match view {
        None => [0x8a, 0x8a, 0x8a],
        Some(s) if s.viewer.is_some() => [0xe0, 0x3e, 0x3e],
        Some(s) => match s.state {
            State::Online => [0x2e, 0xa0, 0x4f],
            State::Connecting => [0xe0, 0xa0, 0x20],
            State::Offline | State::Paused => [0x8a, 0x8a, 0x8a],
        },
    };
    const N: i32 = 32;
    let mut px = vec![0u8; (N * N * 4) as usize];
    let mut put = |x: i32, y: i32, c: [u8; 3]| {
        let i = ((y * N + x) * 4) as usize;
        px[i..i + 4].copy_from_slice(&[c[0], c[1], c[2], 0xff]);
    };
    for y in 0..N {
        for x in 0..N {
            // Screen: a rounded rectangle with a lighter inside; then a stand.
            let screen = (2..30).contains(&x) && (4..23).contains(&y) && !((x == 2 || x == 29) && (y == 4 || y == 22));
            let inside = (5..27).contains(&x) && (7..20).contains(&y);
            let stand = ((14..18).contains(&x) && (23..26).contains(&y)) || ((9..23).contains(&x) && (26..28).contains(&y));
            if inside {
                put(x, y, color.map(|c| c / 2 + 0x80));
            } else if screen || stand {
                put(x, y, color);
            }
        }
    }
    px
}

/// Keeps a connection to the agent, calling `on_change` with every status
/// (`None` while it can't be reached). Runs forever, on its own thread.
pub fn watch(profile: String, on_change: impl Fn(View) + Send + 'static) {
    std::thread::spawn(move || {
        let mut resumed = false;
        let mut last: Option<View> = None;
        let mut report = |v: View| {
            if last.as_ref() != Some(&v) {
                on_change(v.clone());
                last = Some(v);
            }
        };
        loop {
            if let Ok(stream) = connect(&profile) {
                for line in BufReader::new(stream).lines() {
                    let Ok(line) = line else { break };
                    let Ok(status) = serde_json::from_str::<Status>(&line) else { continue };
                    // Starting the tray (at login) resumes sharing stopped from it.
                    if !resumed {
                        resumed = true;
                        if status.state == State::Paused {
                            send(&profile, Command::Resume);
                        }
                    }
                    report(Some(status));
                }
            }
            report(None);
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

/// The running agent's status right now, for `tabdoor-agent status`.
pub fn query(profile: &str) -> std::io::Result<Status> {
    let stream = connect(profile)?;
    // It answers at once; don't hang on one that's stuck.
    #[cfg(unix)]
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line)?;
    Ok(serde_json::from_str(&line)?)
}

/// Sends a command on a connection of its own (see src/ipc.rs).
pub fn send(profile: &str, cmd: Command) {
    let r = (|| -> std::io::Result<()> {
        let stream = connect(profile)?;
        let mut reader = BufReader::new(stream);
        // The agent writes the status first; past that it's reading.
        let mut first = String::new();
        reader.read_line(&mut first)?;
        let mut stream = reader.into_inner();
        let line = serde_json::json!({ "cmd": cmd }).to_string() + "\n";
        stream.write_all(line.as_bytes())?;
        stream.flush()?;
        // Before closing, give it a moment to take the line.
        std::thread::sleep(Duration::from_millis(200));
        Ok(())
    })();
    if let Err(e) = r {
        tracing::warn!("sending {cmd:?} to the agent: {e}");
    }
}

/// What a menu item does; `false` means the tray should close.
pub fn act(profile: &str, view: &View, action: Action) -> bool {
    match action {
        Action::CopyLink => {
            if let Some(link) = view.as_ref().and_then(|s| s.link.clone()) {
                copy(link);
            }
        }
        Action::Disconnect => send(profile, Command::Disconnect),
        Action::Pause => send(profile, Command::Pause),
        Action::Resume => send(profile, Command::Resume),
        Action::Quit => {
            if view.as_ref().is_some_and(|s| s.state != State::Paused) {
                send(profile, Command::Pause);
            }
            return false;
        }
    }
    true
}

/// Puts text on the clipboard (on Linux, a thread keeps serving it until
/// something else is copied).
fn copy(text: String) {
    std::thread::spawn(move || {
        let r = arboard::Clipboard::new().and_then(|mut c| {
            #[cfg(target_os = "linux")]
            {
                use arboard::SetExtLinux;
                c.set().wait().text(text)
            }
            #[cfg(not(target_os = "linux"))]
            c.set_text(text)
        });
        if let Err(e) = r {
            tracing::warn!("copy: {e}");
        }
    });
}

#[cfg(unix)]
fn connect(profile: &str) -> std::io::Result<std::os::unix::net::UnixStream> {
    let mut last = std::io::Error::new(std::io::ErrorKind::NotFound, "no agent socket");
    for p in ipc::socket_candidates(profile) {
        match std::os::unix::net::UnixStream::connect(&p) {
            Ok(s) => return Ok(s),
            Err(e) => last = e,
        }
    }
    Err(last)
}

#[cfg(windows)]
fn connect(profile: &str) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new().read(true).write(true).open(ipc::pipe_name(profile))
}
