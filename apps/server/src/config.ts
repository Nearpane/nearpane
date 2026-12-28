// Service settings, from the environment (see deploy/server/signal.env.example).

import { resolve } from 'node:path';
import { parseRelays, type Relay } from './relays/relays.js';

export interface Config {
  port: number;
  /** Public traffic arrives via the TLS proxy, so localhost by default. */
  host: string;
  /** The built web app (apps/web/dist). */
  webRoot: string;
  stunUrls: string[];
  /** Every relay's addresses (see turnRelays). */
  turnUrls: string[];
  /** TURN relays by name (relays.ts): TURN_RELAYS, plus TURN_URLS grouped by host. */
  turnRelays: Relay[];
  turnSecret: string;
  /** Lifetime of TURN credentials, seconds. */
  turnTtl: number;
  /**
   * Token relays present to announce themselves (POST /api/relays/heartbeat,
   * relays/). Empty: no self-announcing relays, only TURN_RELAYS / TURN_URLS.
   */
  relayToken: string;
  /** A self-announced relay is offered until this many seconds after its last heartbeat. */
  relayTtl: number;
  /**
   * Who gets TURN credentials (plans/plans.ts): all (every session; the
   * default, for self-hosting), plan (workspaces whose plan includes relay and
   * that have it on), off (nobody: direct connections only).
   */
  relayPolicy: 'all' | 'plan' | 'off';
  /**
   * PLAN_LIMITS=on: workspaces are held to their plan's limits
   * (plans/plans.ts), for a service that sells plans. Off by default: a
   * self-hosted server has no limits.
   */
  planLimits: boolean;
  /**
   * With PLAN_LIMITS=on: the last day (UTC, YYYY-MM-DD) on which owners may
   * put a workspace on a paid plan themselves, for nothing. Plans taken this
   * way end with that day (plans/plans.ts). '': there is no such offer.
   */
  plansFreeUntil: string;
  /** Which proxies' X-Forwarded-* headers to trust (Express "trust proxy"):
   * TRUST_PROXY=1 means Caddy on this machine; "uniquelocal" a proxy on a
   * private network (Docker). false: none. */
  trustProxy: string | false;
  databaseUrl: string;
  /** open: anyone may create an account; closed: no new sign-ups. */
  signup: 'open' | 'closed';
  /** Device ownership file from before the database, imported once. */
  stateFile: string;
  /** Agent release files served at /updates/ ("" = none). */
  updatesDir: string;
  /**
   * Root certificate of the service's own CA, for servers on a private
   * network (install-server.sh --lan, Docker's LAN mode): a file, or a URL to
   * fetch it from. The dashboard puts it into agent install commands.
   */
  caFile: string;
  caUrl: string;
  /**
   * The service's public address (https://rdesk.example.com), for links in
   * emails. Never taken from request headers. Default: http://127.0.0.1:<port>.
   */
  publicUrl: string;
  /**
   * Outgoing mail (email verification, password reset): smtp://user:pass@host:587
   * or smtps://…:465. Empty: emails are only written to the log, password reset
   * by email is off and unverified addresses aren't held back.
   */
  smtpUrl: string;
  /** Sender, e.g. "Tabdoor <no-reply@rdesk.example.com>". */
  mailFrom: string;
}

export const CONFIG = Symbol('CONFIG');

const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** A mistyped date would quietly end (or never end) everyone's plan: refuse to start instead. */
function day(v: string) {
  const d = v.trim();
  if (d && new Date(`${d}T00:00:00Z`).toJSON()?.slice(0, 10) !== d) throw new Error(`PLANS_FREE_UNTIL must be a date like 2027-03-31, not "${v}"`);
  return d;
}

function relaySettings(env: NodeJS.ProcessEnv) {
  const turnRelays = parseRelays(env.TURN_RELAYS, env.TURN_URLS);
  return { turnRelays, turnUrls: turnRelays.flatMap((r) => r.urls) };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '127.0.0.1',
    webRoot: env.WEB_ROOT ?? resolve(import.meta.dirname, '../../web/dist'),
    stunUrls: list(env.STUN_URLS ?? 'stun:stun.l.google.com:19302'),
    ...relaySettings(env),
    turnSecret: env.TURN_SECRET ?? '',
    turnTtl: Number(env.TURN_TTL ?? 6 * 3600),
    relayToken: env.RELAY_TOKEN ?? '',
    relayTtl: Number(env.RELAY_TTL ?? 90),
    relayPolicy: env.RELAY_POLICY === 'plan' || env.RELAY_POLICY === 'off' ? env.RELAY_POLICY : 'all',
    planLimits: env.PLAN_LIMITS === 'on',
    plansFreeUntil: day(env.PLANS_FREE_UNTIL ?? '2027-03-31'),
    trustProxy: !env.TRUST_PROXY || env.TRUST_PROXY === '0' ? false : env.TRUST_PROXY === '1' ? 'loopback' : env.TRUST_PROXY,
    databaseUrl: env.DATABASE_URL ?? '',
    signup: env.SIGNUP === 'closed' ? 'closed' : 'open',
    stateFile: env.STATE_FILE ?? '',
    updatesDir: env.UPDATES_DIR ?? '/opt/rdesk/updates',
    caFile: env.CA_FILE ?? '',
    caUrl: env.CA_URL ?? '',
    publicUrl: (env.PUBLIC_URL || `http://127.0.0.1:${env.PORT ?? 8080}`).replace(/\/+$/, ''),
    smtpUrl: env.SMTP_URL ?? '',
    mailFrom: env.MAIL_FROM ?? 'Tabdoor <no-reply@localhost>',
  };
}
