// TURN relays announcing themselves, so adding or removing one needs no change
// to this service's configuration:
//
//   POST /api/relays/heartbeat   Authorization: Bearer <RELAY_TOKEN>
//     {id, name, region?, urls}   every ~30 s: offered until RELAY_TTL after the last one
//     {id, leaving: true}         on shutdown: taken out at once
//
// Off (404) unless RELAY_TOKEN is set.

import { BadRequestException, Body, Controller, Headers, HttpCode, Inject, NotFoundException, Post, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { CONFIG, type Config } from '../config.js';
import { parseHeartbeat } from './relays.js';
import { RelaysService } from './relays.service.js';

const digest = (s: string) => createHash('sha256').update(s).digest();

@Controller('api/relays')
export class RelaysController {
  constructor(
    private readonly relays: RelaysService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  @Post('heartbeat')
  @HttpCode(200)
  async heartbeat(@Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
    if (!this.cfg.relayToken) throw new NotFoundException();
    const token = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1] ?? '';
    // Compared as hashes: equal lengths, and no timing hint about the token.
    if (!timingSafeEqual(digest(token), digest(this.cfg.relayToken))) throw new UnauthorizedException('Bad relay token');
    const h = parseHeartbeat(body);
    if (!h) throw new BadRequestException('Expected {id, name, region?, urls: ["turn:..."]} or {id, leaving: true}');
    if (h.leaving) await this.relays.leave(h.id);
    else await this.relays.heartbeat(h);
    return { ok: true, ttl: this.cfg.relayTtl };
  }
}
