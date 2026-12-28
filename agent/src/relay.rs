//! TURN relays for the str0m transport: an address on a server that passes
//! packets on, for networks where the two ends can't reach each other. The
//! protocol is `turn-client-proto`'s, which does no I/O of its own; this moves
//! its bytes over UDP, TCP or TLS. One task per relay, on its peer's thread.

use crate::gather::{resolve, Server, Via};
use std::collections::{HashSet, VecDeque};
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadHalf};
use tokio::net::{TcpSocket, UdpSocket};
use tokio::sync::{mpsc, watch, Notify};
use turn_client_proto::api::{Transmit, TransmitBuild, TurnClientApi, TurnConfig, TurnEvent, TurnPollRet, TurnRecvRet};
use turn_client_proto::stun::Instant as TurnInstant;
use turn_client_proto::tcp::TurnClientTcp;
use turn_client_proto::types::prelude::DelayedTransmitBuild;
use turn_client_proto::types::{TransportType, TurnCredentials};
use turn_client_proto::udp::TurnClientUdp;

/// A relay not ready after this long never will be.
const READY_WITHIN: Duration = Duration::from_secs(15);
/// A server with several addresses: the next is tried this long after the last.
const NEXT_ADDRESS: Duration = Duration::from_millis(300);
/// How long giving the address back may take.
const RELEASE_WITHIN: Duration = Duration::from_millis(400);
/// Packets waiting for a slow TCP connection: too old to be of use after this
/// (the peer counts as stuck by then), and at most this many bytes.
const STALE: Duration = Duration::from_millis(1000);
const QUEUE_BYTES: usize = 512 * 1024;
/// Unsent bytes the system may hold for a TCP connection: more would only
/// hide the queue from us.
const SOCKET_UNSENT: u32 = 16 * 1024;
/// Browser addresses a relay is told to let in.
const MAX_PERMITS: usize = 32;

/// Packets on their way to a relay.
#[derive(Default)]
pub struct Queue {
    st: Mutex<Waiting>,
    wake: Notify,
}

#[derive(Default)]
struct Waiting {
    packets: VecDeque<(Instant, SocketAddr, Vec<u8>)>,
    bytes: usize,
    permits: Vec<IpAddr>,
}

impl Queue {
    pub fn push(&self, to: SocketAddr, data: Vec<u8>) {
        let mut st = self.st.lock().unwrap();
        if st.bytes + data.len() > QUEUE_BYTES {
            return; // as a full router would; WebRTC copes with loss
        }
        st.bytes += data.len();
        st.packets.push_back((Instant::now(), to, data));
        drop(st);
        self.wake.notify_one();
    }
    /// Let packets from this address through.
    pub fn permit(&self, ip: IpAddr) {
        self.st.lock().unwrap().permits.push(ip);
        self.wake.notify_one();
    }
    /// When the packet waiting longest was queued.
    pub fn oldest(&self) -> Option<Instant> {
        self.st.lock().unwrap().packets.front().map(|p| p.0)
    }
    fn pop(&self) -> Option<(SocketAddr, Vec<u8>)> {
        let st = &mut *self.st.lock().unwrap();
        while let Some((at, to, data)) = st.packets.pop_front() {
            st.bytes -= data.len();
            if at.elapsed() < STALE {
                return Some((to, data));
            }
        }
        None
    }
    fn is_empty(&self) -> bool {
        self.st.lock().unwrap().packets.is_empty()
    }
    fn permits(&self) -> Vec<IpAddr> {
        std::mem::take(&mut self.st.lock().unwrap().permits)
    }
}

pub enum News {
    /// The relay lends us this address.
    Up { relayed: SocketAddr, server: String, via: Via, queue: Arc<Queue> },
    Packet { at: Instant, from: SocketAddr, relayed: SocketAddr, data: Vec<u8> },
    Down { relayed: SocketAddr },
}

