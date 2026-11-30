// Regenerates pass-vector.json: a connect pass signed exactly like
// apps/server/src/signaling/passes.ts, with a fixed test key, so every agent
// (Rust, Android) can check its pass verification against the same bytes.
//   node packages/protocol/scripts/pass-vector.mjs > packages/protocol/pass-vector.json
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';

// PKCS#8 DER prefix for a raw Ed25519 seed. Test key only: seed = 1..32.
const seed = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
const privateKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
const serverKey = createPublicKey(privateKey).export({ format: 'jwk' }).x;

const deviceId = 'vectorDevice01';
const sid = '00000000-0000-4000-8000-000000000001';
const sessionKey = Buffer.alloc(32, 9).toString('base64url');
const now = 1_800_000_000;
const body = Buffer.from(JSON.stringify({ v: 1, d: deviceId, s: sid, k: sessionKey, e: now + 120, u: 'user@example.com' })).toString('base64url');
const sig = sign(null, Buffer.from(`rdesk-pass-v1.${body}`), privateKey).toString('base64url');

console.log(JSON.stringify({ serverKey, deviceId, sid, now, pass: `${body}.${sig}`, sessionKey, user: 'user@example.com' }, null, 2));
