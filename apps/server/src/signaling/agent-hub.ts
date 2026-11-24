// The agents connected right now (in memory; one service process), shared by
// the signaling service and the dashboard API.

import { Injectable } from '@nestjs/common';
import type { WebSocket } from 'ws';

export interface AgentInfo {
  hostname?: string;
  os?: string;
  version?: string;
  desktop?: string;
  screen?: [number, number];
  /** "account": accepts server passes; "link": only the connect link. */
  access?: 'account' | 'link';
}

export interface AgentEntry {
  ws: WebSocket;
  /** Browser sockets by session id. */
  clients: Map<string, WebSocket>;
  info: AgentInfo;
  /** A browser is viewing it. */
  active: boolean;
}

@Injectable()
export class AgentHub {
  readonly agents = new Map<string, AgentEntry>();

  live(id: string) {
    const a = this.agents.get(id);
    return { online: !!a, active: !!a?.active };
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
  for (const k of ['hostname', 'os', 'version', 'desktop'] as const) {
    const v = str(i[k]);
    if (v) out[k] = v;
  }
  if (Array.isArray(i.screen) && i.screen.length === 2 && i.screen.every(Number.isInteger)) out.screen = i.screen as [number, number];
  if (i.access === 'account' || i.access === 'link') out.access = i.access;
  return out;
}
