//! What the signaling server's ICE servers are for: finding this machine's
//! address as seen from outside (STUN, here) and relays (TURN, `relay.rs`),
//! for the str0m transport.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::UdpSocket;

/// How a relay is reached.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Via {
    Udp,
    Tcp,
    Tls,
}

impl Via {
    pub fn name(self) -> &'static str {
        match self {
            Self::Udp => "udp",
            Self::Tcp => "tcp",
            Self::Tls => "tls",
        }
    }
}

/// One address of a STUN or TURN server (`stun:host`, `turns:host:443?transport=tcp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Url {
    /// A name or an address (IPv6 without its brackets).
    pub host: String,
    pub port: u16,
    /// None: STUN.
    pub relay: Option<Via>,
}

impl Url {
    /// None for what we don't speak (STUN over TLS, TURN over DTLS).
    pub fn parse(s: &str) -> Option<Self> {
        let (scheme, rest) = s.trim().split_once(':')?;
        let (addr, query) = rest.split_once('?').unwrap_or((rest, ""));
        let transport = query.split('&').find_map(|q| q.strip_prefix("transport="));
        let relay = match (scheme.to_ascii_lowercase().as_str(), transport.map(str::to_ascii_lowercase).as_deref()) {
            ("stun", None | Some("udp")) => None,
            ("turn", None | Some("udp")) => Some(Via::Udp),
            ("turn", Some("tcp")) => Some(Via::Tcp),
            ("turns", None | Some("tcp")) => Some(Via::Tls),
            _ => return None,
        };
        let (host, port) = match addr.strip_prefix('[') {
            Some(v6) => {
                let (host, port) = v6.split_once(']')?;
                (host, port.strip_prefix(':'))
            }
            None => addr.rsplit_once(':').map_or((addr, None), |(h, p)| (h, Some(p))),
        };
        let port = match port {
            Some(p) => p.parse().ok()?,
            None if relay == Some(Via::Tls) => 5349,
            None => 3478,
        };
        (!host.is_empty()).then(|| Self { host: host.into(), port, relay })
    }
}

#[derive(Debug, Clone)]
pub struct Server {
    pub url: Url,
    pub username: String,
    pub password: String,
}

/// Most addresses tried of one server.
const MAX_ADDRESSES: usize = 4;

/// The server's addresses, one per IP family first (so that the second try is
/// the other family).
pub async fn resolve(url: &Url) -> std::io::Result<Vec<SocketAddr>> {
    let all: Vec<SocketAddr> = tokio::net::lookup_host((url.host.as_str(), url.port)).await?.collect();
    Ok(alternate(all))
}

fn alternate(all: Vec<SocketAddr>) -> Vec<SocketAddr> {
    let Some(first) = all.first().map(SocketAddr::is_ipv4) else { return all };
    let (same, other): (Vec<_>, Vec<_>) = all.into_iter().partition(|a| a.is_ipv4() == first);
    let (mut same, mut other) = (same.into_iter(), other.into_iter());
    let mut out = Vec::new();
    loop {
        let pair = [same.next(), other.next()];
        if pair == [None, None] || out.len() >= MAX_ADDRESSES {
            out.truncate(MAX_ADDRESSES);
            return out;
        }
        out.extend(pair.into_iter().flatten());
    }
}

const COOKIE: [u8; 4] = [0x21, 0x12, 0xa4, 0x42];

/// The STUN requests out, by transaction id: which socket asked.
#[derive(Clone, Default)]
pub struct Asked(Arc<Mutex<HashMap<[u8; 12], SocketAddr>>>);

impl Asked {
    /// Ask `server` from every socket of its IP family how it sees us. The
    /// answers come in among the socket's other packets: see `answer`.
    pub async fn ask(self, url: Url, socks: Vec<(SocketAddr, Arc<UdpSocket>)>) {
        let addrs = match resolve(&url).await {
            Ok(a) => a,
            Err(e) => return tracing::debug!("STUN server {}: {e}", url.host),
        };
        let mut open = Vec::new();
        for (base, sock) in &socks {
            // One server address per family will do.
            if let Some(server) = addrs.iter().find(|a| a.is_ipv4() == base.is_ipv4()) {
                let id: [u8; 12] = rand::random();
                self.0.lock().unwrap().insert(id, *base);
                open.push((id, *server, sock.clone()));
            }
        }
        for wait in [250, 500, 1000, 2000, 4000] {
            for (id, server, sock) in &open {
                if self.0.lock().unwrap().contains_key(id) {
                    let _ = sock.send_to(&request(id), *server).await;
                }
            }
            tokio::time::sleep(Duration::from_millis(wait)).await;
        }
        for (id, ..) in &open {
            self.0.lock().unwrap().remove(id);
        }
    }

    /// If `data` answers one of our requests: which socket's, and its address
    /// as the server sees it.
    pub fn answer(&self, data: &[u8]) -> Option<(SocketAddr, SocketAddr)> {
        if data.len() < 20 || data[..2] != [1, 1] || data[4..8] != COOKIE {
            return None;
        }
        let id: [u8; 12] = data[8..20].try_into().ok()?;
        let base = self.0.lock().unwrap().remove(&id)?;
        Some((base, mapped(data)?))
    }
}

