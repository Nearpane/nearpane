// rdesk signaling server.
//
// Job: route connection-setup messages between one agent (on the user's
// machine) and the browsers that want to reach it, and run the dashboard:
//   - agents are addressed by a public device id; ownership of an id is proven
//     with a registration secret (the server keeps its SHA-256)
//   - link mode: the device key lives only after `#` in the link and every
//     security-relevant message is MACed end to end, so the server can drop
//     traffic but cannot impersonate either side
//   - account mode: desktops added to an account (`rdesk-agent install
//     --token`) also accept short-lived passes this server signs for logged-in
//     members of their workspace (passes.js); desktops set to link-only don't
//   - it serves the web client and dashboard, the JSON API (accounts.js), and
//     hands out short-lived TURN credentials
//
// Config (env): PORT, HOST, WEB_ROOT, STUN_URLS, TURN_URLS, TURN_SECRET,
// TURN_TTL, TRUST_PROXY, DATABASE_URL, SIGNUP (open|closed), STATE_FILE (old
// JSON device claims, imported once into the database).

import { createServer } from 'node:http';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { openDb, tx } from './db.js';
import { canAccessDevice, createApi, sessionUser, sha256 } from './accounts.js';
import { issuePass, loadSigningKey } from './passes.js';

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
  databaseUrl: process.env.DATABASE_URL ?? '',
  signup: process.env.SIGNUP ?? 'open',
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
// An id that no account owns and nobody has used for this long is released
// (the agent is gone).
const CLAIM_TTL_DAYS = 180;

/**
 * Which agent owns which device id. Trust on first use: device ids are random
 * and only shared after the agent has registered, so the rightful agent is
 * the first to claim its id.
 */
export function createRegistry(db) {
  const hash = (secret) => createHash('sha256').update(secret).digest('hex');
  return {
    /** True if `secret` may register `id` (claiming it if it's free). */
    async claim(id, secret) {
      const h = hash(secret);
      // Claim a new id, or take over an abandoned one (never one in a workspace).
      const { rows } = await db.query(
        `insert into devices (id, register_hash) values ($1, $2)
         on conflict (id) do update set register_hash = excluded.register_hash, last_seen = now(), info = '{}'
           where devices.workspace_id is null and devices.last_seen < now() - $3 * interval '1 day'
         returning id`,
        [id, h, CLAIM_TTL_DAYS],
      );
      if (rows.length) return true;
      const cur = (await db.query('select register_hash from devices where id = $1', [id])).rows[0];
      if (!cur || !timingSafeEqual(Buffer.from(cur.register_hash, 'hex'), Buffer.from(h, 'hex'))) return false;
      await db.query('update devices set last_seen = now() where id = $1', [id]);
      return true;
    },
  };
}

