// The TURN relays sessions are offered: the configured ones (TURN_RELAYS /
// TURN_URLS, relays.ts), then the ones that announce themselves with
// heartbeats (relays.controller.ts), for as long as those keep coming
// (RELAY_TTL). A self-announced relay with the id of a configured one is
// ignored: the configuration wins.

import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG, type Config } from '../config.js';
import { PrismaService } from '../prisma.service.js';
import { type Heartbeat, type Relay, relayNames, relayUrls } from './relays.js';

/** How long one read of the relay table serves sessions (per process). */
const CACHE_MS = 5_000;
/** Rows of relays that went quiet this long ago are deleted. */
const FORGET_MS = 7 * 24 * 3600_000;

@Injectable()
export class RelaysService {
  private readonly log = new Logger('relays');
  private cache: { relays: Relay[]; at: number } | null = null;

  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  /** Every relay on offer now. */
  async list(): Promise<Relay[]> {
    if (!this.cfg.relayToken) return this.cfg.turnRelays;
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.relays;
    try {
      const since = new Date(Date.now() - this.cfg.relayTtl * 1000);
      const rows = await this.db.relay.findMany({
        where: { lastSeen: { gt: since } },
        orderBy: { id: 'asc' },
        select: { id: true, name: true, region: true, urls: true },
      });
      const configured = new Set(this.cfg.turnRelays.map((r) => r.id));
      const relays = [...this.cfg.turnRelays, ...rows.filter((r) => !configured.has(r.id))];
      this.cache = { relays, at: Date.now() };
      return relays;
    } catch (e) {
      // Sessions still get the relays known last (or the configured ones).
      this.log.warn(`relay list: ${e}`);
      return this.cache?.relays ?? this.cfg.turnRelays;
    }
  }

  /** What a session gets: the chosen relay's addresses, or every relay's, and their names by host. */
  async offer(choice: string | null | undefined): Promise<{ urls: string[]; names: Record<string, string> }> {
    const relays = await this.list();
    return { urls: relayUrls(relays, choice), names: relayNames(relays, choice) };
  }

  async heartbeat(h: Heartbeat) {
    const now = new Date();
    const data = { name: h.name, region: h.region, urls: h.urls, lastSeen: now };
    await this.db.relay.upsert({ where: { id: h.id }, create: { id: h.id, ...data }, update: data });
    await this.db.relay.deleteMany({ where: { lastSeen: { lt: new Date(now.getTime() - FORGET_MS) } } });
    this.cache = null;
  }

  /** A relay shutting down: no longer offered, without waiting for RELAY_TTL. */
  async leave(id: string) {
    await this.db.relay.deleteMany({ where: { id } });
    this.cache = null;
  }
}
