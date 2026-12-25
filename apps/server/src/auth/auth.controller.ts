//   POST /api/signup  {email, password, lang?}   lang: for emails (en, zh, ru)
//   POST /api/login   {email, password}
//   POST /api/logout
//   GET  /api/me
//   GET  /api/auth-options                     {signup, mail}: what the login pages offer
//   POST /api/verify-email {token}              the link from a verification email
//   POST /api/password-reset {email, lang?}            email a reset link (same answer whether or not the account exists)
//   POST /api/password-reset/confirm {token, password}

import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CONFIG, type Config } from '../config.js';
import { MailService } from '../mail/mail.service.js';
import { AuthService, parseCookies, SESSION_COOKIE, SESSION_DAYS, type SessionUser } from './auth.service.js';
import { EmailService } from './email.service.js';
import { CurrentUser, SessionGuard } from './session.guard.js';

interface Credentials {
  email?: unknown;
  password?: unknown;
  lang?: unknown;
}
const creds = (b: Credentials | undefined) => ({
  email: typeof b?.email === 'string' ? b.email : '',
  password: typeof b?.password === 'string' ? b.password : '',
});

@Controller('api')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly emails: EmailService,
    private readonly mail: MailService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  private async startSession(req: Request, res: Response, user: SessionUser) {
    const token = await this.auth.createSession(user.id, { ip: req.ip, userAgent: req.headers['user-agent'] });
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      // Behind Caddy, req.secure comes from X-Forwarded-Proto (trust proxy).
      secure: req.secure,
      path: '/',
      maxAge: SESSION_DAYS * 86_400_000,
    });
    return { user };
  }

  @Post('signup')
  @HttpCode(200)
  async signup(@Body() body: Credentials, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { email, password } = creds(body);
    const user = await this.auth.signup(email, password, body?.lang);
    await this.emails.sendVerification(user.id, user.email);
    return this.startSession(req, res, user);
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() body: Credentials, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { email, password } = creds(body);
    return this.startSession(req, res, await this.auth.login(email, password, req.ip ?? 'unknown'));
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) await this.auth.endSession(token);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  }

  @Get('me')
  @UseGuards(SessionGuard)
  async me(@CurrentUser() user: SessionUser) {
    const [profile, workspaces] = await Promise.all([this.auth.profile(user.id), this.auth.workspaces(user.id)]);
    return { user: { ...user, ...profile }, workspaces };
  }

  @Get('auth-options')
  options() {
    return { signup: this.cfg.signup, mail: this.mail.enabled };
  }

  @Post('verify-email')
  @HttpCode(200)
  verify(@Body() body: { token?: unknown }) {
    return this.emails.verify(typeof body?.token === 'string' ? body.token : '');
  }

  @Post('password-reset')
  @HttpCode(200)
  async requestReset(@Body() body: { email?: unknown; lang?: unknown }, @Req() req: Request) {
    await this.emails.requestReset(body?.email, req.ip ?? 'unknown', body?.lang);
    return { ok: true };
  }

  @Post('password-reset/confirm')
  @HttpCode(200)
  async confirmReset(@Body() body: { token?: unknown; password?: unknown }) {
    return this.emails.confirmReset(typeof body?.token === 'string' ? body.token : '', body?.password);
  }
}
