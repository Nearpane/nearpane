//   GET    /api/devices           desktops in the user's workspaces (?workspace=<id> for one), with live status
//   POST   /api/devices/:id/move  {workspaceId}  admin in both
//   PATCH  /api/devices/:id       {name?, settings?, clear?: [setting names]}
//   GET    /api/devices/:id       one desktop
//   GET    /api/devices/:id/connections?before=  session history, newest first
//   GET    /api/devices/:id/thumbnail            screen preview (PNG), if enabled
//   DELETE /api/devices/:id/sessions/:sid        disconnect a viewer (admin+)
//   POST   /api/devices/:id/actions  {action, text?}  restart-agent | lock | message | reboot (admin+)
//   GET    /api/devices/:id/shares               share links (admin+)
//   POST   /api/devices/:id/shares   {label, hours} -> {token}  (admin+)
//   DELETE /api/devices/:id/shares/:shareId      revoke, ending its sessions (admin+)
//   GET    /api/shares/:token        what a share link opens (no login)
//   POST   /api/devices/:id/update  ask the agent to update now (admin+)
//   DELETE /api/devices/:id       remove from the workspace (the agent goes back to link only)
//   POST   /api/enroll-tokens     {workspaceId?} -> one-time token for `tabdoor-agent install --token`

import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { DEVICE_ID_RE } from '../signaling/registry.js';
import type { SessionUser } from '../auth/auth.service.js';
import { CurrentUser, SessionGuard } from '../auth/session.guard.js';
import { DevicesService } from './devices.service.js';
import { SHARE_TOKEN_RE } from './shares.service.js';

const checkId = (id: string) => {
  if (!DEVICE_ID_RE.test(id)) throw new NotFoundException('No such desktop');
  return id;
};

@Controller('api')
@UseGuards(SessionGuard)
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get('devices')
  async list(@CurrentUser() user: SessionUser, @Query('workspace') workspace?: string) {
    const ws = typeof workspace === 'string' && /^[0-9a-f-]{36}$/i.test(workspace) ? workspace : undefined;
    return { devices: await this.devices.list(user.id, ws) };
  }

  @Get('devices/:id')
  async get(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    return { device: await this.devices.get(user.id, checkId(id)) };
  }

  @Get('devices/:id/connections')
  async connections(@CurrentUser() user: SessionUser, @Param('id') id: string, @Query('before') before?: string) {
    return { connections: await this.devices.connections(user.id, checkId(id), typeof before === 'string' ? before : undefined) };
  }

  @Get('devices/:id/thumbnail')
  async thumbnail(@CurrentUser() user: SessionUser, @Param('id') id: string, @Res() res: Response) {
    const png = await this.devices.thumbnail(user.id, checkId(id));
    res.set({ 'content-type': 'image/png', 'cache-control': 'private, max-age=60' }).send(png);
  }

  @Delete('devices/:id/sessions/:sid')
  async disconnect(@CurrentUser() user: SessionUser, @Param('id') id: string, @Param('sid') sid: string) {
    await this.devices.disconnect(user, checkId(id), sid);
    return { ok: true };
  }

  @Post('devices/:id/actions')
  @HttpCode(200)
  async action(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body() body: { action?: unknown; text?: unknown }) {
    await this.devices.action(user, checkId(id), body ?? {});
    return { ok: true };
  }

  @Get('devices/:id/shares')
  async shares(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    return { shares: await this.devices.listShares(user.id, checkId(id)) };
  }

  @Post('devices/:id/shares')
  @HttpCode(200)
  async createShare(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body() body: { label?: unknown; hours?: unknown }) {
    return { share: await this.devices.createShare(user.id, checkId(id), body ?? {}) };
  }

  @Delete('devices/:id/shares/:shareId')
  async revokeShare(@CurrentUser() user: SessionUser, @Param('id') id: string, @Param('shareId') shareId: string) {
    await this.devices.revokeShare(user.id, checkId(id), shareId);
    return { ok: true };
  }

  @Post('devices/:id/move')
  @HttpCode(200)
  async move(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body() body: { workspaceId?: unknown }) {
    return { device: await this.devices.move(user.id, checkId(id), body?.workspaceId) };
  }

  @Patch('devices/:id')
  async update(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return { device: await this.devices.update(user.id, checkId(id), body ?? {}) };
  }

  @Post('devices/:id/update')
  @HttpCode(202)
  async requestUpdate(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    await this.devices.requestUpdate(user, checkId(id));
    return { ok: true };
  }

  @Delete('devices/:id')
  async remove(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    await this.devices.remove(user.id, checkId(id));
    return { ok: true };
  }

  @Post('enroll-tokens')
  @HttpCode(200)
  async enrollToken(@CurrentUser() user: SessionUser, @Body() body: { workspaceId?: unknown }) {
    const ws = typeof body?.workspaceId === 'string' ? body.workspaceId : undefined;
    return this.devices.createEnrollToken(user.id, ws);
  }
}

/** Share links work without an account. */
@Controller('api')
export class SharesController {
  constructor(private readonly devices: DevicesService) {}

  @Get('shares/:token')
  async describe(@Param('token') token: string) {
    if (!SHARE_TOKEN_RE.test(token)) throw new NotFoundException('This share link has expired or was revoked');
    return { share: await this.devices.describeShare(token) };
  }
}
