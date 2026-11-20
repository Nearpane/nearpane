// rdesk signaling server.
//
// Job: route connection-setup messages between one agent (on the user's
// server) and the browsers that want to reach it. It is deliberately dumb:
//   - no database, no accounts; agents are addressed by a public device id
//   - it never sees the device key (that lives after `#` in the link), and
//     every security-relevant message is MACed end to end by agent and browser,
//     so a compromised relay can drop traffic but cannot impersonate either side
//   - it also serves the static web client and hands out short-lived TURN creds
//
// Device ids are claimed by the first agent that registers them; after that
// only an agent presenting the same registration secret may use the id
// (the server keeps a SHA-256 of it, in STATE_FILE so it survives restarts).
//
// Config (env): PORT, HOST, WEB_ROOT, STUN_URLS, TURN_URLS, TURN_SECRET,
// TURN_TTL, TRUST_PROXY, STATE_FILE.

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const list = (v) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export const config = {
  port: Number(process.env.PORT ?? 8080),
  host: process.env.HOST ?? '127.0.0.1', // public traffic arrives via the TLS proxy
  webRoot: process.env.WEB_ROOT ?? fileURLToPath(new URL('../web/', import.meta.url)),
  stunUrls: list(process.env.STUN_URLS ?? 'stun:stun.l.google.com:19302'),
  turnUrls: list(process.env.TURN_URLS),
  turnSecret: process.env.TURN_SECRET ?? '',
  turnTtl: Number(process.env.TURN_TTL ?? 6 * 3600),
  trustProxy: process.env.TRUST_PROXY === '1',
  // Where device claims are kept. Empty = memory only (fine for development).
  stateFile: process.env.STATE_FILE ?? '',
};

const MAX_MSG_BYTES = 256 * 1024; // SDP offers are a few KB; leave headroom
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const FROM_CLIENT = new Set(['hello', 'auth', 'answer', 'ice', 'bye']);
const FROM_AGENT = new Set(['challenge', 'offer', 'ice', 'bye', 'error']);
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 60; // websocket upgrades per IP per window
const SECRET_RE = /^[A-Za-z0-9_-]{32,128}$/;
const REGISTER_TIMEOUT_MS = 10_000;
// A claim nobody has used for this long is released (the agent is gone).
const CLAIM_TTL_MS = 180 * 24 * 3600 * 1000;
const SEEN_WRITE_MS = 24 * 3600 * 1000; // refresh last-seen on disk at most daily

/**
 * Which agent owns which device id: id -> {h: sha256(secret) hex, seen: ms}.
 * Trust on first use: device ids are random and only shared after the agent
 * has registered, so the rightful agent is the first to claim its id.
 */
export function createRegistry(file = '', now = () => Date.now()) {
  const claims = new Map();
  if (file) {
    try {
      for (const [id, c] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) claims.set(id, c);
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`cannot read STATE_FILE ${file}: ${e.message}`);
    }
  }

  let writing = Promise.resolve();
  let dirty = false;
  const persist = () => {
    if (!file || dirty) return;
    dirty = true;
    // Coalesce bursts into one write; write to a temp file then rename, so a
    // crash never leaves a truncated file.
    writing = writing.then(async () => {
      dirty = false;
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(Object.fromEntries(claims)), { mode: 0o600 });
      await rename(tmp, file);
    }).catch((e) => console.error(`saving ${file}: ${e.message}`));
  };

  const hash = (secret) => createHash('sha256').update(secret).digest('hex');

  return {
    /** True if `secret` may register `id` (claiming it if it's free). */
    claim(id, secret) {
      const t = now();
      const h = hash(secret);
      const c = claims.get(id);
      if (!c || t - c.seen > CLAIM_TTL_MS) {
        claims.set(id, { h, seen: t });
        persist();
        return true;
      }
      if (!timingSafeEqual(Buffer.from(c.h, 'hex'), Buffer.from(h, 'hex'))) return false;
      if (t - c.seen > SEEN_WRITE_MS) {
        c.seen = t;
        persist();
      }
      return true;
    },
    get size() {
      return claims.size;
    },
    flushed: () => writing,
  };
}

