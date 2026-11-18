//! End-to-end auth, mirroring `web/protocol.js`.
//!
//! MAC(label, sid, data) = base64url(HMAC-SHA256(key, "{label}|{sid}|{data}"))

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

pub fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn unb64(s: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).ok()
}

pub fn random_b64(n: usize) -> String {
    let mut buf = vec![0u8; n];
    rand::thread_rng().fill_bytes(&mut buf);
    b64(&buf)
}

fn hmac_for(key: &[u8], label: &str, sid: &str, data: &str) -> HmacSha256 {
    let mut m = HmacSha256::new_from_slice(key).expect("HMAC accepts any key length");
    m.update(label.as_bytes());
    m.update(b"|");
    m.update(sid.as_bytes());
    m.update(b"|");
    m.update(data.as_bytes());
    m
}

pub fn mac(key: &[u8], label: &str, sid: &str, data: &str) -> String {
    b64(&hmac_for(key, label, sid, data).finalize().into_bytes())
}

/// Constant-time check (`verify_slice` compares in constant time).
pub fn verify(key: &[u8], label: &str, sid: &str, data: &str, mac_b64: &str) -> bool {
    match unb64(mac_b64) {
        Some(sig) => hmac_for(key, label, sid, data).verify_slice(&sig).is_ok(),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_tamper() {
        let key = [7u8; 32];
        let m = mac(&key, "client", "sid-1", "nonce");
        assert!(verify(&key, "client", "sid-1", "nonce", &m));
        assert!(!verify(&key, "client", "sid-2", "nonce", &m));
        assert!(!verify(&key, "agent", "sid-1", "nonce", &m));
        assert!(!verify(&[8u8; 32], "client", "sid-1", "nonce", &m));
        assert!(!verify(&key, "client", "sid-1", "nonce", "!!notbase64"));
    }

    /// Vector computed with WebCrypto by web/protocol.js keeps both sides in sync.
    #[test]
    fn matches_js_vector() {
        let key = [0u8; 32];
        assert_eq!(mac(&key, "client", "sid", "nonce"), include_str!("../../signal/test/vector.txt").trim());
    }
}
