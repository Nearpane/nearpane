//! TLS to `turns:` relays, for webrtcbin. libnice has no TLS: given a `turns:`
//! relay it speaks plain TURN over TCP to the TLS port, which only some relays
//! accept and which networks that let only TLS through block. So webrtcbin
//! gets a plain TURN-over-TCP relay on this machine's loopback instead, and
//! each connection to it is carried to the real relay inside TLS, with the
//! same certificate checks as signaling (`tls.rs`).
//!
//! Other programs on this machine can connect to it too; it takes them only
//! to that relay's own port, where they still need credentials.

use anyhow::{Context, Result};
use rustls_pki_types::ServerName;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::task::{JoinHandle, JoinSet};
use tokio_rustls::TlsConnector;

/// To look up the relay, connect and agree on TLS. libnice gives up sooner.
const CONNECT_WITHIN: Duration = Duration::from_secs(10);
/// A relay address that hasn't answered by then gets company from the next.
const NEXT_ADDRESS_AFTER: Duration = Duration::from_millis(250);
/// What may wait on the way, here and in the relay's connection beyond what is
/// in flight. Little: on a slow link a long queue is delay, and libnice drops
/// packets once its own socket is full.
const UNSENT: u32 = 64 * 1024;

/// Listens on loopback for one relay until dropped. Connections already made
/// end when libnice closes them.
pub struct Forwarder {
    addr: SocketAddr,
    accepting: JoinHandle<()>,
}

impl Forwarder {
    /// `relay` is the part of the URL after `turns:`. Needs a tokio runtime.
    pub fn start(relay: &str, tls: Arc<rustls::ClientConfig>) -> Result<Self> {
        let (host, port) = host_port(relay).context("not a relay address")?;
        // Checked now, so a name TLS can't use shows up at once.
        let name = ServerName::try_from(host.clone()).context("not a relay host name")?;
        let listener = listen(loopback()).context("listen on loopback")?;
        let addr = listener.local_addr()?;
        let accepting = tokio::spawn(async move {
            loop {
                let local = match listener.accept().await {
                    Ok((local, _)) => local,
                    Err(e) => {
                        tracing::debug!("TURN relay {host}:{port}: accept: {e}");
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        continue;
                    }
                };
                let (host, name, tls) = (host.clone(), name.clone(), tls.clone());
                tokio::spawn(async move {
                    let connecting = tokio::time::timeout(CONNECT_WITHIN, connect(&host, port, name, tls));
                    match connecting.await.unwrap_or_else(|_| Err(anyhow::anyhow!("no answer"))) {
                        Ok(relay) => {
                            tracing::debug!("TURN relay {host}:{port}: connected over TLS");
                            if let Err(e) = carry(local, relay).await {
                                tracing::debug!("TURN relay {host}:{port}: {e}");
                            }
                        }
                        // libnice sees its connection close, and does without.
                        Err(e) => tracing::warn!("TURN relay {host}:{port} can't be used over TLS: {e:#}"),
                    }
                });
            }
        });
        Ok(Self { addr, accepting })
    }

    /// Where webrtcbin finds the relay, over plain TCP.
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }
}

impl Drop for Forwarder {
    fn drop(&mut self) {
        self.accepting.abort();
    }
}

/// Host and port of "host:port?transport=tcp"; IPv6 addresses come in brackets.
fn host_port(relay: &str) -> Option<(String, u16)> {
    let relay = relay.split('?').next()?;
    let (host, port) = match relay.strip_prefix('[') {
        Some(v6) => {
            let (host, rest) = v6.split_once(']')?;
            (host, if rest.is_empty() { None } else { Some(rest.strip_prefix(':')?) })
        }
        None => match relay.split_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (relay, None),
        },
    };
    // 5349: the default for `turns:` (RFC 7065).
    let port = port.map_or(Some(5349), |p| p.parse().ok())?;
    (!host.is_empty()).then(|| (host.to_string(), port))
}

/// libnice asks a relay only from its own addresses of the same family, and
/// passes over link-local ones: a machine with just IPv6 needs the IPv6
/// loopback. The way on to the relay can be either, whatever this is.
fn loopback() -> IpAddr {
    let nets = sysinfo::Networks::new_with_refreshed_list();
    let (mut v4, mut v6) = (false, false);
    for ip in nets.iter().flat_map(|n| n.values()).flat_map(|n| n.ip_networks()) {
        match ip.addr {
            IpAddr::V4(ip) => v4 |= !ip.is_loopback() && !ip.is_link_local(),
            IpAddr::V6(ip) => v6 |= !ip.is_loopback() && !ip.is_unicast_link_local(),
        }
    }
    if v6 && !v4 {
        Ipv6Addr::LOCALHOST.into()
    } else {
        Ipv4Addr::LOCALHOST.into()
    }
}

