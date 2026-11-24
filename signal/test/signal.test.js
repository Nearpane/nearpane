// End-to-end test of the signaling relay + auth protocol, with a fake agent
// written against the same protocol module the browser uses.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { createRegistry, createSignalServer, iceServersFor } from '../server.js';
import { openDb } from '../db.js';
import {
  b64urlEncode,
  importDeviceKey,
  mac,
  randomNonce,
  verifyMac,
  parseConnectLocation,
} from '../../web/protocol.js';

const DEVICE = 'testdevice0001';
const KEY = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
const SECRET = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
// A throwaway database; every run starts from an empty schema.
const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://rdesk@127.0.0.1:55432/rdesk_test';
let srv;
let base;
let http;
let db;

async function resetDb() {
  const c = new pg.Client({ connectionString: DB_URL });
  await c.connect();
  await c.query('drop schema public cascade; create schema public;');
  await c.end();
}

before(async () => {
  await resetDb();
  db = await openDb(DB_URL);
  srv = await createSignalServer({
    db,
    port: 0,
    host: '127.0.0.1',
    webRoot: new URL('../../web/', import.meta.url).pathname,
    stunUrls: ['stun:stun.example.org:3478'],
    turnUrls: ['turn:turn.example.org:3478'],
    turnSecret: 'shh',
    turnTtl: 600,
    trustProxy: false,
  });
  await new Promise((r) => srv.http.listen(0, '127.0.0.1', r));
  base = `ws://127.0.0.1:${srv.http.address().port}`;
  http = `http://127.0.0.1:${srv.http.address().port}`;
});

after(async () => {
  for (const ws of srv.wss.clients) ws.terminate();
  srv.http.close();
  await db.end();
});

/** Collects JSON messages and lets a test await the next one of a given type. */
function connect(path, headers = {}) {
  const ws = new WebSocket(base + path, { headers });
  const queue = [];
  const waiters = [];
  ws.on('message', (d) => {
    const msg = JSON.parse(d.toString());
    const i = waiters.findIndex((w) => w.type === msg.type);
    if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
    else queue.push(msg);
  });
  const next = (type) => {
    const i = queue.findIndex((m) => m.type === type);
    if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      waiters.push({ type, resolve });
      setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 2000);
    });
  };
  const opened = new Promise((r, j) => {
    ws.once('open', r);
    ws.once('error', j);
  });
  const closed = new Promise((r) => ws.once('close', (code) => r(code)));
  return { ws, next, opened, closed, send: (m) => ws.send(JSON.stringify(m)) };
}

/** An agent connection that registers with `secret`. */
function connectAgent(id, secret = SECRET) {
  const a = connect(`/ws/agent?id=${id}`);
  a.opened.then(() => a.send({ type: 'register', secret }));
  return a;
}

test('TURN credentials follow the coturn REST scheme', () => {
  const s = iceServersFor('sid1', { stunUrls: [], turnUrls: ['turn:x'], turnSecret: 'k', turnTtl: 60 }, 1_000_000);
  assert.equal(s[0].username, '1060:sid1');
  assert.match(s[0].credential, /^[A-Za-z0-9+/]+=*$/);
});

test('connect links parse, and reject malformed ones', () => {
  assert.deepEqual(parseConnectLocation({ pathname: `/c/${DEVICE}`, hash: `#k=${KEY}` }), { deviceId: DEVICE, key: KEY });
  assert.equal(parseConnectLocation({ pathname: '/c/short', hash: `#k=${KEY}` }), null);
  assert.equal(parseConnectLocation({ pathname: `/c/${DEVICE}`, hash: '' }), null);
});

test('client gets an error when the agent is offline', async () => {
  const c = connect(`/ws/client?id=nobodyhere123`);
  const err = await c.next('error');
  assert.equal(err.code, 'offline');
  assert.equal(await c.closed, 4004);
});

test('bad ids are refused at upgrade', async () => {
  const c = connect(`/ws/agent?id=../../etc`);
  await assert.rejects(c.opened);
});