/// Get an address on `server` and pass packets until `stop`; then give the
/// address back.
pub async fn run(server: Server, tls: Arc<rustls::ClientConfig>, news: mpsc::Sender<News>, stop: watch::Receiver<bool>) {
    let Some(via) = server.url.relay else { return };
    let name = format!("{}:{} ({})", server.url.host, server.url.port, via.name());
    let addrs = match resolve(&server.url).await {
        Ok(a) => a,
        Err(e) => return tracing::debug!("relay {name}: {e}"),
    };
    // The first address that gives us a relay wins; the others stop.
    let won = Arc::new(AtomicBool::new(false));
    let tries = addrs.into_iter().enumerate().map(|(i, addr)| {
        let (server, tls, news, mut stop, won, name) = (&server, tls.clone(), news.clone(), stop.clone(), won.clone(), &name);
        async move {
            tokio::select! {
                _ = tokio::time::sleep(NEXT_ADDRESS * i as u32) => {}
                _ = stop.wait_for(|s| *s) => return,
            }
            if won.load(Relaxed) {
                return;
            }
            if let Err(e) = one(server, via, addr, tls, news, stop, won).await {
                tracing::debug!("relay {name} at {addr}: {e:#}");
            }
        }
    });
    futures_util::future::join_all(tries).await;
}

async fn one(
    server: &Server,
    via: Via,
    addr: SocketAddr,
    tls: Arc<rustls::ClientConfig>,
    news: mpsc::Sender<News>,
    mut stop: watch::Receiver<bool>,
    won: Arc<AtomicBool>,
) -> anyhow::Result<()> {
    let link = tokio::select! {
        l = tokio::time::timeout(READY_WITHIN, Link::open(via, addr, &server.url.host, tls)) => l.map_err(|_| anyhow::anyhow!("no answer"))??,
        _ = stop.wait_for(|s| *s) => return Ok(()),
    };
    let config = TurnConfig::new(TurnCredentials::new(&server.username, &server.password));
    let session = |link: Link| Session {
        server: format!("{}:{}", server.url.host, server.url.port),
        via,
        remote: addr,
        link,
        news,
        won,
        queue: Arc::default(),
        control: VecDeque::new(),
        held: VecDeque::new(),
        bound: HashSet::new(),
        permitted: HashSet::new(),
        relayed: None,
        clock: Clock(Instant::now()),
    };
    match via {
        Via::Udp => session(link).run(TurnClientUdp::allocate, config, stop).await,
        _ => session(link).run(TurnClientTcp::allocate, config, stop).await,
    }
}

/// The library's clock.
#[derive(Clone, Copy)]
struct Clock(Instant);

impl Clock {
    fn now(&self) -> TurnInstant {
        TurnInstant::from_nanos(self.0.elapsed().as_nanos() as i64)
    }
    fn std(&self, t: TurnInstant) -> Instant {
        self.0 + Duration::from_nanos(t.as_nanos().max(0) as u64)
    }
}

trait Stream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Stream for T {}

/// The connection to the server.
struct Link {
    local: SocketAddr,
    input: Input,
    output: Output,
}

enum Input {
    Udp(Arc<UdpSocket>),
    Stream(ReadHalf<Box<dyn Stream>>),
}

#[derive(Clone)]
enum Output {
    Udp(Arc<UdpSocket>),
    /// To a task that writes one message at a time: a slow connection holds up
    /// neither what comes in nor the timers.
    Stream(mpsc::Sender<Vec<u8>>),
}

impl Link {
    async fn open(via: Via, to: SocketAddr, host: &str, tls: Arc<rustls::ClientConfig>) -> anyhow::Result<Self> {
        if via == Via::Udp {
            let any: IpAddr = if to.is_ipv4() { Ipv4Addr::UNSPECIFIED.into() } else { Ipv6Addr::UNSPECIFIED.into() };
            let sock = UdpSocket::bind((any, 0)).await?;
            sock.connect(to).await?;
            let sock = Arc::new(sock);
            return Ok(Self { local: sock.local_addr()?, input: Input::Udp(sock.clone()), output: Output::Udp(sock) });
        }
        let sock = if to.is_ipv4() { TcpSocket::new_v4()? } else { TcpSocket::new_v6()? };
        limit_unsent(&sock);
        let tcp = sock.connect(to).await?;
        tcp.set_nodelay(true)?;
        let local = tcp.local_addr()?;
        let stream: Box<dyn Stream> = if via == Via::Tls {
            let name = rustls_pki_types::ServerName::try_from(host.to_string())?;
            let limit = |c: &mut rustls::ClientConnection| c.set_buffer_limit(Some(SOCKET_UNSENT as usize));
            Box::new(tokio_rustls::TlsConnector::from(tls).connect_with(name, tcp, limit).await?)
        } else {
            Box::new(tcp)
        };
        let (read, mut write) = tokio::io::split(stream);
        let (tx, mut rx) = mpsc::channel::<Vec<u8>>(1);
        tokio::spawn(async move {
            while let Some(data) = rx.recv().await {
                if write.write_all(&data).await.is_err() || write.flush().await.is_err() {
                    return;
                }
            }
            let _ = write.shutdown().await;
        });
        Ok(Self { local, input: Input::Stream(read), output: Output::Stream(tx) })
    }
}