/** TURN REST-API style credentials (coturn `use-auth-secret`). */
export function iceServersFor(sid, cfg = config, now = Date.now()) {
  const servers = [];
  if (cfg.stunUrls.length) servers.push({ urls: cfg.stunUrls });
  if (cfg.turnUrls.length && cfg.turnSecret) {
    const username = `${Math.floor(now / 1000) + cfg.turnTtl}:${sid}`;
    const credential = createHmac('sha1', cfg.turnSecret).update(username).digest('base64');
    servers.push({ urls: cfg.turnUrls, username, credential });
  }
  return servers;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

export function createSignalServer(cfg = config) {
  /** @type {Map<string, {ws: import('ws').WebSocket, clients: Map<string, import('ws').WebSocket>}>} */
  const agents = new Map();
  const registry = createRegistry(cfg.stateFile ?? '');
  const rate = new Map(); // ip -> {start, count}

  const send = (ws, msg) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  const clientIp = (req) =>
    (cfg.trustProxy && req.headers['x-forwarded-for']?.split(',')[0].trim()) ||
    req.socket.remoteAddress ||
    'unknown';

  const allowed = (ip) => {
    const now = Date.now();
    const r = rate.get(ip);
    if (!r || now - r.start > RATE_WINDOW_MS) {
      rate.set(ip, { start: now, count: 1 });
      return true;
    }
    r.count += 1;
    return r.count <= RATE_MAX;
  };

  const parse = (data) => {
    try {
      const msg = JSON.parse(data.toString());
      return msg && typeof msg === 'object' && typeof msg.type === 'string' ? msg : null;
    } catch {
      return null;
    }
  };

  // The agent's first message must be {type: 'register', secret}.
  function onAgent(ws, id) {
    const timer = setTimeout(() => ws.close(4003, 'register first'), REGISTER_TIMEOUT_MS);
    ws.once('message', (data) => {
      clearTimeout(timer);
      const msg = parse(data);
      if (msg?.type !== 'register' || typeof msg.secret !== 'string' || !SECRET_RE.test(msg.secret)) {
        ws.close(4003, 'register first');
        return;
      }
      if (!registry.claim(id, msg.secret)) {
        send(ws, { type: 'error', code: 'taken', message: 'This device id belongs to another agent' });
        ws.close(4003, 'device id taken');
        return;
      }
      registered(ws, id);
    });
  }

  function registered(ws, id) {
    const prev = agents.get(id);
    if (prev) {
      // Latest registration wins (agent restarts leave half-dead sockets);
      // only the owner of the id can get here.
      for (const c of prev.clients.values()) c.close(4001, 'agent replaced');
      prev.ws.close(4000, 'replaced');
    }
    const entry = { ws, clients: new Map() };
    agents.set(id, entry);
    send(ws, { type: 'registered', id });

    ws.on('message', (data) => {
      const msg = parse(data);
      if (!msg || !FROM_AGENT.has(msg.type) || typeof msg.sid !== 'string') return;
      const client = entry.clients.get(msg.sid);
      if (!client) return;
      const { sid, ...rest } = msg;
      send(client, rest);
      if (msg.type === 'bye') client.close(1000, 'bye');
    });

    ws.on('close', () => {
      if (agents.get(id) === entry) agents.delete(id);
      for (const c of entry.clients.values()) c.close(4002, 'agent offline');
    });
  }

  function onClient(ws, id) {
    const agent = agents.get(id);
    if (!agent) {
      send(ws, { type: 'error', code: 'offline', message: 'Agent is not connected' });
      ws.close(4004, 'offline');
      return;
    }
    const sid = randomUUID();
    agent.clients.set(sid, ws);
    const iceServers = iceServersFor(sid, cfg);
    send(ws, { type: 'config', sid, iceServers });
    send(agent.ws, { type: 'client-joined', sid, iceServers });

    ws.on('message', (data) => {
      const msg = parse(data);
      if (!msg || !FROM_CLIENT.has(msg.type)) return;
      send(agent.ws, { ...msg, sid });
    });

    ws.on('close', () => {
      if (agent.clients.get(sid) === ws) {
        agent.clients.delete(sid);
        send(agent.ws, { type: 'client-left', sid });
      }
    });
  }

  async function serveStatic(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, agents: agents.size }));
      return;
    }
    // /c/<deviceId> is the connect page; the key travels in the #fragment.
    let rel = url.pathname.startsWith('/c/') || url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const root = normalize(cfg.webRoot + sep);
    const file = normalize(join(root, rel));
    if (!file.startsWith(root)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, {
        'content-type': MIME[extname(file)] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    }
  }

  const http = createServer((req, res) => {
    serveStatic(req, res).catch(() => res.writeHead(500).end());
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG_BYTES });

  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const m = url.pathname.match(/^\/ws\/(agent|client)$/);
    const id = url.searchParams.get('id') ?? '';
    if (!m || !ID_RE.test(id) || !allowed(clientIp(req))) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.isAlive = true;
      ws.on('pong', () => (ws.isAlive = true));
      if (m[1] === 'agent') onAgent(ws, id);
      else onClient(ws, id);
    });
  });

  // Drop dead peers so agents don't linger as "online".
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) ws.terminate();
      else {
        ws.isAlive = false;
        ws.ping();
      }
    }
    const cutoff = Date.now() - RATE_WINDOW_MS;
    for (const [ip, r] of rate) if (r.start < cutoff) rate.delete(ip);
  }, 30_000);
  http.on('close', () => clearInterval(heartbeat));

  return { http, wss, agents, registry };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { http } = createSignalServer();
  http.listen(config.port, config.host, () => {
    console.log(`rdesk-signal listening on http://${config.host}:${config.port}`);
    if (!config.turnUrls.length) console.log('note: no TURN_URLS set; connections that need a relay will fail');
  });
}
