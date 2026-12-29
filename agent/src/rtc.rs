//! The str0m transport: one browser's WebRTC connection (ICE, DTLS, SRTP, data
//! channels) without GStreamer. str0m does no I/O of its own, so each peer has
//! a thread that moves packets between it and the UDP sockets.
//!
//! This file knows nothing about the pipeline: encoded frames come in through
//! `Feed`, and what happens goes out through `Hooks`. `media/fanout.rs` joins
//! the two.
//!
//! Addresses offered: this machine's own at once; those found with the help of
//! servers (`gather.rs`, `relay.rs`) when they come in, so that a slow or dead
//! server holds nothing up.

use anyhow::{bail, Context, Result};
use crate::gather::{Asked, Server, Via};
use crate::relay::{self, News, Queue};
use std::collections::{HashMap, HashSet, VecDeque};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering::Relaxed};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use str0m::bwe::{Bitrate, BweKind};
use str0m::change::{SdpAnswer, SdpPendingOffer};
use str0m::channel::{ChannelConfig, ChannelId, Reliability};
use str0m::format::Codec;
use str0m::media::{Direction, Frequency, MediaKind, MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive};
use str0m::rtp::Extension;
use str0m::{Candidate, CandidateKind, IceConnectionState, Input, Output, Rtc, RtcConfig};
use tokio::net::UdpSocket;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use tokio::task::JoinSet;

/// The oldest unsent packet has waited this long: the link is behind, and
/// frames are skipped before the encoder until it catches up.
pub const BEHIND: Duration = Duration::from_millis(100);
/// It has waited this long: the link is stuck. Its frames are thrown away, so
/// that the others don't wait for it, and it starts again from a keyframe.
const STUCK: Duration = Duration::from_millis(1000);
/// Frames handed to a peer's thread that it hasn't taken yet: more than this
/// and the peer counts as stuck.
const MAX_WAITING: usize = 30;
/// The same for packets of sound (20 ms each): more, and they are dropped.
const MAX_SOUNDS: usize = 10;
/// A live browser is heard several times a second (feedback, pings), and at
/// least every few seconds. After this much silence it counts as stuck: ICE
/// takes some 20 s to notice, and the others shouldn't suffer that long.
const SILENT: Duration = Duration::from_secs(3);
/// str0m wants a turn after every packet it sends, right away. After this many
/// in a row the thread looks at what else has come in, so that a big keyframe
/// doesn't hold up the browser's packets.
const TURNS: usize = 32;
/// ICE gone this long ends the session (it can come back by itself before).
const LOST_AFTER: Duration = Duration::from_secs(10);
/// No answer from the browser in this time: give up.
const CONNECT_WITHIN: Duration = Duration::from_secs(30);
/// Not connected this long after its answer: give up. Before the browser does
/// (20 s), as its next try may get the other transport (`fallback.rs`).
const REACH_WITHIN: Duration = Duration::from_secs(12);
/// Why it ended then; the page knows how to put it.
pub const UNREACHED: &str = "network path timed out";
/// How long a closing connection may take to say goodbye.
const CLOSE_WITHIN: Duration = Duration::from_millis(500);
/// And then giving back its relay addresses.
const RELEASE_WITHIN: Duration = Duration::from_millis(500);
/// Most relays used (each address of a relay counts: udp, tcp, tls).
const MAX_RELAYS: usize = 12;
/// Largest data channel message sent (what browsers accept).
const MAX_MESSAGE: usize = 256 * 1024;
/// What str0m may hold for all data channels together, and how much of it the
/// file channel may fill: the rest is for keys and clicks.
const SCTP_BUFFER: usize = 1024 * 1024;
const FILE_SHARE: usize = 256 * 1024;
/// A reliable channel with this much waiting is on a link that has died.
const OUTBOX_LIMIT: u64 = 16 << 20;
/// Messages from the browser waiting for their handler. Past it the peer's
/// thread waits too (a disk slower than the network, during an upload).
const INBOX_LIMIT: usize = 2048;
/// Packets kept to send again when lost (and at least a big keyframe's worth).
const RESEND_PACKETS: usize = 3000;
/// Most network addresses offered.
const MAX_ADDRESSES: usize = 16;

/// The channels, in the order of `Peer::chans`.
pub const INPUT: usize = 0;
pub const MOUSE: usize = 1;
pub const FILE: usize = 2;
const LABELS: [&str; 3] = ["input", "mouse", "file"];

/// One encoded picture, shared by every peer it goes to.
pub struct Frame {
    /// H.264 access unit, Annex B, parameter sets included on a keyframe.
    pub data: Arc<[u8]>,
    /// Capture time on the 90 kHz RTP clock.
    pub rtp: u64,
    pub key: bool,
}

/// One Opus packet, shared the same way.
pub struct Sound {
    pub data: Arc<[u8]>,
    /// Capture time on the 48 kHz RTP clock.
    pub rtp: u64,
}