/// Keep the queue where we can see it.
fn limit_unsent(sock: &TcpSocket) {
    #[cfg(target_os = "linux")]
    let done = socket2::SockRef::from(sock).set_tcp_notsent_lowat(SOCKET_UNSENT);
    #[cfg(not(target_os = "linux"))]
    let done = sock.set_send_buffer_size(4 * SOCKET_UNSENT);
    if let Err(e) = done {
        tracing::debug!("limiting the send buffer: {e}");
    }
}

impl Input {
    /// Safe to cancel.
    async fn recv(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Udp(s) => s.recv(buf).await,
            Self::Stream(s) => match s.read(buf).await? {
                0 => Err(io::ErrorKind::UnexpectedEof.into()),
                n => Ok(n),
            },
        }
    }
}

enum Permit<'a> {
    Udp(&'a UdpSocket),
    Stream(mpsc::Permit<'a, Vec<u8>>),
}

impl Output {
    /// Wait until it takes a message. Safe to cancel.
    async fn ready(&self) -> io::Result<Permit<'_>> {
        match self {
            Self::Udp(s) => s.writable().await.map(|_| Permit::Udp(s)),
            Self::Stream(tx) => tx.reserve().await.map(Permit::Stream).map_err(|_| io::ErrorKind::BrokenPipe.into()),
        }
    }
}

impl Permit<'_> {
    fn send(self, data: Vec<u8>) {
        match self {
            // Failures are the network's to lose, as with any UDP packet.
            Self::Udp(s) => drop(s.try_send(&data)),
            Self::Stream(p) => p.send(data),
        }
    }
}

struct Session {
    server: String,
    via: Via,
    remote: SocketAddr,
    link: Link,
    news: mpsc::Sender<News>,
    won: Arc<AtomicBool>,
    queue: Arc<Queue>,
    /// Messages to the server itself, sent before any packets.
    control: VecDeque<Vec<u8>>,
    /// Packets waiting for the server to let their address in.
    held: VecDeque<(SocketAddr, Vec<u8>)>,
    /// Addresses with a channel (less overhead per packet), or one asked for.
    bound: HashSet<SocketAddr>,
    permitted: HashSet<IpAddr>,
    relayed: Option<SocketAddr>,
    clock: Clock,
}

impl Session {
    async fn run<C: TurnClientApi>(
        mut self,
        allocate: impl FnOnce(SocketAddr, SocketAddr, TurnConfig) -> C,
        config: TurnConfig,
        mut stop: watch::Receiver<bool>,
    ) -> anyhow::Result<()> {
        let mut turn = allocate(self.link.local, self.remote, config);
        let result = tokio::select! {
            r = self.serve(&mut turn) => r,
            _ = stop.wait_for(|s| *s) => Ok(()),
        };
        if let Some(relayed) = self.relayed {
            if result.is_ok() {
                let _ = tokio::time::timeout(RELEASE_WITHIN, self.release(&mut turn)).await;
            } else {
                let _ = self.news.send(News::Down { relayed }).await;
            }
        }
        result
    }

    async fn serve<C: TurnClientApi>(&mut self, turn: &mut C) -> anyhow::Result<()> {
        let give_up = Instant::now() + READY_WITHIN;
        let mut buf = vec![0; 16 * 1024];
        let out = self.link.output.clone();
        loop {
            let wake = self.settle(turn)?;
            while let Some(e) = turn.poll_event() {
                self.event(turn, e).await?;
            }
            for ip in self.queue.permits() {
                self.let_in(turn, ip);
            }
            let wake = match self.relayed {
                Some(_) => wake,
                None if self.won.load(Relaxed) => return Ok(()), // another address was faster
                None if Instant::now() >= give_up => anyhow::bail!("no relay address in time"),
                None => wake.min(give_up).min(Instant::now() + NEXT_ADDRESS),
            };
            self.collect(turn);
            let sending = !self.control.is_empty() || !self.queue.is_empty();
            tokio::select! {
                permit = out.ready(), if sending => {
                    let permit = permit?;
                    if let Some(data) = self.control.pop_front() {
                        permit.send(data);
                    } else if let Some((to, data)) = self.queue.pop() {
                        if turn.have_permission(TransportType::Udp, to.ip()) {
                            if let Some(data) = wrap(turn, to, data, self.clock.now()) {
                                permit.send(data);
                            }
                            // The channel is for the packets after this one.
                            if self.bound.len() < MAX_PERMITS && self.bound.insert(to) {
                                let _ = turn.bind_channel(TransportType::Udp, to, self.clock.now());
                            }
                        } else {
                            drop(permit);
                            self.hold(turn, to, data);
                        }
                    }
                }
                n = self.link.input.recv(&mut buf) => match n {
                    Ok(n) => self.received(turn, &buf[..n]).await,
                    // Windows reports an earlier packet's "port unreachable" here.
                    Err(e) if self.via == Via::Udp => {
                        tracing::trace!("relay {}: {e}", self.server);
                        tokio::time::sleep(Duration::from_millis(5)).await;
                    }
                    Err(e) => return Err(e.into()),
                },
                _ = self.queue.wake.notified(), if !sending => {}
                // At least 1 ms: never spin, whatever the library says.
                _ = tokio::time::sleep_until(wake.max(Instant::now() + Duration::from_millis(1)).into()) => {}
            }
        }
    }

