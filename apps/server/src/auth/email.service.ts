// Links sent by email: verifying an account's address, and resetting a
// forgotten password. Both are single-use tokens bound to the address they
// were sent to, stored as SHA-256 hashes.

import { BadRequestException, GoneException, HttpException, HttpStatus, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma.service.js';
import { checkNewPassword, EMAIL_RE, sha256 } from './auth.service.js';
import { hashPassword } from './passwords.js';

export const EMAIL_TOKEN_RE = /^rde_[A-Za-z0-9_-]{32}$/;
const VERIFY_HOURS = 48;
const RESET_MINUTES = 60;

/** Fixed-window counters, in memory (one service instance). */
class Limiter {
  private readonly hits = new Map<string, { start: number; count: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Counts a try; false once `key` is over the limit. */
  take(key: string) {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || now - h.start > this.windowMs) {
      if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (now - v.start > this.windowMs) this.hits.delete(k);
      this.hits.set(key, { start: now, count: 1 });
      return true;
    }
    return ++h.count <= this.max;
  }
}

const tooMany = () => new HttpException('Too many emails; try again later', HttpStatus.TOO_MANY_REQUESTS);

@Injectable()
export class EmailService {
  private readonly perAddress = new Limiter(3, 60 * 60_000);
  private readonly perIp = new Limiter(10, 15 * 60_000);

  constructor(
    private readonly db: PrismaService,
    private readonly mail: MailService,
  ) {}

  private async token(userId: string, kind: 'verify' | 'reset', email: string, ttlMs: number) {
    const token = `rde_${randomBytes(24).toString('base64url')}`;
    // One live link of each kind per account: a new one replaces the old.
    await this.db.$transaction([
      this.db.emailToken.deleteMany({ where: { userId, kind, usedAt: null } }),
      this.db.emailToken.create({ data: { tokenHash: sha256(token), userId, kind, email, expiresAt: new Date(Date.now() + ttlMs) } }),
    ]);
    return token;
  }

  /** Send a link that proves the account receives mail at `email` (after sign-up, or an email change). */
  async sendVerification(userId: string, email: string) {
    const token = await this.token(userId, 'verify', email, VERIFY_HOURS * 3600_000);
    this.mail.sendLater({
      to: email,
      subject: 'Confirm your email for rdesk',
      text: [
        'Confirm that this is your email address for your rdesk account:',
        '',
        this.mail.link('/verify-email', token),
        '',
        `The link works for ${VERIFY_HOURS} hours. If you didn't create an rdesk account, ignore this email.`,
      ].join('\n'),
    });
  }

  /** "Send it again" from the account page. */
  async resendVerification(user: { id: string; email: string }) {
    const u = await this.db.user.findUniqueOrThrow({ where: { id: user.id }, select: { emailVerifiedAt: true } });
    if (u.emailVerifiedAt) return { alreadyVerified: true };
    if (!this.perAddress.take(`verify:${user.email}`)) throw tooMany();
    await this.sendVerification(user.id, user.email);
    return { alreadyVerified: false };
  }

  private async use(token: string, kind: 'verify' | 'reset') {
    if (!EMAIL_TOKEN_RE.test(token)) throw new NotFoundException('This link is not valid');
    const t = await this.db.emailToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: { select: { email: true } } } });
    if (!t || t.kind !== kind) throw new NotFoundException('This link is not valid');
    if (t.usedAt) throw new GoneException('This link has already been used');
    if (t.expiresAt <= new Date()) throw new GoneException('This link has expired; ask for a new one');
    // Sent to an address the account no longer has.
    if (t.user.email !== t.email) throw new GoneException('This link was for an earlier email address of the account');
    const used = await this.db.emailToken.updateMany({ where: { tokenHash: t.tokenHash, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count !== 1) throw new GoneException('This link has already been used');
    return t;
  }

  /** The link from a verification email (no login needed: the link is the proof). */
  async verify(token: string) {
    const t = await this.use(token, 'verify');
    await this.db.user.update({ where: { id: t.userId }, data: { emailVerifiedAt: new Date() } });
    return { email: t.email };
  }

  /**
   * "Forgot password": email a reset link if an account has this address.
   * The answer is the same either way, so it doesn't reveal who has an account.
   */
  async requestReset(emailIn: unknown, ip: string) {
    if (!this.mail.enabled) throw new ServiceUnavailableException('This server can’t send email; ask the person who runs it to reset your password');
    const email = typeof emailIn === 'string' ? emailIn.trim().toLowerCase() : '';
    if (!EMAIL_RE.test(email)) throw new BadRequestException('Enter a valid email address');
    if (!this.perIp.take(ip)) throw tooMany();
    const user = await this.db.user.findUnique({ where: { email }, select: { id: true } });
    if (!user || !this.perAddress.take(`reset:${email}`)) return;
    const token = await this.token(user.id, 'reset', email, RESET_MINUTES * 60_000);
    this.mail.sendLater({
      to: email,
      subject: 'Reset your rdesk password',
      text: [
        'Someone asked to reset the password of your rdesk account. To choose a new one, open:',
        '',
        this.mail.link('/reset-password', token),
        '',
        `The link works for ${RESET_MINUTES} minutes. If it wasn't you, ignore this email; your password stays as it is.`,
      ].join('\n'),
    });
  }

  /** Set a new password from a reset link. Every browser is signed out. */
  async confirmReset(token: string, password: unknown) {
    if (!EMAIL_TOKEN_RE.test(token)) throw new NotFoundException('This link is not valid');
    const pw = typeof password === 'string' ? password : '';
    const pending = await this.db.emailToken.findUnique({ where: { tokenHash: sha256(token) }, select: { email: true } });
    // Check the password before the link is used up, so a weak one can be retried.
    checkNewPassword(pw, pending?.email ?? '');
    const t = await this.use(token, 'reset');
    const passwordHash = await hashPassword(pw);
    await this.db.$transaction([
      // Receiving the link proves the address, too.
      this.db.user.update({ where: { id: t.userId }, data: { passwordHash, emailVerifiedAt: new Date() } }),
      this.db.session.deleteMany({ where: { userId: t.userId } }),
      this.db.emailToken.deleteMany({ where: { userId: t.userId, kind: 'reset', usedAt: null } }),
    ]);
    this.mail.sendLater({
      to: t.email,
      subject: 'Your rdesk password was changed',
      text: 'The password of your rdesk account was just reset with a link sent to this address, and every browser was signed out.\n\nIf that wasn’t you, reset it again right away.',
    });
    return { email: t.email };
  }

  /** Tell the old address that the account moved, and verify the new one. */
  async emailChanged(userId: string, from: string, to: string) {
    this.mail.sendLater({
      to: from,
      subject: 'Your rdesk email address was changed',
      text: `The email address of your rdesk account was changed from ${from} to ${to}.\n\nIf that wasn’t you, contact the person who runs this rdesk service right away.`,
    });
    await this.sendVerification(userId, to);
  }
}
