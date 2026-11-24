import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { sha256 } from '../auth/auth.service.js';
import { PrismaService } from '../prisma.service.js';
import { AgentHub, type AgentInfo } from '../signaling/agent-hub.js';
import { atLeast, type Role, WorkspacesService } from '../workspaces/workspaces.service.js';
import { UpdatesService } from '../updates/updates.service.js';
import { cleanSettings, SETTINGS, type Settings } from './settings.js';

const ENROLL_TOKEN_MINUTES = 60;

@Injectable()
export class DevicesService {
  constructor(
    private readonly db: PrismaService,
    private readonly hub: AgentHub,
    private readonly workspaces: WorkspacesService,
    private readonly updates: UpdatesService,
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
          lastSeen: d.lastSeen,
          ...this.hub.live(d.id),
          update: this.updateFor(info),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The release offered to this desktop, and whether it's newer than what it runs. */
  private updateFor(info: AgentInfo) {
    const latest = this.updates.latest(info.platform);
    return { latest, available: !!latest && !!info.build && latest.build > info.build };
  }

  /** Ask the agent to look for an update now (and install it once nobody is connected). */
  async requestUpdate(userId: string, id: string) {
    await this.mustManage(userId, id);
    if (!this.hub.live(id).online) throw new ConflictException('The desktop is offline');
    this.hub.notify(id, { type: 'update' });
  }

  async canAccess(userId: string, deviceId: string) {
    const n = await this.db.device.count({ where: { id: deviceId, workspace: { members: { some: { userId } } } } });
    return n > 0;
  }

  /** The device's workspace, if the user may manage it there (admin+); 404/403 otherwise. */
  private async mustManage(userId: string, deviceId: string) {
    const d = await this.db.device.findUnique({ where: { id: deviceId }, select: { workspaceId: true } });
    const role = d?.workspaceId ? await this.workspaces.role(userId, d.workspaceId) : null;
    if (!role) throw new NotFoundException('No such desktop');
    if (!atLeast(role, 'admin')) throw new ForbiddenException('Only admins and owners can change desktops');
    return d!.workspaceId!;
  }

  async update(userId: string, id: string, body: { name?: unknown; settings?: unknown; clear?: unknown }) {
    await this.mustManage(userId, id);
    if (typeof body.name === 'string') {
      await this.db.device.update({ where: { id }, data: { name: body.name.trim().slice(0, 80) || null } });
    }
    if ((body.settings && typeof body.settings === 'object') || Array.isArray(body.clear)) {
      // `clear`: settings to drop, so the agent's own default applies again.
      const clear = (Array.isArray(body.clear) ? body.clear : []).filter((k): k is string => typeof k === 'string' && k in SETTINGS);
      const cur = (await this.db.device.findUniqueOrThrow({ where: { id }, select: { settings: true } })).settings as Settings;
      const next: Settings = { ...cur };
      for (const k of clear) delete next[k];
      Object.assign(next, cleanSettings(body.settings));
      await this.db.device.update({ where: { id }, data: { settings: next } });
      this.hub.notify(id, { type: 'settings', settings: next });
    }
    return (await this.list(userId)).find((d) => d.id === id);
  }

  /** Move a desktop to another workspace (admin in both). */
  async move(userId: string, id: string, target: unknown) {
    const from = await this.mustManage(userId, id);
    if (typeof target !== 'string') throw new BadRequestException('Which workspace?');
    if (target === from) return (await this.list(userId)).find((d) => d.id === id);
    await this.workspaces.require(userId, target, 'admin');
    await this.db.device.update({ where: { id }, data: { workspaceId: target } });
    return (await this.list(userId)).find((d) => d.id === id);
  }

  /** Take it out of the workspace; the agent goes back to link only. */
  async remove(userId: string, id: string) {
    await this.mustManage(userId, id);
    await this.db.device.update({ where: { id }, data: { workspaceId: null, name: null, settings: {} } });
    this.hub.notify(id, { type: 'unenrolled' });
  }

  /** One-time token for `rdesk-agent install --token`. */
  async createEnrollToken(userId: string, workspaceId?: string) {
    // Default: the user's personal workspace.
    const m = workspaceId
      ? (await this.workspaces.role(userId, workspaceId)) && (await this.db.membership.findFirst({ where: { userId, workspaceId, role: { in: ['owner', 'admin'] } } }))
      : await this.db.membership.findFirst({ where: { userId, workspace: { personal: true } } });
    if (!m) throw new ForbiddenException('You cannot add desktops to that workspace');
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