    /// Run the library's timers; returns when it wants to be asked again.
    fn settle<C: TurnClientApi>(&mut self, turn: &mut C) -> anyhow::Result<Instant> {
        self.collect(turn);
        let wake = match turn.poll(self.clock.now()) {
            TurnPollRet::WaitUntil(t) => self.clock.std(t),
            TurnPollRet::Closed => anyhow::bail!("the relay refused or stopped answering"),
            _ => Instant::now(), // about TCP to the peer, which we never ask for
        };
        if self.relayed.is_some() && turn.relayed_addresses().next().is_none() {
            anyhow::bail!("the relay took its address back");
        }
        Ok(wake)
    }

    fn collect<C: TurnClientApi>(&mut self, turn: &mut C) {
        while let Some(t) = turn.poll_transmit(self.clock.now()) {
            self.control.push_back(t.data.as_ref().to_vec());
        }
    }

    async fn event<C: TurnClientApi>(&mut self, turn: &mut C, e: TurnEvent) -> anyhow::Result<()> {
        match e {
            TurnEvent::AllocationCreated(_, relayed) if self.relayed.is_none() => {
                self.relayed = Some(relayed);
                if self.won.swap(true, Relaxed) {
                    // Too late: hand it back (as if stopped).
                    let _ = tokio::time::timeout(RELEASE_WITHIN, self.release(turn)).await;
                    self.relayed = None;
                    return Ok(());
                }
                let (server, via, queue) = (self.server.clone(), self.via, self.queue.clone());
                let _ = self.news.send(News::Up { relayed, server, via, queue }).await;
            }
            TurnEvent::AllocationCreateFailed(_) => anyhow::bail!("the relay gave no address"),
            TurnEvent::PermissionCreated(_, ip) => {
                let (go, stay) = self.held.drain(..).partition(|(to, _)| to.ip() == ip);
                self.held = stay;
                let go: VecDeque<_> = go;
                for (to, data) in go {
                    if let Some(data) = wrap(turn, to, data, self.clock.now()) {
                        self.control.push_back(data);
                    }
                }
            }
            TurnEvent::PermissionCreateFailed(_, ip) => {
                tracing::debug!("relay {}: may not talk to {ip}", self.server);
                self.held.retain(|(to, _)| to.ip() != ip);
            }
            _ => {}
        }
        Ok(())
    }

    fn let_in<C: TurnClientApi>(&mut self, turn: &mut C, ip: IpAddr) {
        // An IPv4 address can't talk to IPv6 ones.
        if self.relayed.is_none_or(|r| r.is_ipv4() != ip.is_ipv4()) {
            return;
        }
        if self.permitted.len() < MAX_PERMITS && self.permitted.insert(ip) {
            let _ = turn.create_permission(TransportType::Udp, ip, self.clock.now());
        }
    }

    fn hold<C: TurnClientApi>(&mut self, turn: &mut C, to: SocketAddr, data: Vec<u8>) {
        self.let_in(turn, to.ip());
        self.held.push_back((to, data));
        if self.held.len() > MAX_PERMITS {
            self.held.pop_front();
        }
    }

