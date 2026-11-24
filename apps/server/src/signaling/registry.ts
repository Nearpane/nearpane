// Which agent owns which device id. Trust on first use: device ids are random
// and only shared after the agent has registered, so the rightful agent is
// the first to claim its id. The database keeps a SHA-256 of the agent's
// registration secret.

import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { CONFIG, type Config } from '../config.js';
import { PrismaService } from '../prisma.service.js';

export const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** An id no account owns and nobody has used for this long is released (the agent is gone). */
const CLAIM_TTL_DAYS = 180;

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');

@Injectable()
export class DeviceRegistry implements OnModuleInit {
  private readonly log = new Logger('registry');

  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  async onModuleInit() {
    await this.importStateFile();
  }

  /** True if `secret` may register `id` (claiming it if it's free). */
  async claim(id: string, secret: string): Promise<boolean> {
    const h = hash(secret);
    // Claim a new id, or take over an abandoned one (never one in a workspace).
    const taken = await this.db.$queryRaw<{ id: string }[]>`
      insert into devices (id, register_hash) values (${id}, ${h})
      on conflict (id) do update set register_hash = excluded.register_hash, last_seen = now(), info = '{}'
        where devices.workspace_id is null and devices.last_seen < now() - ${CLAIM_TTL_DAYS} * interval '1 day'
      returning id`;
    if (taken.length) return true;
    const cur = await this.db.device.findUnique({ where: { id }, select: { registerHash: true } });
    if (!cur || !timingSafeEqual(Buffer.from(cur.registerHash, 'hex'), Buffer.from(h, 'hex'))) return false;
    await this.db.device.update({ where: { id }, data: { lastSeen: new Date() } });
    return true;
  }

  /** One-time import of device claims from the old JSON state file. */
  private async importStateFile() {
    const file = this.cfg.stateFile;
    if (!file || !existsSync(file)) return;
    const claims = Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, { h?: string; seen?: number }>);
    for (const [id, c] of claims) {
      if (!DEVICE_ID_RE.test(id) || typeof c?.h !== 'string') continue;
      await this.db.device.createMany({
        data: [{ id, registerHash: c.h, lastSeen: new Date(c.seen ?? Date.now()) }],
        skipDuplicates: true,
      });
    }
    renameSync(file, `${file}.imported`);
    this.log.log(`imported ${claims.length} device claims from ${file} into the database`);
  }
}