/** One-time import of device claims from the old JSON state file. */
async function importStateFile(db, file) {
  if (!file || !existsSync(file)) return;
  const claims = Object.entries(JSON.parse(readFileSync(file, 'utf8')));
  for (const [id, c] of claims) {
    if (!ID_RE.test(id) || typeof c?.h !== 'string') continue;
    await db.query(
      `insert into devices (id, register_hash, last_seen) values ($1, $2, to_timestamp($3 / 1000.0))
       on conflict (id) do nothing`,
      [id, c.h, c.seen ?? Date.now()],
    );
  }
  renameSync(file, `${file}.imported`);
  console.log(`imported ${claims.length} device claims from ${file} into the database`);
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

/** What an agent may report about itself (shown on the dashboard). */
function cleanInfo(info) {
  const out = {};
  const str = (v) => (typeof v === 'string' ? v.slice(0, 100) : undefined);
  for (const k of ['hostname', 'os', 'version', 'desktop']) if (str(info?.[k])) out[k] = str(info[k]);
  if (Array.isArray(info?.screen) && info.screen.length === 2 && info.screen.every(Number.isInteger)) out.screen = info.screen;
  if (info?.access === 'account' || info?.access === 'link') out.access = info.access;
  return out;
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

export async function createSignalServer(cfg = config) {
  const db = cfg.db ?? (await openDb(cfg.databaseUrl));
  await importStateFile(db, cfg.stateFile);
  const signing = await loadSigningKey(db);
  const registry = createRegistry(db);

  /** id -> {ws, clients: Map<sid, ws>, info, active} */
  const agents = new Map();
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

  const api = createApi({
    db,
    cfg,
    live: (id) => {
      const a = agents.get(id);
      return { online: !!a, active: !!a?.active };
    },
    notify: (id, msg) => {
      const a = agents.get(id);
      if (a) send(a.ws, msg);
    },
  });

  // The agent's first message must be {type: 'register', secret}. Messages it
  // sends right behind it (status, enroll) wait until the claim is checked.
  function onAgent(ws, id) {
    const timer = setTimeout(() => ws.close(4003, 'register first'), REGISTER_TIMEOUT_MS);
    const early = [];
    const hold = (data) => early.length < 20 && early.push(data);
    ws.once('message', async (data) => {
      clearTimeout(timer);
      ws.on('message', hold);
      const msg = parse(data);
      if (msg?.type !== 'register' || typeof msg.secret !== 'string' || !SECRET_RE.test(msg.secret)) {
        ws.close(4003, 'register first');
        return;
      }
      let ok;
      try {
        ok = await registry.claim(id, msg.secret);
      } catch (e) {
        console.error(`registering ${id}: ${e.message}`);
        ws.close(1011, 'server error');
        return;
      }
      if (!ok) {
        send(ws, { type: 'error', code: 'taken', message: 'This device id belongs to another agent' });
        ws.close(4003, 'device id taken');
        return;
      }
      ws.off('message', hold);
      registered(ws, id, early).catch((e) => console.error(`agent ${id}: ${e.message}`));
    });
  }

  async function registered(ws, id, early = []) {
    const prev = agents.get(id);
    if (prev) {
      // Latest registration wins (agent restarts leave half-dead sockets);
      // only the owner of the id can get here.
      for (const c of prev.clients.values()) c.close(4001, 'agent replaced');
      prev.ws.close(4000, 'replaced');
    }
    const entry = { ws, clients: new Map(), info: {}, active: false };
    agents.set(id, entry);
    // Listen before any await: the agent may send right after `registered`.
    const onMessage = (data) => {
      const msg = parse(data);
      if (!msg) return;
      if (msg.type === 'status' || msg.type === 'enroll') {
        control(ws, id, entry, msg).catch((e) => console.error(`agent ${id} ${msg.type}: ${e.message}`));
        return;
      }
      if (!FROM_AGENT.has(msg.type) || typeof msg.sid !== 'string') return;
      const client = entry.clients.get(msg.sid);
      if (!client) return;
      const { sid, ...rest } = msg;
      send(client, rest);
      if (msg.type === 'bye') client.close(1000, 'bye');
    };
    ws.on('message', onMessage);
    for (const data of early) onMessage(data);

    ws.on('close', () => {
      if (agents.get(id) === entry) agents.delete(id);
      for (const c of entry.clients.values()) c.close(4002, 'agent offline');
      db.query('update devices set last_seen = now() where id = $1', [id]).catch(() => {});
    });

    send(ws, { type: 'registered', id });
    const dev = (await db.query('select workspace_id, settings from devices where id = $1', [id])).rows[0];
    if (dev?.workspace_id) send(ws, { type: 'settings', settings: dev.settings });
  }

  /** Messages from an agent to the server itself (not relayed). */
  async function control(ws, id, entry, msg) {
    if (msg.type === 'status') {
      if (typeof msg.active === 'boolean') entry.active = msg.active;
      if (msg.info && typeof msg.info === 'object') {
        entry.info = cleanInfo(msg.info);
        const { rows } = await db.query(
          'update devices set info = $2::jsonb, last_seen = now() where id = $1 returning workspace_id',
          [id, JSON.stringify(entry.info)],
        );
        // Removed from its workspace while it was offline: tell it.
        if (entry.info.access === 'account' && !rows[0]?.workspace_id) send(ws, { type: 'unenrolled' });
      }
      return;
    }
    // enroll: join the workspace a one-time token from the dashboard names.
    const t = typeof msg.token === 'string' ? msg.token : '';
    const ws_ = await tx(db, async (c) => {
      const tok = (
        await c.query(
          `update enroll_tokens set used_at = now(), device_id = $2
           where token_hash = $1 and used_at is null and expires_at > now()
           returning workspace_id`,
          [sha256(t), id],
        )
      ).rows[0];
      if (!tok) return null;
      await c.query('update devices set workspace_id = $2 where id = $1', [id, tok.workspace_id]);
      return (await c.query('select name from workspaces where id = $1', [tok.workspace_id])).rows[0];
    });
    if (!ws_) {
      send(ws, { type: 'error', code: 'enroll', message: 'This token is invalid, used or expired; create a new one in the dashboard' });
      return;
    }
    send(ws, { type: 'enrolled', serverKey: signing.publicKey, workspace: ws_.name });
    const dev = (await db.query('select settings from devices where id = $1', [id])).rows[0];
    send(ws, { type: 'settings', settings: dev?.settings ?? {} });
  }

  async function onClient(ws, id, req) {
    const agent = agents.get(id);
    if (!agent) {
      send(ws, { type: 'error', code: 'offline', message: 'Agent is not connected' });
      ws.close(4004, 'offline');
      return;
    }
    const sid = randomUUID();
    const iceServers = iceServersFor(sid, cfg);
    // Logged-in members of the desktop's workspace get a pass, if the desktop
    // accepts them (access "account"); otherwise only the link's key works.
    let pass;
    if (agent.info.access === 'account') {
      const user = await sessionUser(db, req).catch(() => null);
      if (user && (await canAccessDevice(db, user.id, id))) pass = issuePass(signing, { deviceId: id, sid, email: user.email });
    }
    if (ws.readyState !== ws.OPEN || agents.get(id) !== agent) return ws.close(4002, 'agent offline');
    agent.clients.set(sid, ws);
    send(ws, { type: 'config', sid, iceServers, ...(pass ?? {}) });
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

  async function serveStatic(req, res, url) {
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, agents: agents.size }));
      return;
    }
    // /c/<deviceId> is the connect page (the key, if any, is in the #fragment);
    // /, /login and /desktops/... are the dashboard.
    let rel;
    if (url.pathname.startsWith('/c/')) rel = 'index.html';
    else if (url.pathname === '/' || url.pathname === '/login' || url.pathname.startsWith('/desktops')) rel = 'dash.html';
    else rel = url.pathname.slice(1);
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
        'x-frame-options': 'DENY',
      });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    }
  }

  const http = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    api(req, res, url, clientIp(req))
      .then((handled) => handled || serveStatic(req, res, url))
      .catch(() => res.writeHead(500).end());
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
      else onClient(ws, id, req).catch((e) => {
        console.error(`client for ${id}: ${e.message}`);
        ws.close(1011, 'server error');
      });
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

  return { http, wss, agents, db, signing };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { http } = await createSignalServer();
  http.listen(config.port, config.host, () => {
    console.log(`rdesk-signal listening on http://${config.host}:${config.port}`);
    if (!config.turnUrls.length) console.log('note: no TURN_URLS set; connections that need a relay will fail');
  });
}