    async fn received<C: TurnClientApi>(&mut self, turn: &mut C, data: &[u8]) {
        let (at, now) = (Instant::now(), self.clock.now());
        let transport = if self.via == Via::Udp { TransportType::Udp } else { TransportType::Tcp };
        let mut got = Vec::new();
        if let TurnRecvRet::PeerData(d) = turn.recv(Transmit::new(data, transport, self.remote, self.link.local), now) {
            got.push((d.peer, d.data().to_vec()));
        }
        while let Some(d) = turn.poll_recv(now) {
            got.push((d.peer, d.data().to_vec()));
        }
        let Some(relayed) = self.relayed else { return };
        for (from, data) in got {
            let _ = self.news.send(News::Packet { at, from, relayed, data }).await;
        }
    }

    /// Send what's left (the goodbye), then give the address back.
    async fn release<C: TurnClientApi>(&mut self, turn: &mut C) {
        while let Some((to, data)) = self.queue.pop() {
            if let Some(data) = wrap(turn, to, data, self.clock.now()) {
                self.control.push_back(data);
            }
        }
        if turn.delete(self.clock.now()).is_err() {
            return;
        }
        let mut buf = vec![0; 16 * 1024];
        // The server's answer closes the client; it may first want a fresh nonce.
        while let TurnPollRet::WaitUntil(wake) = turn.poll(self.clock.now()) {
            self.collect(turn);
            while let Some(data) = self.control.pop_front() {
                let Ok(permit) = self.link.output.ready().await else { return };
                permit.send(data);
            }
            let wake = self.clock.std(wake).max(Instant::now() + Duration::from_millis(1));
            tokio::select! {
                n = self.link.input.recv(&mut buf) => match n {
                    Ok(n) => {
                        let now = self.clock.now();
                        let _ = turn.recv(Transmit::new(&buf[..n], turn.transport(), self.remote, self.link.local), now);
                        while turn.poll_recv(now).is_some() {}
                    }
                    Err(_) => return,
                },
                _ = tokio::time::sleep_until(wake.into()) => {}
            }
        }
        tracing::debug!("relay {} ({}): address given back", self.server, self.via.name());
    }
}

fn wrap<C: TurnClientApi>(turn: &mut C, to: SocketAddr, data: Vec<u8>, now: TurnInstant) -> Option<Vec<u8>> {
    let t: TransmitBuild<_> = turn.send_to(TransportType::Udp, to, data, now).ok()??;
    Some(t.data.build())
}

/// A TURN server for one client on this machine, for tests.
#[cfg(test)]
pub mod testing {
    use super::*;
    use crate::gather::Url;
    use turn_server_proto::api::{TurnServerApi, TurnServerPollRet};
    use turn_server_proto::server::TurnServer;

    pub struct TestServer {
        pub server: Server,
        /// The CA certificate that vouches for it (TLS).
        pub ca: Option<String>,
        /// The client gave its address back.
        pub released: Arc<AtomicBool>,
    }

    enum Front {
        Udp(UdpSocket),
        Stream(Box<dyn Stream>),
    }

    pub fn start(via: Via) -> TestServer {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let released = Arc::new(AtomicBool::new(false));
        let done = released.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let cert = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
        let ca = (via == Via::Tls).then(|| cert.cert.pem());
        std::thread::spawn(move || {
            rt.block_on(async move {
                if via == Via::Udp {
                    let sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
                    tx.send(sock.local_addr().unwrap()).unwrap();
                    return serve(TransportType::Udp, sock.local_addr().unwrap(), Front::Udp(sock), None, done).await;
                }
                let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let listen = l.local_addr().unwrap();
                tx.send(listen).unwrap();
                let (tcp, client) = l.accept().await.unwrap();
                let stream: Box<dyn Stream> = if via == Via::Tls {
                    let key = rustls_pki_types::PrivateKeyDer::try_from(cert.signing_key.serialize_der()).unwrap();
                    let config = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                        .with_safe_default_protocol_versions()
                        .unwrap()
                        .with_no_client_auth()
                        .with_single_cert(vec![cert.cert.der().clone()], key)
                        .unwrap();
                    match tokio_rustls::TlsAcceptor::from(Arc::new(config)).accept(tcp).await {
                        Ok(s) => Box::new(s),
                        Err(_) => return, // the client didn't trust us
                    }
                } else {
                    Box::new(tcp)
                };
                serve(TransportType::Tcp, listen, Front::Stream(stream), Some(client), done).await;
            });
        });
        let port = rx.recv().unwrap().port();
        let host = if via == Via::Tls { "localhost" } else { "127.0.0.1" }.to_string();
        let server = Server { url: Url { host, port, relay: Some(via) }, username: "u".into(), password: "p".into() };
        TestServer { server, ca, released }
    }

