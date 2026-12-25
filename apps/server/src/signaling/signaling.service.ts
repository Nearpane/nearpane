// Signaling: routes connection-setup messages between one agent (on the
// user's machine) and the browsers that want to reach it.
//
//   /ws/agent?id=<device>   the agent; first message {type:'register', secret}
//   /ws/client?id=<device>  a browser
//
// In link mode the device key lives only after `#` in the link and every
// security-relevant message is MACed end to end, so this relay can drop
// traffic but cannot impersonate either side. Logged-in members of a
// desktop's workspace additionally get a signed pass (passes.ts) if the
// desktop accepts them. It also hands out short-lived TURN credentials, to
// the sessions RELAY_POLICY and the desktop's plan allow (plans/).
//
// Not a Nest @WebSocketGateway: the wire format is our own {type, ...}
// messages on two paths, so this attaches to the HTTP server's upgrades directly.

import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server } from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { type RawData, type WebSocket, WebSocketServer } from 'ws';
import { AuthService, parseCookies, SESSION_COOKIE, sha256 } from '../auth/auth.service.js';
import { CONFIG, type Config } from '../config.js';
import { ActivityService } from '../activity/activity.service.js';
import { DevicesService } from '../devices/devices.service.js';
import { PrismaService } from '../prisma.service.js';
import { SharesService } from '../devices/shares.service.js';
import { PlanLimitException, PlansService } from '../plans/plans.service.js';
import { RelaysService } from '../relays/relays.service.js';
import { AgentHub, type AgentEntry, cleanInfo, type Viewer } from './agent-hub.js';
import { PassService } from './passes.js';
import { DEVICE_ID_RE, DeviceRegistry } from './registry.js';

const MAX_MSG_BYTES = 256 * 1024; // SDP offers are a few KB; leave headroom
const FROM_CLIENT = new Set(['hello', 'auth', 'answer', 'ice', 'bye']);
const FROM_AGENT = new Set(['challenge', 'offer', 'ice', 'bye', 'error']);
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 60; // websocket upgrades per IP per window
const SECRET_RE = /^[A-Za-z0-9_-]{32,128}$/;
const REGISTER_TIMEOUT_MS = 10_000;
const MAX_THUMBNAIL_B64 = 200 * 1024;
/** Largest believable growth of a session's byte count between two reports. */
const MAX_REPORT_BYTES = 2 * 1024 ** 3;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type Msg = { type: string; [k: string]: unknown };
type Live = WebSocket & { isAlive?: boolean };

/** TURN REST-API style credentials (coturn `use-auth-secret`). */
export function iceServersFor(sid: string, cfg: Pick<Config, 'stunUrls' | 'turnUrls' | 'turnSecret' | 'turnTtl'>, now = Date.now()) {
  const servers: { urls: string[]; username?: string; credential?: string }[] = [];
  if (cfg.stunUrls.length) servers.push({ urls: cfg.stunUrls });
  if (cfg.turnUrls.length && cfg.turnSecret) {
    const username = `${Math.floor(now / 1000) + cfg.turnTtl}:${sid}`;
    const credential = createHmac('sha1', cfg.turnSecret).update(username).digest('base64');
    servers.push({ urls: cfg.turnUrls, username, credential });
  }
  return servers;
}

const parse = (data: RawData): Msg | null => {
  try {
    const msg = JSON.parse(data.toString());
    return msg && typeof msg === 'object' && typeof msg.type === 'string' ? msg : null;
  } catch {
    return null;
  }
};

const send = (ws: WebSocket, msg: object) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
};

