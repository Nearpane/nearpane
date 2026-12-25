//   GET    /api/workspaces                          yours, with your role and counts
//   POST   /api/workspaces                          {name} -> new team (you own it)
//   PATCH  /api/workspaces/:id                      {name}            admin+
//   DELETE /api/workspaces/:id                      delete a team     owner
//   GET    /api/workspaces/:id/members              members (+ pending invites for admins)
//   POST   /api/workspaces/:id/invites              {email, role}     admin+ -> {token}
//   DELETE /api/workspaces/:id/invites/:inviteId    revoke            admin+
//   PATCH  /api/workspaces/:id/members/:userId      {role}            admin+ (owners for owners)
//   DELETE /api/workspaces/:id/members/:userId      remove, or leave (yourself)
//   GET    /api/workspaces/:id/activity?before=     activity log, newest first (members)
//   GET    /api/workspaces/:id/usage                plan, limits and usage (members)
//   PUT    /api/workspaces/:id/relay                {on}  allow the relay fallback (admin+)
//   PUT    /api/workspaces/:id/plan                 {plan}  pick a plan, while that's free (owners)
//   GET    /api/invites/:token                      what the invite is for
//   POST   /api/invites/:token/accept               join (must be the invited email)
//   GET    /api/invites/:token/preview              what it is for, without logging in (sign-up page)

import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import type { SessionUser } from '../auth/auth.service.js';
import { CurrentUser, SessionGuard } from '../auth/session.guard.js';
import { WorkspacesService } from './workspaces.service.js';

const token = (t: string) => {
  if (!/^rdi_[A-Za-z0-9_-]{20,64}$/.test(t)) throw new NotFoundException('This invite link is not valid');
  return t;
};

/** The one invite route that works before you have an account: the link itself is the secret. */
@Controller('api')
export class InvitePreviewController {
  constructor(private readonly ws: WorkspacesService) {}

  @Get('invites/:token/preview')
  preview(@Param('token') t: string) {
    return this.ws.previewInvite(token(t));
  }
}

@Controller('api')
@UseGuards(SessionGuard)
export class WorkspacesController {
  constructor(private readonly ws: WorkspacesService) {}

  @Get('workspaces/:id/activity')
  async activity(@CurrentUser() u: SessionUser, @Param('id') id: string, @Query('before') before?: string) {
    return { activity: await this.ws.activityLog(u.id, id, typeof before === 'string' ? before : undefined) };
  }

  @Get('workspaces/:id/usage')
  async usage(@CurrentUser() u: SessionUser, @Param('id') id: string) {
    return { usage: await this.ws.usage(u.id, id) };
  }

  @Put('workspaces/:id/relay')
  async relay(@CurrentUser() u: SessionUser, @Param('id') id: string, @Body() b: { on?: unknown }) {
    return { usage: await this.ws.setRelay(u.id, id, b?.on) };
  }

  @Put('workspaces/:id/plan')
  async plan(@CurrentUser() u: SessionUser, @Param('id') id: string, @Body() b: { plan?: unknown }) {
    return { usage: await this.ws.setPlan(u.id, id, b?.plan) };
  }

  @Get('workspaces')
  async list(@CurrentUser() u: SessionUser) {
    return { workspaces: await this.ws.list(u.id) };
  }

  @Post('workspaces')
  @HttpCode(200)
  async create(@CurrentUser() u: SessionUser, @Body() b: { name?: unknown }) {
    return { workspace: await this.ws.create(u.id, b?.name) };
  }

  @Patch('workspaces/:id')
  async rename(@CurrentUser() u: SessionUser, @Param('id') id: string, @Body() b: { name?: unknown }) {
    await this.ws.rename(u.id, id, b?.name);
    return { ok: true };
  }

  @Delete('workspaces/:id')
  async remove(@CurrentUser() u: SessionUser, @Param('id') id: string) {
    await this.ws.remove(u.id, id);
    return { ok: true };
  }

  @Get('workspaces/:id/members')
  members(@CurrentUser() u: SessionUser, @Param('id') id: string) {
    return this.ws.members(u.id, id);
  }

  @Post('workspaces/:id/invites')
  @HttpCode(200)
  invite(@CurrentUser() u: SessionUser, @Param('id') id: string, @Body() b: { email?: unknown; role?: unknown }) {
    return this.ws.invite(u.id, id, b ?? {});
  }

  @Delete('workspaces/:id/invites/:inviteId')
  async revoke(@CurrentUser() u: SessionUser, @Param('id') id: string, @Param('inviteId') inviteId: string) {
    await this.ws.revokeInvite(u.id, id, inviteId);
    return { ok: true };
  }

  @Patch('workspaces/:id/members/:userId')
  async setRole(@CurrentUser() u: SessionUser, @Param('id') id: string, @Param('userId') userId: string, @Body() b: { role?: unknown }) {
    await this.ws.setRole(u.id, id, userId, b?.role);
    return { ok: true };
  }

  @Delete('workspaces/:id/members/:userId')
  async removeMember(@CurrentUser() u: SessionUser, @Param('id') id: string, @Param('userId') userId: string) {
    await this.ws.removeMember(u.id, id, userId);
    return { ok: true };
  }

  @Get('invites/:token')
  describe(@CurrentUser() u: SessionUser, @Param('token') t: string) {
    return this.ws.describeInvite(token(t), u);
  }

  @Post('invites/:token/accept')
  @HttpCode(200)
  accept(@CurrentUser() u: SessionUser, @Param('token') t: string) {
    return this.ws.accept(token(t), u);
  }
}