pub enum Event {
    /// Media can flow.
    Connected,
    /// The browser needs a keyframe.
    Keyframe,
    /// It's over (not reported when we closed it ourselves).
    Ended(&'static str),
}

/// Where a peer's news goes.
pub struct Hooks {
    pub offer: Box<dyn Fn(String) + Send>,
    pub candidate: Box<dyn Fn(String) + Send>,
    /// Called on the peer's thread.
    pub event: Box<dyn Fn(Event) + Send>,
}

enum Cmd {
    Answer(SdpAnswer),
    Remote(Candidate),
    Frame(Arc<Frame>),
    Sound(Arc<Sound>),
    Send { chan: usize, binary: bool, data: Vec<u8> },
    Desired(u32),
    Close,
}

/// Counters for the rate controller and the logs.
#[derive(Clone, Default)]
pub struct Stats {
    pub packets: u64,
    pub lost: u64,
    pub plis: u64,
    pub nacks: u64,
    pub rtt: Option<Duration>,
    /// The way the packets go, for the log.
    pub path: Option<String>,
}

struct Shared {
    connected: AtomicBool,
    /// It was connected at some time.
    reached: AtomicBool,
    estimate_kbps: AtomicU32,
    /// Frames sent to the thread that it hasn't taken.
    waiting: AtomicUsize,
    /// Packets of sound likewise.
    sounds: AtomicUsize,
    epoch: Instant,
    /// When the oldest unsent packet was queued, in ms after `epoch`, plus
    /// one; 0: nothing is waiting.
    oldest: AtomicU64,
    /// When the browser was last heard, in ms after `epoch`.
    heard: AtomicU64,
    stats: Mutex<Stats>,
}

impl Shared {
    fn backlog(&self) -> Duration {
        match self.oldest.load(Relaxed) {
            0 => Duration::ZERO,
            at => self.epoch.elapsed().saturating_sub(Duration::from_millis(at - 1)),
        }
    }
    fn silence(&self) -> Duration {
        self.epoch.elapsed().saturating_sub(Duration::from_millis(self.heard.load(Relaxed)))
    }
    fn set_heard(&self, at: Instant) {
        self.heard.store(at.saturating_duration_since(self.epoch).as_millis() as u64, Relaxed);
    }
    fn set_oldest(&self, at: Option<Instant>) {
        let v = at.map_or(0, |t| t.saturating_duration_since(self.epoch).as_millis() as u64 + 1);
        self.oldest.store(v, Relaxed);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Health {
    Good,
    /// Skip frames before the encoder: the picture stays whole.
    Behind,
    /// Carry on without it.
    Stuck,
}

/// Decides which encoded frames one peer gets. Dropping an encoded frame
/// breaks the picture until the next keyframe, so once one is dropped,
/// everything up to that keyframe is.
struct Gate {
    need_key: bool,
    stuck: bool,
}

impl Gate {
    /// A new peer starts with a keyframe.
    fn new() -> Self {
        Self { need_key: true, stuck: false }
    }

    fn health(&mut self, backlog: Duration, waiting: usize) -> Health {
        if backlog >= STUCK || waiting >= MAX_WAITING {
            self.stuck = true;
            self.need_key = true;
        } else if backlog < BEHIND && waiting == 0 {
            self.stuck = false;
        }
        match () {
            _ if self.stuck => Health::Stuck,
            _ if backlog >= BEHIND => Health::Behind,
            _ => Health::Good,
        }
    }

    fn admit(&mut self, key: bool, backlog: Duration, waiting: usize) -> bool {
        if self.health(backlog, waiting) == Health::Stuck || (self.need_key && !key) {
            return false;
        }
        self.need_key = false;
        true
    }
}

/// Whether to skip raw frames before the encoder: while a peer is behind (all
/// share the encoder), but not for one that is stuck, unless all are.
pub fn hold_encoder(peers: impl Iterator<Item = Health>) -> bool {
    let (mut any, mut all_stuck, mut behind) = (false, true, false);
    for h in peers {
        any = true;
        all_stuck &= h == Health::Stuck;
        behind |= h == Health::Behind;
    }
    any && (behind || all_stuck)
}

/// The way in for encoded frames, and what the rate controller reads.
pub struct Feed {
    tx: UnboundedSender<Cmd>,
    shared: Arc<Shared>,
    gate: Mutex<Gate>,
}

impl Feed {
    /// Hand over a frame, or drop it if this peer can't use it now.
    pub fn push(&self, frame: &Arc<Frame>) {
        if !self.connected() {
            return;
        }
        let (backlog, waiting) = self.pressure();
        if !self.gate.lock().unwrap().admit(frame.key, backlog, waiting) {
            return;
        }
        self.shared.waiting.fetch_add(1, Relaxed);
        let _ = self.tx.send(Cmd::Frame(frame.clone()));
    }
    /// Hand over a packet of sound. Late sound is worth nothing: on a link
    /// that is stuck it is dropped.
    pub fn push_sound(&self, sound: &Arc<Sound>) {
        if !self.connected() || self.health() == Health::Stuck || self.shared.sounds.load(Relaxed) >= MAX_SOUNDS {
            return;
        }
        self.shared.sounds.fetch_add(1, Relaxed);
        let _ = self.tx.send(Cmd::Sound(sound.clone()));
    }
    pub fn connected(&self) -> bool {
        self.shared.connected.load(Relaxed)
    }
    /// How long the oldest unsent packet has waited.
    pub fn backlog(&self) -> Duration {
        self.shared.backlog()
    }
    pub fn health(&self) -> Health {
        let (backlog, waiting) = self.pressure();
        self.gate.lock().unwrap().health(backlog, waiting)
    }
    fn pressure(&self) -> (Duration, usize) {
        let backlog = if self.silent() { STUCK.max(self.backlog()) } else { self.backlog() };
        (backlog, self.shared.waiting.load(Relaxed))
    }
    /// Nothing comes back from the browser: its estimate means nothing.
    pub fn silent(&self) -> bool {
        self.shared.silence() >= SILENT
    }
    /// It could take frames, but only from a keyframe on.
    pub fn wants_key(&self) -> bool {
        self.connected() && self.health() != Health::Stuck && self.gate.lock().unwrap().need_key
    }
    /// What str0m thinks the link can carry.
    pub fn estimate_kbps(&self) -> u32 {
        self.shared.estimate_kbps.load(Relaxed)
    }
    pub fn stats(&self) -> Stats {
        self.shared.stats.lock().unwrap().clone()
    }
    /// The bitrate worth probing for.
    pub fn set_desired(&self, kbps: u32) {
        let _ = self.tx.send(Cmd::Desired(kbps));
    }
}

type OnOpen = Box<dyn Fn(&Channel) + Send + Sync>;
type OnText = Box<dyn Fn(&Channel, &str) + Send + Sync>;
type OnData = Box<dyn Fn(&Channel, &[u8]) + Send + Sync>;

#[derive(Default)]
struct Handlers {
    open: Option<OnOpen>,
    text: Option<OnText>,
    data: Option<OnData>,
}

struct ChannelInner {
    index: usize,
    open: AtomicBool,
    /// Bytes on their way to str0m.
    queued: AtomicU64,
    /// Bytes str0m holds.
    inside: AtomicU64,
    tx: UnboundedSender<Cmd>,
    /// Until the peer starts; then its handler thread has them.
    handlers: Mutex<Handlers>,
}

/// A data channel. Handlers run on a thread of the channel's own, in order, so
/// a slow one (a paste waiting for the clipboard, a disk) holds up neither the
/// picture nor the other channels.
#[derive(Clone)]
pub struct Channel(Arc<ChannelInner>);

enum Inbound {
    Open,
    Message { binary: bool, data: Vec<u8> },
}

impl Channel {
    fn new(index: usize, tx: UnboundedSender<Cmd>) -> Self {
        Self(Arc::new(ChannelInner {
            index,
            open: AtomicBool::new(false),
            queued: AtomicU64::new(0),
            inside: AtomicU64::new(0),
            tx,
            handlers: Mutex::default(),
        }))
    }
    pub fn is_open(&self) -> bool {
        self.0.open.load(Relaxed)
    }
    pub fn buffered(&self) -> u64 {
        self.0.queued.load(Relaxed) + self.0.inside.load(Relaxed)
    }
    pub fn send(&self, binary: bool, data: Vec<u8>) {
        if !self.is_open() {
            return;
        }
        let len = data.len() as u64;
        self.0.queued.fetch_add(len, Relaxed);
        if self.0.tx.send(Cmd::Send { chan: self.0.index, binary, data }).is_err() {
            self.0.queued.fetch_sub(len, Relaxed);
        }
    }
    pub fn on_open(&self, f: impl Fn(&Channel) + Send + Sync + 'static) {
        self.0.handlers.lock().unwrap().open = Some(Box::new(f));
    }
    pub fn on_text(&self, f: impl Fn(&Channel, &str) + Send + Sync + 'static) {
        self.0.handlers.lock().unwrap().text = Some(Box::new(f));
    }
    pub fn on_data(&self, f: impl Fn(&Channel, &[u8]) + Send + Sync + 'static) {
        self.0.handlers.lock().unwrap().data = Some(Box::new(f));
    }

    /// Start the thread that runs the handlers; it ends with the sender.
    fn dispatch(&self) -> Result<SyncSender<Inbound>> {
        let (tx, rx) = sync_channel(INBOX_LIMIT);
        let handlers = std::mem::take(&mut *self.0.handlers.lock().unwrap());
        let chan = self.clone();
        std::thread::Builder::new().name(format!("rtc-{}", LABELS[self.0.index])).spawn(move || {
            for m in rx {
                match (m, &handlers) {
                    (Inbound::Open, Handlers { open: Some(f), .. }) => f(&chan),
                    (Inbound::Message { binary: true, data }, Handlers { data: Some(f), .. }) => f(&chan, &data),
                    (Inbound::Message { binary: false, data }, Handlers { text: Some(f), .. }) => {
                        if let Ok(text) = std::str::from_utf8(&data) {
                            f(&chan, text);
                        }
                    }
                    _ => {}
                }
            }
        })?;
        Ok(tx)
    }
}

/// The servers that help to connect.
#[derive(Clone)]
pub struct Net {
    pub servers: Vec<Server>,
    /// For relays reached over TLS.
    pub tls: Arc<rustls::ClientConfig>,
}

/// One browser's connection. Set the channels' handlers, then `launch`.
/// Dropping it closes the connection.
pub struct Peer {
    tx: UnboundedSender<Cmd>,
    rx: Option<UnboundedReceiver<Cmd>>,
    shared: Arc<Shared>,
    pub chans: [Channel; 3],
}

impl Peer {
    pub fn new() -> Self {
        let (tx, rx) = unbounded_channel();
        let shared = Arc::new(Shared {
            connected: AtomicBool::new(false),
            reached: AtomicBool::new(false),
            estimate_kbps: AtomicU32::new(0),
            waiting: AtomicUsize::new(0),
            sounds: AtomicUsize::new(0),
            epoch: Instant::now(),
            oldest: AtomicU64::new(0),
            heard: AtomicU64::new(0),
            stats: Mutex::default(),
        });
        let chans = [INPUT, MOUSE, FILE].map(|i| Channel::new(i, tx.clone()));
        Self { tx, rx: Some(rx), shared, chans }
    }

    pub fn feed(&self) -> Feed {
        Feed { tx: self.tx.clone(), shared: self.shared.clone(), gate: Mutex::new(Gate::new()) }
    }

    /// Make the offer, open the sockets, and run. `sound`: there will be some.
    pub fn launch(&mut self, sid: &str, start_kbps: u32, sound: bool, net: Net, hooks: Hooks) -> Result<()> {
        self.launch_on(sid, start_kbps, sound, net, hooks, &local_addresses())
    }

    fn launch_on(&mut self, sid: &str, start_kbps: u32, sound: bool, net: Net, hooks: Hooks, addresses: &[IpAddr]) -> Result<()> {
        let rx = self.rx.take().context("already running")?;
        let mut exts = str0m::rtp::ExtensionMap::standard();
        // Tells the browser to show each frame as soon as it is decoded.
        exts.set(5, Extension::PlayoutDelay);
        let mut rtc = RtcConfig::new()
            .set_crypto_provider(Arc::new(str0m::crypto::from_feature_flags()))
            .clear_codecs()
            .enable_h264(true)
            .enable_opus(sound, false)
            .set_extension_map(exts)
            .enable_bwe(Some(Bitrate::kbps(start_kbps as u64)))
            .set_stats_interval(Some(Duration::from_secs(1)))
            .set_send_buffer_video(RESEND_PACKETS)
            .set_sctp_max_buffered_amount(SCTP_BUFFER)
            .build(Instant::now());
        self.shared.estimate_kbps.store(start_kbps, Relaxed);

        let mut api = rtc.sdp_api();
        let mid = api.add_media(MediaKind::Video, Direction::SendOnly, None, None, None);
        // In a stream of its own: the browser would otherwise hold the picture
        // back to match the sound.
        let sound_mid = sound.then(|| api.add_media(MediaKind::Audio, Direction::SendOnly, None, None, None));
        let unreliable = Reliability::MaxRetransmits { retransmits: 0 };
        let ids = [
            api.add_channel(LABELS[INPUT].into()),
            api.add_channel_with_config(ChannelConfig { label: LABELS[MOUSE].into(), ordered: false, reliability: unreliable, ..Default::default() }),
            api.add_channel(LABELS[FILE].into()),
        ];
        let (offer, pending) = api.apply().context("nothing to offer")?;

        let mut socks = Vec::new();
        for ip in addresses {
            // An address can be there and not usable (IPv6 still being checked).
            let Ok(s) = std::net::UdpSocket::bind((*ip, 0)) else { continue };
            s.set_nonblocking(true)?;
            socks.push((s.local_addr()?, s));
        }
        if socks.is_empty() && net.servers.is_empty() {
            bail!("no network address to use");
        }

        let mut chans = Vec::new();
        for (id, chan) in ids.into_iter().zip(&self.chans) {
            chans.push(Lane { id, chan: chan.clone(), inbox: chan.dispatch()?, outbox: VecDeque::new() });
        }
        (hooks.offer)(offer.to_sdp_string());
        // After the offer: the browser takes candidates only once it has it.
        for (addr, _) in &socks {
            if let Some(c) = rtc.add_local_candidate(Candidate::host(*addr, "udp")?) {
                (hooks.candidate)(c.to_sdp_string());
            }
        }
        let driver = Driver {
            sid: sid.to_string(),
            rtc,
            mid,
            pt: None,
            sound_mid,
            pending: Some(pending),
            early: Vec::new(),
            chans,
            shared: self.shared.clone(),
            hooks,
            asked: Asked::default(),
            mapped: HashMap::new(),
            relays: HashMap::new(),
            source: None,
            remotes: HashMap::new(),
            deadline: Some(Instant::now() + CONNECT_WITHIN),
            ended: None,
            closing: false,
        };
        std::thread::Builder::new().name("rtc".into()).spawn(move || {
            let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                Ok(rt) => rt,
                Err(e) => return tracing::error!("rtc runtime: {e}"), // dropping the driver reports the end
            };
            rt.block_on(driver.run(rx, socks, net));
            // Not waiting for a slow name lookup.
            rt.shutdown_background();
        })?;
        Ok(())
    }

    pub fn connected(&self) -> bool {
        self.shared.connected.load(Relaxed)
    }

    /// Whether it was ever connected.
    pub fn reached(&self) -> bool {
        self.shared.reached.load(Relaxed)
    }

    pub fn set_answer(&self, sdp: &str) -> Result<()> {
        let answer = SdpAnswer::from_sdp_string(sdp).context("bad answer SDP")?;
        let _ = self.tx.send(Cmd::Answer(answer));
        Ok(())
    }

    pub fn add_ice(&self, candidate: &str) {
        match Candidate::from_sdp_string(candidate) {
            Ok(c) if c.proto() == Protocol::Udp => {
                let _ = self.tx.send(Cmd::Remote(c));
            }
            Ok(_) => {}
            // Browsers hide their local addresses behind mDNS names. No loss:
            // their own checks reach our candidates and show the address.
            Err(e) => tracing::debug!("candidate not used: {e}"),
        }
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        let _ = self.tx.send(Cmd::Close);
    }
}

/// Addresses to offer: every interface's, except loopback and link-local ones.
fn local_addresses() -> Vec<IpAddr> {
    let nets = sysinfo::Networks::new_with_refreshed_list();
    if let Err(e) = &nets {
        tracing::warn!("listing the network interfaces: {e}");
    }
    let mut ips: Vec<IpAddr> =
        nets.iter().flat_map(|n| n.values()).flat_map(|n| n.ip_networks()).map(|a| a.addr).filter(usable).collect();
    ips.sort(); // IPv4 first
    ips.dedup();
    ips.truncate(MAX_ADDRESSES);
    if ips.is_empty() {
        ips.push(Ipv4Addr::LOCALHOST.into()); // no network: a browser on this machine
    }
    ips
}

fn usable(ip: &IpAddr) -> bool {
    !ip.is_loopback()
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && match ip {
            IpAddr::V4(v4) => !v4.is_link_local(),
            // fe80:: needs an interface to go with it, which SDP can't say.
            IpAddr::V6(v6) => !v6.is_unicast_link_local(),
        }
}

/// A channel as its peer's thread sees it.
struct Lane {
    id: ChannelId,
    chan: Channel,
    inbox: SyncSender<Inbound>,
    outbox: VecDeque<(bool, Vec<u8>)>,
}

struct Packet {
    at: Instant,
    from: SocketAddr,
    to: SocketAddr,
    data: Vec<u8>,
}

/// An address a relay lends us.
struct Relay {
    server: String,
    via: Via,
    candidate: Candidate,
    queue: Arc<Queue>,
}

struct Driver {
    sid: String,
    rtc: Rtc,
    mid: Mid,
    /// The payload type frames go out as, once negotiated.
    pt: Option<Pt>,
    /// The sound's place in the session, if it has any.
    sound_mid: Option<Mid>,
    pending: Option<SdpPendingOffer>,
    /// The browser's candidates that came before its answer.
    early: Vec<Candidate>,
    chans: Vec<Lane>,
    shared: Arc<Shared>,
    hooks: Hooks,
    asked: Asked,
    /// Our sockets' addresses as seen from outside.
    mapped: HashMap<SocketAddr, SocketAddr>,
    /// By the address lent.
    relays: HashMap<SocketAddr, Relay>,
    /// Where media and data leave from: a socket's address or a relay's.
    source: Option<SocketAddr>,
    /// The browser's candidates, for the log.
    remotes: HashMap<SocketAddr, CandidateKind>,
    /// Give up at this time unless connected (again).
    deadline: Option<Instant>,
    /// Why it ended.
    ended: Option<&'static str>,
    /// We are closing it.
    closing: bool,
}

/// Also on a panic: the session must not linger.
impl Drop for Driver {
    fn drop(&mut self) {
        self.shared.connected.store(false, Relaxed);
        for l in &self.chans {
            l.chan.0.open.store(false, Relaxed);
        }
        if !self.closing {
            (self.hooks.event)(Event::Ended(self.ended.unwrap_or("stream error")));
        }
    }
}

impl Driver {
    async fn run(mut self, mut cmds: UnboundedReceiver<Cmd>, socks: Vec<(SocketAddr, std::net::UdpSocket)>, net: Net) {
        let (ptx, mut packets) = tokio::sync::mpsc::channel::<Packet>(1024);
        let mut out = Vec::new();
        for (addr, s) in socks {
            let sock = match UdpSocket::from_std(s) {
                Ok(s) => Arc::new(s),
                Err(e) => {
                    tracing::warn!("[{}] socket {addr}: {e}", self.sid);
                    continue;
                }
            };
            out.push((addr, sock.clone()));
            tokio::spawn(receive(addr, sock, ptx.clone()));
        }
        let (ntx, mut news) = tokio::sync::mpsc::channel::<News>(1024);
        let (stop, stopped) = tokio::sync::watch::channel(false);
        let mut relays = JoinSet::new();
        for server in net.servers {
            if server.url.relay.is_none() {
                tokio::spawn(self.asked.clone().ask(server.url, out.clone()));
            } else if relays.len() < MAX_RELAYS {
                relays.spawn(relay::run(server, net.tls.clone(), ntx.clone(), stopped.clone()));
            }
        }
        drop((ntx, stopped));
        self.serve(&mut cmds, &mut packets, &mut news, &out).await;
        // The session is over for everyone else before the relays let go.
        drop(self);
        drop(news);
        let _ = stop.send(true);
        let _ = tokio::time::timeout(RELEASE_WITHIN, async { while relays.join_next().await.is_some() {} }).await;
    }