/// A binding request without attributes.
fn request(id: &[u8; 12]) -> [u8; 20] {
    let mut m = [0; 20];
    m[1] = 1;
    m[4..8].copy_from_slice(&COOKIE);
    m[8..].copy_from_slice(id);
    m
}

/// XOR-MAPPED-ADDRESS of a binding response.
fn mapped(msg: &[u8]) -> Option<SocketAddr> {
    let mut rest = msg.get(20..)?;
    loop {
        let kind = u16::from_be_bytes(rest.get(..2)?.try_into().ok()?);
        let len = u16::from_be_bytes(rest.get(2..4)?.try_into().ok()?) as usize;
        let value = rest.get(4..4 + len)?;
        if kind == 0x0020 {
            // The address is XORed with the cookie and the transaction id.
            let plain = |from: &[u8]| -> Vec<u8> { from.iter().zip(&msg[4..20]).map(|(a, b)| a ^ b).collect() };
            let port = u16::from_be_bytes(plain(value.get(2..4)?).try_into().ok()?);
            return match value.get(1)? {
                1 => Some((<[u8; 4]>::try_from(plain(value.get(4..8)?)).ok()?, port).into()),
                2 => Some((<[u8; 16]>::try_from(plain(value.get(4..20)?)).ok()?, port).into()),
                _ => None,
            };
        }
        rest = rest.get(4 + len.next_multiple_of(4)..)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_urls() {
        let u = |s| Url::parse(s).map(|u| (u.host, u.port, u.relay));
        let is = |h: &str, p, r| Some((h.to_string(), p, r));
        assert_eq!(u("stun:stun.example.com:19302"), is("stun.example.com", 19302, None));
        assert_eq!(u("turn:t.example.com"), is("t.example.com", 3478, Some(Via::Udp)));
        assert_eq!(u("turn:t.example.com:3478?transport=udp"), is("t.example.com", 3478, Some(Via::Udp)));
        assert_eq!(u("turn:1.2.3.4:80?transport=tcp"), is("1.2.3.4", 80, Some(Via::Tcp)));
        assert_eq!(u("turns:t.example.com:443?transport=tcp"), is("t.example.com", 443, Some(Via::Tls)));
        assert_eq!(u("turns:[2001:db8::1]"), is("2001:db8::1", 5349, Some(Via::Tls)));
        assert_eq!(u("turn:[::1]:3479"), is("::1", 3479, Some(Via::Udp)));
        for bad in ["turns:x?transport=udp", "stuns:x", "http://x", "turn:", "turn:x:nope", "turn:[::1", ""] {
            assert_eq!(u(bad), None, "{bad}");
        }
    }

    #[test]
    fn addresses_alternate_between_families() {
        let a = |s: &str| s.parse::<SocketAddr>().unwrap();
        let v = vec![a("[::1]:1"), a("[::2]:1"), a("[::3]:1"), a("1.1.1.1:1"), a("1.1.1.2:1")];
        assert_eq!(alternate(v), [a("[::1]:1"), a("1.1.1.1:1"), a("[::2]:1"), a("1.1.1.2:1")]);
        assert!(alternate(vec![]).is_empty());
    }

    #[test]
    fn stun_answers() {
        let id = *b"\xb7\xe7\xa7\x01\xbc\x34\xd6\x86\xfa\x87\xdf\xae"; // RFC 5769
        let msg = |attrs: &[u8]| [&[1, 1, 0, attrs.len() as u8][..], &COOKIE, &id, attrs].concat();
        let base: SocketAddr = "10.0.0.5:4000".parse().unwrap();
        let asked = Asked::default();
        let pend = || asked.0.lock().unwrap().insert(id, base);
        pend();
        // An attribute to skip first (3 bytes, padded to 4).
        let v4 = msg(&[0x80, 0x22, 0, 3, 1, 2, 3, 0, 0, 0x20, 0, 8, 0, 1, 0xa1, 0x47, 0xe1, 0x12, 0xa6, 0x43]);
        assert_eq!(asked.answer(&v4), Some((base, "192.0.2.1:32853".parse().unwrap())));
        assert_eq!(asked.answer(&v4), None, "not asked, or answered before");
        pend();
        let v6 = msg(&[
            0, 0x20, 0, 0x14, 0, 2, 0xa1, 0x47, 1, 0x13, 0xa9, 0xfa, 0xa5, 0xd3, 0xf1, 0x79, 0xbc, 0x25, 0xf4, 0xb5, 0xbe, 0xd2, 0xb9, 0xd9,
        ]);
        assert_eq!(asked.answer(&v6), Some((base, "[2001:db8:1234:5678:11:2233:4455:6677]:32853".parse().unwrap())));
        for cut in 0..v4.len() {
            pend();
            assert_eq!(asked.answer(&v4[..cut]), None); // no panic either
        }
    }
}