fn listen(ip: IpAddr) -> std::io::Result<TcpListener> {
    let socket = if ip.is_ipv4() { TcpSocket::new_v4()? } else { TcpSocket::new_v6()? };
    // Accepted connections inherit these.
    socket.set_recv_buffer_size(UNSENT)?;
    // Loopback's segments are 64 KB, and the system sizes libnice's send
    // buffer by them: megabytes. With a network's segments it stays small.
    #[cfg(unix)]
    if let Err(e) = socket2::SockRef::from(&socket).set_tcp_mss(1400) {
        tracing::debug!("loopback segment size: {e}");
    }
    socket.bind((ip, 0).into())?;
    socket.listen(64)
}

async fn connect(
    host: &str,
    port: u16,
    name: ServerName<'static>,
    tls: Arc<rustls::ClientConfig>,
) -> Result<tokio_rustls::client::TlsStream<TcpStream>> {
    let addrs = tokio::net::lookup_host((host, port)).await.context("look up")?;
    // The first address to answer wins: one of a name's may lead nowhere
    // (IPv6 on many networks).
    let mut tries = JoinSet::new();
    for (i, addr) in addrs.enumerate() {
        tries.spawn(async move {
            tokio::time::sleep(NEXT_ADDRESS_AFTER * i as u32).await;
            TcpStream::connect(addr).await
        });
    }
    let mut failed = anyhow::anyhow!("no address");
    let tcp = loop {
        match tries.join_next().await {
            Some(Ok(Ok(tcp))) => break tcp,
            Some(Ok(Err(e))) => failed = e.into(),
            Some(Err(e)) => failed = e.into(),
            None => return Err(failed.context("connect")),
        }
    };
    tcp.set_nodelay(true)?;
    #[cfg(target_os = "linux")]
    if let Err(e) = socket2::SockRef::from(&tcp).set_tcp_notsent_lowat(UNSENT) {
        tracing::debug!("limiting the send buffer: {e}");
    }
    TlsConnector::from(tls).connect(name, tcp).await.context("TLS")
}

/// Both ways, until either end closes.
async fn carry(local: TcpStream, relay: impl AsyncRead + AsyncWrite) -> std::io::Result<()> {
    local.set_nodelay(true)?;
    let (mut from_local, mut to_local) = local.into_split();
    let (mut from_relay, mut to_relay) = tokio::io::split(relay);
    let up = async {
        tokio::io::copy(&mut from_local, &mut to_relay).await?;
        to_relay.shutdown().await
    };
    let down = async { tokio::io::copy(&mut from_relay, &mut to_local).await.map(drop) };
    tokio::select! { r = up => r, r = down => r }
}

#[cfg(test)]
pub mod testing {
    use super::*;
    use tokio_rustls::{server::TlsStream, TlsAcceptor};

    /// A CA and a certificate from it.
    pub struct Certs {
        /// PEM, as in the agent's config.
        pub ca: String,
        server: Arc<rustls::ServerConfig>,
    }

    impl Certs {
        pub fn new(host: &str) -> Self {
            let ca_key = rcgen::KeyPair::generate().unwrap();
            let mut ca = rcgen::CertificateParams::new(Vec::new()).unwrap();
            ca.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
            let ca_pem = ca.self_signed(&ca_key).unwrap().pem();
            let key = rcgen::KeyPair::generate().unwrap();
            let cert = rcgen::CertificateParams::new(vec![host.to_string()]).unwrap().signed_by(&key, &rcgen::Issuer::new(ca, ca_key)).unwrap();
            let key = rustls_pki_types::PrivateKeyDer::try_from(key.serialize_der()).unwrap();
            let server = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_no_client_auth()
                .with_single_cert(vec![cert.der().clone()], key)
                .unwrap();
            Self { ca: ca_pem, server: Arc::new(server) }
        }
    }

    /// Takes TLS and nothing else.
    pub struct TlsRelay {
        pub port: u16,
        listener: TcpListener,
        tls: TlsAcceptor,
    }

    impl TlsRelay {
        pub async fn bind(certs: &Certs) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            Self { port: listener.local_addr().unwrap().port(), listener, tls: certs.server.clone().into() }
        }

