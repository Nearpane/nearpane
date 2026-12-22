// Plans: what a workspace may use, on a server with PLAN_LIMITS=on
// (config.ts). Without it, the default for self-hosting, nothing is limited.
// There is no billing yet; an operator sets a workspace's plan with
// `rdesk-admin set-plan` (cli.ts). New workspaces start on "free".
//
// Relay (TURN) is the paid fallback for networks where a direct connection
// can't be made. Whether a session gets TURN credentials at all depends on
// RELAY_POLICY (config.ts): "all" (every session, the self-hosted default),
// "plan" (only workspaces whose plan includes relay and that turned it on),
// "off" (nobody).

export const PLAN_IDS = ['free', 'pro', 'team'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

/** null: no limit. */
export interface Limits {
  /** Desktops in the workspace. */
  devices: number | null;
  /** Members of a team, pending invites included (a personal workspace is always 1). */
  members: number | null;
  /** Unexpired, unrevoked share links per desktop. */
  sharesPerDevice: number | null;
  /** May sessions fall back to the TURN relay. */
  relay: boolean;
  /** Relay traffic per calendar month (UTC), bytes. 0 with relay: false. */
  relayBytesPerMonth: number | null;
}

const GB = 1024 ** 3;

export const PLANS: Record<PlanId, { name: string; limits: Limits }> = {
  free: { name: 'Free', limits: { devices: 2, members: 3, sharesPerDevice: 3, relay: false, relayBytesPerMonth: 0 } },
  pro: { name: 'Pro', limits: { devices: 10, members: 5, sharesPerDevice: 20, relay: true, relayBytesPerMonth: 20 * GB } },
  team: { name: 'Team', limits: { devices: 50, members: 50, sharesPerDevice: 50, relay: true, relayBytesPerMonth: 100 * GB } },
};

/** Every workspace's limits without PLAN_LIMITS=on. */
export const UNLIMITED: Limits = { devices: null, members: null, sharesPerDevice: null, relay: true, relayBytesPerMonth: null };

/** Whether `n` is more than the limit allows. */
export const over = (n: number, limit: number | null) => limit !== null && n > limit;

export const isPlan = (p: unknown): p is PlanId => typeof p === 'string' && (PLAN_IDS as readonly string[]).includes(p);

export const planOf = (p: string): PlanId => (isPlan(p) ? p : 'free');

/** First day of the month `at` falls in (UTC): the key relay usage is counted under. */
export function monthStart(at = new Date()) {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}