    async fn serve(
        &mut self,
        cmds: &mut UnboundedReceiver<Cmd>,
        packets: &mut tokio::sync::mpsc::Receiver<Packet>,
        news: &mut tokio::sync::mpsc::Receiver<News>,
        out: &[(SocketAddr, Arc<UdpSocket>)],
    ) {
        let mut turns = 0;
        while self.ended.is_none() {
            let Some(wake) = self.drain(out).await else { break };
            let now = Instant::now();
            if self.deadline.is_some_and(|d| now >= d) {
                self.ended = Some(if self.shared.reached.load(Relaxed) { "connection lost" } else { UNREACHED });
                break;
            }
            // Not by way of the timer: it counts in milliseconds and rounds up,
            // so each packet of a frame would wait a millisecond or two.
            if wake <= now && turns < TURNS {
                turns += 1;
                if let Err(e) = self.rtc.handle_input(Input::Timeout(now)) {
                    self.fail("timeout", e);
                }
                continue;
            }
            turns = 0;
            let wake = self.deadline.map_or(wake, |d| wake.min(d));
            tokio::select! {
                Some(cmd) = cmds.recv() => {
                    self.command(cmd);
                    while let Ok(cmd) = cmds.try_recv() {
                        self.command(cmd);
                    }
                }
                // One at a time: str0m wants its output taken after each (its
                // DTLS layer drops what doesn't fit a short queue).
                Some(p) = packets.recv() => self.receive(p),
                Some(n) = news.recv() => self.news(n),
                _ = tokio::time::sleep_until(wake.into()) => {}
            }
            if let Err(e) = self.rtc.handle_input(Input::Timeout(Instant::now())) {
                self.fail("timeout", e);
            }
        }
    }

