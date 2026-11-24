//   POST /api/signup  {email, password}
//   POST /api/login   {email, password}
//   POST /api/logout
//   GET  /api/me

import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService, parseCookies, SESSION_COOKIE, SESSION_DAYS, type SessionUser } from './auth.service.js';
import { CurrentUser, SessionGuard } from './session.guard.js';

interface Credentials {
  email?: unknown;
  password?: unknown;
}
const creds = (b: Credentials | undefined) => ({
  email: typeof b?.email === 'string' ? b.email : '',
  password: typeof b?.password === 'string' ? b.password : '',
});

@Controller('api')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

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
    return this.startSession(req, res, await this.auth.signup(email, password));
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
    return { user, workspaces: await this.auth.workspaces(user.id) };
  }
}
