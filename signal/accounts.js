// Accounts and the dashboard's JSON API.
//
// Email + password (scrypt) with server-side sessions: an opaque random token
// in an HttpOnly cookie, stored hashed. State-changing requests must be JSON
// and same-origin (cookies are SameSite=Lax), which together stop CSRF.
//
//   POST   /api/signup            {email, password}
//   POST   /api/login             {email, password}
//   POST   /api/logout
//   GET    /api/me
//   GET    /api/devices           desktops in the user's workspaces, with live status
//   PATCH  /api/devices/:id       {name?, settings?, clear?: [setting names]}
//   DELETE /api/devices/:id       remove from the workspace (the agent goes back to link-only)
//   POST   /api/enroll-tokens     one-time token for `rdesk-agent install --token`

import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { tx } from './db.js';

const scrypt = promisify(scryptCb);
const COOKIE = 'rdesk_session';
const SESSION_DAYS = 30;
const ENROLL_TOKEN_MINUTES = 60;
const MAX_BODY = 16 * 1024;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const MIN_PASSWORD = 10;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_FAILURES = 10; // per IP per window
// N=2^15, r=8, p=1: ~50 ms and 32 MiB per hash.
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export const sha256 = (s) => createHash('sha256').update(s).digest();
const token = (n = 32) => randomBytes(n).toString('base64url');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, N, r, p, salt, key] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(key, 'base64url');
  const got = await scrypt(password, Buffer.from(salt, 'base64url'), want.length, {
    N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
  });
  return timingSafeEqual(want, got);
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** The logged-in user for a request (HTTP or websocket upgrade), or null. */
export async function sessionUser(db, req) {
  const t = parseCookies(req.headers.cookie)[COOKIE];
  if (!t || t.length > 100) return null;
  const { rows } = await db.query(
    `select u.id, u.email from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now()`,
    [sha256(t)],
  );
  return rows[0] ?? null;
}

/** Whether `userId` is a member of the workspace that owns `deviceId`. */
export async function canAccessDevice(db, userId, deviceId) {
  const { rows } = await db.query(
    `select 1 from devices d join memberships m on m.workspace_id = d.workspace_id
     where d.id = $1 and m.user_id = $2`,
    [deviceId, userId],
  );
  return rows.length > 0;
}

/**
 * The API handler. `live(deviceId)` gives a connected agent's state
 * ({online, active}); `notify(deviceId, msg)` sends a message to it.
 */
