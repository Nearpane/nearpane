// The server's JSON API (apps/server). Errors come back as {error}.

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((data as { error?: string }).error || `HTTP ${res.status}`, res.status);
  return data as T;
}

export interface User {
  id: string;
  email: string;
  /** Proved by a link sent there (GET /api/me only). */
  emailVerified?: boolean;
  /** The language of their emails; null: not known yet (GET /api/me only). */
  lang?: string | null;
}

export interface DeviceInfo {
  hostname?: string;
  os?: string;
  desktop?: string;
  version?: string;
  /** CI build number (commit time); 0 for a local build. */
  build?: number;
  commit?: string;
  platform?: string;
  /** A newer version waiting for the viewer to leave, or why the last check failed. */
  update?: { ready?: string; error?: string };
  screen?: [number, number];
  /** Something about the screen to show, e.g. the virtual display unavailable. */
  notice?: string;
  /** Remote actions the agent can do. */
  actions?: string[];
  /** The transports it can stream over; older agents don't say. */
  transports?: string[];
  system?: SystemInfo;
  access?: 'account' | 'link';
  /** Nobody is signed in; connecting opens a new desktop session (Linux). */
  signedOut?: boolean;
}

export type Settings = Partial<{
  fps: number;
  bitrateKbps: number;
  fastFps: number;
  fastBitrateKbps: number;
  allowResize: boolean;
  virtualDisplay: boolean;
  clipboard: boolean;
  fileTransfer: boolean;
  autoUpdate: boolean;
  thumbnails: boolean;
  transport: 'webrtcbin' | 'str0m';
}>;

export interface SystemInfo {
  osName?: string;
  osVersion?: string;
  kernel?: string;
  cpu?: string;
  cores?: number;
  memTotal?: number;
  memUsed?: number;
  diskTotal?: number;
  diskFree?: number;
  uptime?: number;
  ips?: string[];
  user?: string;
}

/** Someone viewing a desktop right now. */
export interface Viewer {
  sid: string;
  email: string | null;
  via: 'pass' | 'link' | 'share' | null;
  share: string | null;
  ip: string;
  userAgent: string;
  since: string;
  /** How media flows, as the browser reports it (null: not yet known). */
  path: 'direct' | 'relay' | null;
}

/** A past or current session with a desktop. */
export interface Connection {
  id: string;
  via: 'pass' | 'link' | 'share';
  email: string | null;
  share: string | null;
  ip: string;
  userAgent: string;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  path: 'direct' | 'relay' | null;
  /** Sent and received over that path. */
  bytes: number;
}

export interface Share {
  id: string;
  label: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  createdBy: string | null;
  sessions: number;
  viewing: number;
}

export interface Activity {
  id: string;
  kind: string;
  actor: string | null;
  device: { id: string; name: string } | null;
  data: Record<string, unknown>;
  at: string;
}

export interface Release {
  version: string;
  build: number;
  commit: string;
}

/**
 * GET/POST /api/me/relay: the regions with relays now, and the one this
 * account chose (null: the nearest). `stun`: where to time each of the
 * region's relays from the browser; `nodes`: how many relays it has.
 */
export interface RelayChoices {
  choice: string | null;
  relays: { id: string; name: string; region: string | null; stun: string[]; nodes: number }[];
}

export type Role = 'owner' | 'admin' | 'member';
export const canManage = (role?: Role | null) => role === 'owner' || role === 'admin';

export type PlanId = 'free' | 'pro' | 'team';

/** GET /api/workspaces/:id/usage (apps/server/src/plans). */
export interface Usage {
  plan: PlanId;
  planName: string;
  /** Whether this server holds workspaces to their plan (PLAN_LIMITS). */
  planLimits: boolean;
  /** null: no limit. */
  limits: { devices: number | null; members: number | null; sharesPerDevice: number | null; relay: boolean; relayBytesPerMonth: number | null };
  /** While plans cost nothing: the last day of that (YYYY-MM-DD, UTC) and the plans an owner can pick. */
  offer: { until: string; plans: { id: PlanId; name: string; price: number; limits: Usage['limits'] }[] } | null;
  /** This plan was picked under the offer, and ends with it. */
  planOffer: boolean;
  relayOn: boolean;
  /** all: every session may use the relay; plan: the plan decides; off: direct only. */
  relayPolicy: 'all' | 'plan' | 'off';
  usage: { devices: number; members: number; relayBytes: number };
}

export interface Workspace {
  id: string;
  name: string;
  personal: boolean;
  plan: PlanId;
  role: Role;
  members: number;
  devices: number;
}

export interface Device {
  id: string;
  name: string;
  workspace: { id: string; name: string };
  /** Your role in the desktop's workspace. */
  role: Role;
  info: DeviceInfo;
  settings: Settings;
  lastSeen: string;
  online: boolean;
  active: boolean;
  tags: string[];
  thumbnailAt: string | null;
  onlineSince: string | null;
  /** The agent's public address, as the server sees it. */
  agentIp: string | null;
  viewers: Viewer[];
  /** The release the server offers this desktop, and whether it runs an older one. */
  update: { latest: Release | null; available: boolean };
}

/** "0.1.0 · 30ce6a9" */
export const versionText = (v: { version?: string; commit?: string }) =>
  v.version ? [`v${v.version}`, v.commit && v.commit !== 'local' ? v.commit : null].filter(Boolean).join(' · ') : null;
