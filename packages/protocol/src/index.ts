// rdesk end-to-end auth protocol (browser side; also used by the server tests).
//
// Every device has a 32-byte secret key. The signaling server never sees it:
// it travels only in the link's #fragment. Both sides prove knowledge of the
// key, and the SDP (which carries the DTLS fingerprint) is MACed, so the relay
// cannot man-in-the-middle the media.
//
//   client -> agent   hello      { cnonce, pass? }
//   agent  -> client  challenge  { nonce, proof = MAC("agent",  sid, cnonce) }
//   client -> agent   auth       { mac   = MAC("client", sid, nonce) }
//   agent  -> client  offer      { sdp,   mac = MAC("offer",  sid, sdp) }
//   client -> agent   answer     { sdp,   mac = MAC("answer", sid, sdp) }
//   both              ice        { candidate, sdpMLineIndex }   (not MACed:
//                                 a forged candidate can't pass DTLS)
//
// MAC(label, sid, data) = base64url(HMAC-SHA256(key, `${label}|${sid}|${data}`))
//
// Desktops in an account also accept a server-signed pass in `hello`; the
// handshake then uses the session key that came with the pass instead of the
// device key (apps/server/src/signaling/passes.ts).
// The Rust agent implements the same thing in agent/src/auth.rs.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

export function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(str: string): Uint8Array<ArrayBuffer> {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomNonce(n = 16): string {
  return b64urlEncode(globalThis.crypto.getRandomValues(new Uint8Array(n)));
}

/** Import a raw 32-byte key (base64url) as an HMAC-SHA256 key. */
export async function importDeviceKey(keyB64: string): Promise<CryptoKey> {
  const raw = b64urlDecode(keyB64);
  if (raw.length !== 32) throw new Error('device key must be 32 bytes');
  return subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

const payload = (label: string, sid: string, data: string) => enc.encode(`${label}|${sid}|${data}`);

export async function mac(key: CryptoKey, label: string, sid: string, data: string): Promise<string> {
  return b64urlEncode(new Uint8Array(await subtle.sign('HMAC', key, payload(label, sid, data))));
}

/** Constant-time verification (WebCrypto's verify does the comparison). */
export async function verifyMac(key: CryptoKey, label: string, sid: string, data: string, macB64: string): Promise<boolean> {
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = b64urlDecode(macB64);
  } catch {
    return false;
  }
  return subtle.verify('HMAC', key, sig, payload(label, sid, data));
}

export const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Parse a connect link: https://host/c/<deviceId>#k=<key> */
export function parseConnectLocation(loc: { pathname: string; hash: string }): { deviceId: string; key: string } | null {
  const m = loc.pathname.match(/^\/c\/([A-Za-z0-9_-]{8,64})\/?$/);
  const key = new URLSearchParams(loc.hash.slice(1)).get('k');
  if (!m || !key) return null;
  return { deviceId: m[1], key };
}
