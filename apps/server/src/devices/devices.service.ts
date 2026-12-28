import { BadRequestException, ConflictException, ForbiddenException, GatewayTimeoutException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ActivityService } from '../activity/activity.service.js';
import { sha256 } from '../auth/auth.service.js';
import { PlansService } from '../plans/plans.service.js';
import { PrismaService } from '../prisma.service.js';
import { AgentHub, type AgentInfo } from '../signaling/agent-hub.js';
import { UpdatesService } from '../updates/updates.service.js';
import { atLeast, type Role, WorkspacesService } from '../workspaces/workspaces.service.js';
import { cleanSettings, SETTINGS, type Settings } from './settings.js';
import { SHARE_HOURS, SharesService } from './shares.service.js';

const ENROLL_TOKEN_MINUTES = 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Remote actions the dashboard offers; the agent says which it can do (info.actions). */
export const ACTIONS = ['restart-agent', 'lock', 'message', 'reboot'] as const;
export type Action = (typeof ACTIONS)[number];

/** Tags: trimmed, lowercased, unique, at most 10 of up to 30 characters. */
export function cleanTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const tags = input
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.trim().toLowerCase().replace(/\s+/g, '-').slice(0, 30))
    .filter(Boolean);
  return [...new Set(tags)].slice(0, 10);
}

@Injectable()
export class DevicesService {
  constructor(
    private readonly db: PrismaService,
    private readonly hub: AgentHub,
    private readonly workspaces: WorkspacesService,
    private readonly updates: UpdatesService,
    private readonly activity: ActivityService,
    private readonly shares: SharesService,
    private readonly plans: PlansService,
  ) {}

