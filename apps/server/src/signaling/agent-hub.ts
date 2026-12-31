// The agents connected right now (in memory; one service process), shared by
// the signaling service and the dashboard API.

import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';

export interface AgentInfo {
  hostname?: string;
  os?: string;
  version?: string;
  /** Build number (commit time of a CI build; 0 = a local build). */
  build?: number;
  commit?: string;
  /** Update channel, e.g. "linux-x86_64". */
  platform?: string;
  /** A newer version waiting for the viewer to leave, or why the last check failed. */
  update?: { ready?: string; error?: string };
  desktop?: string;
  screen?: [number, number];
  /** Something about the screen to show, e.g. the virtual display unavailable. */
  notice?: string;
  /** "account": accepts server passes; "link": only the connect link. */
  access?: 'account' | 'link';
  /** Remote actions it can do (see devices.service ACTIONS). */
  actions?: string[];
  /** The transports it can stream over (the `transport` setting); older agents don't say. */
  transports?: string[];
  /** About the machine, refreshed every few minutes. */
  system?: SystemInfo;
  /** Nobody is signed in: the agent opens a desktop session on connecting (Linux --session-cmd). */
  signedOut?: boolean;
}

export interface SystemInfo {
  osName?: string;
  osVersion?: string;
  kernel?: string;
  cpu?: string;
  cores?: number;
  /** Bytes. */
  memTotal?: number;
  memUsed?: number;
  diskTotal?: number;
  diskFree?: number;
  /** Seconds since boot. */
  uptime?: number;
  /** The machine's own addresses (LAN). */
  ips?: string[];
  /** The signed-in user at the console, if any. */
  user?: string;
}

/** A browser session with a desktop, for the dashboard and history. */
export interface Viewer {
  sid: string;
  /** Logged in to the dashboard (whichever way it got in). */
  userId?: string;
  email?: string;
  /** How it got in: pass (dashboard), link (connect link), share (share link); null until it says hello. */
  via: 'pass' | 'link' | 'share' | null;
  shareId?: string;
  shareLabel?: string;
  ip: string;
  userAgent: string;
  joinedAt: Date;
  /** Set once the agent let it in and started streaming (a connections row exists then). */
  streamingSince?: Date;
  /** Why it ended, if the server ended it. */
  endReason?: string;
  /** How media flows, as the browser last reported it. */
  path?: 'direct' | 'relay';
  /** Bytes sent and received so far. */
  bytes: number;
  /** The browser's last running total (it restarts if the candidate pair changes). */
  reported: number;
  /** The workspace whose relay allowance this session counts against (null: none). */
  relayWorkspace: string | null;
  /** Writing its connections row (the end is written after it). */
  recorded?: Promise<unknown>;
}

export interface AgentEntry {
  ws: WebSocket;
  /** Browser sockets by session id. */
  clients: Map<string, WebSocket>;
  viewers: Map<string, Viewer>;
  info: AgentInfo;
  /** A browser is viewing it. */
  active: boolean;
  /** When this connection of the agent began, and from where. */
  connectedAt: Date;
  ip: string;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
}

@Injectable()
export class AgentHub {
  readonly agents = new Map<string, AgentEntry>();
  private readonly pending = new Map<string, (r: ActionResult) => void>();

