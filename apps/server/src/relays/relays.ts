// TURN relays, each with a name people pick it by (account setting "relay").
//
// People pick a region, not a relay: relays that announce the same region
// (eu-frankfurt) are one choice, shown by its first relay's name, and a
// session in it gets all of them (the browser uses the nearest that answers).
// A relay without a region (TURN_RELAYS, TURN_URLS) is a region of its own.
//
//   TURN_RELAYS=Singapore=turn:sg.example.com:3478?transport=udp,turn:sg.example.com:3478?transport=tcp;Frankfurt=turn:fra.example.com:3478?transport=udp
//
// Relays are separated by ";", a relay's addresses by ",". TURN_URLS (the
// older setting, no names) still works: its addresses are grouped by host,
// and each host is a relay named after it. Every relay must share
// TURN_SECRET, since the credentials are minted once per session.

export interface Relay {
  /** Stable id stored in the account setting (from the name). */
  id: string;
  name: string;
  /** Where it runs (eu-frankfurt), if it announced that. */
  region?: string;
  urls: string[];
}

const list = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);

/** turn:host:3478?transport=udp, turns:host, turn:[::1]:3478 → the host. */
export function relayHost(url: string): string {
  const rest = url.replace(/^turns?:/, '').split('?')[0];
  if (rest.startsWith('[')) return rest.slice(0, rest.indexOf(']') + 1);
  return rest.split(':')[0];
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'relay';

export function parseRelays(turnRelays = '', turnUrls = ''): Relay[] {
  const named: { name: string; urls: string[] }[] = [];
  for (const entry of turnRelays.split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = entry.indexOf('=');
    // "name=urls"; the urls themselves contain "=" (transport=udp), so split on the first.
    const name = eq > 0 && !/^turns?:/.test(entry) ? entry.slice(0, eq).trim() : '';
    const urls = list(name ? entry.slice(eq + 1) : entry).filter((u) => /^turns?:/.test(u));
    if (urls.length) named.push({ name: name || relayHost(urls[0]), urls });
  }
  const byHost = new Map<string, string[]>();
  for (const u of list(turnUrls).filter((u) => /^turns?:/.test(u))) {
    const h = relayHost(u);
    byHost.set(h, [...(byHost.get(h) ?? []), u]);
  }
  for (const [host, urls] of byHost) named.push({ name: host, urls });

  const seen = new Set<string>();
  return named.map(({ name, urls }) => {
    const base = slug(name);
    let id = base;
    for (let n = 2; seen.has(id); n++) id = `${base}-${n}`;
    seen.add(id);
    return { id, name, urls };
  });
}

/** The region a relay counts under: the one it announced, else its own id. */
export const areaOf = (r: Relay) => r.region || r.id;

/** The regions people pick from, in the order their first relay comes. */
export interface RelayArea {
  /** The region (eu-frankfurt), or a lone relay's id: what the account setting stores. */
  id: string;
  name: string;
  /** As announced; null for relays from the configuration. */
  region: string | null;
  relays: Relay[];
}

export function relayAreas(relays: Relay[]): RelayArea[] {
  const areas = new Map<string, RelayArea>();
  for (const r of relays) {
    const id = areaOf(r);
    const a = areas.get(id);
    if (a) a.relays.push(r);
    else areas.set(id, { id, name: r.name, region: r.region || null, relays: [r] });
  }
  return [...areas.values()];
}

/**
 * A stored choice as a region: the region itself, or (as stored before
 * regions) a relay's id, which counts as its region. null when neither is on
 * offer now.
 */
export function choiceArea(relays: Relay[], choice: string | null | undefined): string | null {
  if (!choice) return null;
  if (relays.some((r) => areaOf(r) === choice)) return choice;
  const r = relays.find((x) => x.id === choice);
  return r ? areaOf(r) : null;
}

/** The relays a session gets: the chosen region's, or every relay (the browser then uses the nearest). */
function offered(relays: Relay[], choice: string | null | undefined): Relay[] {
  const area = choiceArea(relays, choice);
  return area ? relays.filter((r) => areaOf(r) === area) : relays;
}

/** The addresses a session gets. */
export function relayUrls(relays: Relay[], choice: string | null | undefined): string[] {
  return offered(relays, choice).flatMap((r) => r.urls);
}

/**
 * Where a browser can time the round trip to a relay: TURN servers answer STUN
 * requests on the same port without credentials. null when the relay has no
 * plain UDP address.
 */
export function stunUrl(urls: string[]): string | null {
  const udp = urls.find((u) => u.startsWith('turn:') && !/transport=tcp/i.test(u));
  return udp ? `stun:${udp.slice('turn:'.length).split('?')[0]}` : null;
}

/**
 * The names of the relays a session is offered, by the host in their
 * addresses: the viewer shows a relay by its name, never by its address.
 */
export function relayNames(relays: Relay[], choice: string | null | undefined): Record<string, string> {
  const area = new Map(relayAreas(relays).map((a) => [a.id, a.name]));
  const names: Record<string, string> = {};
  for (const r of offered(relays, choice)) for (const u of r.urls) names[relayHost(u)] = area.get(areaOf(r)) ?? r.name;
  return names;
}

/** What a relay announces about itself (POST /api/relays/heartbeat). */
export interface Heartbeat {
  id: string;
  name: string;
  region: string;
  urls: string[];
}

const RELAY_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const TURN_URL_RE = /^turns?:[^\s,;]{1,200}$/;

/** A heartbeat's body, checked; null when malformed. `leaving` needs only the id. */
export function parseHeartbeat(body: unknown): (Heartbeat & { leaving: boolean }) | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.id !== 'string' || !RELAY_ID_RE.test(b.id)) return null;
  if (b.leaving === true) return { id: b.id, name: '', region: '', urls: [], leaving: true };
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  const region = b.region === undefined ? '' : typeof b.region === 'string' ? b.region.trim() : null;
  if (!name || name.length > 64 || region === null || region.length > 64) return null;
  if (!Array.isArray(b.urls) || b.urls.length < 1 || b.urls.length > 8) return null;
  if (!b.urls.every((u) => typeof u === 'string' && TURN_URL_RE.test(u))) return null;
  return { id: b.id, name, region, urls: b.urls as string[], leaving: false };
}