export function createApi({ db, cfg, live, notify }) {
  const failures = new Map(); // ip -> {start, count}

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  const fail = (res, status, error) => json(res, status, { error });

  const readJson = (req) =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(Object.assign(new Error('body too large'), { status: 413 }));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          const v = JSON.parse(Buffer.concat(chunks).toString());
          resolve(v && typeof v === 'object' ? v : {});
        } catch {
          reject(Object.assign(new Error('invalid JSON'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });

  const secure = (req) => req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  const cookie = (req, value, maxAge) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`;

  async function startSession(req, res, user) {
    const t = token();
    await db.query(
      `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + $3 * interval '1 day')`,
      [sha256(t), user.id, SESSION_DAYS],
    );
    json(res, 200, { user: { id: user.id, email: user.email } }, { 'set-cookie': cookie(req, t, SESSION_DAYS * 86400) });
  }

  const tooManyFailures = (ip) => {
    const f = failures.get(ip);
    return f && Date.now() - f.start < LOGIN_WINDOW_MS && f.count >= LOGIN_MAX_FAILURES;
  };
  const recordFailure = (ip) => {
    const f = failures.get(ip);
    if (!f || Date.now() - f.start > LOGIN_WINDOW_MS) failures.set(ip, { start: Date.now(), count: 1 });
    else f.count++;
  };

  const credentials = (body) => {
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    return { email, password };
  };

  async function devicesFor(userId) {
    const { rows } = await db.query(
      `select d.id, d.name, d.info, d.settings, d.last_seen, w.id as workspace_id, w.name as workspace
       from devices d
       join memberships m on m.workspace_id = d.workspace_id
       join workspaces w on w.id = d.workspace_id
       where m.user_id = $1
       order by coalesce(d.name, d.info->>'hostname', d.id)`,
      [userId],
    );
    return rows.map((d) => ({
      id: d.id,
      name: d.name || d.info.hostname || d.id,
      workspace: { id: d.workspace_id, name: d.workspace },
      info: d.info,
      settings: d.settings,
      lastSeen: d.last_seen,
      ...live(d.id),
    }));
  }

  /** Returns true if it handled the request. */
  return async function handleApi(req, res, url, ip) {
    if (!url.pathname.startsWith('/api/')) return false;
    try {
      const method = req.method ?? 'GET';
      if (method !== 'GET') {
        // CSRF: JSON only (cross-site forms can't send it without a preflight),
        // and when the browser says where it comes from, it must be us.
        if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return fail(res, 415, 'JSON only'), true;
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) return fail(res, 403, 'cross-origin request'), true;
      }
      const path = url.pathname;

      if (path === '/api/signup' && method === 'POST') {
        if ((cfg.signup ?? 'open') !== 'open') return fail(res, 403, 'Sign-up is closed on this server'), true;
        const { email, password } = credentials(await readJson(req));
        if (!EMAIL_RE.test(email)) return fail(res, 400, 'Enter a valid email address'), true;
        if (password.length < MIN_PASSWORD) return fail(res, 400, `Password must be at least ${MIN_PASSWORD} characters`), true;
        const hash = await hashPassword(password);
        let user;
        try {
          user = await tx(db, async (c) => {
            const u = (await c.query('insert into users (email, password_hash) values ($1, $2) returning id, email', [email, hash])).rows[0];
            const w = (await c.query(`insert into workspaces (name, personal) values ($1, true) returning id`, [email])).rows[0];
            await c.query(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'owner')`, [w.id, u.id]);
            return u;
          });
        } catch (e) {
          if (e.code === '23505') return fail(res, 409, 'An account with this email already exists'), true;
          throw e;
        }
        await startSession(req, res, user);
        return true;
      }

      if (path === '/api/login' && method === 'POST') {
        if (tooManyFailures(ip)) return fail(res, 429, 'Too many failed attempts; try again in 15 minutes'), true;
        const { email, password } = credentials(await readJson(req));
        const { rows } = await db.query('select id, email, password_hash from users where lower(email) = lower($1)', [email]);
        // Hash even for unknown emails, so timing doesn't reveal which exist.
        const ok = rows[0]
          ? await verifyPassword(password, rows[0].password_hash)
          : (await hashPassword(password), false);
        if (!ok) {
          recordFailure(ip);
          return fail(res, 401, 'Wrong email or password'), true;
        }
        await startSession(req, res, rows[0]);
        return true;
      }

      if (path === '/api/logout' && method === 'POST') {
        const t = parseCookies(req.headers.cookie)[COOKIE];
        if (t) await db.query('delete from sessions where token_hash = $1', [sha256(t)]);
        json(res, 200, { ok: true }, { 'set-cookie': cookie(req, '', 0) });
        return true;
      }

      // Everything below needs a session.
      const user = await sessionUser(db, req);
      if (!user) return fail(res, 401, 'Not logged in'), true;

      if (path === '/api/me' && method === 'GET') {
        const { rows } = await db.query(
          `select w.id, w.name, w.personal, m.role from memberships m join workspaces w on w.id = m.workspace_id
           where m.user_id = $1 order by w.personal desc, w.name`,
          [user.id],
        );
        json(res, 200, { user, workspaces: rows });
        return true;
      }

      if (path === '/api/devices' && method === 'GET') {
        json(res, 200, { devices: await devicesFor(user.id) });
        return true;
      }

      const dm = path.match(/^\/api\/devices\/([A-Za-z0-9_-]{8,64})$/);
      if (dm && (method === 'PATCH' || method === 'DELETE')) {
        const id = dm[1];
        if (!(await canAccessDevice(db, user.id, id))) return fail(res, 404, 'No such desktop'), true;
        if (method === 'DELETE') {
          await db.query('update devices set workspace_id = null, name = null, settings = $2 where id = $1', [id, {}]);
          notify(id, { type: 'unenrolled' });
          json(res, 200, { ok: true });
          return true;
        }
        const body = await readJson(req);
        if (typeof body.name === 'string') {
          const name = body.name.trim().slice(0, 80);
          await db.query('update devices set name = $2 where id = $1', [id, name || null]);
        }
        if ((body.settings && typeof body.settings === 'object') || Array.isArray(body.clear)) {
          const settings = cleanSettings(body.settings ?? {});
          // `clear`: settings to drop, so the agent's own default applies again.
          const clear = (Array.isArray(body.clear) ? body.clear : []).filter((k) => k in SETTINGS);
          const r = await db.query(
            'update devices set settings = (settings - $3::text[]) || $2::jsonb where id = $1 returning settings',
            [id, JSON.stringify(settings), clear],
          );
          notify(id, { type: 'settings', settings: r.rows[0].settings });
        }
        json(res, 200, { device: (await devicesFor(user.id)).find((d) => d.id === id) });
        return true;
      }

      if (path === '/api/enroll-tokens' && method === 'POST') {
        const body = await readJson(req);
        // Default: the user's personal workspace. Teams will pass workspaceId.
        const { rows } = await db.query(
          `select w.id from memberships m join workspaces w on w.id = m.workspace_id
           where m.user_id = $1 and m.role in ('owner', 'admin') and ($2::uuid is null or w.id = $2::uuid)
           order by w.personal desc limit 1`,
          [user.id, typeof body.workspaceId === 'string' ? body.workspaceId : null],
        );
        if (!rows[0]) return fail(res, 403, 'You cannot add desktops to that workspace'), true;
        const t = `rdt_${token(24)}`;
        const { rows: r2 } = await db.query(
          `insert into enroll_tokens (token_hash, workspace_id, created_by, expires_at)
           values ($1, $2, $3, now() + $4 * interval '1 minute') returning expires_at`,
          [sha256(t), rows[0].id, user.id, ENROLL_TOKEN_MINUTES],
        );
        json(res, 200, { token: t, expiresAt: r2[0].expires_at });
        return true;
      }

      fail(res, 404, 'Not found');
      return true;
    } catch (e) {
      if (e.status) fail(res, e.status, e.message);
      else {
        console.error(`api ${req.method} ${url.pathname}: ${e.stack || e}`);
        fail(res, 500, 'Server error');
      }
      return true;
    }
  };
}

/**
 * Desktop settings the dashboard may change, with their allowed values. The
 * agent applies them live; anything else in the request is ignored.
 */
export const SETTINGS = {
  fps: (v) => Number.isInteger(v) && v >= 5 && v <= 60,
  bitrateKbps: (v) => Number.isInteger(v) && v >= 300 && v <= 50_000,
  fastFps: (v) => Number.isInteger(v) && v >= 5 && v <= 60,
  fastBitrateKbps: (v) => Number.isInteger(v) && v >= 300 && v <= 100_000,
  allowResize: (v) => typeof v === 'boolean',
  clipboard: (v) => typeof v === 'boolean',
  fileTransfer: (v) => typeof v === 'boolean',
};

export function cleanSettings(input) {
  const out = {};
  for (const [k, ok] of Object.entries(SETTINGS)) if (k in input && ok(input[k])) out[k] = input[k];
  return out;
}
