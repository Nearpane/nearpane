//   GET    /api/devices           desktops in the user's workspaces (?workspace=<id> for one), with live status
//   POST   /api/devices/:id/move  {workspaceId}  admin in both
//   PATCH  /api/devices/:id       {name?, settings?, clear?: [setting names]}
//   POST   /api/devices/:id/update  ask the agent to update now (admin+)
//   DELETE /api/devices/:id       remove from the workspace (the agent goes back to link only)
//   POST   /api/enroll-tokens     {workspaceId?} -> one-time token for `rdesk-agent install --token`

import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { DEVICE_ID_RE } from '../signaling/registry.js';
import type { SessionUser } from '../auth/auth.service.js';
import { CurrentUser, SessionGuard } from '../auth/session.guard.js';
import { DevicesService } from './devices.service.js';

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
    await this.devices.requestUpdate(user.id, checkId(id));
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
