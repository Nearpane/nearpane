// Share links: let someone without an account view one desktop for a while.
// The link is /s/<token>; whoever opens it gets a server pass for that desktop
// (signaling.service.ts), so it only works for desktops that accept passes
// (access "account"). Revoking one ends the sessions it opened.

import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { sha256 } from '../auth/auth.service.js';
import { PrismaService } from '../prisma.service.js';

export const SHARE_TOKEN_RE = /^rds_[A-Za-z0-9_-]{32}$/;
/** Allowed lifetimes, hours. */
export const SHARE_HOURS = [1, 8, 24, 24 * 7] as const;

@Injectable()
export class SharesService {
  constructor(private readonly db: PrismaService) {}

  async create(deviceId: string, createdBy: string, label: string, hours: number) {
    const token = `rds_${randomBytes(24).toString('base64url')}`;
    const share = await this.db.share.create({
      data: { tokenHash: sha256(token), deviceId, label, createdBy, expiresAt: new Date(Date.now() + hours * 3600_000) },
      select: { id: true, label: true, expiresAt: true },
    });
    return { ...share, token };
  }

  /** Live and recently ended links for a desktop, newest first. */
  list(deviceId: string) {
    return this.db.share.findMany({
      where: { deviceId, expiresAt: { gt: new Date(Date.now() - 7 * 86_400_000) } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        label: true,
        createdAt: true,
        expiresAt: true,
        revokedAt: true,
        creator: { select: { email: true } },
        _count: { select: { connections: true } },
      },
    });
  }

  /** The share a token stands for, if it's still valid. */
  async resolve(token: string) {
    if (!SHARE_TOKEN_RE.test(token)) return null;
    const s = await this.db.share.findUnique({
      where: { tokenHash: sha256(token) },
      select: { id: true, deviceId: true, label: true, expiresAt: true, revokedAt: true },
    });
    return s && !s.revokedAt && s.expiresAt > new Date() ? s : null;
  }

  async revoke(deviceId: string, id: string) {
    const r = await this.db.share.updateMany({ where: { id, deviceId, revokedAt: null }, data: { revokedAt: new Date() } });
    return r.count > 0;
  }
}