@Injectable()
export class SignalingService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('signaling');
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG_BYTES });
  private readonly rate = new Map<string, { start: number; count: number }>();
  private heartbeat?: NodeJS.Timeout;

  constructor(
    private readonly adapter: HttpAdapterHost,
    @Inject(CONFIG) private readonly cfg: Config,
    private readonly db: PrismaService,
    private readonly hub: AgentHub,
    private readonly registry: DeviceRegistry,
    private readonly passes: PassService,
    private readonly auth: AuthService,
    private readonly devices: DevicesService,
    private readonly shares: SharesService,
    private readonly activity: ActivityService,
    private readonly plans: PlansService,
    private readonly relays: RelaysService,
  ) {}

  onApplicationBootstrap() {
    const http: Server = this.adapter.httpAdapter.getHttpServer();
    http.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
    // Drop dead peers so agents don't linger as "online".
    this.heartbeat = setInterval(() => {
      for (const ws of this.wss.clients as Set<Live>) {
        if (!ws.isAlive) ws.terminate();
        else {
          ws.isAlive = false;
          ws.ping();
        }
      }
      const cutoff = Date.now() - RATE_WINDOW_MS;
      for (const [ip, r] of this.rate) if (r.start < cutoff) this.rate.delete(ip);
    }, 30_000);
  }

  onModuleDestroy() {
    clearInterval(this.heartbeat);
    for (const ws of this.wss.clients) ws.terminate();
    this.wss.close();
  }

  private clientIp(req: IncomingMessage) {
    const fwd = this.cfg.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '';
    return fwd || req.socket.remoteAddress || 'unknown';
  }

  private allowed(ip: string) {
    const now = Date.now();
    const r = this.rate.get(ip);
    if (!r || now - r.start > RATE_WINDOW_MS) {
      this.rate.set(ip, { start: now, count: 1 });
      return true;
    }
    r.count += 1;
    return r.count <= RATE_MAX;
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const m = url.pathname.match(/^\/ws\/(agent|client)$/);
    const id = url.searchParams.get('id') ?? '';
    if (!m || !DEVICE_ID_RE.test(id) || !this.allowed(this.clientIp(req))) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws: Live) => {
      ws.isAlive = true;
      ws.on('pong', () => (ws.isAlive = true));
      if (m[1] === 'agent') this.onAgent(ws, id, this.clientIp(req));
      else
        this.onClient(ws, id, req).catch((e) => {
          this.log.error(`client for ${id}: ${e}`);
          ws.close(1011, 'server error');
        });
    });
  }

  // The agent's first message must be {type: 'register', secret}. Messages it
  // sends right behind it (status, enroll) wait until the claim is checked.
  private onAgent(ws: WebSocket, id: string, ip: string) {
    const timer = setTimeout(() => ws.close(4003, 'register first'), REGISTER_TIMEOUT_MS);
    const early: RawData[] = [];
    const hold = (data: RawData) => {
      if (early.length < 20) early.push(data);
    };
    ws.once('message', async (data) => {
      clearTimeout(timer);
      ws.on('message', hold);
      const msg = parse(data);
      if (msg?.type !== 'register' || typeof msg.secret !== 'string' || !SECRET_RE.test(msg.secret)) {
        ws.close(4003, 'register first');
        return;
      }
      let ok: boolean;
      try {
        ok = await this.registry.claim(id, msg.secret);
      } catch (e) {
        this.log.error(`registering ${id}: ${e}`);
        ws.close(1011, 'server error');
        return;
      }
      if (!ok) {
        send(ws, { type: 'error', code: 'taken', message: 'This device id belongs to another agent' });
        ws.close(4003, 'device id taken');
        return;
      }
      ws.off('message', hold);
      this.registered(ws, id, ip, early).catch((e) => this.log.error(`agent ${id}: ${e}`));
    });
  }

  private async registered(ws: WebSocket, id: string, ip: string, early: RawData[]) {
    const prev = this.hub.agents.get(id);
    if (prev) {
      // Latest registration wins (agent restarts leave half-dead sockets);
      // only the owner of the id can get here.
      for (const c of prev.clients.values()) c.close(4001, 'agent replaced');
      prev.ws.close(4000, 'replaced');
    }
    const entry: AgentEntry = { ws, clients: new Map(), viewers: new Map(), info: {}, active: false, connectedAt: new Date(), ip };
    this.hub.agents.set(id, entry);

    // Listen before any await: the agent may send right after `registered`.
    const onMessage = (data: RawData) => {
      const msg = parse(data);
      if (!msg) return;
      if (msg.type === 'action-result') return this.hub.answered(msg.id, msg.ok, msg.error);
      if (msg.type === 'status' || msg.type === 'enroll' || msg.type === 'thumbnail') {
        this.control(ws, id, entry, msg).catch((e) => this.log.error(`agent ${id} ${msg.type}: ${e}`));
        return;
      }
      if (!FROM_AGENT.has(msg.type) || typeof msg.sid !== 'string') return;
      const client = entry.clients.get(msg.sid);
      if (!client) return;
      const { sid: _sid, ...rest } = msg;
      // The agent sends its offer only after the browser authenticated.
      if (msg.type === 'offer') this.streaming(id, entry.viewers.get(msg.sid));
      send(client, rest);
      if (msg.type === 'bye') client.close(1000, 'bye');
    };
    ws.on('message', onMessage);
    for (const data of early) onMessage(data);

    ws.on('close', () => {
      if (this.hub.agents.get(id) === entry) this.hub.agents.delete(id);
      for (const v of entry.viewers.values()) v.endReason ??= 'desktop went offline';
      for (const c of entry.clients.values()) c.close(4002, 'agent offline');
      this.db.device.update({ where: { id }, data: { lastSeen: new Date() } }).catch(() => {});
    });

    // Read before answering: an agent may enroll as soon as it hears
    // `registered`, and must not get this (older) settings message after that.
    const dev = await this.db.device.findUnique({ where: { id }, select: { workspaceId: true, settings: true } });
    send(ws, { type: 'registered', id });
    if (dev?.workspaceId) send(ws, { type: 'settings', settings: dev.settings });
  }

  /** Messages from an agent to the server itself (not relayed). */
  private async control(ws: WebSocket, id: string, entry: AgentEntry, msg: Msg) {
    if (msg.type === 'thumbnail') {
      // A PNG of the screen, only kept for desktops whose settings ask for it.
      const png = typeof msg.png === 'string' && msg.png.length <= MAX_THUMBNAIL_B64 ? Buffer.from(msg.png, 'base64') : null;
      if (!png || !png.subarray(0, 8).equals(PNG_MAGIC)) return;
      const dev = await this.db.device.findUnique({ where: { id }, select: { settings: true, workspaceId: true } });
      if (!dev?.workspaceId || !(dev.settings as { thumbnails?: boolean }).thumbnails) return;
      await this.db.device.update({ where: { id }, data: { thumbnail: png, thumbnailAt: new Date() } });
      return;
    }
    if (msg.type === 'status') {
      if (typeof msg.active === 'boolean') entry.active = msg.active;
      if (msg.info && typeof msg.info === 'object') {
        entry.info = cleanInfo(msg.info);
        const dev = await this.db.device.update({
          where: { id },
          data: { info: entry.info as object, lastSeen: new Date() },
          select: { workspaceId: true },
        });
        // Removed from its workspace while it was offline: tell it.
        if (entry.info.access === 'account' && !dev.workspaceId) send(ws, { type: 'unenrolled' });
      }
      return;
    }
    // enroll: join the workspace a one-time token from the dashboard names.
    const token = typeof msg.token === 'string' ? msg.token : '';
    const tokenHash = sha256(token);
    let workspace;
    try {
      workspace = await this.enroll(id, tokenHash);
    } catch (e) {
      if (!(e instanceof PlanLimitException)) throw e;
      send(ws, { type: 'error', code: 'enroll', message: e.message });
      return;
    }
    if (!workspace) {
      send(ws, { type: 'error', code: 'enroll', message: 'This token is invalid, used or expired; create a new one in the dashboard' });
      return;
    }
    send(ws, { type: 'enrolled', serverKey: this.passes.publicKey, workspace: workspace.name });
    await this.activity.record(workspace.id, workspace.by, 'device.added', id, { name: entry.info.hostname ?? id });
    const dev = await this.db.device.findUnique({ where: { id }, select: { settings: true } });
    send(ws, { type: 'settings', settings: dev?.settings ?? {} });
  }

  /** Join the workspace an enroll token names (single use). */
  private enroll(id: string, tokenHash: ReturnType<typeof sha256>) {
    return this.db.$transaction(async (tx) => {
      const t = await tx.enrollToken.findUnique({ where: { tokenHash } });
      if (!t || t.usedAt || t.expiresAt <= new Date()) return null;
      // The plan's desktop limit (checked when the token was made, too).
      const already = await tx.device.findUnique({ where: { id }, select: { workspaceId: true } });
      if (already?.workspaceId !== t.workspaceId) await this.plans.checkDevices(t.workspaceId, 1, tx);
      // Single use, even with two agents racing: only one update matches.
      const used = await tx.enrollToken.updateMany({ where: { tokenHash, usedAt: null }, data: { usedAt: new Date(), deviceId: id } });
      if (used.count !== 1) return null;
      await tx.device.update({ where: { id }, data: { workspaceId: t.workspaceId } });
      const w = await tx.workspace.findUnique({ where: { id: t.workspaceId }, select: { name: true } });
      return w && { ...w, id: t.workspaceId, by: t.createdBy };
    });
  }

  private async onClient(ws: WebSocket, id: string, req: IncomingMessage) {
    const agent = this.hub.agents.get(id);
    if (!agent) {
      send(ws, { type: 'error', code: 'offline', message: 'Agent is not connected' });
      ws.close(4004, 'offline');
      return;
    }
    const sid = randomUUID();
    const user = await this.auth.userForToken(parseCookies(req.headers.cookie)[SESSION_COOKIE]).catch(() => null);
    // TURN only for sessions the relay policy and the desktop's plan allow:
    // the relay the viewer chose in their account, else every relay (the
    // browser measures them and uses the nearest).
    const relay = await this.plans.relayAllowed(id);
    const choice = user ? (await this.db.user.findUnique({ where: { id: user.id }, select: { relay: true } }))?.relay : null;
    const { urls: turnUrls, names: relayNames } = relay.ok ? await this.relays.offer(choice) : { urls: [], names: {} };
    // A viewer set to "direct only" gets no relay, and neither does the agent
    // (either side's relay would do); it still hears whether there is one.
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const relayOffered = turnUrls.length > 0 && !!this.cfg.turnSecret;
    const iceServers = iceServersFor(sid, { ...this.cfg, turnUrls: query.get('route') === 'direct' ? [] : turnUrls });
    const shareToken = query.get('share');
    const share = shareToken ? await this.shares.resolve(shareToken) : null;
    if (shareToken && share?.deviceId !== id) {
      send(ws, { type: 'error', code: 'share', message: 'This share link has expired or was revoked' });
      ws.close(4006, 'share');
      return;
    }
    // Logged-in members of the desktop's workspace, and holders of a share
    // link, get a pass if the desktop accepts them (access "account");
    // otherwise only the link's key works.
    // An agent that has just connected (it restarts after each resize on
    // Windows) reports its access mode a moment later: until then, go by what
    // it reported last time rather than turn the viewer away.
    let access = agent.info.access;
    if (access === undefined) {
      const dev = await this.db.device.findUnique({ where: { id }, select: { info: true } });
      access = cleanInfo(dev?.info).access;
    }
    let pass: { pass: string; sessionKey: string } | undefined;
    if (access === 'account') {
      if (share) pass = this.passes.issue({ deviceId: id, sid, email: `share link "${share.label}"` });
      else if (user && (await this.devices.canAccess(user.id, id))) pass = this.passes.issue({ deviceId: id, sid, email: user.email });
    }
    if (ws.readyState !== ws.OPEN || this.hub.agents.get(id) !== agent) {
      ws.close(4002, 'agent offline');
      return;
    }
    const viewer: Viewer = {
      sid,
      userId: user?.id,
      email: user?.email,
      via: null,
      shareId: share?.id,
      shareLabel: share?.label,
      ip: this.clientIp(req),
      userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
      joinedAt: new Date(),
      bytes: 0,
      reported: 0,
      relayWorkspace: relay.workspaceId,
    };
    agent.viewers.set(sid, viewer);
    agent.clients.set(sid, ws);
    send(ws, { type: 'config', sid, iceServers, relay: relayOffered, relayNames, ...(pass ?? {}) });
    send(agent.ws, { type: 'client-joined', sid, iceServers });

    ws.on('message', (data) => {
      const msg = parse(data);
      if (msg?.type === 'path') return this.path(viewer, msg);
      if (!msg || !FROM_CLIENT.has(msg.type)) return;
      if (msg.type === 'hello' && !viewer.via) viewer.via = msg.pass ? (share ? 'share' : 'pass') : 'link';
      send(agent.ws, { ...msg, sid });
    });

    ws.on('close', () => {
      if (agent.clients.get(sid) === ws) {
        agent.clients.delete(sid);
        agent.viewers.delete(sid);
        send(agent.ws, { type: 'client-left', sid });
      }
      if (viewer.recorded) {
        const endedAt = new Date();
        viewer.recorded
          .then(() =>
            this.db.connection.update({
              where: { id: sid },
              data: { endedAt, endReason: viewer.endReason ?? 'closed', path: viewer.path ?? null, bytes: BigInt(viewer.bytes) },
            }),
          )
          .catch((e) => this.log.warn(`connection ${sid} end: ${e}`));
      }
    });
  }

  /**
   * The browser's report of how media flows: {relay, bytes}, bytes being its
   * running total over the selected candidate pair. Relay traffic counts
   * against the workspace's monthly allowance (plans/).
   */
  private path(v: Viewer, msg: Msg) {
    if (typeof msg.relay !== 'boolean' || typeof msg.bytes !== 'number' || !Number.isFinite(msg.bytes)) return;
    // A new candidate pair starts counting from zero again.
    const grown = msg.bytes >= v.reported ? msg.bytes - v.reported : msg.bytes;
    if (grown < 0 || grown > MAX_REPORT_BYTES) return;
    v.reported = msg.bytes;
    v.bytes += grown;
    v.path = msg.relay ? 'relay' : 'direct';
    if (msg.relay && v.relayWorkspace && v.streamingSince) {
      this.plans.addRelayBytes(v.relayWorkspace, grown).catch((e) => this.log.warn(`relay usage: ${e}`));
    }
  }

  /** The agent let a browser in: start its history row. */
  private streaming(deviceId: string, v: Viewer | undefined) {
    if (!v || v.streamingSince) return;
    v.streamingSince = new Date();
    v.recorded = this.db.connection
      .create({
        data: {
          id: v.sid,
          deviceId,
          userId: v.userId ?? null,
          via: v.via ?? 'link',
          shareId: v.shareId ?? null,
          ip: v.ip,
          userAgent: v.userAgent,
          startedAt: v.streamingSince,
        },
      })
      .catch((e) => this.log.warn(`connection ${v.sid}: ${e}`));
  }
}