  /** Desktops in the user's workspaces (or one of them), with live status and the user's role there. */
  async list(userId: string, workspaceId?: string) {
    const rows = await this.db.device.findMany({
      where: { workspace: { members: { some: { userId } } }, ...(workspaceId ? { workspaceId } : {}) },
      select: {
        id: true,
        name: true,
        info: true,
        settings: true,
        tags: true,
        thumbnailAt: true,
        lastSeen: true,
        workspace: { select: { id: true, name: true, members: { where: { userId }, select: { role: true } } } },
      },
    });
    return rows
      .map((d) => {
        const info = d.info as AgentInfo;
        const { members, ...workspace } = d.workspace!;
        return {
          id: d.id,
          name: d.name || info.hostname || d.id,
          workspace,
          /** Your role where the desktop is: members connect, admins and owners also manage it. */
          role: members[0].role as Role,
          info,
          settings: d.settings as Settings,
          tags: d.tags,
          /** When the screen preview was taken (null: none); /api/devices/:id/thumbnail. */
          thumbnailAt: d.thumbnailAt,
          lastSeen: d.lastSeen,
          ...this.hub.live(d.id),
          update: this.updateFor(info),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** One desktop the user can see (404 otherwise). */
  async get(userId: string, id: string) {
    const d = (await this.list(userId)).find((x) => x.id === id);
    if (!d) throw new NotFoundException('No such desktop');
    return d;
  }

  /** The release offered to this desktop, and whether it's newer than what it runs. */
  private updateFor(info: AgentInfo) {
    const latest = this.updates.latest(info.platform);
    return { latest, available: !!latest && !!info.build && latest.build > info.build };
  }

  /** Ask the agent to look for an update now (and install it once nobody is connected). */
  async requestUpdate(user: { id: string }, id: string) {
    const ws = await this.mustManage(user.id, id);
    this.mustBeOnline(id);
    this.hub.notify(id, { type: 'update' });
    await this.activity.record(ws, user.id, 'device.update', id);
  }

  async canAccess(userId: string, deviceId: string) {
    const n = await this.db.device.count({ where: { id: deviceId, workspace: { members: { some: { userId } } } } });
    return n > 0;
  }

  private async mustSee(userId: string, deviceId: string) {
    if (!(await this.canAccess(userId, deviceId))) throw new NotFoundException('No such desktop');
  }

  /** The device's workspace, if the user may manage it there (admin+); 404/403 otherwise. */
  private async mustManage(userId: string, deviceId: string) {
    const d = await this.db.device.findUnique({ where: { id: deviceId }, select: { workspaceId: true } });
    const role = d?.workspaceId ? await this.workspaces.role(userId, d.workspaceId) : null;
    if (!role) throw new NotFoundException('No such desktop');
    if (!atLeast(role, 'admin')) throw new ForbiddenException('Only admins and owners can change desktops');
    return d!.workspaceId!;
  }

  private mustBeOnline(id: string) {
    if (!this.hub.live(id).online) throw new ConflictException('The desktop is offline');
  }

  async update(userId: string, id: string, body: { name?: unknown; settings?: unknown; clear?: unknown; tags?: unknown }) {
    const ws = await this.mustManage(userId, id);
    const cur = await this.db.device.findUniqueOrThrow({ where: { id }, select: { name: true, settings: true, tags: true, info: true } });
    if (typeof body.name === 'string') {
      const name = body.name.trim().slice(0, 80) || null;
      if (name !== cur.name) {
        await this.db.device.update({ where: { id }, data: { name } });
        await this.activity.record(ws, userId, 'device.renamed', id, { from: cur.name || (cur.info as AgentInfo).hostname || id, to: name });
      }
    }
    if (body.tags !== undefined) {
      const tags = cleanTags(body.tags);
      if (tags.join() !== cur.tags.join()) {
        await this.db.device.update({ where: { id }, data: { tags } });
        await this.activity.record(ws, userId, 'device.tags', id, { tags });
      }
    }
    if ((body.settings && typeof body.settings === 'object') || Array.isArray(body.clear)) {
      // `clear`: settings to drop, so the agent's own default applies again.
      const clear = (Array.isArray(body.clear) ? body.clear : []).filter((k): k is string => typeof k === 'string' && k in SETTINGS);
      const before = cur.settings as Settings;
      const next: Settings = { ...before };
      for (const k of clear) delete next[k];
      Object.assign(next, cleanSettings(body.settings));
      const changed = Object.keys({ ...before, ...next }).filter((k) => before[k] !== next[k]);
      if (changed.length) {
        await this.db.device.update({
          where: { id },
          // Previews off: forget the last one.
          data: { settings: next, ...(next.thumbnails ? {} : { thumbnail: null, thumbnailAt: null }) },
        });
        this.hub.notify(id, { type: 'settings', settings: next });
        await this.activity.record(ws, userId, 'device.settings', id, { changed: Object.fromEntries(changed.map((k) => [k, next[k] ?? null])) });
      }
    }
    return this.get(userId, id);
  }

  /** Move a desktop to another workspace (admin in both). */
  async move(userId: string, id: string, target: unknown) {
    const from = await this.mustManage(userId, id);
    if (typeof target !== 'string') throw new BadRequestException('Which workspace?');
    if (target === from) return this.get(userId, id);
    await this.workspaces.require(userId, target, 'admin');
    await this.plans.checkDevices(target);
    const [src, dst] = await Promise.all([
      this.db.workspace.findUniqueOrThrow({ where: { id: from }, select: { name: true } }),
      this.db.workspace.findUniqueOrThrow({ where: { id: target }, select: { name: true } }),
    ]);
    await this.db.device.update({ where: { id }, data: { workspaceId: target } });
    for (const ws of [from, target]) await this.activity.record(ws, userId, 'device.moved', id, { from: src.name, to: dst.name });
    return this.get(userId, id);
  }

  /** Take it out of the workspace; the agent goes back to link only. */
  async remove(userId: string, id: string) {
    const ws = await this.mustManage(userId, id);
    const d = await this.get(userId, id);
    await this.db.device.update({ where: { id }, data: { workspaceId: null, name: null, settings: {}, tags: [], thumbnail: null, thumbnailAt: null } });
    await this.db.share.updateMany({ where: { deviceId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    this.hub.notify(id, { type: 'unenrolled' });
    await this.activity.record(ws, userId, 'device.removed', id, { name: d.name });
  }

  /** Recent sessions with a desktop, newest first. */
  async connections(userId: string, id: string, before?: string) {
    await this.mustSee(userId, id);
    const at = before ? new Date(before) : null;
    const rows = await this.db.connection.findMany({
      where: { deviceId: id, ...(at && !Number.isNaN(+at) ? { startedAt: { lt: at } } : {}) },
      orderBy: { startedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        via: true,
        ip: true,
        userAgent: true,
        startedAt: true,
        endedAt: true,
        endReason: true,
        path: true,
        bytes: true,
        user: { select: { email: true } },
        share: { select: { label: true } },
      },
    });
    return rows.map(({ user, share, bytes, ...r }) => ({ ...r, bytes: Number(bytes), email: user?.email ?? null, share: share?.label ?? null }));
  }

  /** End someone's session with the desktop. */
  async disconnect(user: { id: string; email: string }, id: string, sid: string) {
    const ws = await this.mustManage(user.id, id);
    const viewer = this.hub.agents.get(id)?.viewers.get(sid);
    if (!viewer || !this.hub.disconnect(id, sid, `disconnected by ${user.email}`)) throw new NotFoundException('That session has already ended');
    await this.activity.record(ws, user.id, 'session.disconnected', id, { who: viewer.email ?? viewer.shareLabel ?? viewer.ip });
  }

  /** Run a remote action on the desktop and wait for the agent's answer. */
  async action(user: { id: string; email: string }, id: string, body: { action?: unknown; text?: unknown }) {
    const ws = await this.mustManage(user.id, id);
    const action = body.action as Action;
    if (!ACTIONS.includes(action)) throw new BadRequestException(`Unknown action; one of ${ACTIONS.join(', ')}`);
    this.mustBeOnline(id);
    const info = this.hub.agents.get(id)!.info;
    if (!info.actions?.includes(action)) throw new ConflictException('This desktop can’t do that (its agent is too old, or the platform doesn’t allow it)');
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, 500) : '';
    if (action === 'message' && !text) throw new BadRequestException('Write a message');
    const result = await this.hub.request(id, { type: 'action', action, text, from: user.email });
    if (result === null) throw new GatewayTimeoutException('The desktop didn’t answer');
    await this.activity.record(ws, user.id, 'device.action', id, { action, ...(action === 'message' ? { text } : {}), ok: result.ok, error: result.error });
    if (!result.ok) throw new ConflictException(result.error || 'The desktop couldn’t do that');
  }

  async thumbnail(userId: string, id: string) {
    await this.mustSee(userId, id);
    const d = await this.db.device.findUnique({ where: { id }, select: { thumbnail: true } });
    if (!d?.thumbnail) throw new NotFoundException('No preview');
    return Buffer.from(d.thumbnail);
  }

  async listShares(userId: string, id: string) {
    await this.mustManage(userId, id);
    const rows = await this.shares.list(id);
    const live = new Map<string, number>();
    for (const v of this.hub.agents.get(id)?.viewers.values() ?? []) if (v.shareId) live.set(v.shareId, (live.get(v.shareId) ?? 0) + 1);
    return rows.map(({ _count, creator, ...s }) => ({ ...s, createdBy: creator?.email ?? null, sessions: _count.connections, viewing: live.get(s.id) ?? 0 }));
  }

  async createShare(userId: string, id: string, body: { label?: unknown; hours?: unknown }) {
    const ws = await this.mustManage(userId, id);
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 60) : '';
    if (!label) throw new BadRequestException('Name the link (who is it for?)');
    const hours = Number(body.hours);
    if (!(SHARE_HOURS as readonly number[]).includes(hours)) throw new BadRequestException(`Lifetime must be one of ${SHARE_HOURS.join(', ')} hours`);
    const d = await this.db.device.findUniqueOrThrow({ where: { id }, select: { info: true } });
    if ((d.info as AgentInfo).access === 'link') {
      throw new ConflictException('This desktop accepts only its connect link (set on that machine), so share links can’t work');
    }
    await this.plans.checkShares(ws, id);
    const share = await this.shares.create(id, userId, label, hours);
    await this.activity.record(ws, userId, 'share.created', id, { label, hours });
    return share;
  }

  async revokeShare(userId: string, id: string, shareId: string) {
    const ws = await this.mustManage(userId, id);
    if (!UUID_RE.test(shareId) || !(await this.shares.revoke(id, shareId))) throw new NotFoundException('No such link, or already revoked');
    this.hub.disconnectShare(shareId, 'the share link was revoked');
    const s = await this.db.share.findUnique({ where: { id: shareId }, select: { label: true } });
    await this.activity.record(ws, userId, 'share.revoked', id, { label: s?.label });
  }

  /** What a share link opens (public: whoever has the link). */
  async describeShare(token: string) {
    const s = await this.shares.resolve(token);
    if (!s) throw new NotFoundException('This share link has expired or was revoked');
    const d = await this.db.device.findUnique({ where: { id: s.deviceId }, select: { name: true, info: true } });
    return { deviceId: s.deviceId, name: d?.name || (d?.info as AgentInfo | undefined)?.hostname || 'Desktop', label: s.label, expiresAt: s.expiresAt };
  }

  /** One-time token for `tabdoor-agent install --token`. */
  async createEnrollToken(userId: string, workspaceId?: string) {
    // Default: the user's personal workspace.
    const m = workspaceId
      ? (await this.workspaces.role(userId, workspaceId)) && (await this.db.membership.findFirst({ where: { userId, workspaceId, role: { in: ['owner', 'admin'] } } }))
      : await this.db.membership.findFirst({ where: { userId, workspace: { personal: true } } });
    if (!m) throw new ForbiddenException('You cannot add desktops to that workspace');
    await this.plans.checkDevices(m.workspaceId);
    const token = `rdt_${randomBytes(24).toString('base64url')}`;
    const t = await this.db.enrollToken.create({
      data: {
        tokenHash: sha256(token),
        workspaceId: m.workspaceId,
        createdBy: userId,
        expiresAt: new Date(Date.now() + ENROLL_TOKEN_MINUTES * 60_000),
      },
    });
    return { token, expiresAt: t.expiresAt };
  }
}
