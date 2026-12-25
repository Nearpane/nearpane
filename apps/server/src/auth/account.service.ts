// The account page: sign-in sessions, password and email changes, the TURN
// relay to use, deleting the account.

import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { isMailLang } from '../mail/templates.js';
import { PrismaService } from '../prisma.service.js';
import { choiceArea, relayAreas, stunUrl } from '../relays/relays.js';
import { RelaysService } from '../relays/relays.service.js';
import { AgentHub } from '../signaling/agent-hub.js';
import { checkNewPassword, EMAIL_RE, sha256, type SessionUser } from './auth.service.js';
import { hashPassword, verifyPassword } from './passwords.js';

const SESSION_ID_RE = /^[0-9a-f]{64}$/;

@Injectable()
export class AccountService {
  constructor(
    private readonly db: PrismaService,
    private readonly hub: AgentHub,
    private readonly relays: RelaysService,
  ) {}

  /**
   * The regions this service has relays in, and the one this person chose
   * (null: the nearest). Each region lists where to time its relays from the
   * browser (stun), and how many relays it has.
   */
  async relay(userId: string) {
    const u = await this.db.user.findUniqueOrThrow({ where: { id: userId }, select: { relay: true } });
    const all = await this.relays.list();
    const relays = relayAreas(all).map((a) => ({
      id: a.id,
      name: a.name,
      region: a.region,
      stun: a.relays.map((r) => stunUrl(r.urls)).filter((s): s is string => !!s),
      nodes: a.relays.length,
    }));
    // A region with no relay left (or none heard from lately) counts as no choice.
    return { choice: choiceArea(all, u.relay), relays };
  }

  async setRelay(userId: string, choice: unknown) {
    if (choice !== null && !(typeof choice === 'string' && relayAreas(await this.relays.list()).some((a) => a.id === choice))) {
      throw new BadRequestException('No such relay region');
    }
    await this.db.user.update({ where: { id: userId }, data: { relay: choice } });
    return this.relay(userId);
  }

  private async checkPassword(userId: string, password: unknown) {
    const u = await this.db.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } });
    if (typeof password !== 'string' || !(await verifyPassword(password, u.passwordHash))) {
      throw new UnauthorizedException('Wrong password');
    }
  }

  /** Signed-in browsers; `current` is the one asking. Ids are the stored hashes (never the cookie). */
  async sessions(userId: string, currentToken: string) {
    const current = sha256(currentToken).toString('hex');
    const rows = await this.db.session.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      select: { tokenHash: true, ip: true, userAgent: true, createdAt: true, lastUsedAt: true },
    });
    return rows.map(({ tokenHash, ...s }) => {
      const id = Buffer.from(tokenHash).toString('hex');
      return { id, ...s, current: id === current };
    });
  }

  async signOut(userId: string, id: string) {
    if (!SESSION_ID_RE.test(id)) throw new NotFoundException('No such session');
    const r = await this.db.session.deleteMany({ where: { userId, tokenHash: Buffer.from(id, 'hex') } });
    if (!r.count) throw new NotFoundException('No such session');
  }

  async signOutOthers(userId: string, currentToken: string) {
    const r = await this.db.session.deleteMany({ where: { userId, NOT: { tokenHash: sha256(currentToken) } } });
    return r.count;
  }

  async setLang(userId: string, lang: unknown) {
    if (!isMailLang(lang)) throw new BadRequestException('No such language');
    await this.db.user.update({ where: { id: userId }, data: { lang } });
  }

  /** New password; every other browser is signed out. */
  async changePassword(userId: string, currentToken: string, body: { current?: unknown; password?: unknown }) {
    await this.checkPassword(userId, body.current);
    const password = typeof body.password === 'string' ? body.password : '';
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
    checkNewPassword(password, user.email);
    await this.db.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(password) } });
    return this.signOutOthers(userId, currentToken);
  }

  async changeEmail(user: SessionUser, body: { password?: unknown; email?: unknown }) {
    await this.checkPassword(user.id, body.password);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!EMAIL_RE.test(email)) throw new BadRequestException('Enter a valid email address');
    if (email === user.email) return { id: user.id, email };
    try {
      await this.db.$transaction([
        this.db.user.update({ where: { id: user.id }, data: { email, emailVerifiedAt: null } }),
        // The personal workspace is named after the account.
        this.db.workspace.updateMany({ where: { personal: true, name: user.email, members: { some: { userId: user.id } } }, data: { name: email } }),
      ]);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Another account uses that email');
      throw e;
    }
    return { id: user.id, email };
  }

  /**
   * Delete the account. Its personal workspace and teams where it's the only
   * member go too (their desktops leave the account; links keep working).
   * Refused while it's the last owner of a team others are in.
   */
  async remove(userId: string, body: { password?: unknown }) {
    await this.checkPassword(userId, body.password);
    const ms = await this.db.membership.findMany({
      where: { userId },
      select: { role: true, workspace: { select: { id: true, name: true, personal: true, members: { select: { userId: true, role: true } } } } },
    });
    const drop: string[] = [];
    for (const { role, workspace: w } of ms) {
      const others = w.members.filter((m) => m.userId !== userId);
      if (w.personal || others.length === 0) drop.push(w.id);
      else if (role === 'owner' && !others.some((m) => m.role === 'owner')) {
        throw new ConflictException(`You are the last owner of "${w.name}"; make someone else owner first, or delete the team`);
      }
    }
    const devices = await this.db.device.findMany({ where: { workspaceId: { in: drop } }, select: { id: true } });
    await this.db.$transaction([
      this.db.device.updateMany({
        where: { workspaceId: { in: drop } },
        data: { workspaceId: null, name: null, settings: {}, tags: [], thumbnail: null, thumbnailAt: null },
      }),
      this.db.share.updateMany({ where: { deviceId: { in: devices.map((d) => d.id) }, revokedAt: null }, data: { revokedAt: new Date() } }),
      this.db.workspace.deleteMany({ where: { id: { in: drop } } }),
      this.db.user.delete({ where: { id: userId } }),
    ]);
    for (const d of devices) this.hub.notify(d.id, { type: 'unenrolled' });
  }
}
