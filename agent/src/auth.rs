//! End-to-end auth, mirroring `packages/protocol` (TypeScript, browser side).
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

/// A connect pass the server signed for a logged-in user (apps/server/src/signaling/passes.ts).
pub struct Pass {
    /// HMAC key for this session's handshake, in place of the device key.
    pub session_key: Vec<u8>,
    /// Who it was issued to, for the log.
    pub user: String,
}

/// How long past its expiry a pass is still taken (clock differences).
const PASS_SKEW_S: u64 = 60;

/// Check a pass: signed by `server_key` (raw Ed25519, base64url), for this
/// device and session, and not expired.
pub fn verify_pass(server_key: &str, pass: &str, device_id: &str, sid: &str, now_unix: u64) -> Result<Pass, &'static str> {
    #[derive(serde::Deserialize)]
    struct Body {
        v: u32,
        d: String,
        s: String,
        k: String,
        e: u64,
        #[serde(default)]
        u: String,
    }
    let (body_b64, sig_b64) = pass.split_once('.').ok_or("malformed pass")?;
    let key = unb64(server_key).ok_or("bad server key")?;
    let sig = unb64(sig_b64).ok_or("malformed pass")?;
    let signed = format!("rdesk-pass-v1.{body_b64}");
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, &key)
        .verify(signed.as_bytes(), &sig)
        .map_err(|_| "bad signature")?;
    let body: Body = serde_json::from_slice(&unb64(body_b64).ok_or("malformed pass")?).map_err(|_| "malformed pass")?;
    if body.v != 1 {
        return Err("unknown pass version");
    }
    if body.d != device_id || body.s != sid {
        return Err("pass is for another device or session");
    }
    if body.e + PASS_SKEW_S < now_unix {
        return Err("pass expired");
    }
    let session_key = unb64(&body.k).filter(|k| k.len() == 32).ok_or("malformed pass")?;
    Ok(Pass { session_key, user: body.u })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passes_are_checked() {
        use ring::signature::{Ed25519KeyPair, KeyPair};
        let rng = ring::rand::SystemRandom::new();
        let kp = Ed25519KeyPair::from_pkcs8(Ed25519KeyPair::generate_pkcs8(&rng).unwrap().as_ref()).unwrap();
        let server_key = b64(kp.public_key().as_ref());
        let make = |kp: &Ed25519KeyPair, d: &str, s: &str, e: u64| {
            let body = b64(serde_json::json!({ "v": 1, "d": d, "s": s, "k": b64(&[9u8; 32]), "e": e, "u": "a@b.c" }).to_string().as_bytes());
            format!("{body}.{}", b64(kp.sign(format!("rdesk-pass-v1.{body}").as_bytes()).as_ref()))
        };
        let now = 1_000_000;
        let ok = verify_pass(&server_key, &make(&kp, "dev", "sid", now + 60), "dev", "sid", now).unwrap();
        assert_eq!((ok.session_key, ok.user.as_str()), (vec![9u8; 32], "a@b.c"));
        assert_eq!(verify_pass(&server_key, &make(&kp, "dev", "sid", now + 60), "other", "sid", now).err(), Some("pass is for another device or session"));
        assert_eq!(verify_pass(&server_key, &make(&kp, "dev", "sid", now + 60), "dev", "sid2", now).err(), Some("pass is for another device or session"));
        assert_eq!(verify_pass(&server_key, &make(&kp, "dev", "sid", now - 120), "dev", "sid", now).err(), Some("pass expired"));
        let other = Ed25519KeyPair::from_pkcs8(Ed25519KeyPair::generate_pkcs8(&rng).unwrap().as_ref()).unwrap();
        assert_eq!(verify_pass(&server_key, &make(&other, "dev", "sid", now + 60), "dev", "sid", now).err(), Some("bad signature"));
        // Tampering with the body breaks the signature.
        let p = make(&kp, "dev", "sid", now + 60);
        let (body, sig) = p.split_once('.').unwrap();
        let mut forged = String::from_utf8(unb64(body).unwrap()).unwrap();
        forged = forged.replace("a@b.c", "x@y.z");
        assert_eq!(verify_pass(&server_key, &format!("{}.{sig}", b64(forged.as_bytes())), "dev", "sid", now).err(), Some("bad signature"));
    }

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

    /// A pass signed like the server does (packages/protocol/scripts/pass-vector.mjs);
    /// the Android agent checks the same file.
    #[test]
    fn matches_pass_vector() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../packages/protocol/pass-vector.json")).unwrap();
        let s = |k: &str| v[k].as_str().unwrap().to_string();
        let now = v["now"].as_u64().unwrap();
        let p = verify_pass(&s("serverKey"), &s("pass"), &s("deviceId"), &s("sid"), now).unwrap();
        assert_eq!((b64(&p.session_key), p.user), (s("sessionKey"), s("user")));
        assert_eq!(verify_pass(&s("serverKey"), &s("pass"), &s("deviceId"), &s("sid"), now + 1000).err(), Some("pass expired"));
    }

    /// Vector computed with WebCrypto by packages/protocol keeps both sides in sync.
    #[test]
    fn matches_js_vector() {
        let key = [0u8; 32];
        assert_eq!(mac(&key, "client", "sid", "nonce"), include_str!("../../packages/protocol/test-vector.txt").trim());
    }
}