test('full handshake: mutual auth, MACed offer/answer, ICE relay', async () => {
  const key = await importDeviceKey(KEY);
  const agent = connectAgent(DEVICE);
  await agent.next('registered');

  const client = connect(`/ws/client?id=${DEVICE}`);
  const cfg = await client.next('config');
  const joined = await agent.next('client-joined');
  assert.equal(joined.sid, cfg.sid);
  assert.equal(cfg.iceServers.length, 2, 'stun + turn');
  const sid = cfg.sid;

  // client -> agent: hello
  const cnonce = randomNonce();
  client.send({ type: 'hello', cnonce });
  const hello = await agent.next('hello');
  assert.equal(hello.sid, sid, 'relay stamps the sid');

  // agent -> client: challenge with proof of key
  const nonce = randomNonce();
  agent.send({ type: 'challenge', sid, nonce, proof: await mac(key, 'agent', sid, hello.cnonce) });
  const ch = await client.next('challenge');
  assert.equal(ch.sid, undefined, 'sid stripped before reaching client');
  assert.ok(await verifyMac(key, 'agent', sid, cnonce, ch.proof));

  // client -> agent: auth
  client.send({ type: 'auth', mac: await mac(key, 'client', sid, ch.nonce) });
  const auth = await agent.next('auth');
  assert.ok(await verifyMac(key, 'client', sid, nonce, auth.mac));

  // offer/answer integrity
  const sdp = 'v=0\r\na=fingerprint:sha-256 AA:BB\r\n';
  agent.send({ type: 'offer', sid, sdp, mac: await mac(key, 'offer', sid, sdp) });
  const offer = await client.next('offer');
  assert.ok(await verifyMac(key, 'offer', sid, offer.sdp, offer.mac));
  assert.equal(await verifyMac(key, 'offer', sid, offer.sdp.replace('AA', 'CC'), offer.mac), false, 'tampered SDP fails');

  client.send({ type: 'ice', candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMLineIndex: 0 });
  const ice = await agent.next('ice');
  assert.equal(ice.sdpMLineIndex, 0);

  // client leaving notifies the agent
  client.ws.close();
  const left = await agent.next('client-left');
  assert.equal(left.sid, sid);
  agent.ws.close();
});

test('wrong key fails verification', async () => {
  const good = await importDeviceKey(KEY);
  const bad = await importDeviceKey(b64urlEncode(new Uint8Array(32)));
  const m = await mac(bad, 'client', 'sid', 'nonce');
  assert.equal(await verifyMac(good, 'client', 'sid', 'nonce', m), false);
});

test('client types not on the allowlist are dropped', async () => {
  const agent = connectAgent(`${DEVICE}x`);
  await agent.next('registered');
  const client = connect(`/ws/client?id=${DEVICE}x`);
  await client.next('config');
  await agent.next('client-joined');
  client.send({ type: 'client-joined', sid: 'spoof' });
  client.send({ type: 'hello', cnonce: 'x' });
  const first = await agent.next('hello');
  assert.equal(first.cnonce, 'x');
  client.ws.close();
  agent.ws.close();
});

test('a device id belongs to the agent that registered it first', async () => {
  const id = 'claimeddevice01';
  const owner = connectAgent(id);
  await owner.next('registered');

  const thief = connectAgent(id, b64urlEncode(new Uint8Array(32)));
  const err = await thief.next('error');
  assert.equal(err.code, 'taken');
  assert.equal(await thief.closed, 4003);

  // The owner wasn't displaced, so browsers still reach it.
  const client = connect(`/ws/client?id=${id}`);
  await client.next('config');
  await owner.next('client-joined');

  // The owner itself may re-register (e.g. after a restart).
  const again = connectAgent(id);
  await again.next('registered');
  assert.equal(await owner.closed, 4000);
  client.ws.close();
  again.ws.close();
});

test('agents that do not register are dropped', async () => {
  const a = connect(`/ws/agent?id=noregister0001`);
  await a.opened;
  a.send({ type: 'keepalive' });
  assert.equal(await a.closed, 4003);
  const weak = connectAgent('weaksecret0001', 'short');
  assert.equal(await weak.closed, 4003);
});

