// The free offer as the public pages tell it: until this day (UTC, that day
// included) any plan costs nothing. The server decides (PLANS_FREE_UNTIL,
// apps/server/src/config.ts), and the dashboard asks it; keep this date the
// same. Also used at build time by blog/pricing.ts.

export const OFFER_UNTIL = '2027-03-31';

/** The first moment after the offer, ms. */
export const OFFER_END = Date.parse(`${OFFER_UNTIL}T00:00:00Z`) + 86_400_000;

/** "March 31, 2027" */
export const offerDay = (tag: string, day = OFFER_UNTIL) => new Date(`${day}T00:00:00Z`).toLocaleDateString(tag, { dateStyle: 'long', timeZone: 'UTC' });

/** Where "Get Pro" goes: the account page with that plan to confirm, by way of signing up. */
export const planLink = (plan: string) => `/account?plan=${plan}`;