    fn fail(&mut self, what: &str, e: impl std::fmt::Display) {
        tracing::warn!("[{}] {what}: {e}", self.sid);
        self.ended.get_or_insert("connection lost");
    }

    /// Everything str0m has to say, until it only waits. Returns until when;
    /// None once the connection is over.
    async fn drain(&mut self, socks: &[(SocketAddr, Arc<UdpSocket>)]) -> Option<Instant> {
        loop {
            let wake = loop {
                match self.rtc.poll_output() {
                    Ok(Output::Timeout(t)) => break t,
                    Ok(Output::Transmit(t)) => {
                        // Not the connectivity checks (STUN starts with 0 or
                        // 1): those go every way there is.
                        if t.contents.first().is_some_and(|b| *b > 3) {
                            self.source = Some(t.source);
                        }
                        if let Some(r) = self.relays.get(&t.source) {
                            r.queue.push(t.destination, t.contents.to_vec());
                        } else if let Some((_, s)) = socks.iter().find(|(a, _)| *a == t.source) {
                            if let Err(e) = s.send_to(&t.contents, t.destination).await {
                                tracing::trace!("[{}] send to {}: {e}", self.sid, t.destination);
                            }
                        }
                    }
                    Ok(Output::Event(e)) => self.event(e),
                    Err(e) => {
                        self.fail("connection", e);
                        return None;
                    }
                }
            };
            if !self.rtc.is_alive() {
                self.ended.get_or_insert("connection lost");
                return None;
            }
            // Writing makes more output.
            if !self.flush() {
                self.publish_backlog();
                return Some(wake);
            }
        }
    }

    fn event(&mut self, e: str0m::Event) {
        match e {
            str0m::Event::Connected => self.connected(true),
            str0m::Event::IceConnectionStateChange(s) => {
                tracing::debug!("[{}] ICE {s:?}", self.sid);
                if s == IceConnectionState::Disconnected {
                    self.connected(false);
                } else if self.rtc.is_connected() {
                    self.connected(true);
                }
            }
            str0m::Event::ChannelOpen(id, _) => {
                if let Some(l) = self.chans.iter().find(|l| l.id == id) {
                    tracing::debug!("[{}] channel {} open", self.sid, LABELS[l.chan.0.index]);
                    l.chan.0.open.store(true, Relaxed);
                    let _ = l.inbox.send(Inbound::Open);
                }
            }
            str0m::Event::ChannelData(d) => {
                if let Some(l) = self.chans.iter().find(|l| l.id == d.id) {
                    let m = Inbound::Message { binary: d.binary, data: d.data };
                    if l.chan.0.index == MOUSE {
                        let _ = l.inbox.try_send(m); // stale anyway
                    } else {
                        let _ = l.inbox.send(m);
                    }
                }
            }
            str0m::Event::ChannelClose(id) => {
                if let Some(l) = self.chans.iter().find(|l| l.id == id) {
                    l.chan.0.open.store(false, Relaxed);
                }
            }
            str0m::Event::KeyframeRequest(_) => (self.hooks.event)(Event::Keyframe),
            str0m::Event::EgressBitrateEstimate(BweKind::Twcc { estimate, .. }) => {
                self.shared.estimate_kbps.store((estimate.as_u64() / 1000) as u32, Relaxed);
            }
            str0m::Event::PeerStats(s) => {
                let mut st = self.shared.stats.lock().unwrap();
                st.rtt = s.rtt;
                st.path = s.selected_candidate_pair.map(|p| self.path(p.local.addr, p.remote.addr));
            }
            // The picture's only: it has the most packets, and the resends.
            str0m::Event::MediaEgressStats(s) if s.mid == self.mid => {
                let mut st = self.shared.stats.lock().unwrap();
                (st.packets, st.plis, st.nacks) = (s.packets, s.plis, s.nacks);
                if let Some(r) = s.remote {
                    st.lost = r.packets_lost;
                }
            }
            str0m::Event::Closed if !self.closing => {
                self.ended.get_or_insert("connection lost");
            }
            _ => {}
        }
    }

