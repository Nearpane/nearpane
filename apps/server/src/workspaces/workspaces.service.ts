// Workspaces own desktops. Every user has a personal one (just them); teams
// are workspaces with several members:
//
//   owner   everything, including deleting the team and changing any role
//   admin   members (except owners), desktops (add, settings, move, remove)
//   member  see and connect to the desktops
//
// People join a team through an invite link bound to their email address.

import { BadRequestException, ConflictException, ForbiddenException, GoneException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { sha256 } from '../auth/auth.service.js';
import { PrismaService } from '../prisma.service.js';
import { ActivityService } from '../activity/activity.service.js';
import { MailService } from '../mail/mail.service.js';
import { PlansService } from '../plans/plans.service.js';
import { CONFIG, type Config } from '../config.js';
import { currentPlan } from '../plans/plans.js';
import { AgentHub } from '../signaling/agent-hub.js';

export type Role = 'owner' | 'admin' | 'member';
const RANK: Record<Role, number> = { member: 1, admin: 2, owner: 3 };
const INVITE_DAYS = 7;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

export const atLeast = (role: Role | null, min: Role) => !!role && RANK[role] >= RANK[min];

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly db: PrismaService,
    private readonly hub: AgentHub,
    private readonly activity: ActivityService,
    private readonly plans: PlansService,
    private readonly mail: MailService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  /** The user's role in a workspace, or null if they aren't in it. */
  async role(userId: string, workspaceId: string): Promise<Role | null> {
    if (!UUID_RE.test(workspaceId)) return null;
    const m = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, select: { role: true } });
    return (m?.role as Role) ?? null;
  }

  /** Throws unless the user has at least `min` there (404 if not a member at all). */
  async require(userId: string, workspaceId: string, min: Role): Promise<Role> {
    const role = await this.role(userId, workspaceId);
    if (!role) throw new NotFoundException('No such workspace');
    if (!atLeast(role, min)) throw new ForbiddenException(`Only ${min === 'owner' ? 'owners' : 'admins and owners'} can do that`);
    return role;
  }

  private async team(workspaceId: string) {
    const w = await this.db.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    if (w.personal) throw new BadRequestException('A personal workspace has no other members; create a team');
    return w;
  }

  async list(userId: string) {
    const ms = await this.db.membership.findMany({
      where: { userId },
      select: {
        role: true,
        workspace: { select: { id: true, name: true, personal: true, plan: true, planOffer: true, _count: { select: { members: true, devices: true } } } },
      },
    });
    return ms
      .map((m) => ({
        id: m.workspace.id,
        name: m.workspace.name,
        personal: m.workspace.personal,
        plan: currentPlan(m.workspace, this.cfg.plansFreeUntil),
        role: m.role as Role,
        members: m.workspace._count.members,
        devices: m.workspace._count.devices,
      }))
      .sort((a, b) => Number(b.personal) - Number(a.personal) || a.name.localeCompare(b.name));
  }

  async create(userId: string, nameIn: unknown) {
    const name = typeof nameIn === 'string' ? nameIn.trim().slice(0, 80) : '';
    if (!name) throw new BadRequestException('Give the team a name');
    const w = await this.db.workspace.create({
      data: { name, personal: false, members: { create: { userId, role: 'owner' } } },
    });
    return { id: w.id, name: w.name, personal: false, plan: currentPlan(w, this.cfg.plansFreeUntil), role: 'owner' as Role, members: 1, devices: 0 };
  }

  async rename(userId: string, id: string, nameIn: unknown) {
    await this.require(userId, id, 'admin');
    const name = typeof nameIn === 'string' ? nameIn.trim().slice(0, 80) : '';
    if (!name) throw new BadRequestException('Give the team a name');
    await this.db.workspace.update({ where: { id }, data: { name } });
    await this.activity.record(id, userId, 'workspace.renamed', null, { name });
  }

  /** Delete a team. Its desktops leave the account (their links keep working). */
  async remove(userId: string, id: string) {
    await this.require(userId, id, 'owner');
    await this.team(id);
    const devices = await this.db.device.findMany({ where: { workspaceId: id }, select: { id: true } });
    await this.db.$transaction([
      this.db.device.updateMany({ where: { workspaceId: id }, data: { workspaceId: null, name: null, settings: {} } }),
      this.db.workspace.delete({ where: { id } }),
    ]);
    for (const d of devices) this.hub.notify(d.id, { type: 'unenrolled' });
  }

  async members(userId: string, id: string) {
    const role = await this.require(userId, id, 'member');
    const members = await this.db.membership.findMany({
      where: { workspaceId: id },
      select: { role: true, user: { select: { id: true, email: true } } },
    });
    const invites = atLeast(role, 'admin')
      ? await this.db.invite.findMany({
          where: { workspaceId: id, acceptedAt: null, expiresAt: { gt: new Date() } },
          select: { id: true, email: true, role: true, expiresAt: true },
          orderBy: { createdAt: 'desc' },
        })
      : [];
    return {
      role,
      members: members
        .map((m) => ({ userId: m.user.id, email: m.user.email, role: m.role as Role }))
        .sort((a, b) => RANK[b.role] - RANK[a.role] || a.email.localeCompare(b.email)),
      invites,
    };
  }

  async invite(userId: string, id: string, body: { email?: unknown; role?: unknown }) {
    await this.require(userId, id, 'admin');
    await this.team(id);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!EMAIL_RE.test(email)) throw new BadRequestException('Enter a valid email address');
    const role = body.role === 'admin' ? 'admin' : 'member';
    const already = await this.db.membership.count({ where: { workspaceId: id, user: { email } } });
    if (already) throw new ConflictException(`${email} is already in this team`);
    await this.plans.checkMembers(id);
    const token = `rdi_${randomBytes(24).toString('base64url')}`;
    const inv = await this.db.invite.create({
      data: { tokenHash: sha256(token), workspaceId: id, email, role, createdBy: userId, expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000) },
    });
    await this.activity.record(id, userId, 'member.invited', null, { email, role });
    return { token, id: inv.id, email, role, expiresAt: inv.expiresAt };
  }

  async revokeInvite(userId: string, id: string, inviteId: string) {
    await this.require(userId, id, 'admin');
    if (!UUID_RE.test(inviteId)) throw new NotFoundException('No such invite');
    const inv = await this.db.invite.findFirst({ where: { id: inviteId, workspaceId: id, acceptedAt: null }, select: { email: true } });
    await this.db.invite.deleteMany({ where: { id: inviteId, workspaceId: id, acceptedAt: null } });
    if (inv) await this.activity.record(id, userId, 'invite.revoked', null, { email: inv.email });
  }

  private async findInvite(token: string) {
    const inv = await this.db.invite.findUnique({
      where: { tokenHash: sha256(token) },
      include: { workspace: { select: { name: true } }, creator: { select: { email: true } } },
    });
    if (!inv) throw new NotFoundException('This invite link is not valid');
    if (inv.acceptedAt) throw new GoneException('This invite has already been used');
    if (inv.expiresAt <= new Date()) throw new GoneException('This invite has expired; ask for a new one');
    return inv;
  }

  /** What an invite is for, to whoever holds the link (no account needed): the sign-up page shows it. */
  async previewInvite(token: string) {
    const inv = await this.findInvite(token);
    return { workspace: inv.workspace.name, email: inv.email, role: inv.role, invitedBy: inv.creator?.email ?? null };
  }

  async describeInvite(token: string, user: { email: string }) {
    const inv = await this.findInvite(token);
    return {
      workspace: inv.workspace.name,
      email: inv.email,
      role: inv.role,
      invitedBy: inv.creator?.email ?? null,
      forYou: inv.email === user.email,
    };
  }

  async accept(token: string, user: { id: string; email: string }) {
    const inv = await this.findInvite(token);
    if (inv.email !== user.email) {
      throw new ForbiddenException(`This invite is for ${inv.email}; log in with that account to accept it`);
    }
    // Invites are bound to an address: where mail is delivered, prove you receive it.
    if (this.mail.enabled) {
      const u = await this.db.user.findUniqueOrThrow({ where: { id: user.id }, select: { emailVerifiedAt: true } });
      if (!u.emailVerifiedAt) throw new ForbiddenException('Confirm your email address first: open the link we emailed you (or send it again from your account page)');
    }
    await this.db.$transaction(async (tx) => {
      const used = await tx.invite.updateMany({ where: { id: inv.id, acceptedAt: null }, data: { acceptedAt: new Date() } });
      if (used.count !== 1) throw new GoneException('This invite has already been used');
      const existing = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: inv.workspaceId, userId: user.id } } });
      if (!existing) await tx.membership.create({ data: { workspaceId: inv.workspaceId, userId: user.id, role: inv.role } });
    });
    await this.activity.record(inv.workspaceId, user.id, 'member.joined', null, { email: user.email, role: inv.role });
    return { workspaceId: inv.workspaceId, name: inv.workspace.name };
  }

  private async owners(workspaceId: string) {
    return this.db.membership.count({ where: { workspaceId, role: 'owner' } });
  }

  async setRole(actorId: string, id: string, targetId: string, roleIn: unknown) {
    const actor = await this.require(actorId, id, 'admin');
    await this.team(id);
    const role = roleIn as Role;
    if (!(role in RANK)) throw new BadRequestException('Role must be owner, admin or member');
    const current = await this.role(targetId, id);
    if (!current) throw new NotFoundException('Not a member of this team');
    // Admins manage admins and members; only owners touch owners.
    if (actor !== 'owner' && (current === 'owner' || role === 'owner')) throw new ForbiddenException('Only owners can change owners');
    if (current === 'owner' && role !== 'owner' && (await this.owners(id)) <= 1) {
      throw new BadRequestException('A team needs at least one owner; make someone else owner first');
    }
    const target = await this.db.membership.update({
      where: { workspaceId_userId: { workspaceId: id, userId: targetId } },
      data: { role },
      select: { user: { select: { email: true } } },
    });
    await this.activity.record(id, actorId, 'member.role', null, { email: target.user.email, from: current, role });
  }

  /** Remove a member, or leave (target = yourself). */
  async removeMember(actorId: string, id: string, targetId: string) {
    const self = actorId === targetId;
    const actor = await this.require(actorId, id, self ? 'member' : 'admin');
    await this.team(id);
    const current = await this.role(targetId, id);
    if (!current) throw new NotFoundException('Not a member of this team');
    if (!self && actor !== 'owner' && current === 'owner') throw new ForbiddenException('Only owners can remove owners');
    if (current === 'owner' && (await this.owners(id)) <= 1) {
      throw new BadRequestException(self ? 'You are the last owner; make someone else owner first, or delete the team' : 'A team needs at least one owner');
    }
    const gone = await this.db.membership.delete({
      where: { workspaceId_userId: { workspaceId: id, userId: targetId } },
      select: { user: { select: { email: true } } },
    });
    await this.activity.record(id, actorId, self ? 'member.left' : 'member.removed', null, { email: gone.user.email });
  }

  /** The plan, its limits and what's used (any member may read it). */
  async usage(userId: string, id: string) {
    await this.require(userId, id, 'member');
    return this.plans.usage(id);
  }

  /** Allow or stop the relay fallback for the workspace's sessions (admin+). */
  async setRelay(userId: string, id: string, on: unknown) {
    await this.require(userId, id, 'admin');
    if (typeof on !== 'boolean') throw new BadRequestException('on must be true or false');
    await this.plans.setRelay(id, on);
    await this.activity.record(id, userId, 'workspace.relay', null, { on });
    return this.plans.usage(id);
  }

  /** Pick a plan, while the free offer runs (owners). */
  async setPlan(userId: string, id: string, plan: unknown) {
    await this.require(userId, id, 'owner');
    const from = await this.plans.pickPlan(id, plan);
    if (from !== plan) await this.activity.record(id, userId, 'workspace.plan', null, { from, to: plan });
    return this.plans.usage(id);
  }

  /** The workspace's activity log (any member may read it). */
  async activityLog(userId: string, id: string, before?: string) {
    await this.require(userId, id, 'member');
    return this.activity.list(id, before && /^\d{1,18}$/.test(before) ? BigInt(before) : undefined);
  }
}
