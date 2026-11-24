import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { sha256 } from '../auth/auth.service.js';
import { PrismaService } from '../prisma.service.js';
import { AgentHub, type AgentInfo } from '../signaling/agent-hub.js';
import { cleanSettings, SETTINGS, type Settings } from './settings.js';

const ENROLL_TOKEN_MINUTES = 60;

@Injectable()
export class DevicesService {
  constructor(
    private readonly db: PrismaService,
    private readonly hub: AgentHub,
  ) {}

  /** Desktops in the user's workspaces, with live status. */
  async list(userId: string) {
    const rows = await this.db.device.findMany({
      where: { workspace: { members: { some: { userId } } } },
      select: {
        id: true,
        name: true,
        info: true,
        settings: true,
        lastSeen: true,
        workspace: { select: { id: true, name: true } },
      },
    });
    return rows
      .map((d) => {
        const info = d.info as AgentInfo;
        return {
          id: d.id,
          name: d.name || info.hostname || d.id,
          workspace: d.workspace!,
          info,
          settings: d.settings as Settings,
          lastSeen: d.lastSeen,
          ...this.hub.live(d.id),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async canAccess(userId: string, deviceId: string) {
    const n = await this.db.device.count({ where: { id: deviceId, workspace: { members: { some: { userId } } } } });
    return n > 0;
  }

  private async mustAccess(userId: string, deviceId: string) {
    if (!(await this.canAccess(userId, deviceId))) throw new NotFoundException('No such desktop');
  }

  async update(userId: string, id: string, body: { name?: unknown; settings?: unknown; clear?: unknown }) {
    await this.mustAccess(userId, id);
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

  /** Take it out of the workspace; the agent goes back to link only. */
  async remove(userId: string, id: string) {
    await this.mustAccess(userId, id);
    await this.db.device.update({ where: { id }, data: { workspaceId: null, name: null, settings: {} } });
    this.hub.notify(id, { type: 'unenrolled' });
  }

  /** One-time token for `rdesk-agent install --token`. */
  async createEnrollToken(userId: string, workspaceId?: string) {
    // Default: the user's personal workspace. Teams will pass workspaceId.
    if (workspaceId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId)) {
      throw new ForbiddenException('You cannot add desktops to that workspace');
    }
    const m = await this.db.membership.findFirst({
      where: { userId, role: { in: ['owner', 'admin'] }, ...(workspaceId ? { workspaceId } : {}) },
      orderBy: { workspace: { personal: 'desc' } },
    });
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