    fn connected(&mut self, on: bool) {
        if self.closing || self.shared.connected.swap(on, Relaxed) == on {
            return;
        }
        tracing::info!("[{}] connection {}", self.sid, if on { "up" } else { "interrupted" });
        self.deadline = (!on).then(|| Instant::now() + LOST_AFTER);
        if on {
            self.shared.reached.store(true, Relaxed);
            (self.hooks.event)(Event::Connected);
        }
    }

    fn command(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Answer(a) => {
                let Some(pending) = self.pending.take() else { return };
                if let Err(e) = self.rtc.sdp_api().accept_answer(pending, a) {
                    tracing::warn!("[{}] bad answer: {e}", self.sid);
                    self.ended = Some("bad answer");
                    return;
                }
                self.deadline = Some(Instant::now() + REACH_WITHIN);
                for c in std::mem::take(&mut self.early) {
                    self.remote(c);
                }
            }
            Cmd::Remote(c) if self.pending.is_some() => self.early.push(c),
            Cmd::Remote(c) => self.remote(c),
            Cmd::Frame(f) => {
                self.shared.waiting.fetch_sub(1, Relaxed);
                self.write(&f);
            }
            Cmd::Sound(s) => {
                self.shared.sounds.fetch_sub(1, Relaxed);
                self.write_sound(&s);
            }
            Cmd::Send { chan, binary, data } => {
                let l = &mut self.chans[chan];
                l.outbox.push_back((binary, data));
                if l.chan.0.queued.load(Relaxed) > OUTBOX_LIMIT {
                    self.fail(LABELS[chan], "the browser stopped taking data");
                }
            }
            Cmd::Desired(kbps) => self.rtc.bwe().set_bitrate(Bitrate::ZERO, Bitrate::kbps(kbps as u64)),
            Cmd::Close => {
                self.closing = true;
                self.deadline = Some(Instant::now() + CLOSE_WITHIN);
                if self.rtc.close().is_err() {
                    self.ended = Some("closed");
                }
            }
        }
    }

    fn remote(&mut self, c: Candidate) {
        for r in self.relays.values() {
            r.queue.permit(c.addr().ip());
        }
        self.remotes.insert(c.addr(), c.kind());
        self.rtc.add_remote_candidate(c);
    }

    fn news(&mut self, n: News) {
        match n {
            News::Packet { at, from, relayed, data } => self.receive(Packet { at, from, to: relayed, data }),
            News::Up { relayed, server, via, queue } => {
                let c = relay_candidate(relayed, via, self.relays.len() as u32);
                tracing::debug!("[{}] relay {server} ({}) lends {relayed}", self.sid, via.name());
                let ips: HashSet<IpAddr> = self.remotes.keys().map(|a| a.ip()).collect();
                ips.into_iter().for_each(|ip| queue.permit(ip));
                if let Some(c) = self.rtc.add_local_candidate(c.clone()) {
                    (self.hooks.candidate)(c.to_sdp_string());
                }
                self.relays.insert(relayed, Relay { server, via, candidate: c, queue });
            }
            News::Down { relayed } => {
                if let Some(r) = self.relays.remove(&relayed) {
                    tracing::info!("[{}] relay {} ({}) is gone", self.sid, r.server, r.via.name());
                    self.rtc.direct_api().invalidate_candidate(&r.candidate);
                }
            }
        }
    }

    /// A STUN server says how one of our sockets looks from outside. str0m
    /// needn't know: packets to that address arrive at the socket.
    fn mapped(&mut self, base: SocketAddr, seen: SocketAddr) {
        if seen == base || self.mapped.insert(base, seen) == Some(seen) {
            return;
        }
        match Candidate::server_reflexive(seen, base, "udp") {
            Ok(c) => (self.hooks.candidate)(c.to_sdp_string()),
            Err(e) => tracing::debug!("[{}] address {seen}: {e}", self.sid),
        }
    }

    fn path(&self, local: SocketAddr, remote: SocketAddr) -> String {
        let kind = self.remotes.get(&remote).copied();
        if let Some(r) = self.relays.get(&local) {
            return format!("relay ({}) {} -> {remote}, through {}", r.via.name(), local, r.server);
        }
        let of = |k| self.remotes.iter().any(|(a, kind)| *kind == k && a.ip() == remote.ip());
        let how = match kind {
            Some(CandidateKind::Relayed) => "relay (the browser's)",
            Some(CandidateKind::Host) => "direct",
            // Known by its address from outside: found through STUN.
            _ if of(CandidateKind::ServerReflexive) => "STUN",
            _ => "direct",
        };
        format!("{how} (udp) {local} -> {remote}")
    }

    fn write(&mut self, f: &Frame) {
        let Some(w) = self.rtc.writer(self.mid) else { return };
        let pt = match self.pt {
            Some(pt) => pt,
            None => {
                // Whole NAL units need packetization mode 1; among those, the
                // profile the software encoder makes (browsers decode any).
                let mut params: Vec<_> = w.payload_params().filter(|p| p.spec().format.packetization_mode == Some(1)).collect();
                params.sort_by_key(|p| p.spec().format.profile_level_id.map(|id| id >> 8) != Some(0x42e0));
                let Some(p) = params.first() else {
                    tracing::error!("[{}] the browser takes no H.264", self.sid);
                    self.ended = Some("the browser can't play H.264");
                    return;
                };
                tracing::debug!("[{}] sending {:?}", self.sid, p.spec());
                *self.pt.insert(p.pt())
            }
        };
        let now = MediaTime::from_millis(0);
        let time = MediaTime::new(f.rtp, Frequency::NINETY_KHZ);
        if let Err(e) = w.playout_delay(now, now).write(pt, Instant::now(), time, f.data.clone()) {
            tracing::warn!("[{}] frame not sent: {e}", self.sid);
        }
    }

    /// str0m doesn't hold sound back with the picture's packets.
    fn write_sound(&mut self, s: &Sound) {
        let Some(w) = self.sound_mid.and_then(|mid| self.rtc.writer(mid)) else { return };
        // None: the browser didn't take the sound.
        let Some(pt) = w.payload_params().find(|p| p.spec().codec == Codec::Opus).map(|p| p.pt()) else { return };
        let time = MediaTime::new(s.rtp, Frequency::FORTY_EIGHT_KHZ);
        if let Err(e) = w.write(pt, Instant::now(), time, s.data.clone()) {
            tracing::debug!("[{}] sound not sent: {e}", self.sid);
        }
    }

