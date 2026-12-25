//   GET    /api/me/sessions                 signed-in browsers
//   DELETE /api/me/sessions/:id             sign one out
//   POST   /api/me/sessions/sign-out-others
//   POST   /api/me/password  {current, password}   (signs out the other browsers)
//   POST   /api/me/email     {password, email}      (the new address must be verified again)
//   POST   /api/me/verify-email                     send the verification email again
//   GET    /api/me/relay                           the relays, and the one chosen
//   POST   /api/me/relay     {choice}               a relay id, or null for the nearest
//   POST   /api/me/lang      {lang}                 the language of your emails: en, zh or ru
//   POST   /api/me/delete    {password}             delete the account

import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AccountService } from './account.service.js';
import { parseCookies, SESSION_COOKIE, type SessionUser } from './auth.service.js';
import { EmailService } from './email.service.js';
import { CurrentUser, SessionGuard } from './session.guard.js';

const token = (req: Request) => parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? '';

@Controller('api/me')
@UseGuards(SessionGuard)
export class AccountController {
  constructor(
    private readonly account: AccountService,
    private readonly emails: EmailService,
  ) {}

  @Get('sessions')
  async sessions(@CurrentUser() u: SessionUser, @Req() req: Request) {
    return { sessions: await this.account.sessions(u.id, token(req)) };
  }

  @Delete('sessions/:id')
  async signOut(@CurrentUser() u: SessionUser, @Param('id') id: string) {
    await this.account.signOut(u.id, id);
    return { ok: true };
  }

  @Post('sessions/sign-out-others')
  @HttpCode(200)
  async signOutOthers(@CurrentUser() u: SessionUser, @Req() req: Request) {
    return { signedOut: await this.account.signOutOthers(u.id, token(req)) };
  }

  @Post('password')
  @HttpCode(200)
  async password(@CurrentUser() u: SessionUser, @Req() req: Request, @Body() body: { current?: unknown; password?: unknown }) {
    return { signedOut: await this.account.changePassword(u.id, token(req), body ?? {}) };
  }

  @Post('email')
  @HttpCode(200)
  async email(@CurrentUser() u: SessionUser, @Body() body: { password?: unknown; email?: unknown }) {
    const user = await this.account.changeEmail(u, body ?? {});
    if (user.email !== u.email) await this.emails.emailChanged(u.id, u.email, user.email);
    return { user };
  }

  @Post('verify-email')
  @HttpCode(200)
  resend(@CurrentUser() u: SessionUser) {
    return this.emails.resendVerification(u);
  }

  @Get('relay')
  relay(@CurrentUser() u: SessionUser) {
    return this.account.relay(u.id);
  }

  @Post('relay')
  @HttpCode(200)
  setRelay(@CurrentUser() u: SessionUser, @Body() body: { choice?: unknown }) {
    return this.account.setRelay(u.id, body?.choice ?? null);
  }

  @Post('lang')
  @HttpCode(200)
  async lang(@CurrentUser() u: SessionUser, @Body() body: { lang?: unknown }) {
    await this.account.setLang(u.id, body?.lang);
    return { ok: true };
  }

  @Post('delete')
  @HttpCode(200)
  async remove(@CurrentUser() u: SessionUser, @Body() body: { password?: unknown }, @Res({ passthrough: true }) res: Response) {
    await this.account.remove(u.id, body ?? {});
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  }
}
