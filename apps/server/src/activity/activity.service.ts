// The workspace activity log (who did what) and its retention, together with
// desktop connection history (connections table, written by signaling).

import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma.service.js';

/** What gets logged. data holds the details each kind needs to be shown. */
export type ActivityKind =
  | 'device.added'
  | 'device.removed'
  | 'device.moved'
  | 'device.renamed'
  | 'device.settings'
  | 'device.tags'
  | 'device.update'
  | 'device.action'
  | 'session.disconnected'
  | 'share.created'
  | 'share.revoked'
  | 'member.invited'
  | 'member.joined'
  | 'member.role'
  | 'member.removed'
  | 'member.left'
  | 'invite.revoked'
  | 'workspace.renamed'
  | 'workspace.relay'
  | 'workspace.plan';

/** History older than this is deleted. */
const KEEP_DAYS = 180;

@Injectable()
export class ActivityService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('activity');
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    const prune = () => this.prune().catch((e) => this.log.warn(`pruning: ${e}`));
    void prune();
    this.timer = setInterval(prune, 24 * 3600_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async prune() {
    const before = new Date(Date.now() - KEEP_DAYS * 86_400_000);
    await this.db.activity.deleteMany({ where: { at: { lt: before } } });
    await this.db.connection.deleteMany({ where: { startedAt: { lt: before } } });
    await this.db.share.deleteMany({ where: { expiresAt: { lt: before } } });
  }

  /** Log an event; never fails the request that caused it. */
  async record(workspaceId: string | null | undefined, actorId: string | null, kind: ActivityKind, deviceId?: string | null, data: object = {}) {
    if (!workspaceId) return;
    await this.db.activity
      .create({ data: { workspaceId, actorId, kind, deviceId: deviceId ?? null, data } })
      .catch((e) => this.log.warn(`logging ${kind}: ${e}`));
  }

  /** Newest first, `limit` at a time; `before` = the id of the last one already shown. */
  async list(workspaceId: string, before?: bigint, limit = 50) {
    const rows = await this.db.activity.findMany({
      where: { workspaceId, ...(before ? { id: { lt: before } } : {}) },
      orderBy: { id: 'desc' },
      take: limit,
      select: { id: true, kind: true, deviceId: true, data: true, at: true, actor: { select: { email: true } } },
    });
    // Desktop names as they are now (removed ones keep the name logged in data).
    const ids = [...new Set(rows.map((r) => r.deviceId).filter((d): d is string => !!d))];
    const devices = await this.db.device.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, info: true } });
    const names = new Map(devices.map((d) => [d.id, d.name || (d.info as { hostname?: string }).hostname || d.id]));
    return rows.map((r) => ({
      id: r.id.toString(),
      kind: r.kind,
      actor: r.actor?.email ?? null,
      device: r.deviceId ? { id: r.deviceId, name: names.get(r.deviceId) ?? (r.data as { name?: string }).name ?? r.deviceId } : null,
      data: r.data,
      at: r.at,
    }));
  }
}