  /** Send a request to an agent and wait for its {type:'action-result', id}; null on timeout or offline. */
  request(id: string, msg: object, timeoutMs = 10_000): Promise<ActionResult | null> {
    const a = this.agents.get(id);
    if (!a || a.ws.readyState !== a.ws.OPEN) return Promise.resolve(null);
    const reqId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        resolve(null);
      }, timeoutMs);
      this.pending.set(reqId, (r) => {
        clearTimeout(timer);
        this.pending.delete(reqId);
        resolve(r);
      });
      a.ws.send(JSON.stringify({ ...msg, id: reqId }));
    });
  }

  /** An agent's answer to request(). */
  answered(reqId: unknown, ok: unknown, error: unknown) {
    if (typeof reqId !== 'string') return;
    this.pending.get(reqId)?.({ ok: ok === true, ...(typeof error === 'string' && error ? { error: error.slice(0, 300) } : {}) });
  }

  live(id: string) {
    const a = this.agents.get(id);
    return {
      online: !!a,
      active: !!a?.active,
      onlineSince: a?.connectedAt ?? null,
      agentIp: a?.ip ?? null,
      viewers: [...(a?.viewers.values() ?? [])]
        .filter((v) => v.streamingSince)
        .map((v) => ({ sid: v.sid, email: v.email ?? null, via: v.via, share: v.shareLabel ?? null, ip: v.ip, userAgent: v.userAgent, since: v.streamingSince, path: v.path ?? null })),
    };
  }

  /**
   * End a browser's session. The agent is told directly: once connected, a
   * session runs peer to peer and outlives the browser's link to the server
   * (client-left alone doesn't end it).
   */
  disconnect(id: string, sid: string, reason: string) {
    const a = this.agents.get(id);
    const c = a?.clients.get(sid);
    if (!a || !c) return false;
    const v = a.viewers.get(sid);
    if (v) v.endReason = reason;
    if (a.ws.readyState === a.ws.OPEN) a.ws.send(JSON.stringify({ type: 'bye', sid, reason }));
    if (c.readyState === c.OPEN) c.send(JSON.stringify({ type: 'bye', reason }));
    c.close(4005, reason.slice(0, 100));
    return true;
  }

  /** End every session that came in through a share link. */
  disconnectShare(shareId: string, reason: string) {
    for (const [id, a] of this.agents) {
      for (const v of a.viewers.values()) if (v.shareId === shareId) this.disconnect(id, v.sid, reason);
    }
  }

  /** Send a message to a connected agent (dropped if it's offline). */
  notify(id: string, msg: object) {
    const a = this.agents.get(id);
    if (a && a.ws.readyState === a.ws.OPEN) a.ws.send(JSON.stringify(msg));
  }
}

/** What an agent may report about itself (shown on the dashboard). */
export function cleanInfo(info: unknown): AgentInfo {
  const i = (info && typeof info === 'object' ? info : {}) as Record<string, unknown>;
  const out: AgentInfo = {};
  const str = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 100) : undefined);
  for (const k of ['hostname', 'os', 'version', 'desktop', 'commit', 'platform'] as const) {
    const v = str(i[k]);
    if (v) out[k] = v;
  }
  if (Number.isSafeInteger(i.build) && (i.build as number) >= 0) out.build = i.build as number;
  if (i.update && typeof i.update === 'object') {
    const u = i.update as Record<string, unknown>;
    const ready = str(u.ready);
    const error = typeof u.error === 'string' && u.error ? u.error.slice(0, 200) : undefined;
    if (ready || error) out.update = { ...(ready ? { ready } : {}), ...(error ? { error } : {}) };
  }
  if (Array.isArray(i.screen) && i.screen.length === 2 && i.screen.every(Number.isInteger)) out.screen = i.screen as [number, number];
  if (typeof i.notice === 'string' && i.notice) out.notice = i.notice.slice(0, 400);
  if (i.access === 'account' || i.access === 'link') out.access = i.access;
  if (i.signedOut === true) out.signedOut = true;
  if (Array.isArray(i.actions)) out.actions = i.actions.filter((a): a is string => typeof a === 'string').slice(0, 10).map((a) => a.slice(0, 30));
  if (Array.isArray(i.transports)) out.transports = i.transports.filter((t): t is string => typeof t === 'string').slice(0, 5).map((t) => t.slice(0, 30));
  if (i.system && typeof i.system === 'object') {
    const s = i.system as Record<string, unknown>;
    const sys: SystemInfo = {};
    for (const k of ['osName', 'osVersion', 'kernel', 'cpu', 'user'] as const) {
      const v = str(s[k]);
      if (v) sys[k] = v;
    }
    for (const k of ['cores', 'memTotal', 'memUsed', 'diskTotal', 'diskFree', 'uptime'] as const) {
      if (Number.isSafeInteger(s[k]) && (s[k] as number) >= 0) sys[k] = s[k] as number;
    }
    if (Array.isArray(s.ips)) sys.ips = s.ips.filter((x): x is string => typeof x === 'string' && x.length <= 45).slice(0, 8);
    out.system = sys;
  }
  return out;
}
