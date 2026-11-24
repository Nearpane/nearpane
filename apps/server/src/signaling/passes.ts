// Connect passes: how a logged-in user reaches a desktop without its key.
//
// A desktop added to an account trusts this server's Ed25519 public key
// (received when it enrolled). When a logged-in member of the desktop's
// workspace opens a browser session, the server signs a pass naming the
// device, the session id, an expiry and a fresh random session key, and gives
// the browser both the pass and the session key. The browser presents the
// pass in `hello`; the agent checks the signature, device, session and expiry,
// then runs the usual challenge/MAC handshake keyed with the session key
// instead of the device key (packages/protocol).
//
// So in this mode the server can let people in, which is what "server
// authorizes" means. Desktops set to link-only ignore passes: only the
// device key from the link works, and the server can't get in.
//
//   pass = base64url(JSON {v:1, d: deviceId, s: sid, k: sessionKey, e: expiry (unix s), u: email})
//          + "." + base64url(Ed25519 signature over "rdesk-pass-v1." + first part)

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';
import { PrismaService } from '../prisma.service.js';

const KEY_NAME = 'pass_signing_key';
const PASS_TTL_S = 120; // only needs to last until the agent checks it

@Injectable()
export class PassService implements OnModuleInit {
  private privateKey!: KeyObject;
  /** Raw 32-byte public key, base64url: what agents pin. */
  publicKey = '';

  constructor(private readonly db: PrismaService) {}

  /** Load the signing key, creating it on first start. */
  async onModuleInit() {
    let row = await this.db.serverSecret.findUnique({ where: { name: KEY_NAME } });
    if (!row) {
      const { privateKey } = generateKeyPairSync('ed25519');
      const value = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
      await this.db.serverSecret.createMany({ data: [{ name: KEY_NAME, value }], skipDuplicates: true });
      row = await this.db.serverSecret.findUniqueOrThrow({ where: { name: KEY_NAME } });
    }
    this.privateKey = createPrivateKey({ key: Buffer.from(row.value, 'base64'), format: 'der', type: 'pkcs8' });
    this.publicKey = createPublicKey(this.privateKey).export({ format: 'jwk' }).x!;
  }

  issue({ deviceId, sid, email }: { deviceId: string; sid: string; email: string }, now = Date.now()) {
    const sessionKey = randomBytes(32).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({ v: 1, d: deviceId, s: sid, k: sessionKey, e: Math.floor(now / 1000) + PASS_TTL_S, u: email }),
    ).toString('base64url');
    const sig = sign(null, Buffer.from(`rdesk-pass-v1.${body}`), this.privateKey).toString('base64url');
    return { pass: `${body}.${sig}`, sessionKey };
  }
}
