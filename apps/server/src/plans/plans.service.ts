// Plan limits and usage per workspace (plans.ts), and relay accounting.

import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CONFIG, type Config } from '../config.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma.service.js';
import { currentPlan, isPlan, type Limits, monthStart, offerOpen, over, PLAN_IDS, PLANS, type PlanId, UNLIMITED } from './plans.js';

/** A transaction client or the service itself. */
type Db = Pick<PrismaClient, 'workspace' | 'device' | 'membership' | 'invite' | 'share' | 'relayUsage'>;

/** 402: the plan doesn't allow it. The web app shows the message as is. */
export class PlanLimitException extends HttpException {
  constructor(message: string) {
    super(message, HttpStatus.PAYMENT_REQUIRED);
  }
}

export interface Usage {
  plan: PlanId;
  planName: string;
  /** PLAN_LIMITS: whether this server holds workspaces to their plan. */
  planLimits: boolean;
  limits: Limits;
  /**
   * The free offer, while an owner may use it here: its last day (UTC) and the
   * plans to pick from. null: it's over, off, or an operator gave this plan.
   */
  offer: { until: string; plans: { id: PlanId; name: string; price: number; limits: Limits }[] } | null;
  /** The plan was picked under the offer, and ends with it. */
  planOffer: boolean;
  /** The workspace has relay switched on (it still needs a plan that includes it). */
  relayOn: boolean;
  /** RELAY_POLICY: whether the plan decides about relay on this server. */
  relayPolicy: Config['relayPolicy'];
  usage: { devices: number; members: number; relayBytes: number };
}

@Injectable()
export class PlansService {
  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  async plan(workspaceId: string, db: Db = this.db) {
    const w = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { plan: true, planOffer: true, relay: true, personal: true } });
    const id = currentPlan(w, this.cfg.plansFreeUntil);
    const limits = this.cfg.planLimits ? PLANS[id].limits : UNLIMITED;
    return { id, name: PLANS[id].name, limits, relayOn: w.relay, personal: w.personal, offer: w.planOffer && id !== 'free' };
  }

  async relayBytes(workspaceId: string, db: Db = this.db) {
    const u = await db.relayUsage.findUnique({ where: { workspaceId_month: { workspaceId, month: monthStart() } }, select: { bytes: true } });
    return Number(u?.bytes ?? 0n);
  }

  async usage(workspaceId: string): Promise<Usage> {
    const p = await this.plan(workspaceId);
    const [devices, members, invites, relayBytes] = await Promise.all([
      this.db.device.count({ where: { workspaceId } }),
      this.db.membership.count({ where: { workspaceId } }),
      this.db.invite.count({ where: { workspaceId, acceptedAt: null, expiresAt: { gt: new Date() } } }),
      this.relayBytes(workspaceId),
    ]);
    return {
      plan: p.id,
      planName: p.name,
      planLimits: this.cfg.planLimits,
      limits: p.limits,
      offer: this.mayPick(p) ? { until: this.cfg.plansFreeUntil, plans: PLAN_IDS.map((x) => ({ id: x, ...PLANS[x] })) } : null,
      planOffer: p.offer,
      relayOn: p.relayOn,
      relayPolicy: this.cfg.relayPolicy,
      usage: { devices, members: members + invites, relayBytes },
    };
  }

  /** Throws unless the workspace may hold `adding` more desktops. */
  async checkDevices(workspaceId: string, adding = 1, db: Db = this.db) {
    const p = await this.plan(workspaceId, db);
    const n = await db.device.count({ where: { workspaceId } });
    if (over(n + adding, p.limits.devices)) {
      throw new PlanLimitException(
        `The ${p.name} plan allows ${p.limits.devices} desktop${p.limits.devices === 1 ? '' : 's'} per workspace; remove one first`,
      );
    }
  }

  /** Throws unless the team may have one more member or pending invite. */
  async checkMembers(workspaceId: string, db: Db = this.db) {
    const p = await this.plan(workspaceId, db);
    const [members, invites] = await Promise.all([
      db.membership.count({ where: { workspaceId } }),
      db.invite.count({ where: { workspaceId, acceptedAt: null, expiresAt: { gt: new Date() } } }),
    ]);
    if (over(members + invites + 1, p.limits.members)) {
      throw new PlanLimitException(`The ${p.name} plan allows ${p.limits.members} people per team, pending invites included`);
    }
  }

  /** Throws unless the desktop may have one more live share link. */
  async checkShares(workspaceId: string, deviceId: string) {
    const p = await this.plan(workspaceId);
    const live = await this.db.share.count({ where: { deviceId, revokedAt: null, expiresAt: { gt: new Date() } } });
    if (over(live + 1, p.limits.sharesPerDevice)) {
      throw new PlanLimitException(`The ${p.name} plan allows ${p.limits.sharesPerDevice} live share links per desktop; revoke one first`);
    }
  }

  /**
   * Whether a new session with this desktop gets TURN credentials. Under
   * RELAY_POLICY=plan: the desktop is in a workspace whose plan includes
   * relay, relay is on there, and this month's allowance isn't used up.
   */
  async relayAllowed(deviceId: string): Promise<{ ok: boolean; workspaceId: string | null }> {
    const d = await this.db.device.findUnique({ where: { id: deviceId }, select: { workspaceId: true } });
    const workspaceId = d?.workspaceId ?? null;
    if (this.cfg.relayPolicy === 'all') return { ok: true, workspaceId };
    if (this.cfg.relayPolicy === 'off' || !workspaceId) return { ok: false, workspaceId };
    const p = await this.plan(workspaceId);
    if (!p.limits.relay || !p.relayOn) return { ok: false, workspaceId };
    const max = p.limits.relayBytesPerMonth;
    return { ok: max === null || (await this.relayBytes(workspaceId)) < max, workspaceId };
  }

  /** Count relay traffic against this month. */
  async addRelayBytes(workspaceId: string, bytes: number) {
    if (!(bytes > 0)) return;
    const month = monthStart();
    const n = BigInt(Math.round(bytes));
    await this.db.relayUsage.upsert({
      where: { workspaceId_month: { workspaceId, month } },
      create: { workspaceId, month, bytes: n },
      update: { bytes: { increment: n } },
    });
  }

  /** A plan an operator gave isn't swapped for one that ends. */
  private mayPick(p: { id: PlanId; offer: boolean }) {
    return this.cfg.planLimits && offerOpen(this.cfg.plansFreeUntil) && (p.id === 'free' || p.offer);
  }

  /** Put the workspace on a plan under the free offer. Returns the plan it was on. */
  async pickPlan(workspaceId: string, plan: unknown): Promise<PlanId> {
    if (!isPlan(plan)) throw new BadRequestException('No such plan');
    const p = await this.plan(workspaceId);
    if (!this.mayPick(p)) throw new ForbiddenException('The plan can’t be changed here');
    await this.db.workspace.update({ where: { id: workspaceId }, data: { plan, planOffer: plan !== 'free' } });
    return p.id;
  }

  async setRelay(workspaceId: string, on: boolean) {
    await this.db.workspace.update({ where: { id: workspaceId }, data: { relay: on } });
  }
}