    async fn serve(transport: TransportType, listen: SocketAddr, mut front: Front, client: Option<SocketAddr>, released: Arc<AtomicBool>) {
        let clock = Clock(Instant::now());
        let mut turn = TurnServer::new(transport, listen, "test".into());
        turn.add_user("u".into(), "p".into());
        let mut lent: Option<UdpSocket> = None;
        let (mut a, mut b, mut stream) = (vec![0; 16 * 1024], vec![0; 4096], Vec::new());
        loop {
            let mut out = Vec::new();
            loop {
                match turn.poll(clock.now()) {
                    TurnServerPollRet::AllocateSocket { transport, listen_addr, client_addr, allocation_transport, family } => {
                        let sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
                        let addr = Ok(sock.local_addr().unwrap());
                        turn.allocated_socket(transport, listen_addr, client_addr, allocation_transport, family, addr, clock.now());
                        lent = Some(sock);
                    }
                    TurnServerPollRet::SocketClose { .. } => {
                        released.store(true, Relaxed);
                        lent = None;
                    }
                    _ => break,
                }
            }
            while let Some(t) = turn.poll_transmit(clock.now()) {
                out.push((t.from, t.to, t.data));
            }
            for (from, to, data) in out {
                put(&mut front, &lent, listen, from, to, &data).await;
            }
            let from_lent = async {
                match &lent {
                    Some(s) => s.recv_from(&mut b).await.unwrap(),
                    None => std::future::pending().await,
                }
            };
            let got = tokio::select! {
                r = async { match &mut front {
                    Front::Udp(s) => s.recv_from(&mut a).await,
                    Front::Stream(s) => s.read(&mut a).await.map(|n| (n, client.unwrap())),
                }} => match r {
                    Ok((0, _)) | Err(_) => return,
                    Ok((n, from)) => {
                        stream.extend_from_slice(&a[..n]);
                        let whole = if client.is_some() { messages(&mut stream) } else { vec![std::mem::take(&mut stream)] };
                        whole.into_iter().map(|m| Transmit::new(m, transport, from, listen)).collect()
                    }
                },
                (n, from) = from_lent => {
                    let to = lent.as_ref().unwrap().local_addr().unwrap();
                    vec![Transmit::new(b[..n].to_vec(), TransportType::Udp, from, to)]
                }
                _ = tokio::time::sleep(Duration::from_millis(20)) => continue,
            };
            for t in got {
                if let Some(t) = turn.recv(t, clock.now()) {
                    let (from, to) = (t.from, t.to);
                    put(&mut front, &lent, listen, from, to, &t.data.build()).await;
                }
            }
        }
    }

    /// Take the complete messages from the front of a TCP stream: the server
    /// library handles one per read.
    fn messages(stream: &mut Vec<u8>) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        while stream.len() >= 4 {
            let len = u16::from_be_bytes([stream[2], stream[3]]) as usize;
            // STUN has a 20-byte header, channel data 4 and padding.
            let size = if stream[0] < 0x40 { 20 + len } else { 4 + len.next_multiple_of(4) };
            if stream.len() < size {
                break;
            }
            out.push(stream.drain(..size).collect());
        }
        out
    }

    async fn put(front: &mut Front, lent: &Option<UdpSocket>, listen: SocketAddr, from: SocketAddr, to: SocketAddr, data: &[u8]) {
        match (from == listen, front) {
            (true, Front::Udp(s)) => drop(s.send_to(data, to).await),
            (true, Front::Stream(s)) => {
                let _ = s.write_all(data).await;
                let _ = s.flush().await;
            }
            (false, _) => {
                if let Some(s) = lent {
                    let _ = s.send_to(data, to).await;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_slow_relay_cant_pile_up_packets() {
        let q = Queue::default();
        let to: SocketAddr = "1.2.3.4:5".parse().unwrap();
        assert_eq!(q.oldest(), None);
        for _ in 0..10_000 {
            q.push(to, vec![0; 1200]);
        }
        assert!(q.st.lock().unwrap().bytes <= QUEUE_BYTES);
        let first = q.oldest().unwrap();
        assert!(q.pop().is_some());
        assert!(q.oldest().unwrap() >= first);
        // What waited too long isn't sent any more.
        for p in q.st.lock().unwrap().packets.iter_mut() {
            p.0 = p.0.checked_sub(STALE).unwrap();
        }
        q.push(to, vec![7; 10]);
        assert_eq!(q.pop(), Some((to, vec![7; 10])));
        assert!(q.is_empty() && q.st.lock().unwrap().bytes == 0);
    }
}
