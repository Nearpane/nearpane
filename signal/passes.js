// Connect passes: how a logged-in user reaches a desktop without its key.
//
// A desktop added to an account trusts this server's Ed25519 public key
// (received when it enrolled). When a logged-in member of the desktop's
// workspace opens a browser session, the server signs a pass naming the
// device, the session id, an expiry and a fresh random session key, and gives
// the browser both the pass and the session key. The browser presents the
// pass in `hello`; the agent checks the signature, device, session and expiry,
// then runs the usual challenge/MAC handshake keyed with the session key
// instead of the device key (see web/protocol.js).
//
// So in this mode the server can let people in, which is what "server
// authorizes" means. Desktops set to link-only ignore passes: only the
// device key from the link works, and the server can't get in.
//
//   pass = base64url(JSON {v:1, d: deviceId, s: sid, k: sessionKey, e: expiry (unix s), u: email})
//          + "." + base64url(Ed25519 signature over "rdesk-pass-v1." + first part)

import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const KEY_NAME = 'pass_signing_key';
const PASS_TTL_S = 120; // only needs to last until the agent checks it

/** The server's signing key, created on first use. */
export async function loadSigningKey(db) {
  const { rows } = await db.query('select value from server_secrets where name = $1', [KEY_NAME]);
  let pkcs8 = rows[0]?.value;
  if (!pkcs8) {
    const { privateKey } = generateKeyPairSync('ed25519');
    const fresh = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    await db.query('insert into server_secrets (name, value) values ($1, $2) on conflict (name) do nothing', [KEY_NAME, fresh]);
    pkcs8 = (await db.query('select value from server_secrets where name = $1', [KEY_NAME])).rows[0].value;
  }
  const privateKey = createPrivateKey({ key: Buffer.from(pkcs8, 'base64'), format: 'der', type: 'pkcs8' });
  // Raw 32-byte public key, base64url: what agents pin.
  const publicKey = createPublicKey(privateKey).export({ format: 'jwk' }).x;
  return { privateKey, publicKey };
}

export function issuePass(signing, { deviceId, sid, email }, now = Date.now()) {
  const sessionKey = randomBytes(32).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({ v: 1, d: deviceId, s: sid, k: sessionKey, e: Math.floor(now / 1000) + PASS_TTL_S, u: email }),
  ).toString('base64url');
  const sig = sign(null, Buffer.from(`rdesk-pass-v1.${body}`), signing.privateKey).toString('base64url');
  return { pass: `${body}.${sig}`, sessionKey };
}