        /// The next connection: its first bytes on the wire, and the TLS in it.
        pub async fn accept(&self) -> ([u8; 6], std::io::Result<TlsStream<TcpStream>>) {
            let (tcp, _) = self.listener.accept().await.unwrap();
            let mut first = [0; 6];
            while tcp.peek(&mut first).await.unwrap() < first.len() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            (first, self.tls.accept(tcp).await)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{Certs, TlsRelay};
    use super::*;
    use tokio::io::AsyncReadExt;

    #[test]
    fn relay_addresses() {
        let at = |h: &str, p| Some((h.to_string(), p));
        assert_eq!(host_port("turn.example:443?transport=tcp"), at("turn.example", 443));
        assert_eq!(host_port("turn.example"), at("turn.example", 5349));
        assert_eq!(host_port("[2001:db8::1]:443"), at("2001:db8::1", 443));
        assert_eq!(host_port("[2001:db8::1]?transport=tcp"), at("2001:db8::1", 5349));
        for bad in ["", ":443", "turn.example:", "turn.example:x", "[::1", "[::1]443"] {
            assert_eq!(host_port(bad), None, "{bad}");
        }
    }

    fn forward(relay: &TlsRelay, host: &str, ca: Option<&str>) -> Forwarder {
        Forwarder::start(&format!("{host}:{}?transport=tcp", relay.port), crate::tls::client_config(ca).unwrap()).unwrap()
    }

    #[tokio::test]
    async fn carries_both_ways_and_closes() {
        let certs = Certs::new("localhost");
        let relay = TlsRelay::bind(&certs).await;
        let f = forward(&relay, "localhost", Some(&certs.ca));
        let mut local = TcpStream::connect(f.addr()).await.unwrap();
        let mut tls = relay.accept().await.1.unwrap();
        // The session is over, but its last words still get through.
        drop(f);
        let sent: Vec<u8> = (0..1_000_000u32).map(|i| (i * 7 + (i >> 8)) as u8).collect();
        let (mut up, mut down) = (vec![0; sent.len()], vec![0; sent.len()]);
        {
            let (mut lr, mut lw) = local.split();
            let (mut rr, mut rw) = tokio::io::split(&mut tls);
            let (a, b, c, d) = tokio::join!(lw.write_all(&sent), rr.read_exact(&mut up), rw.write_all(&sent), lr.read_exact(&mut down));
            (a.unwrap(), b.unwrap(), c.unwrap(), d.unwrap());
        }
        assert!(up == sent && down == sent);
        drop(local);
        assert_eq!(tls.read(&mut [0; 1]).await.unwrap(), 0, "the relay hears that it is over");
    }

    /// The relay gets no data, and libnice's connection closes.
    async fn refused(relay: &TlsRelay, f: &Forwarder) {
        let mut local = TcpStream::connect(f.addr()).await.unwrap();
        local.write_all(b"allocate").await.unwrap();
        let (_, tls) = relay.accept().await;
        if let Ok(mut tls) = tls {
            // TLS 1.3: the server is done before the client has judged it.
            assert!(!matches!(tls.read(&mut [0; 8]).await, Ok(n) if n > 0));
        }
        let end = tokio::time::timeout(Duration::from_secs(5), local.read(&mut [0; 1])).await.expect("still open");
        assert!(!matches!(end, Ok(n) if n > 0));
    }

    #[tokio::test]
    async fn refuses_wrong_certificates() {
        let certs = Certs::new("localhost");
        let relay = TlsRelay::bind(&certs).await;
        // From a CA nobody named, or another one than the service's.
        refused(&relay, &forward(&relay, "localhost", None)).await;
        refused(&relay, &forward(&relay, "localhost", Some(&Certs::new("localhost").ca))).await;
        // For another host.
        refused(&relay, &forward(&relay, "127.0.0.1", Some(&certs.ca))).await;
    }

    /// A long queue here would be delay the rate controller can't steer.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn little_piles_up_when_the_relay_is_stuck() {
        let certs = Certs::new("localhost");
        let relay = TlsRelay::bind(&certs).await;
        let f = forward(&relay, "localhost", Some(&certs.ca));
        let local = TcpStream::connect(f.addr()).await.unwrap();
        let _unread = relay.accept().await.1.unwrap();
        let mut taken = 0;
        for _ in 0..20 {
            while let Ok(n) = local.try_write(&[0; 1200]) {
                taken += n;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        // About 0.8 MB, most of it in flight; 7 MB without the limits.
        assert!(taken < 2_000_000, "{taken}");
    }
}