test('claims live in the database; old state files are imported once', async () => {
  const reg = createRegistry(db);
  assert.ok(await reg.claim('dbdevice0001', SECRET));
  assert.ok(await reg.claim('dbdevice0001', SECRET));
  assert.equal(await reg.claim('dbdevice0001', 'x'.repeat(43)), false);

  const dir = mkdtempSync(join(tmpdir(), 'rdesk-'));
  try {
    const file = join(dir, 'devices.json');
    const { createHash } = await import('node:crypto');
    const h = createHash('sha256').update(SECRET).digest('hex');
    writeFileSync(file, JSON.stringify({ legacydevice01: { h, seen: Date.now() } }));
    const s2 = await createSignalServer({ db, stateFile: file, webRoot: '/nonexistent', stunUrls: [], turnUrls: [] });
    s2.http.close();
    assert.ok(!existsSync(file) && existsSync(`${file}.imported`), 'file renamed after import');
    assert.ok(await reg.claim('legacydevice01', SECRET));
    assert.equal(await reg.claim('legacydevice01', 'y'.repeat(43)), false);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('unused claims expire, but never for desktops in a workspace', async () => {
  const reg = createRegistry(db);
  assert.ok(await reg.claim('olddevice0001', SECRET));
  assert.ok(await reg.claim('olddevice0002', SECRET));
  await db.query(`update devices set last_seen = now() - interval '181 days' where id in ('olddevice0001', 'olddevice0002')`);
  const w = (await db.query(`insert into workspaces (name) values ('w') returning id`)).rows[0];
  await db.query('update devices set workspace_id = $1 where id = $2', [w.id, 'olddevice0002']);
  assert.ok(await reg.claim('olddevice0001', 'y'.repeat(43)), 'abandoned id is free again');
  assert.equal(await reg.claim('olddevice0002', 'y'.repeat(43)), false, 'owned by a workspace');
});

// --- accounts, enrollment, passes -------------------------------------------

async function api(method, path, body, cookie) {
  const res = await fetch(http + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, body: await res.json().catch(() => null), cookie: setCookie?.split(';')[0] };
}

async function signup(email) {
  const r = await api('POST', '/api/signup', { email, password: 'correct horse battery' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.cookie;
}

test('sign up, log in, log out', async () => {
  const cookie = await signup('alice@example.com');
  assert.match(cookie, /^rdesk_session=/);
  assert.equal((await api('GET', '/api/me', null, cookie)).body.user.email, 'alice@example.com');
  assert.equal((await api('POST', '/api/signup', { email: 'ALICE@example.com', password: 'another long one' })).status, 409);
  assert.equal((await api('POST', '/api/signup', { email: 'bob@example.com', password: 'short' })).status, 400);
  assert.equal((await api('POST', '/api/login', { email: 'alice@example.com', password: 'wrong password!' })).status, 401);
  const again = await api('POST', '/api/login', { email: 'Alice@Example.com', password: 'correct horse battery' });
  assert.equal(again.status, 200);
  await api('POST', '/api/logout', {}, again.cookie);
  assert.equal((await api('GET', '/api/me', null, again.cookie)).status, 401);
  assert.equal((await api('GET', '/api/me', null, cookie)).status, 200, 'other sessions stay');
});

test('state-changing API calls must be same-origin JSON', async () => {
  const cookie = await signup('csrf@example.com');
  const form = await fetch(`${http}/api/enroll-tokens`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=1' });
  assert.equal(form.status, 415);
  const cross = await fetch(`${http}/api/enroll-tokens`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' });
  assert.equal(cross.status, 403);
});

/** Agent that reports `access` right behind its register message, like the real one. */
async function onlineAgent(id, access) {
  const a = connect(`/ws/agent?id=${id}`);
  await a.opened;
  a.send({ type: 'register', secret: SECRET });
  a.send({ type: 'status', info: { hostname: `host-${id}`, os: 'linux', access, screen: [1280, 800] } });
  await a.next('registered');
  return a;
}

test('a desktop joins an account with a one-time token and shows up with its status', async () => {
  const cookie = await signup('owner@example.com');
  const { token } = (await api('POST', '/api/enroll-tokens', {}, cookie)).body;
  assert.match(token, /^rdt_/);

  const agent = await onlineAgent('enrolldevice01', 'link');
  agent.send({ type: 'enroll', token });
  const enrolled = await agent.next('enrolled');
  assert.equal(enrolled.workspace, 'owner@example.com');
  assert.equal(enrolled.serverKey, srv.signing.publicKey);
  await agent.next('settings');

  // Tokens are single-use.
  const other = await onlineAgent('enrolldevice02', 'link');
  other.send({ type: 'enroll', token });
  assert.equal((await other.next('error')).code, 'enroll');

  agent.send({ type: 'status', active: true });
  await new Promise((r) => setTimeout(r, 100));
  const { devices } = (await api('GET', '/api/devices', null, cookie)).body;
  assert.equal(devices.length, 1);
  assert.equal(devices[0].id, 'enrolldevice01');
  assert.equal(devices[0].name, 'host-enrolldevice01');
  assert.equal(devices[0].online, true);
  assert.equal(devices[0].active, true);
  assert.deepEqual(devices[0].info.screen, [1280, 800]);

  // Other users don't see it or get to change it.
  const stranger = await signup('stranger@example.com');
  assert.equal((await api('GET', '/api/devices', null, stranger)).body.devices.length, 0);
  assert.equal((await api('PATCH', '/api/devices/enrolldevice01', { name: 'x' }, stranger)).status, 404);

  // Settings are validated, stored and pushed to the agent.
  const patched = await api('PATCH', '/api/devices/enrolldevice01', { name: 'Build box', settings: { fps: 45, bogus: 1, fileTransfer: 'yes' } }, cookie);
  assert.equal(patched.body.device.name, 'Build box');
  assert.deepEqual(patched.body.device.settings, { fps: 45 });
  assert.deepEqual((await agent.next('settings')).settings, { fps: 45 });
  const cleared = await api('PATCH', '/api/devices/enrolldevice01', { settings: { clipboard: false }, clear: ['fps', 'nope'] }, cookie);
  assert.deepEqual(cleared.body.device.settings, { clipboard: false });
  assert.deepEqual((await agent.next('settings')).settings, { clipboard: false });

  // Removing it tells the agent.
  assert.equal((await api('DELETE', '/api/devices/enrolldevice01', {}, cookie)).status, 200);
  await agent.next('unenrolled');
  assert.equal((await api('GET', '/api/devices', null, cookie)).body.devices.length, 0);
  agent.ws.close();
  other.ws.close();
});

test('members get a signed pass for desktops that accept them; others and link-only desktops do not', async () => {
  const cookie = await signup('passes@example.com');
  const { token } = (await api('POST', '/api/enroll-tokens', {}, cookie)).body;
  const agent = await onlineAgent('passdevice001', 'account');
  agent.send({ type: 'enroll', token });
  await agent.next('enrolled');

  const client = connect('/ws/client?id=passdevice001', { cookie });
  const cfg = await client.next('config');
  assert.ok(cfg.pass && cfg.sessionKey, 'logged-in member gets a pass');
  const [body, sig] = cfg.pass.split('.');
  const p = JSON.parse(Buffer.from(body, 'base64url'));
  assert.equal(p.d, 'passdevice001');
  assert.equal(p.s, cfg.sid);
  assert.equal(p.k, cfg.sessionKey);
  assert.equal(p.u, 'passes@example.com');
  assert.ok(p.e > Date.now() / 1000);
  const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: srv.signing.publicKey }, format: 'jwk' });
  assert.ok(verify(null, Buffer.from(`rdesk-pass-v1.${body}`), pub, Buffer.from(sig, 'base64url')), 'signature checks out with the pinned key');
  client.ws.close();

  // Anonymous browsers and other users get no pass.
  const anon = connect('/ws/client?id=passdevice001');
  assert.equal((await anon.next('config')).pass, undefined);
  anon.ws.close();
  const stranger = await signup('passstranger@example.com');
  const s = connect('/ws/client?id=passdevice001', { cookie: stranger });
  assert.equal((await s.next('config')).pass, undefined);
  s.ws.close();

  // Link-only: no pass even for members.
  agent.send({ type: 'status', info: { access: 'link' } });
  await new Promise((r) => setTimeout(r, 100));
  const member = connect('/ws/client?id=passdevice001', { cookie });
  assert.equal((await member.next('config')).pass, undefined);
  member.ws.close();
  agent.ws.close();
});
