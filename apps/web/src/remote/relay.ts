// Choosing a TURN relay. TURN_URLS may list relays in several regions (say
// Frankfurt and Hong Kong); a viewer should use the one nearest to them, so
// the long, lossy stretch of the path runs between the relay and the remote
// machine instead of over the viewer's own uplink.

export interface RelayChoice {
  /** The ICE servers to use: STUN plus the nearest relay's addresses. */
  servers: RTCIceServer[];
  /** The relay's host name, when there's more than one to choose from. */
  host: string | null;
  /** Round trip to it, as measured. */
  rttMs: number | null;
}

const PROBE_TIMEOUT_MS = 3000;
/** Measurements are reused for reconnects within this time. */
const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; hosts: string[]; label: string; rttMs: number }>();

const urlsOf = (s: RTCIceServer) => (Array.isArray(s.urls) ? s.urls : [s.urls]);
const isTurn = (u: string) => /^turns?:/.test(u);

/** turn:host:3478?transport=udp, turns:host, turn:[::1]:3478 → the host. */
export function relayHost(url: string): string {
  const rest = url.replace(/^turns?:/, '').split('?')[0];
  if (rest.startsWith('[')) return rest.slice(0, rest.indexOf(']') + 1);
  return rest.split(':')[0];
}

/** TURN addresses by relay host, each with the credentials it came with. */
export function relayGroups(servers: RTCIceServer[]): Map<string, RTCIceServer> {
  const groups = new Map<string, RTCIceServer>();
  for (const s of servers) {
    for (const url of urlsOf(s).filter(isTurn)) {
      const host = relayHost(url);
      const g = groups.get(host);
      if (g) (g.urls as string[]).push(url);
      else groups.set(host, { urls: [url], username: s.username, credential: s.credential });
    }
  }
  return groups;
}

/** The address to probe a relay on: plain UDP if it has one. */
function probeUrl(urls: string[]): string {
  return urls.find((u) => u.startsWith('turn:') && !/transport=tcp/.test(u)) ?? urls[0];
}

/**
 * The relay's address, and the round trip to it in ms: how long getting a
 * relay address takes, halved (an allocation is two exchanges: one is turned
 * away with a nonce, the next one succeeds). null if it doesn't answer.
 */
async function probe(server: RTCIceServer): Promise<{ ip: string; rttMs: number } | null> {
  const pc = new RTCPeerConnection({
    iceServers: [{ ...server, urls: [probeUrl(server.urls as string[])] }],
    iceTransportPolicy: 'relay',
  });
  try {
    return await new Promise<{ ip: string; rttMs: number } | null>((resolve) => {
      const start = performance.now();
      const timer = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS);
      pc.onicecandidate = (e) => {
        if (e.candidate?.type === 'relay' && e.candidate.address) {
          clearTimeout(timer);
          resolve({ ip: e.candidate.address, rttMs: Math.round((performance.now() - start) / 2) });
        }
      };
      pc.createDataChannel('probe');
      pc.createOffer()
        .then((o) => pc.setLocalDescription(o))
        .catch(() => resolve(null));
    });
  } finally {
    pc.close();
  }
}

/** One STUN round trip in ms; null if there's no answer. */
async function stunOnce(url: string): Promise<number | null> {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: url }] });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    pc.createDataChannel('probe');
    const offer = await pc.createOffer();
    return await new Promise<number | null>((resolve) => {
      timer = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS);
      const start = performance.now();
      pc.onicecandidate = (e) => {
        if (e.candidate?.type === 'srflx') resolve(Math.round(performance.now() - start));
      };
      pc.setLocalDescription(offer).catch(() => resolve(null));
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    pc.close();
  }
}

/**
 * The round trip to a relay in ms, without credentials: the better of two, as
 * the first one includes looking up its name. null if it can't be measured
 * (no answer, UDP blocked, or a browser that isn't behind NAT: it reports no
 * address of its own then).
 */
export async function stunRtt(url: string): Promise<number | null> {
  const first = await stunOnce(url);
  if (first === null) return null;
  return Math.min(first, (await stunOnce(url)) ?? first);
}

/** A region's round trip: its nearest relay's, measured all at once. null if none answers. */
export async function regionRtt(urls: string[]): Promise<number | null> {
  const all = (await Promise.all(urls.map(stunRtt))).filter((ms): ms is number => ms !== null);
  return all.length ? Math.min(...all) : null;
}

/**
 * Keep only the nearest relay, measured once and then remembered for a while.
 * Host names are grouped by the relay address they lead to, as one relay is
 * often listed under two names (one for UDP and TCP, one for TLS on 443).
 */
export async function nearestRelay(servers: RTCIceServer[]): Promise<RelayChoice> {
  const groups = relayGroups(servers);
  const all = { servers, host: null, rttMs: null };
  if (groups.size <= 1) return all;
  const key = [...groups.keys()].sort().join(' ');
  let best = cache.get(key);
  if (!best || performance.now() - best.at > CACHE_MS) {
    const hosts = [...groups.keys()];
    const found = await Promise.all(hosts.map((h) => probe(groups.get(h)!)));
    const relays = new Map<string, { hosts: string[]; rttMs: number }>();
    found.forEach((f, i) => {
      if (!f) return;
      const r = relays.get(f.ip);
      if (r) {
        r.hosts.push(hosts[i]);
        r.rttMs = Math.min(r.rttMs, f.rttMs);
      } else relays.set(f.ip, { hosts: [hosts[i]], rttMs: f.rttMs });
    });
    // One relay (or none) answered: nothing to choose, keep every address.
    if (relays.size <= 1) return all;
    const [nearest] = [...relays.values()].sort((a, b) => a.rttMs - b.rttMs);
    best = { at: performance.now(), hosts: nearest.hosts, label: nearest.hosts[0], rttMs: nearest.rttMs };
    cache.set(key, best);
  }
  const stun = servers.map((s) => ({ ...s, urls: urlsOf(s).filter((u) => !isTurn(u)) })).filter((s) => s.urls.length);
  return { servers: [...stun, ...best.hosts.map((h) => groups.get(h)!)], host: best.label, rttMs: best.rttMs };
}
