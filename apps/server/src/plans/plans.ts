// Plans: what a workspace may use. There is no billing yet; an operator sets a
// workspace's plan with `rdesk-admin set-plan` (cli.ts). New workspaces start
// on "free".
//
// Relay (TURN) is the paid fallback for networks where a direct connection
// can't be made. Whether a session gets TURN credentials at all depends on
// RELAY_POLICY (config.ts): "all" (every session, the self-hosted default),
// "plan" (only workspaces whose plan includes relay and that turned it on),
// "off" (nobody).

export const PLAN_IDS = ['free', 'pro', 'team'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface Limits {
  /** Desktops in the workspace. */
  devices: number;
  /** Members of a team, pending invites included (a personal workspace is always 1). */
  members: number;
  /** Unexpired, unrevoked share links per desktop. */
  sharesPerDevice: number;
  /** May sessions fall back to the TURN relay. */
  relay: boolean;
  /** Relay traffic per calendar month (UTC), bytes. 0 with relay: false. */
  relayBytesPerMonth: number;
}

const GB = 1024 ** 3;

export const PLANS: Record<PlanId, { name: string; limits: Limits }> = {
  free: { name: 'Free', limits: { devices: 2, members: 3, sharesPerDevice: 3, relay: false, relayBytesPerMonth: 0 } },
  pro: { name: 'Pro', limits: { devices: 10, members: 5, sharesPerDevice: 20, relay: true, relayBytesPerMonth: 20 * GB } },
  team: { name: 'Team', limits: { devices: 50, members: 50, sharesPerDevice: 50, relay: true, relayBytesPerMonth: 100 * GB } },
};

export const isPlan = (p: unknown): p is PlanId => typeof p === 'string' && (PLAN_IDS as readonly string[]).includes(p);

export const planOf = (p: string): PlanId => (isPlan(p) ? p : 'free');

/** First day of the month `at` falls in (UTC): the key relay usage is counted under. */
export function monthStart(at = new Date()) {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}