    fn receive(&mut self, p: Packet) {
        if let Some((base, seen)) = self.asked.answer(&p.data) {
            return self.mapped(base, seen);
        }
        let Ok(contents) = p.data.as_slice().try_into() else { return };
        let input = Input::Receive(p.at, Receive { proto: Protocol::Udp, source: p.from, destination: p.to, contents });
        if self.rtc.accepts(&input) {
            self.shared.set_heard(p.at);
            // One bad packet is no reason to end the session; if the
            // connection is broken, polling it says so.
            if let Err(e) = self.rtc.handle_input(input) {
                tracing::debug!("[{}] packet from {}: {e}", self.sid, p.from);
            }
        }
    }

    /// Pass on what the channels have to send, as far as there is room.
    /// Returns whether anything went.
    fn flush(&mut self) -> bool {
        let mut wrote = false;
        for l in &mut self.chans {
            let c = &l.chan.0;
            if let Some(mut ch) = self.rtc.channel(l.id) {
                while let Some((binary, data)) = l.outbox.front() {
                    let len = data.len();
                    if len > MAX_MESSAGE {
                        tracing::warn!("[{}] {}: message of {len} bytes is too big; dropped", self.sid, LABELS[c.index]);
                    } else {
                        if c.index == FILE && ch.buffered_amount() > FILE_SHARE {
                            break;
                        }
                        match ch.write(*binary, data) {
                            Ok(true) => wrote = true,
                            // A pointer position is worth nothing later.
                            Ok(false) if c.index == MOUSE => {}
                            Ok(false) => break,
                            Err(e) => tracing::debug!("[{}] {}: {e}", self.sid, LABELS[c.index]),
                        }
                    }
                    l.outbox.pop_front();
                    c.queued.fetch_sub(len as u64, Relaxed);
                }
                c.inside.store(ch.buffered_amount() as u64, Relaxed);
            }
        }
        wrote
    }

