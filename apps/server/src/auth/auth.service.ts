// Accounts and login sessions. Sessions are opaque random tokens in an
// HttpOnly cookie, stored as SHA-256 hashes.

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { CONFIG, type Config } from '../config.js';
import { isMailLang } from '../mail/templates.js';
import { PrismaService } from '../prisma.service.js';
import { hashPassword, verifyPassword } from './passwords.js';

export const SESSION_COOKIE = 'rdesk_session';
export const SESSION_DAYS = 30;
export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
export const MIN_PASSWORD = 10;

/** The rules a new password must pass (sign-up and password change). */
export function checkNewPassword(password: string, email: string) {
  if (password.length < MIN_PASSWORD) throw new BadRequestException(`Password must be at least ${MIN_PASSWORD} characters`);
  if (password.trim().toLowerCase() === email.trim().toLowerCase()) throw new BadRequestException('Don’t use your email address as the password');
}
/** How stale a session's last-used time may get before a request refreshes it. */
const TOUCH_MS = 5 * 60_000;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_FAILURES = 10; // per IP per window

export const sha256 = (s: string) => createHash('sha256').update(s).digest();

export interface SessionUser {
  id: string;
  email: string;
}

@Injectable()
export class AuthService {
  private readonly failures = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  async signup(emailIn: string, password: string, lang?: unknown): Promise<SessionUser> {
    if (this.cfg.signup !== 'open') throw new ForbiddenException('Sign-up is closed on this server');
    const email = emailIn.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new BadRequestException('Enter a valid email address');
    checkNewPassword(password, email);
    const passwordHash = await hashPassword(password);
    try {
      return await this.db.$transaction(async (tx) => {
        const user = await tx.user.create({ data: { email, passwordHash, lang: isMailLang(lang) ? lang : null }, select: { id: true, email: true } });
        await tx.workspace.create({
          data: { name: email, personal: true, members: { create: { userId: user.id, role: 'owner' } } },
        });
        return user;
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('An account with this email already exists');
      throw e;
    }
  }

  async login(emailIn: string, password: string, ip: string): Promise<SessionUser> {
    const f = this.failures.get(ip);
    if (f && Date.now() - f.start < LOGIN_WINDOW_MS && f.count >= LOGIN_MAX_FAILURES) {
      throw new HttpException('Too many failed attempts; try again in 15 minutes', HttpStatus.TOO_MANY_REQUESTS);
    }
    const user = await this.db.user.findUnique({ where: { email: emailIn.trim().toLowerCase() } });
    // Hash even for unknown emails, so timing doesn't reveal which exist.
    const ok = user ? await verifyPassword(password, user.passwordHash) : (await hashPassword(password), false);
    if (!user || !ok) {
      if (!f || Date.now() - f.start > LOGIN_WINDOW_MS) this.failures.set(ip, { start: Date.now(), count: 1 });
      else f.count++;
      throw new UnauthorizedException('Wrong email or password');
    }
    return { id: user.id, email: user.email };
  }

  async createSession(userId: string, from: { ip?: string; userAgent?: string } = {}): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.db.session.create({
      data: {
        tokenHash: sha256(token),
        userId,
        expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
        ip: (from.ip ?? '').slice(0, 64),
        userAgent: (from.userAgent ?? '').slice(0, 300),
      },
    });
    return token;
  }

  async endSession(token: string) {
    await this.db.session.deleteMany({ where: { tokenHash: sha256(token) } });
  }

  /** The user a session cookie belongs to, or null. */
  async userForToken(token: string | undefined): Promise<SessionUser | null> {
    if (!token || token.length > 100) return null;
    const tokenHash = sha256(token);
    const s = await this.db.session.findUnique({
      where: { tokenHash },
      select: { expiresAt: true, lastUsedAt: true, user: { select: { id: true, email: true } } },
    });
    if (!s || s.expiresAt <= new Date()) return null;
    if (Date.now() - s.lastUsedAt.getTime() > TOUCH_MS) {
      this.db.session.update({ where: { tokenHash }, data: { lastUsedAt: new Date() } }).catch(() => {});
    }
    return s.user;
  }

  /** What GET /api/me adds about the account. */
  async profile(userId: string) {
    const u = await this.db.user.findUnique({ where: { id: userId }, select: { emailVerifiedAt: true, lang: true } });
    return { emailVerified: !!u?.emailVerifiedAt, lang: u?.lang ?? null };
  }

  async workspaces(userId: string) {
    const ms = await this.db.membership.findMany({
      where: { userId },
      select: { role: true, workspace: { select: { id: true, name: true, personal: true } } },
      orderBy: [{ workspace: { personal: 'desc' } }, { workspace: { name: 'asc' } }],
    });
    return ms.map((m) => ({ ...m.workspace, role: m.role }));
  }
}

export function parseCookies(header = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // malformed cookie: ignore
    }
  }
  return out;
}
