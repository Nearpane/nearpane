// Plans: what a workspace may use, on a server with PLAN_LIMITS=on
// (config.ts). Without it, the default for self-hosting, nothing is limited.
// New workspaces start on "free". There is no billing yet. Until
// PLANS_FREE_UNTIL a workspace's owner can pick any plan for nothing; those
// plans (workspaces.plan_offer) end with that day, and the workspace is on
// "free" again. An operator can give a plan that stays, with `set-plan` (cli.ts).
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

/** price: US dollars a month. */
export const PLANS: Record<PlanId, { name: string; price: number; limits: Limits }> = {
  free: { name: 'Free', price: 0, limits: { devices: 2, members: 3, sharesPerDevice: 3, relay: false, relayBytesPerMonth: 0 } },
  pro: { name: 'Pro', price: 4, limits: { devices: 10, members: 5, sharesPerDevice: 20, relay: true, relayBytesPerMonth: 20 * GB } },
  team: { name: 'Team', price: 16, limits: { devices: 50, members: 50, sharesPerDevice: 50, relay: true, relayBytesPerMonth: 100 * GB } },
};

/** Every workspace's limits without PLAN_LIMITS=on. */
export const UNLIMITED: Limits = { devices: null, members: null, sharesPerDevice: null, relay: true, relayBytesPerMonth: null };

/** Whether `n` is more than the limit allows. */
export const over = (n: number, limit: number | null) => limit !== null && n > limit;

export const isPlan = (p: unknown): p is PlanId => typeof p === 'string' && (PLAN_IDS as readonly string[]).includes(p);

export const planOf = (p: string): PlanId => (isPlan(p) ? p : 'free');

/** Whether the free offer still runs: through the whole of its last day (UTC). */
export const offerOpen = (until: string, now = Date.now()) => !!until && now < Date.parse(`${until}T00:00:00Z`) + 86_400_000;

/** Owners are told this many days before the free offer ends. */
export const REMIND_DAYS = [14, 3] as const;

/** Days (UTC) until the offer's last day: 0 on that day, null when there's no offer (any more). */
export const daysLeft = (until: string, now = Date.now()) => (offerOpen(until, now) ? Math.max(0, Math.ceil((Date.parse(`${until}T00:00:00Z`) - now) / 86_400_000)) : null);

/** Which reminder is due now: the latest one reached, or null (too early, or over). */
export function reminderDue(until: string, now = Date.now()): (typeof REMIND_DAYS)[number] | null {
  const left = daysLeft(until, now);
  return left === null ? null : (REMIND_DAYS.findLast((d) => left <= d) ?? null);
}

/** The plan a workspace is on now: one taken under the free offer ends with it. */
export const currentPlan = (w: { plan: string; planOffer: boolean }, until: string, now = Date.now()): PlanId =>
  w.planOffer && !offerOpen(until, now) ? 'free' : planOf(w.plan);

/** First day of the month `at` falls in (UTC): the key relay usage is counted under. */
export function monthStart(at = new Date()) {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}