    fn publish_backlog(&mut self) {
        let mut api = self.rtc.direct_api();
        let info = api.stream_tx_by_mid(self.mid, None).and_then(|s| s.queue_info());
        let unsent = info.filter(|q| q.byte_size() > 0).and_then(|q| q.first_unsent());
        // Or it waits for a relay's slow connection.
        let relay = self.source.and_then(|s| self.relays.get(&s)).and_then(|r| r.queue.oldest());
        self.shared.set_oldest(unsent.into_iter().chain(relay).min());
    }
}

/// An address on a relay, as a candidate. What comes out of a relay is always
/// UDP; how we reach it decides the priority, as in browsers: udp, tcp, tls.
/// Among equals, the relay that answered first (`before`: how many did).
fn relay_candidate(relayed: SocketAddr, via: Via, before: u32) -> Candidate {
    let kind = match via {
        Via::Udp => 2,
        Via::Tcp => 1,
        Via::Tls => 0,
    };
    let prio = kind << 24 | (65_535 - before) << 8 | 255;
    let hidden = if relayed.is_ipv4() { Ipv4Addr::UNSPECIFIED.into() } else { std::net::Ipv6Addr::UNSPECIFIED.into() };
    let raddr = Some(SocketAddr::new(hidden, 9));
    Candidate::from_parts(format!("relay{before}"), 1, Protocol::Udp, prio, relayed, CandidateKind::Relayed, raddr, None, None)
}

async fn receive(to: SocketAddr, sock: Arc<UdpSocket>, tx: tokio::sync::mpsc::Sender<Packet>) {
    let mut buf = vec![0u8; 2048];
    loop {
        match sock.recv_from(&mut buf).await {
            Ok((n, from)) => {
                let p = Packet { at: Instant::now(), from, to, data: buf[..n].to_vec() };
                if tx.send(p).await.is_err() {
                    return;
                }
            }
            // Windows reports an earlier packet's "port unreachable" here.
            Err(e) => {
                tracing::trace!("receive on {to}: {e}");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use str0m::change::SdpOffer;

    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[test]
    fn gate_waits_for_a_keyframe_after_any_drop() {
        let mut g = Gate::new();
        assert!(!g.admit(false, MS(0), 0)); // a newcomer can't start mid-stream
        assert!(g.admit(true, MS(0), 0));
        assert!(g.admit(false, MS(0), 0));
        // Behind: the encoder is held instead, what it made still goes out.
        assert_eq!(g.health(MS(150), 0), Health::Behind);
        assert!(g.admit(false, MS(150), 0));
        // Stuck: dropped, even keyframes, until the queue has drained.
        assert!(!g.admit(false, MS(1000), 0));
        assert!(!g.admit(true, MS(500), 0));
        assert_eq!(g.health(MS(500), 0), Health::Stuck);
        assert_eq!(g.health(MS(20), 0), Health::Good);
        assert!(!g.admit(false, MS(0), 0));
        assert!(g.admit(true, MS(0), 0));
        assert!(g.admit(false, MS(0), 0));
    }

    #[test]
    fn frames_waiting_for_the_thread_are_limited() {
        let peer = Peer::new();
        let feed = peer.feed();
        peer.shared.connected.store(true, Relaxed);
        let frame = |key| Arc::new(Frame { data: Arc::from([0u8; 4].as_slice()), rtp: 0, key });
        feed.push(&frame(true));
        for _ in 0..10 * MAX_WAITING {
            feed.push(&frame(false)); // nothing takes them
        }
        assert_eq!(peer.shared.waiting.load(Relaxed), MAX_WAITING);
        assert_eq!(feed.health(), Health::Stuck);
        assert!(!feed.wants_key());
        peer.shared.waiting.store(0, Relaxed);
        assert_eq!(feed.health(), Health::Good);
        assert!(feed.wants_key());
    }

    #[test]
    fn late_sound_is_dropped() {
        let peer = Peer::new();
        let feed = peer.feed();
        let sound = Arc::new(Sound { data: Arc::from([0u8; 4].as_slice()), rtp: 0 });
        let waiting = || peer.shared.sounds.load(Relaxed);
        feed.push_sound(&sound);
        assert_eq!(waiting(), 0, "not connected yet");
        peer.shared.connected.store(true, Relaxed);
        feed.push_sound(&sound);
        assert_eq!(waiting(), 1);
        peer.shared.waiting.store(MAX_WAITING, Relaxed);
        feed.push_sound(&sound);
        assert_eq!(waiting(), 1, "the link is stuck");
        peer.shared.waiting.store(0, Relaxed);
        for _ in 0..3 * MAX_SOUNDS {
            feed.push_sound(&sound); // nothing takes them
        }
        assert_eq!(waiting(), MAX_SOUNDS);
        // And the picture doesn't suffer for it.
        assert_eq!(feed.health(), Health::Good);
    }

    #[test]
    fn a_silent_browser_counts_as_stuck_until_heard_again() {
        let mut peer = Peer::new();
        let past = Instant::now().checked_sub(SILENT + MS(500)).unwrap();
        Arc::get_mut(&mut peer.shared).unwrap().epoch = past;
        let feed = peer.feed();
        peer.shared.connected.store(true, Relaxed);
        assert!(feed.silent() && !feed.wants_key());
        assert_eq!(feed.health(), Health::Stuck);
        peer.shared.set_heard(Instant::now());
        assert!(!feed.silent());
        assert_eq!(feed.health(), Health::Good);
        assert!(feed.wants_key());
    }

    #[test]
    fn encoder_waits_for_slow_peers_but_not_for_stuck_ones() {
        use Health::*;
        let hold = |h: &[Health]| hold_encoder(h.iter().copied());
        assert!(!hold(&[]));
        assert!(!hold(&[Good, Good]));
        assert!(hold(&[Good, Behind]));
        assert!(!hold(&[Good, Stuck]));
        assert!(hold(&[Stuck, Stuck]));
    }

    #[test]
    fn backlog_is_the_age_of_the_oldest_packet() {
        let s = Peer::new().shared.clone();
        assert_eq!(s.backlog(), Duration::ZERO);
        s.set_oldest(Some(Instant::now()));
        std::thread::sleep(MS(30));
        assert!(s.backlog() >= MS(28), "{:?}", s.backlog());
        s.set_oldest(None);
        assert_eq!(s.backlog(), Duration::ZERO);
    }

    #[test]
    fn addresses_offered() {
        let ok = |s: &str| usable(&s.parse().unwrap());
        assert!(ok("192.168.1.5") && ok("10.0.0.1") && ok("2001:db8::1") && ok("fd00::1"));
        assert!(!ok("127.0.0.1") && !ok("::1") && !ok("169.254.3.4") && !ok("fe80::1") && !ok("0.0.0.0"));
        assert!(!local_addresses().is_empty());
    }

    /// A browser stand-in: a str0m client on a socket of its own.
    struct Client {
        rtc: Rtc,
        sock: std::net::UdpSocket,
        channels: Vec<(String, ChannelId)>,
        texts: Vec<String>,
        frames: Vec<(bool, Vec<u8>)>,
        /// Packets of sound, with their RTP times.
        sounds: Vec<(u64, Vec<u8>)>,
        closed: bool,
    }

    impl Client {
        fn new() -> Self {
            let sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
            let mut rtc = RtcConfig::new()
                .set_crypto_provider(Arc::new(str0m::crypto::from_feature_flags()))
                .clear_codecs()
                .enable_h264(true)
                .enable_opus(true, false)
                .build(Instant::now());
            rtc.add_local_candidate(Candidate::host(sock.local_addr().unwrap(), "udp").unwrap());
            Self { rtc, sock, channels: vec![], texts: vec![], frames: vec![], sounds: vec![], closed: false }
        }
        fn step(&mut self) {
            let wake = loop {
                match self.rtc.poll_output().unwrap() {
                    Output::Timeout(t) => break t,
                    Output::Transmit(t) => drop(self.sock.send_to(&t.contents, t.destination)),
                    Output::Event(str0m::Event::ChannelOpen(id, label)) => self.channels.push((label, id)),
                    Output::Event(str0m::Event::ChannelData(d)) => self.texts.push(String::from_utf8(d.data).unwrap()),
                    Output::Event(str0m::Event::MediaData(d)) if d.params.spec().codec == Codec::Opus => {
                        self.sounds.push((d.time.numer(), d.data.to_vec()));
                    }
                    Output::Event(str0m::Event::MediaData(d)) => self.frames.push((d.is_keyframe(), d.data.to_vec())),
                    Output::Event(str0m::Event::Closed) => self.closed = true,
                    Output::Event(_) => {}
                }
            };
            let wait = wake.saturating_duration_since(Instant::now()).clamp(MS(1), MS(10));
            self.sock.set_read_timeout(Some(wait)).unwrap();
            let mut buf = [0u8; 2048];
            if let Ok((n, source)) = self.sock.recv_from(&mut buf) {
                let r = Receive { proto: Protocol::Udp, source, destination: self.sock.local_addr().unwrap(), contents: buf[..n].try_into().unwrap() };
                self.rtc.handle_input(Input::Receive(Instant::now(), r)).unwrap();
            }
            self.rtc.handle_input(Input::Timeout(Instant::now())).unwrap();
        }
        fn until(&mut self, what: &str, mut done: impl FnMut(&mut Self) -> bool) {
            let end = Instant::now() + Duration::from_secs(10);
            while !done(self) {
                assert!(Instant::now() < end, "timed out: {what}");
                self.step();
            }
        }
        fn send(&mut self, label: &str, text: &str) {
            let id = self.channels.iter().find(|c| c.0 == label).unwrap().1;
            assert!(self.rtc.channel(id).unwrap().write(false, text.as_bytes()).unwrap());
        }
    }

    /// A small Annex B access unit: parameter sets and an IDR, or a P slice.
    fn unit(key: bool) -> Arc<Frame> {
        let nal = |head: u8, len: usize| [vec![0, 0, 0, 1, head], vec![0x55; len]].concat();
        let sps = vec![0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1f, 0x8c, 0x8d, 0x40];
        let data = if key { [sps, vec![0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80], nal(0x65, 3000)].concat() } else { nal(0x41, 200) };
        Arc::new(Frame { data: data.into(), rtp: 0, key })
    }

    fn at(f: Arc<Frame>, rtp: u64) -> Arc<Frame> {
        Arc::new(Frame { data: f.data.clone(), rtp, key: f.key })
    }

    enum News {
        Offer(String),
        Candidate(String),
        Event(Event),
    }

    fn hooks() -> (Hooks, mpsc::Receiver<News>) {
        let (tx, rx) = mpsc::channel();
        let (a, b) = (tx.clone(), tx.clone());
        let hooks = Hooks {
            offer: Box::new(move |s| drop(a.send(News::Offer(s)))),
            candidate: Box::new(move |s| drop(b.send(News::Candidate(s)))),
            event: Box::new(move |e| drop(tx.send(News::Event(e)))),
        };
        (hooks, rx)
    }

    #[test]
    fn a_whole_session() {
        let mut peer = Peer::new();
        let opened = Arc::new(Mutex::new(Vec::new()));
        for c in &peer.chans {
            let o = opened.clone();
            c.on_open(move |c| {
                o.lock().unwrap().push(LABELS[c.0.index]);
                c.send(false, format!("hello from {}", LABELS[c.0.index]).into_bytes());
            });
            c.on_text(|c, text| c.send(false, format!("echo {text}").into_bytes()));
        }
        let feed = peer.feed();
        let (hooks, news) = hooks();
        peer.launch_on("s", 2000, true, net(vec![], None), hooks, &["127.0.0.1".parse().unwrap()]).unwrap();
        let Ok(News::Offer(offer)) = news.recv() else { panic!("no offer first") };
        assert!(!offer.contains("a=candidate"), "candidates are trickled");
        let Ok(News::Candidate(cand)) = news.recv() else { panic!("no candidate") };
        assert!(cand.starts_with("candidate:"), "{cand}");

        let mut client = Client::new();
        let answer = client.rtc.sdp_api().accept_offer(SdpOffer::from_sdp_string(&offer).unwrap()).unwrap();
        client.rtc.add_remote_candidate(Candidate::from_sdp_string(&cand).unwrap());
        // A candidate ahead of the answer must not get lost or upset anything.
        peer.add_ice(&Candidate::host(client.sock.local_addr().unwrap(), "udp").unwrap().to_sdp_string());
        peer.add_ice("candidate:1 1 udp 2122260223 0a1b2c3d-1111-2222-3333-444455556666.local 50000 typ host");
        peer.set_answer(&answer.to_sdp_string()).unwrap();
        assert!(peer.set_answer("not sdp").is_err());

        client.until("channels", |c| c.texts.len() == 3);
        assert!(peer.connected() && peer.chans.iter().all(Channel::is_open));
        opened.lock().unwrap().sort();
        assert_eq!(*opened.lock().unwrap(), ["file", "input", "mouse"]);
        assert!(matches!(news.recv(), Ok(News::Event(Event::Connected))));

        client.send("input", "abc");
        client.until("echo", |c| c.texts.iter().any(|t| t == "echo abc"));

        // Nothing until a keyframe, then everything.
        feed.push(&at(unit(false), 0));
        assert!(feed.wants_key());
        feed.push(&at(unit(true), 3000));
        for i in 2..10 {
            feed.push(&at(unit(false), i * 3000));
        }
        client.until("frames", |c| c.frames.len() >= 8);
        assert!(client.frames[0].0, "starts with a keyframe");
        assert!(client.frames[0].1.len() > 3000);

        // Sound goes along, on its own clock, and doesn't wait for a keyframe.
        assert!(client.sounds.is_empty());
        for i in 0..5u8 {
            feed.push_sound(&Arc::new(Sound { data: Arc::from([i; 80].as_slice()), rtp: 48_000 + i as u64 * 960 }));
        }
        client.until("sound", |c| c.sounds.len() == 5);
        assert!(client.sounds.iter().zip(0u8..).all(|(s, i)| s.1 == [i; 80]));
        assert_eq!(client.sounds[4].0 - client.sounds[0].0, 4 * 960);

        // More than str0m takes at once still arrives, in order.
        for i in 0..40 {
            peer.chans[FILE].send(false, format!("{i:03}{}", "x".repeat(64 * 1024)).into_bytes());
        }
        assert!(peer.chans[FILE].buffered() > 1 << 20);
        client.until("bulk", |c| c.texts.iter().filter(|t| t.len() > 60_000).count() == 40);
        let order: Vec<&str> = client.texts.iter().filter(|t| t.len() > 60_000).map(|t| &t[..3]).collect();
        assert!(order.is_sorted(), "{order:?}");

        // Closing tells the browser, and isn't reported as a broken connection.
        drop(peer);
        client.until("close", |c| c.closed);
        assert!(!news.iter().any(|n| matches!(n, News::Event(Event::Ended(_)))));
    }

    #[test]
    fn the_browser_closing_ends_it() {
        let mut peer = Peer::new();
        let (hooks, news) = hooks();
        peer.launch_on("s", 2000, true, net(vec![], None), hooks, &["127.0.0.1".parse().unwrap()]).unwrap();
        let (Ok(News::Offer(offer)), Ok(News::Candidate(cand))) = (news.recv(), news.recv()) else { panic!() };
        let mut client = Client::new();
        let answer = client.rtc.sdp_api().accept_offer(SdpOffer::from_sdp_string(&offer).unwrap()).unwrap();
        client.rtc.add_remote_candidate(Candidate::from_sdp_string(&cand).unwrap());
        peer.set_answer(&answer.to_sdp_string()).unwrap();
        client.until("channels", |c| c.channels.len() == 3);
        client.rtc.close().unwrap();
        for _ in 0..20 {
            client.step();
        }
        let ended = news.iter().find_map(|n| match n {
            News::Event(Event::Ended(why)) => Some(why),
            _ => None,
        });
        assert_eq!(ended, Some("connection lost"));
        assert!(!peer.connected() && !peer.chans[INPUT].is_open());
    }

    fn net(servers: Vec<Server>, ca: Option<&str>) -> Net {
        Net { servers, tls: crate::tls::client_config(ca).unwrap() }
    }

    /// Start a session where the client sees only candidates `take` accepts.
    fn connect(net: Net, addresses: &[IpAddr], take: impl Fn(&str) -> bool) -> (Peer, Client, mpsc::Receiver<News>) {
        let mut peer = Peer::new();
        let (hooks, news) = hooks();
        peer.launch_on("s", 2000, true, net, hooks, addresses).unwrap();
        let Ok(News::Offer(offer)) = news.recv() else { panic!("no offer first") };
        let mut client = Client::new();
        let answer = client.rtc.sdp_api().accept_offer(SdpOffer::from_sdp_string(&offer).unwrap()).unwrap();
        peer.add_ice(&Candidate::host(client.sock.local_addr().unwrap(), "udp").unwrap().to_sdp_string());
        let end = Instant::now() + Duration::from_secs(10);
        loop {
            match news.recv_timeout(end.saturating_duration_since(Instant::now())) {
                Ok(News::Candidate(c)) if take(&c) => {
                    client.rtc.add_remote_candidate(Candidate::from_sdp_string(&c).unwrap());
                    break;
                }
                Ok(_) => {}
                Err(_) => panic!("no such candidate"),
            }
        }
        peer.set_answer(&answer.to_sdp_string()).unwrap();
        (peer, client, news)
    }

    /// The agent has no address of its own here: it must be the relay.
    fn through_a_relay(via: Via) {
        let turn = relay::testing::start(via);
        let net = net(vec![turn.server.clone()], turn.ca.as_deref());
        let (peer, mut client, _news) = connect(net, &[], |c| c.contains("typ relay"));
        for c in &peer.chans {
            assert!(!c.is_open());
        }
        client.until("channels", |c| c.channels.len() == 3);
        let feed = peer.feed();
        // Big frames: many packets in one read, on TCP.
        for i in 0..30 {
            let f = Arc::new(Frame { data: unit(true).data.iter().copied().chain(vec![0x55; 30_000]).collect(), rtp: i * 3000, key: true });
            feed.push(&f);
            client.step();
        }
        client.until("frames", |c| c.frames.len() >= 28);
        client.until("the path in the log", |_| peer.shared.stats.lock().unwrap().path.is_some());
        let path = peer.shared.stats.lock().unwrap().path.clone().unwrap();
        assert!(path.starts_with(&format!("relay ({}) ", via.name())), "{path}");
        drop(peer);
        client.until("close", |c| c.closed);
        client.until("the address given back", |_| turn.released.load(Relaxed));
    }

    #[test]
    fn through_a_relay_udp() {
        through_a_relay(Via::Udp);
    }

    #[test]
    fn through_a_relay_tcp() {
        through_a_relay(Via::Tcp);
    }

    #[test]
    fn through_a_relay_tls() {
        through_a_relay(Via::Tls);
    }

    #[test]
    fn a_dead_relay_holds_nothing_up() {
        // One that never answers, one that refuses, one whose certificate
        // nobody vouches for, and a name that doesn't exist.
        let silent = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let at = |s: &str| Server { url: crate::gather::Url::parse(s).unwrap(), username: "u".into(), password: "p".into() };
        let port = silent.local_addr().unwrap().port();
        let untrusted = relay::testing::start(Via::Tls);
        let servers = vec![
            at(&format!("turn:127.0.0.1:{port}")),
            at("turn:127.0.0.1:1?transport=tcp"),
            at("turn:nowhere.invalid"),
            at(&format!("stun:127.0.0.1:{port}")),
            untrusted.server.clone(),
        ];
        let begun = Instant::now();
        let (peer, mut client, news) = connect(net(servers, None), &["127.0.0.1".parse().unwrap()], |c| c.contains("typ host"));
        client.until("channels", |c| c.channels.len() == 3);
        assert!(begun.elapsed() < MS(1500), "{:?}", begun.elapsed());
        client.until("a while", |_| begun.elapsed() > MS(2000));
        assert!(!news.try_iter().any(|n| matches!(n, News::Candidate(_))), "none of them gave an address");
        drop(peer);
    }

    #[test]
    fn relays_rank_by_how_they_are_reached() {
        let a = "198.51.100.1:5000".parse().unwrap();
        let prio = |via, n| relay_candidate(a, via, n).prio();
        assert!(prio(Via::Udp, 0) > prio(Via::Udp, 1));
        assert!(prio(Via::Udp, 11) > prio(Via::Tcp, 0) && prio(Via::Tcp, 11) > prio(Via::Tls, 0));
        assert!(Candidate::host(a, "udp").unwrap().prio() > prio(Via::Udp, 0));
        let sdp = relay_candidate(a, Via::Tls, 0).to_sdp_string();
        assert!(sdp.contains(" udp ") && sdp.contains("typ relay raddr 0.0.0.0 rport 9"), "{sdp}");
    }
}
