// End to end against the real Nest app and PostgreSQL: the signaling relay and
// auth protocol (with a fake agent and browser written against the protocol
// module the browser uses), accounts, enrollment and passes.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, test } from 'vitest';
import { WebSocket } from 'ws';
import { b64urlEncode, importDeviceKey, mac, parseConnectLocation, randomNonce, verifyMac } from '@rdesk/protocol';
import { createApp } from '../src/app.js';
import { type Config, loadConfig } from '../src/config.js';
import { MailService } from '../src/mail/mail.service.js';
import { mails } from '../src/mail/templates.js';
import { PrismaService } from '../src/prisma.service.js';
import { parseRelays, relayNames, relayUrls, stunUrl } from '../src/relays/relays.js';
import { PlanReminderService } from '../src/plans/plan-reminder.service.js';
import { currentPlan, daysLeft, monthStart, offerOpen, reminderDue } from '../src/plans/plans.js';
import { PassService } from '../src/signaling/passes.js';
import { DeviceRegistry } from '../src/signaling/registry.js';
import { iceServersFor } from '../src/signaling/signaling.service.js';
import { TEST_DB } from './setup-db.js';

const DEVICE = 'testdevice0001';
const KEY = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
const SECRET = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));

// Release files as CI publishes them (updates/updates.service.ts).
const UPDATES = mkdtempSync(join(tmpdir(), 'rdesk-updates-'));
writeFileSync(
  join(UPDATES, 'linux-x86_64.json'),
  JSON.stringify({ platform: 'linux-x86_64', version: '0.2.0', build: 1_800_000_000, commit: 'abc1234', file: 'tabdoor-agent-linux-x86_64', size: 3, sha256: '0'.repeat(64) }),
);
writeFileSync(join(UPDATES, 'linux-x86_64.json.sig'), 'c2ln');
writeFileSync(join(UPDATES, 'tabdoor-agent-linux-x86_64'), 'new');
// A private-network server's CA (install-server.sh --lan): surrounding text is ignored.
const CA_PEM = '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----';
writeFileSync(join(UPDATES, '.ca.crt'), `junk\n${CA_PEM}\nmore`);

const cfg: Config = {
  ...loadConfig({}),
  databaseUrl: TEST_DB,
  webRoot: '/nonexistent',
  stunUrls: ['stun:stun.example.org:3478'],
  ...(() => {
    const turnRelays = parseRelays('Singapore=turn:sg.example.org:3478?transport=udp,turn:sg.example.org:3478?transport=tcp;Frankfurt=turn:fra.example.org:3478');
    return { turnRelays, turnUrls: turnRelays.flatMap((r) => r.urls) };
  })(),
  turnSecret: 'shh',
  turnTtl: 600,
  relayToken: 'relaytok',
  relayTtl: 90,
  planLimits: true,
  plansFreeUntil: '2999-12-31',
  updatesDir: UPDATES,
  caFile: join(UPDATES, '.ca.crt'),
};

let app: INestApplication;
let base: string;
let http: string;
let db: PrismaService;
let serverKey: string;

beforeAll(async () => {
  app = await createApp(cfg, { logger: ['error'] });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  base = `ws://127.0.0.1:${port}`;
  http = `http://127.0.0.1:${port}`;
  db = app.get(PrismaService);
  serverKey = app.get(PassService).publicKey;
});

afterAll(async () => {
  await app.close();
  rmSync(UPDATES, { recursive: true, force: true });
});

/** Collects JSON messages and lets a test await the next one of a given type. */
function connect(path: string, headers: Record<string, string> = {}) {
  const ws = new WebSocket(base + path, { headers });
  const queue: any[] = [];
  const waiters: { type: string; resolve: (m: any) => void }[] = [];
  ws.on('message', (d) => {
    const msg = JSON.parse(d.toString());
    const i = waiters.findIndex((w) => w.type === msg.type);
    if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
    else queue.push(msg);
  });
  const next = (type: string): Promise<any> => {
    const i = queue.findIndex((m) => m.type === type);
    if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      waiters.push({ type, resolve });
      setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 3000);
    });
  };
  const opened = new Promise<void>((r, j) => {
    ws.once('open', () => r());
    ws.once('error', j);
  });
  const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
  return { ws, next, opened, closed, send: (m: object) => ws.send(JSON.stringify(m)) };
}

/** An agent connection that registers with `secret`. */
function connectAgent(id: string, secret = SECRET) {
  const a = connect(`/ws/agent?id=${id}`);
  a.opened.then(() => a.send({ type: 'register', secret }));
  return a;
}

test('TURN credentials follow the coturn REST scheme', () => {
  const s = iceServersFor('sid1', { stunUrls: [], turnUrls: ['turn:x'], turnSecret: 'k', turnTtl: 60 }, 1_000_000);
  assert.equal(s[0].username, '1060:sid1');
  assert.match(s[0].credential!, /^[A-Za-z0-9+/]+=*$/);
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
  const cfgMsg = await client.next('config');
  const joined = await agent.next('client-joined');
  assert.equal(joined.sid, cfgMsg.sid);
  assert.equal(cfgMsg.iceServers.length, 2, 'stun + turn');
  const sid = cfgMsg.sid;

  const cnonce = randomNonce();
  client.send({ type: 'hello', cnonce });
  const hello = await agent.next('hello');
  assert.equal(hello.sid, sid, 'relay stamps the sid');

  const nonce = randomNonce();
  agent.send({ type: 'challenge', sid, nonce, proof: await mac(key, 'agent', sid, hello.cnonce) });
  const ch = await client.next('challenge');
  assert.equal(ch.sid, undefined, 'sid stripped before reaching client');
  assert.ok(await verifyMac(key, 'agent', sid, cnonce, ch.proof));

  client.send({ type: 'auth', mac: await mac(key, 'client', sid, ch.nonce) });
  const auth = await agent.next('auth');
  assert.ok(await verifyMac(key, 'client', sid, nonce, auth.mac));

  const sdp = 'v=0\r\na=fingerprint:sha-256 AA:BB\r\n';
  agent.send({ type: 'offer', sid, sdp, mac: await mac(key, 'offer', sid, sdp) });
  const offer = await client.next('offer');
  assert.ok(await verifyMac(key, 'offer', sid, offer.sdp, offer.mac));
  assert.equal(await verifyMac(key, 'offer', sid, offer.sdp.replace('AA', 'CC'), offer.mac), false, 'tampered SDP fails');

  client.send({ type: 'ice', candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMLineIndex: 0 });
  const ice = await agent.next('ice');
  assert.equal(ice.sdpMLineIndex, 0);

  // A page being reloaded says goodbye and closes at once: the agent must hear
  // the goodbye (it ignores a mere client-left once connected peer to peer).
  client.send({ type: 'bye', reason: 'page closed' });
  client.ws.close();
  assert.equal((await agent.next('bye')).sid, sid);
  const left = await agent.next('client-left');
  assert.equal(left.sid, sid);
  agent.ws.close();
});

test('MACs match the vector the Rust agent is tested against', async () => {
  const { readFileSync } = await import('node:fs');
  const vector = readFileSync(new URL('../../../packages/protocol/test-vector.txt', import.meta.url), 'utf8').trim();
  assert.equal(await mac(await importDeviceKey(b64urlEncode(new Uint8Array(32))), 'client', 'sid', 'nonce'), vector);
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

  const client = connect(`/ws/client?id=${id}`);
  await client.next('config');
  await owner.next('client-joined');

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
  const reg = app.get(DeviceRegistry);
  assert.ok(await reg.claim('dbdevice0001', SECRET));
  assert.ok(await reg.claim('dbdevice0001', SECRET));
  assert.equal(await reg.claim('dbdevice0001', 'x'.repeat(43)), false);

  const dir = mkdtempSync(join(tmpdir(), 'rdesk-'));
  try {
    const file = join(dir, 'devices.json');
    const h = createHash('sha256').update(SECRET).digest('hex');
    writeFileSync(file, JSON.stringify({ legacydevice01: { h, seen: Date.now() } }));
    const other = await createApp({ ...cfg, stateFile: file }, { logger: ['error'] });
    await other.init();
    await other.close();
    assert.ok(!existsSync(file) && existsSync(`${file}.imported`), 'file renamed after import');
    assert.ok(await reg.claim('legacydevice01', SECRET));
    assert.equal(await reg.claim('legacydevice01', 'y'.repeat(43)), false);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('unused claims expire, but never for desktops in a workspace', async () => {
  const reg = app.get(DeviceRegistry);
  assert.ok(await reg.claim('olddevice0001', SECRET));
  assert.ok(await reg.claim('olddevice0002', SECRET));
  const old = new Date(Date.now() - 181 * 86_400_000);
  await db.device.updateMany({ where: { id: { in: ['olddevice0001', 'olddevice0002'] } }, data: { lastSeen: old } });
  const w = await db.workspace.create({ data: { name: 'w' } });
  await db.device.update({ where: { id: 'olddevice0002' }, data: { workspaceId: w.id } });
  assert.ok(await reg.claim('olddevice0001', 'y'.repeat(43)), 'abandoned id is free again');
  assert.equal(await reg.claim('olddevice0002', 'y'.repeat(43)), false, 'owned by a workspace');
});

// --- accounts, enrollment, passes -------------------------------------------

async function api(method: string, path: string, body?: object | null, cookie?: string) {
  const res = await fetch(http + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, body: (await res.json().catch(() => null)) as any, cookie: setCookie?.split(';')[0] };
}

async function signup(email: string) {
  const r = await api('POST', '/api/signup', { email, password: 'correct horse battery' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.cookie!;
}

test('sign up, log in, log out', async () => {
  const cookie = await signup('alice@example.com');
  assert.match(cookie, /^rdesk_session=/);
  assert.equal((await api('GET', '/api/me', null, cookie)).body.user.email, 'alice@example.com');
  assert.equal((await api('POST', '/api/signup', { email: 'ALICE@example.com', password: 'another long one' })).status, 409);
  assert.equal((await api('POST', '/api/signup', { email: 'bob@example.com', password: 'short' })).status, 400);
  assert.equal((await api('POST', '/api/signup', { email: 'carol@example.com', password: 'Carol@Example.com' })).status, 400, 'not the email');
  assert.equal((await api('POST', '/api/login', { email: 'alice@example.com', password: 'wrong password!' })).status, 401);
  const again = await api('POST', '/api/login', { email: 'Alice@Example.com', password: 'correct horse battery' });
  assert.equal(again.status, 200);
  await api('POST', '/api/logout', {}, again.cookie);
  assert.equal((await api('GET', '/api/me', null, again.cookie)).status, 401);
  assert.equal((await api('GET', '/api/me', null, cookie)).status, 200, 'other sessions stay');
});

test('state-changing API calls must be same-origin JSON', async () => {
  const cookie = await signup('csrf@example.com');
  const form = await fetch(`${http}/api/enroll-tokens`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'a=1',
  });
  assert.equal(form.status, 415);
  const cross = await fetch(`${http}/api/enroll-tokens`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', origin: 'https://evil.example' },
    body: '{}',
  });
  assert.equal(cross.status, 403);
  assert.equal((await fetch(`${http}/api/me`)).status, 401);
  const bad = await fetch(`${http}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys((await bad.json()) as object), ['error']);
});

/** Agent that reports `access` right behind its register message, like the real one. */
async function onlineAgent(id: string, access: 'account' | 'link') {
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
  assert.equal(enrolled.serverKey, serverKey);
  await agent.next('settings');

  const other = await onlineAgent('enrolldevice02', 'link');
  other.send({ type: 'enroll', token });
  assert.equal((await other.next('error')).code, 'enroll', 'tokens are single-use');

  agent.send({ type: 'status', active: true });
  await new Promise((r) => setTimeout(r, 100));
  const { devices } = (await api('GET', '/api/devices', null, cookie)).body;
  assert.equal(devices.length, 1);
  assert.equal(devices[0].id, 'enrolldevice01');
  assert.equal(devices[0].name, 'host-enrolldevice01');
  assert.equal(devices[0].online, true);
  assert.equal(devices[0].active, true);
  assert.deepEqual(devices[0].info.screen, [1280, 800]);

  const stranger = await signup('stranger@example.com');
  assert.equal((await api('GET', '/api/devices', null, stranger)).body.devices.length, 0);
  assert.equal((await api('PATCH', '/api/devices/enrolldevice01', { name: 'x' }, stranger)).status, 404);
  assert.equal((await api('POST', '/api/enroll-tokens', { workspaceId: 'not-a-uuid' }, stranger)).status, 403);

  const patched = await api('PATCH', '/api/devices/enrolldevice01', { name: 'Build box', settings: { fps: 45, bogus: 1, fileTransfer: 'yes' } }, cookie);
  assert.equal(patched.body.device.name, 'Build box');
  assert.deepEqual(patched.body.device.settings, { fps: 45 });
  assert.deepEqual((await agent.next('settings')).settings, { fps: 45 });
  const cleared = await api('PATCH', '/api/devices/enrolldevice01', { settings: { clipboard: false }, clear: ['fps', 'nope'] }, cookie);
  assert.deepEqual(cleared.body.device.settings, { clipboard: false });
  assert.deepEqual((await agent.next('settings')).settings, { clipboard: false });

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
  const cfgMsg = await client.next('config');
  assert.ok(cfgMsg.pass && cfgMsg.sessionKey, 'logged-in member gets a pass');
  const [body, sig] = cfgMsg.pass.split('.');
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  assert.equal(p.d, 'passdevice001');
  assert.equal(p.s, cfgMsg.sid);
  assert.equal(p.k, cfgMsg.sessionKey);
  assert.equal(p.u, 'passes@example.com');
  assert.ok(p.e > Date.now() / 1000);
  const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: serverKey }, format: 'jwk' });
  assert.ok(verify(null, Buffer.from(`rdesk-pass-v1.${body}`), pub, Buffer.from(sig, 'base64url')), 'signature checks out with the pinned key');
  client.ws.close();

  const anon = connect('/ws/client?id=passdevice001');
  assert.equal((await anon.next('config')).pass, undefined);
  anon.ws.close();
  const stranger = await signup('passstranger@example.com');
  const s = connect('/ws/client?id=passdevice001', { cookie: stranger });
  assert.equal((await s.next('config')).pass, undefined);
  s.ws.close();

  agent.send({ type: 'status', info: { access: 'link' } });
  await new Promise((r) => setTimeout(r, 100));
  const member = connect('/ws/client?id=passdevice001', { cookie });
  assert.equal((await member.next('config')).pass, undefined, 'link-only: no pass even for members');
  member.ws.close();
  agent.ws.close();
});

test('a viewer joining a freshly restarted agent waits for its access mode', async () => {
  const cookie = await signup('restart@example.com');
  const { token } = (await api('POST', '/api/enroll-tokens', {}, cookie)).body;
  const first = await onlineAgent('restartdev001', 'account');
  first.send({ type: 'enroll', token });
  await first.next('enrolled');
  first.ws.close();
  await new Promise((r) => setTimeout(r, 100));

  // The new process is registered, but hasn't sent its status yet.
  const again = connect('/ws/agent?id=restartdev001');
  await again.opened;
  again.send({ type: 'register', secret: SECRET });
  await again.next('registered');
  const member = connect('/ws/client?id=restartdev001', { cookie });
  await new Promise((r) => setTimeout(r, 300));
  again.send({ type: 'status', info: { hostname: 'host-restartdev001', os: 'windows', access: 'account' } });
  assert.ok((await member.next('config')).pass, 'the member still gets a pass');
  member.ws.close();
  again.ws.close();
});

test('the pass vector the Rust agent is tested against still verifies', async () => {
  // Same format as agent/src/auth.rs::verify_pass expects.
  const pass = app.get(PassService).issue({ deviceId: 'vectordevice01', sid: 'sid-1', email: 'v@example.com' }, 0);
  const [body] = pass.pass.split('.');
  assert.deepEqual(Object.keys(JSON.parse(Buffer.from(body, 'base64url').toString())), ['v', 'd', 's', 'k', 'e', 'u']);
});

// --- teams ------------------------------------------------------------------

test('teams: invite links, roles, and who may do what', async () => {
  const owner = await signup('teamowner@example.com');
  const bob = await signup('bob@example.com');
  const eve = await signup('eve@example.com');

  const team = (await api('POST', '/api/workspaces', { name: 'Ops' }, owner)).body.workspace;
  assert.equal(team.role, 'owner');
  assert.equal((await api('GET', '/api/workspaces', null, owner)).body.workspaces.length, 2, 'personal + team');

  // Invite Bob as a member; only Bob's account can accept, and only once.
  const inv = (await api('POST', `/api/workspaces/${team.id}/invites`, { email: 'Bob@Example.com', role: 'member' }, owner)).body;
  assert.match(inv.token, /^rdi_/);
  // Before logging in, the link alone shows what it is for (the sign-up page's banner).
  const preview = await api('GET', `/api/invites/${inv.token}/preview`);
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body, { workspace: 'Ops', email: 'bob@example.com', role: 'member', invitedBy: 'teamowner@example.com' });
  assert.equal((await api('GET', '/api/invites/rdi_doesnotexist0000000000000/preview')).status, 404);
  assert.equal((await api('GET', `/api/invites/${inv.token}`, null, eve)).body.forYou, false);
  assert.equal((await api('POST', `/api/invites/${inv.token}/accept`, {}, eve)).status, 403);
  assert.equal((await api('POST', `/api/invites/${inv.token}/accept`, {}, bob)).status, 200);
  assert.equal((await api('POST', `/api/invites/${inv.token}/accept`, {}, bob)).status, 410, 'single use');
  assert.equal((await api('POST', `/api/workspaces/${team.id}/invites`, { email: 'bob@example.com' }, owner)).status, 409, 'already in');
  assert.equal((await api('GET', '/api/invites/rdi_doesnotexist0000000000000', null, bob)).status, 404);

  const m = (await api('GET', `/api/workspaces/${team.id}/members`, null, bob)).body;
  assert.equal(m.role, 'member');
  assert.deepEqual(m.members.map((x: any) => [x.email, x.role]), [['teamowner@example.com', 'owner'], ['bob@example.com', 'member']]);
  assert.deepEqual(m.invites, [], 'members do not see pending invites');
  assert.equal((await api('GET', `/api/workspaces/${team.id}/members`, null, eve)).status, 404, 'outsiders get nothing');

  // A desktop in the team: members see it and get passes, but can't manage it.
  const { token } = (await api('POST', '/api/enroll-tokens', { workspaceId: team.id }, owner)).body;
  assert.equal((await api('POST', '/api/enroll-tokens', { workspaceId: team.id }, bob)).status, 403, 'members cannot add desktops');
  const agent = await onlineAgent('teamdevice001', 'account');
  agent.send({ type: 'enroll', token });
  assert.equal((await agent.next('enrolled')).workspace, 'Ops');
  const bobView = (await api('GET', `/api/devices?workspace=${team.id}`, null, bob)).body.devices;
  assert.equal(bobView.length, 1);
  assert.equal(bobView[0].role, 'member');
  const c = connect('/ws/client?id=teamdevice001', { cookie: bob });
  assert.ok((await c.next('config')).pass, 'team members get a pass');
  c.ws.close();
  assert.equal((await api('PATCH', '/api/devices/teamdevice001', { name: 'x' }, bob)).status, 403);
  assert.equal((await api('DELETE', '/api/devices/teamdevice001', {}, bob)).status, 403);
  assert.equal((await api('GET', '/api/devices', null, eve)).body.devices.length, 0);

  // Promote Bob to admin: now he manages desktops and members, but not owners.
  const bobId = m.members[1].userId;
  const ownerId = m.members[0].userId;
  assert.equal((await api('PATCH', `/api/workspaces/${team.id}/members/${bobId}`, { role: 'admin' }, owner)).status, 200);
  assert.equal((await api('PATCH', '/api/devices/teamdevice001', { name: 'Shared box' }, bob)).status, 200);
  assert.equal((await api('PATCH', `/api/workspaces/${team.id}/members/${ownerId}`, { role: 'member' }, bob)).status, 403);
  assert.equal((await api('PATCH', `/api/workspaces/${team.id}/members/${bobId}`, { role: 'owner' }, bob)).status, 403);
  const inv2 = (await api('POST', `/api/workspaces/${team.id}/invites`, { email: 'eve@example.com', role: 'admin' }, bob)).body;
  assert.equal((await api('GET', `/api/workspaces/${team.id}/members`, null, bob)).body.invites.length, 1, 'admins see invites');
  assert.equal((await api('DELETE', `/api/workspaces/${team.id}/invites/${inv2.id}`, {}, bob)).status, 200);
  assert.equal((await api('POST', `/api/invites/${inv2.token}/accept`, {}, eve)).status, 404, 'revoked');

  // The last owner can't leave or be demoted; members can leave.
  assert.equal((await api('DELETE', `/api/workspaces/${team.id}/members/${ownerId}`, {}, owner)).status, 400);
  assert.equal((await api('PATCH', `/api/workspaces/${team.id}/members/${ownerId}`, { role: 'admin' }, owner)).status, 400);
  assert.equal((await api('DELETE', `/api/workspaces/${team.id}/members/${bobId}`, {}, bob)).status, 200, 'leave');
  assert.equal((await api('GET', '/api/devices', null, bob)).body.devices.length, 0, 'gone with the team');

  // Personal workspaces have no invites; deleting a team releases its desktops.
  const personal = (await api('GET', '/api/workspaces', null, owner)).body.workspaces.find((w: any) => w.personal);
  assert.equal((await api('POST', `/api/workspaces/${personal.id}/invites`, { email: 'x@example.com' }, owner)).status, 400);
  assert.equal((await api('DELETE', `/api/workspaces/${personal.id}`, {}, owner)).status, 400);
  assert.equal((await api('DELETE', `/api/workspaces/${team.id}`, {}, owner)).status, 200);
  await agent.next('unenrolled');
  agent.ws.close();
});

test('teams: desktops move between workspaces you administer', async () => {
  const alice = await signup('mover@example.com');
  const other = await signup('othermover@example.com');
  const team = (await api('POST', '/api/workspaces', { name: 'Movers' }, alice)).body.workspace;
  const foreign = (await api('POST', '/api/workspaces', { name: 'Not yours' }, other)).body.workspace;
  const { token } = (await api('POST', '/api/enroll-tokens', {}, alice)).body;
  const agent = await onlineAgent('movedevice001', 'account');
  agent.send({ type: 'enroll', token });
  await agent.next('enrolled');

  assert.equal((await api('POST', '/api/devices/movedevice001/move', { workspaceId: foreign.id }, alice)).status, 404);
  const moved = await api('POST', '/api/devices/movedevice001/move', { workspaceId: team.id }, alice);
  assert.equal(moved.status, 200);
  assert.equal(moved.body.device.workspace.name, 'Movers');
  assert.equal((await api('GET', `/api/devices?workspace=${team.id}`, null, alice)).body.devices.length, 1);
  agent.ws.close();
});

test('updates: release files are served, behind desktops are flagged, admins can ask for an update', async () => {
  const manifest = await fetch(`${http}/updates/linux-x86_64.json`);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get('cache-control'), 'no-cache');
  assert.equal(((await manifest.json()) as { build: number }).build, 1_800_000_000);
  assert.equal(await (await fetch(`${http}/updates/tabdoor-agent-linux-x86_64`)).text(), 'new');
  assert.equal((await fetch(`${http}/updates/missing.json`)).status, 404, 'no index.html fallback');
  assert.equal((await fetch(`${http}/updates/../package.json`)).status, 404);

  const alice = await signup('updates@example.com');
  const bob = await signup('updatesmember@example.com');
  const team = (await api('POST', '/api/workspaces', { name: 'Updaters' }, alice)).body.workspace;
  const { token } = (await api('POST', '/api/enroll-tokens', { workspaceId: team.id }, alice)).body;
  const agent = await onlineAgent('updatedevice01', 'account');
  agent.send({ type: 'enroll', token });
  await agent.next('enrolled');
  agent.send({
    type: 'status',
    info: { hostname: 'u', os: 'linux', access: 'account', version: '0.1.0', build: 1_700_000_000, commit: 'old1234', platform: 'linux-x86_64', update: { error: 'x'.repeat(500), junk: 1 } },
  });
  await new Promise((r) => setTimeout(r, 100));
  const [d] = (await api('GET', `/api/devices?workspace=${team.id}`, null, alice)).body.devices;
  assert.deepEqual(d.update, { latest: { version: '0.2.0', build: 1_800_000_000, commit: 'abc1234' }, available: true });
  assert.equal(d.info.build, 1_700_000_000);
  assert.equal(d.info.update.error.length, 200);
  assert.equal(d.info.update.junk, undefined);

  // Members can't; admins can; the agent gets the request.
  const invite = (await api('POST', `/api/workspaces/${team.id}/invites`, { email: 'updatesmember@example.com', role: 'member' }, alice)).body;
  assert.equal((await api('POST', `/api/invites/${invite.token}/accept`, {}, bob)).status, 200);
  assert.equal((await api('POST', '/api/devices/updatedevice01/update', {}, bob)).status, 403);
  assert.equal((await api('POST', '/api/devices/updatedevice01/update', {}, alice)).status, 202);
  await agent.next('update');

  // The setting goes through like the others.
  const p = await api('PATCH', '/api/devices/updatedevice01', { settings: { autoUpdate: false } }, alice);
  assert.deepEqual(p.body.device.settings, { autoUpdate: false });

  agent.send({ type: 'status', info: { platform: 'linux-x86_64', build: 1_800_000_000, access: 'account' } });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await api('GET', `/api/devices?workspace=${team.id}`, null, alice)).body.devices[0].update.available, false);

  agent.ws.close();
  await agent.closed;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await api('POST', '/api/devices/updatedevice01/update', {}, alice)).status, 409, 'offline');
});

test('transport: admins choose it per desktop, from two values, and can go back to the default', async () => {
  const { cookie, team, agent } = await teamDesktop('transport@example.com', 'transportdev1');
  const member = await signup('transportmember@example.com');
  const invite = (await api('POST', `/api/workspaces/${team.id}/invites`, { email: 'transportmember@example.com', role: 'member' }, cookie)).body;
  assert.equal((await api('POST', `/api/invites/${invite.token}/accept`, {}, member)).status, 200);
  const url = '/api/devices/transportdev1';

  agent.send({ type: 'status', info: { access: 'account', transports: ['webrtcbin', 'str0m', 7] } });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual((await api('GET', `/api/devices?workspace=${team.id}`, null, cookie)).body.devices[0].info.transports, ['webrtcbin', 'str0m']);

  assert.equal((await api('PATCH', url, { settings: { transport: 'str0m' } }, member)).status, 403);
  for (const bad of ['quic', '', 1, true, null, ['str0m']]) {
    assert.deepEqual((await api('PATCH', url, { settings: { transport: bad } }, cookie)).body.device.settings, {});
  }
  assert.deepEqual((await api('PATCH', url, { settings: { transport: 'str0m', fps: 20 } }, cookie)).body.device.settings, { transport: 'str0m', fps: 20 });
  assert.deepEqual((await agent.next('settings')).settings, { transport: 'str0m', fps: 20 });
  assert.deepEqual((await api('PATCH', url, { clear: ['transport'] }, cookie)).body.device.settings, { fps: 20 });
  assert.deepEqual((await agent.next('settings')).settings, { fps: 20 });
  agent.ws.close();
});

// --- dashboard: history, sessions, sharing, actions, account -------------------

/** A team with an online desktop that accepts passes; returns the owner's cookie and the agent. */
async function teamDesktop(email: string, id: string) {
  const cookie = await signup(email);
  const team = (await api('POST', '/api/workspaces', { name: `Team ${id}` }, cookie)).body.workspace;
  const { token } = (await api('POST', '/api/enroll-tokens', { workspaceId: team.id }, cookie)).body;
  const agent = await onlineAgent(id, 'account');
  agent.send({ type: 'enroll', token });
  await agent.next('enrolled');
  await agent.next('settings');
  return { cookie, team, agent };
}

/** Browser joins; the (fake) agent lets it in by sending an offer. */
async function viewer(id: string, agent: Awaited<ReturnType<typeof onlineAgent>>, headers: Record<string, string> = {}, query = '') {
  const c = connect(`/ws/client?id=${id}${query}`, { 'user-agent': 'TestBrowser/1.0', ...headers });
  const cfgMsg = await c.next('config');
  c.send({ type: 'hello', cnonce: 'n', ...(cfgMsg.pass ? { pass: cfgMsg.pass } : {}) });
  const joined = await agent.next('client-joined');
  await agent.next('hello');
  agent.send({ type: 'offer', sid: joined.sid, sdp: 'v=0', mac: 'x' });
  await c.next('offer');
  return { ...c, sid: cfgMsg.sid as string, pass: cfgMsg.pass as string | undefined };
}

const wait = (ms = 100) => new Promise((r) => setTimeout(r, ms));

test('history: sessions are recorded, listed live, and admins can disconnect them', async () => {
  const { cookie, agent } = await teamDesktop('history@example.com', 'histdevice001');
  const v = await viewer('histdevice001', agent, { cookie });
  await wait();
  let d = (await api('GET', '/api/devices/histdevice001', null, cookie)).body.device;
  assert.equal(d.viewers.length, 1);
  assert.equal(d.viewers[0].email, 'history@example.com');
  assert.equal(d.viewers[0].via, 'pass');
  assert.ok(d.onlineSince);

  const del = await api('DELETE', `/api/devices/histdevice001/sessions/${v.sid}`, {}, cookie);
  assert.equal(del.status, 200);
  assert.equal((await v.next('bye')).reason, 'disconnected by history@example.com');
  assert.equal(await v.closed, 4005);
  assert.equal((await agent.next('client-left')).sid, v.sid);
  await wait();
  d = (await api('GET', '/api/devices/histdevice001', null, cookie)).body.device;
  assert.equal(d.viewers.length, 0);

  const anon = await viewer('histdevice001', agent);
  anon.ws.close();
  await wait(200);
  const { connections } = (await api('GET', '/api/devices/histdevice001/connections', null, cookie)).body;
  assert.equal(connections.length, 2);
  assert.equal(connections[0].via, 'link');
  assert.equal(connections[0].email, null);
  assert.equal(connections[0].endReason, 'closed');
  assert.equal(connections[1].email, 'history@example.com');
  assert.equal(connections[1].endReason, 'disconnected by history@example.com');
  assert.equal(connections[1].userAgent, 'TestBrowser/1.0');
  assert.ok(connections[1].endedAt);

  const stranger = await signup('historystranger@example.com');
  assert.equal((await api('GET', '/api/devices/histdevice001/connections', null, stranger)).status, 404);
  agent.ws.close();
});

test('share links: no account needed, only while valid, revoking ends their sessions', async () => {
  const { cookie, agent } = await teamDesktop('sharer@example.com', 'sharedevice01');
  assert.equal((await api('POST', '/api/devices/sharedevice01/shares', { label: 'Support', hours: 3 }, cookie)).status, 400);
  const { share } = (await api('POST', '/api/devices/sharedevice01/shares', { label: 'Support call', hours: 1 }, cookie)).body;
  assert.match(share.token, /^rds_/);

  const described = await api('GET', `/api/shares/${share.token}`);
  assert.equal(described.status, 200);
  assert.equal(described.body.share.deviceId, 'sharedevice01');
  assert.equal((await api('GET', '/api/shares/rds_nope')).status, 404);

  const v = await viewer('sharedevice01', agent, {}, `&share=${share.token}`);
  assert.ok(v.pass, 'a share link gets a pass without logging in');
  assert.equal(JSON.parse(Buffer.from(v.pass!.split('.')[0], 'base64url').toString()).u, 'share link "Support call"');
  await wait();
  const listed = (await api('GET', '/api/devices/sharedevice01/shares', null, cookie)).body.shares;
  assert.equal(listed[0].viewing, 1);

  // Someone else's share token for another desktop doesn't work here.
  const wrong = connect(`/ws/client?id=histdevice999&share=${share.token}`);
  assert.equal((await wrong.next('error')).code, 'offline');

  assert.equal((await api('DELETE', `/api/devices/sharedevice01/shares/${listed[0].id}`, {}, cookie)).status, 200);
  assert.equal((await v.next('bye')).reason, 'the share link was revoked');
  await v.closed;
  assert.equal((await api('GET', `/api/shares/${share.token}`)).status, 404);
  const after = connect(`/ws/client?id=sharedevice01&share=${share.token}`);
  assert.equal((await after.next('error')).code, 'share');
  await wait(200);
  const { connections } = (await api('GET', '/api/devices/sharedevice01/connections', null, cookie)).body;
  assert.equal(connections[0].via, 'share');
  assert.equal(connections[0].share, 'Support call');

  agent.send({ type: 'status', info: { access: 'link' } });
  await wait();
  assert.equal((await api('POST', '/api/devices/sharedevice01/shares', { label: 'x', hours: 1 }, cookie)).status, 409, 'link-only desktops');
  agent.ws.close();
});

test('activity log, tags, thumbnails and remote actions', async () => {
  const { cookie, team, agent } = await teamDesktop('actor@example.com', 'actdevice0001');
  agent.send({ type: 'status', info: { hostname: 'box', access: 'account', actions: ['message', 'lock'], system: { cpu: 'Test CPU', cores: 8, memTotal: 16e9, bogus: 1 } } });
  await wait();

  const tagged = await api('PATCH', '/api/devices/actdevice0001', { tags: [' Build ', 'build', 'Linux Boxes', 7], name: 'Build box' }, cookie);
  assert.deepEqual(tagged.body.device.tags, ['build', 'linux-boxes']);
  assert.equal(tagged.body.device.info.system.cpu, 'Test CPU');
  assert.equal(tagged.body.device.info.system.bogus, undefined);

  // Previews: ignored until the setting is on.
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]).toString('base64');
  agent.send({ type: 'thumbnail', png });
  await wait();
  assert.equal((await fetch(`${http}/api/devices/actdevice0001/thumbnail`, { headers: { cookie } })).status, 404);
  await api('PATCH', '/api/devices/actdevice0001', { settings: { thumbnails: true } }, cookie);
  await agent.next('settings');
  agent.send({ type: 'thumbnail', png });
  await wait();
  const thumb = await fetch(`${http}/api/devices/actdevice0001/thumbnail`, { headers: { cookie } });
  assert.equal(thumb.headers.get('content-type'), 'image/png');
  assert.ok((await api('GET', '/api/devices/actdevice0001', null, cookie)).body.device.thumbnailAt);

  // Actions: the agent answers; unsupported ones are refused up front.
  const pending = api('POST', '/api/devices/actdevice0001/actions', { action: 'message', text: 'Back in 5' }, cookie);
  const req = await agent.next('action');
  assert.equal(req.action, 'message');
  assert.equal(req.text, 'Back in 5');
  assert.equal(req.from, 'actor@example.com');
  agent.send({ type: 'action-result', id: req.id, ok: true });
  assert.equal((await pending).status, 200);
  const failing = api('POST', '/api/devices/actdevice0001/actions', { action: 'lock' }, cookie);
  const req2 = await agent.next('action');
  agent.send({ type: 'action-result', id: req2.id, ok: false, error: 'no screen locker' });
  const f = await failing;
  assert.equal(f.status, 409);
  assert.equal(f.body.error, 'no screen locker');
  assert.equal((await api('POST', '/api/devices/actdevice0001/actions', { action: 'reboot' }, cookie)).status, 409);
  assert.equal((await api('POST', '/api/devices/actdevice0001/actions', { action: 'format-disk' }, cookie)).status, 400);

  const { activity } = (await api('GET', `/api/workspaces/${team.id}/activity`, null, cookie)).body;
  const kinds = activity.map((a: { kind: string }) => a.kind);
  for (const k of ['device.added', 'device.renamed', 'device.tags', 'device.settings', 'device.action']) assert.ok(kinds.includes(k), k);
  assert.equal(activity[0].kind, 'device.action');
  assert.equal(activity[0].data.error, 'no screen locker');
  assert.equal(activity[0].actor, 'actor@example.com');
  assert.equal(activity[0].device.name, 'Build box');
  const older = (await api('GET', `/api/workspaces/${team.id}/activity?before=${activity[1].id}`, null, cookie)).body.activity;
  assert.equal(older[0].id, activity[2].id);
  agent.ws.close();
});

test('account: sessions, password and email changes, deleting the account', async () => {
  const first = await signup('account@example.com');
  const second = (await api('POST', '/api/login', { email: 'account@example.com', password: 'correct horse battery' })).cookie!;
  const { sessions } = (await api('GET', '/api/me/sessions', null, first)).body;
  assert.equal(sessions.length, 2);
  assert.equal(sessions.filter((s: { current: boolean }) => s.current).length, 1);

  assert.equal((await api('POST', '/api/me/password', { current: 'wrong password!', password: 'a brand new password' }, first)).status, 401);
  assert.equal((await api('POST', '/api/me/password', { current: 'correct horse battery', password: 'short' }, first)).status, 400);
  const changed = await api('POST', '/api/me/password', { current: 'correct horse battery', password: 'a brand new password' }, first);
  assert.equal(changed.body.signedOut, 1);
  assert.equal((await api('GET', '/api/me', null, second)).status, 401, 'other browsers are signed out');
  assert.equal((await api('POST', '/api/login', { email: 'account@example.com', password: 'a brand new password' })).status, 200);

  const others = (await api('GET', '/api/me/sessions', null, first)).body.sessions.filter((s: { current: boolean }) => !s.current);
  assert.equal((await api('DELETE', `/api/me/sessions/${others[0].id}`, {}, first)).status, 200);

  await signup('taken@example.com');
  assert.equal((await api('POST', '/api/me/email', { password: 'a brand new password', email: 'taken@example.com' }, first)).status, 409);
  const moved = await api('POST', '/api/me/email', { password: 'a brand new password', email: 'Renamed@Example.com' }, first);
  assert.equal(moved.body.user.email, 'renamed@example.com');
  const me = (await api('GET', '/api/me', null, first)).body;
  assert.equal(me.user.email, 'renamed@example.com');
  assert.equal(me.workspaces.find((w: { personal: boolean }) => w.personal).name, 'renamed@example.com');

  // Last owner of a team with others in it: refused until they hand it over.
  const team = (await api('POST', '/api/workspaces', { name: 'Keepers' }, first)).body.workspace;
  const buddy = await signup('buddy@example.com');
  const inv = (await api('POST', `/api/workspaces/${team.id}/invites`, { email: 'buddy@example.com', role: 'member' }, first)).body;
  await api('POST', `/api/invites/${inv.token}/accept`, {}, buddy);
  assert.equal((await api('POST', '/api/me/delete', { password: 'a brand new password' }, first)).status, 409);
  const buddyId = (await api('GET', `/api/workspaces/${team.id}/members`, null, first)).body.members.find((m: { email: string }) => m.email === 'buddy@example.com').userId;
  await api('PATCH', `/api/workspaces/${team.id}/members/${buddyId}`, { role: 'owner' }, first);
  assert.equal((await api('POST', '/api/me/delete', { password: 'wrong password!' }, first)).status, 401);
  assert.equal((await api('POST', '/api/me/delete', { password: 'a brand new password' }, first)).status, 200);
  assert.equal((await api('GET', '/api/me', null, first)).status, 401);
  assert.equal((await api('GET', `/api/workspaces/${team.id}/members`, null, buddy)).body.members.length, 1, 'the team stays with its new owner');
  const log = (await api('GET', `/api/workspaces/${team.id}/activity`, null, buddy)).body.activity.map((a: { kind: string }) => a.kind);
  assert.deepEqual(log.slice(0, 3), ['member.role', 'member.joined', 'member.invited']);
});

test('agents install from this server: downloads and the setup info', async () => {
  const dl = await fetch(`${http}/download/linux-x86_64`);
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), 'new');
  assert.match(dl.headers.get('content-disposition') ?? '', /tabdoor-agent-linux-x86_64/);
  assert.equal((await fetch(`${http}/download/windows-x86_64`)).status, 404, 'no Windows build offered');
  for (const path of ['/install.sh', '/download/install.sh']) {
    const script = await fetch(`${http}${path}`);
    assert.equal(script.status, 200);
    const text = await script.text();
    assert.match(text, /^#!\/usr\/bin\/env bash\n/);
    assert.match(text, new RegExp(`^SHA256='${'0'.repeat(64)}'$`, 'm'));
    assert.match(text, /^SIGNAL='wss?:\/\/[^']+'$/m);
    execFileSync('bash', ['-n'], { input: text });
  }
  assert.equal((await fetch(`${http}/download/..%2f.ca.crt`)).status, 404);

  assert.equal((await api('GET', '/api/agent-setup')).status, 401);
  const cookie = await signup('setup@example.com');
  const { body } = await api('GET', '/api/agent-setup', null, cookie);
  assert.deepEqual(body.downloads, [
    { platform: 'linux-x86_64', version: '0.2.0', commit: 'abc1234', file: 'tabdoor-agent-linux-x86_64', size: 3, sha256: '0'.repeat(64), url: '/download/linux-x86_64' },
  ]);
  assert.equal(Buffer.from(body.ca, 'base64').toString(), `${CA_PEM}\n`);
});

test('plans: limits on desktops, people and share links, and usage', async () => {
  const cookie = await signup('planner@example.com');
  const ws = (await api('GET', '/api/workspaces', null, cookie)).body.workspaces[0];
  assert.equal(ws.plan, 'free');
  const enroll = async (id: string) => {
    const { token } = (await api('POST', '/api/enroll-tokens', {}, cookie)).body;
    const a = await onlineAgent(id, 'account');
    a.send({ type: 'enroll', token });
    await a.next('enrolled');
    return a;
  };
  const a1 = await enroll('plandevice001');
  // A token made while there was room still can't take the workspace past it.
  const { token: spare } = (await api('POST', '/api/enroll-tokens', {}, cookie)).body;
  const a2 = await enroll('plandevice002');
  const tooMany = await api('POST', '/api/enroll-tokens', {}, cookie);
  assert.equal(tooMany.status, 402);
  assert.match(tooMany.body.error, /Free plan allows 2 desktops/);
  const a3 = await onlineAgent('plandevice003', 'account');
  a3.send({ type: 'enroll', token: spare });
  assert.match((await a3.next('error')).message, /Free plan/);

  let usage = (await api('GET', `/api/workspaces/${ws.id}/usage`, null, cookie)).body.usage;
  assert.equal(usage.plan, 'free');
  assert.deepEqual(usage.usage, { devices: 2, members: 1, relayBytes: 0 });
  assert.equal(usage.limits.relay, false);

  // Moving into a full workspace is refused too.
  const team = (await api('POST', '/api/workspaces', { name: 'Planners' }, cookie)).body.workspace;
  assert.equal((await api('POST', '/api/devices/plandevice001/move', { workspaceId: team.id }, cookie)).status, 200);
  const { token: t3 } = (await api('POST', '/api/enroll-tokens', {}, cookie)).body;
  a3.send({ type: 'enroll', token: t3 });
  await a3.next('enrolled');
  assert.equal((await api('POST', '/api/devices/plandevice003/move', { workspaceId: team.id }, cookie)).status, 200);
  assert.equal((await api('POST', '/api/devices/plandevice002/move', { workspaceId: team.id }, cookie)).status, 402);

  // People: members plus pending invites.
  for (const e of ['p1@example.com', 'p2@example.com']) {
    assert.equal((await api('POST', `/api/workspaces/${team.id}/invites`, { email: e, role: 'member' }, cookie)).status, 200);
  }
  assert.equal((await api('POST', `/api/workspaces/${team.id}/invites`, { email: 'p3@example.com', role: 'member' }, cookie)).status, 402);

  // Share links per desktop.
  for (let i = 0; i < 3; i++) {
    assert.equal((await api('POST', '/api/devices/plandevice001/shares', { label: `s${i}`, hours: 1 }, cookie)).status, 200);
  }
  assert.equal((await api('POST', '/api/devices/plandevice001/shares', { label: 's3', hours: 1 }, cookie)).status, 402);

  // An operator raises the plan.
  await db.workspace.update({ where: { id: team.id }, data: { plan: 'pro' } });
  assert.equal((await api('POST', '/api/devices/plandevice002/move', { workspaceId: team.id }, cookie)).status, 200);
  usage = (await api('GET', `/api/workspaces/${team.id}/usage`, null, cookie)).body.usage;
  assert.equal(usage.plan, 'pro');
  assert.deepEqual(usage.usage, { devices: 3, members: 3, relayBytes: 0 });
  assert.equal((await api('GET', `/api/workspaces/${team.id}/usage`, null, await signup('nosy@example.com'))).status, 404);
  for (const a of [a1, a2, a3]) a.ws.close();
});

test('relays: named list, TURN_URLS grouped by host, and the choice', () => {
  const r = parseRelays('Hong Kong=turn:hk.example:3478?transport=udp,turns:hk.example:443;bad entry;turn:bare.example:3478', 'turn:old.example:3478?transport=udp,turn:old.example:3478?transport=tcp,turn:[::1]:3478');
  assert.deepEqual(
    r.map((x) => [x.id, x.name, x.urls.length]),
    [
      ['hong-kong', 'Hong Kong', 2],
      ['bare-example', 'bare.example', 1],
      ['old-example', 'old.example', 2],
      ['1', '[::1]', 1],
    ],
  );
  assert.deepEqual(relayUrls(r, 'old-example'), ['turn:old.example:3478?transport=udp', 'turn:old.example:3478?transport=tcp']);
  assert.equal(relayUrls(r, null).length, 6, 'no choice: every relay');
  assert.equal(relayUrls(r, 'gone').length, 6, 'a removed relay: every relay');
  assert.deepEqual(relayNames(r, 'old-example'), { 'old.example': 'old.example' });
  assert.deepEqual(relayNames(r, null)['hk.example'], 'Hong Kong');
  assert.deepEqual(parseRelays('A=turn:x;B=turn:y;a=turn:z').map((x) => x.id), ['a', 'b', 'a-2']);
});

test('relays: where to time the round trip to one', () => {
  assert.equal(stunUrl(['turns:a.example:443', 'turn:a.example:3478?transport=tcp', 'turn:a.example:3478?transport=udp']), 'stun:a.example:3478');
  assert.equal(stunUrl(['turn:[::1]:3478']), 'stun:[::1]:3478');
  assert.equal(stunUrl(['turns:a.example:443', 'turn:a.example:3478?transport=tcp']), null, 'no plain UDP');
});

// The configured relays (cfg.turnRelays) as the account page gets them.
const SINGAPORE = { id: 'singapore', name: 'Singapore', region: null, stun: ['stun:sg.example.org:3478'], nodes: 1 };
const FRANKFURT = { id: 'frankfurt', name: 'Frankfurt', region: null, stun: ['stun:fra.example.org:3478'], nodes: 1 };

test('relays: an account picks one, and its sessions get only that relay', async () => {
  const { cookie, agent } = await teamDesktop('picker@example.com', 'pickdevice001');
  const urls = (m: { iceServers: { urls: string[] }[] }) => m.iceServers.flatMap((s) => s.urls).filter((u) => u.startsWith('turn'));

  let r = (await api('GET', '/api/me/relay', null, cookie)).body;
  assert.deepEqual(r, { choice: null, relays: [SINGAPORE, FRANKFURT] });
  const all = connect('/ws/client?id=pickdevice001', { cookie });
  assert.equal(urls(await all.next('config')).length, 3, 'nearest: the browser gets every relay');
  all.ws.close();
  await agent.next('client-joined');
  await agent.next('client-left');

  assert.equal((await api('POST', '/api/me/relay', { choice: 'nowhere' }, cookie)).status, 400);
  r = (await api('POST', '/api/me/relay', { choice: 'frankfurt' }, cookie)).body;
  assert.equal(r.choice, 'frankfurt');
  const one = connect('/ws/client?id=pickdevice001', { cookie });
  const oneCfg = await one.next('config');
  assert.deepEqual(urls(oneCfg), ['turn:fra.example.org:3478']);
  assert.deepEqual(oneCfg.relayNames, { 'fra.example.org': 'Frankfurt' }, 'names, by host, of the relays offered');
  assert.deepEqual(urls(await agent.next('client-joined')), ['turn:fra.example.org:3478'], 'the agent gets the same');
  one.ws.close();
  await agent.next('client-left');

  // "Direct only" in the viewer: neither side gets a relay (either one's would
  // do), but the browser hears that there is one. From an address of its own,
  // as the whole suite's connections are close to the limit for one.
  cfg.trustProxy = 'loopback';
  try {
    const direct = connect('/ws/client?id=pickdevice001&route=direct', { cookie, 'x-forwarded-for': '203.0.113.7' });
    const directCfg = await direct.next('config');
    assert.deepEqual([urls(directCfg), directCfg.relay], [[], true]);
    assert.equal(directCfg.iceServers.length, 1, 'STUN stays');
    assert.deepEqual(urls(await agent.next('client-joined')), [], 'the agent gets none either');
    direct.ws.close();
    await agent.next('client-left');
  } finally {
    cfg.trustProxy = false;
  }

  assert.equal((await api('POST', '/api/me/relay', { choice: null }, cookie)).body.choice, null);
  assert.equal((await api('GET', '/api/me/relay')).status, 401);
  agent.ws.close();
});

test('relays: self-announcing relays join with heartbeats and drop out when they stop', async () => {
  const hb = (body: object, token: string | null = 'relaytok') =>
    fetch(`${http}/api/relays/heartbeat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token === null ? {} : { authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    });
  const ids = (r: { relays: { id: string }[] }) => r.relays.map((x) => x.id);
  const urls = (m: { iceServers: { urls: string[] }[] }) => m.iceServers.flatMap((s) => s.urls).filter((u) => u.startsWith('turn'));
  const tokyo = { id: 'ap-tokyo-1', name: 'Tokyo', region: 'ap-tokyo', urls: ['turn:tyo.example.org:3478?transport=udp', 'turn:tyo.example.org:3478?transport=tcp'] };

  assert.equal((await hb(tokyo, 'wrong')).status, 401);
  assert.equal((await hb(tokyo, null)).status, 401);
  assert.equal((await hb({ ...tokyo, urls: ['https://tyo.example.org'] })).status, 400);
  assert.equal((await hb({ ...tokyo, id: 'Not An Id' })).status, 400);
  assert.equal((await hb({ ...tokyo, name: '' })).status, 400);
  const ok = await hb(tokyo);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, ttl: 90 });
  // A configured relay's id can't be taken over by a heartbeat.
  assert.equal((await hb({ id: 'frankfurt', name: 'Not Frankfurt', urls: ['turn:elsewhere.example.org:3478'] })).status, 200);

  const { cookie, agent } = await teamDesktop('announce@example.com', 'announcedev01');
  let r = (await api('GET', '/api/me/relay', null, cookie)).body;
  assert.deepEqual(r.relays, [SINGAPORE, FRANKFURT, { id: 'ap-tokyo', name: 'Tokyo', region: 'ap-tokyo', stun: ['stun:tyo.example.org:3478'], nodes: 1 }]);

  // People pick the region; its sessions get only its relays' addresses.
  assert.equal((await api('POST', '/api/me/relay', { choice: 'ap-tokyo-1' }, cookie)).status, 400, 'a relay, not a region');
  assert.equal((await api('POST', '/api/me/relay', { choice: 'ap-tokyo' }, cookie)).body.choice, 'ap-tokyo');
  const c = connect('/ws/client?id=announcedev01', { cookie });
  const cm = await c.next('config');
  assert.deepEqual(urls(cm), tokyo.urls);
  assert.deepEqual(cm.relayNames, { 'tyo.example.org': 'Tokyo' });
  assert.deepEqual(urls(await agent.next('client-joined')), tokyo.urls, 'the agent gets the same');
  c.ws.close();
  await agent.next('client-left');

  // A second relay in the region: still one choice, and sessions get both.
  const tokyo2 = { id: 'ap-tokyo-2', name: 'Tokyo', region: 'ap-tokyo', urls: ['turn:tyo2.example.org:3478?transport=udp'] };
  await hb(tokyo2);
  r = (await api('GET', '/api/me/relay', null, cookie)).body;
  assert.deepEqual(r.relays[2], { id: 'ap-tokyo', name: 'Tokyo', region: 'ap-tokyo', stun: ['stun:tyo.example.org:3478', 'stun:tyo2.example.org:3478'], nodes: 2 });
  assert.equal(r.relays.length, 3);
  const both = connect('/ws/client?id=announcedev01', { cookie });
  const bm = await both.next('config');
  assert.deepEqual(urls(bm), [...tokyo.urls, ...tokyo2.urls]);
  assert.deepEqual(bm.relayNames, { 'tyo.example.org': 'Tokyo', 'tyo2.example.org': 'Tokyo' }, 'shown by the region, whichever relay is used');
  both.ws.close();
  await agent.next('client-joined');
  await agent.next('client-left');

  // A choice stored as a relay (before regions) counts as its region.
  const me = await db.user.findFirstOrThrow({ where: { email: 'announce@example.com' } });
  await db.user.update({ where: { id: me.id }, data: { relay: 'ap-tokyo-2' } });
  assert.equal((await api('GET', '/api/me/relay', null, cookie)).body.choice, 'ap-tokyo');
  await db.user.update({ where: { id: me.id }, data: { relay: 'ap-tokyo' } });

  // One relay of the region stops: the choice holds, with the other one.
  await db.relay.update({ where: { id: 'ap-tokyo-1' }, data: { lastSeen: new Date(Date.now() - 91_000) } });
  await hb(tokyo2);
  r = (await api('GET', '/api/me/relay', null, cookie)).body;
  assert.equal(r.choice, 'ap-tokyo');
  assert.equal(r.relays[2].nodes, 1);
  const one = connect('/ws/client?id=announcedev01', { cookie });
  assert.deepEqual(urls(await one.next('config')), tokyo2.urls);
  one.ws.close();
  await agent.next('client-joined');
  await agent.next('client-left');

  // Every relay of the region stops: no longer offered, and the choice
  // counts as none. (Another relay's heartbeat refreshes the list.)
  await db.relay.update({ where: { id: 'ap-tokyo-2' }, data: { lastSeen: new Date(Date.now() - 91_000) } });
  await hb({ id: 'ap-osaka-1', name: 'Osaka', urls: ['turn:osa.example.org:3478'] });
  r = (await api('GET', '/api/me/relay', null, cookie)).body;
  assert.deepEqual(ids(r), ['singapore', 'frankfurt', 'ap-osaka-1'], 'a relay without a region is a region of its own');
  assert.equal(r.choice, null);
  const all = connect('/ws/client?id=announcedev01', { cookie });
  assert.equal(urls(await all.next('config')).length, 4, 'every live relay');
  all.ws.close();
  await agent.next('client-joined');
  await agent.next('client-left');

  // Back again: the stored choice applies again.
  await hb(tokyo);
  assert.equal((await api('GET', '/api/me/relay', null, cookie)).body.choice, 'ap-tokyo');

  // Shutting down: gone at once.
  assert.equal((await hb({ id: 'ap-osaka-1', leaving: true })).status, 200);
  assert.deepEqual(ids((await api('GET', '/api/me/relay', null, cookie)).body), ['singapore', 'frankfurt', 'ap-tokyo']);

  // Without RELAY_TOKEN the endpoint is off and only configured relays count.
  cfg.relayToken = '';
  try {
    assert.equal((await hb(tokyo)).status, 404);
    assert.deepEqual(ids((await api('GET', '/api/me/relay', null, cookie)).body), ['singapore', 'frankfurt']);
  } finally {
    cfg.relayToken = 'relaytok';
  }

  // Leaving (not a direct delete) also clears the cached list for later tests.
  for (const id of ['ap-tokyo-1', 'ap-tokyo-2', 'frankfurt']) await hb({ id, leaving: true });
  assert.equal(await db.relay.count(), 0);
  await api('POST', '/api/me/relay', { choice: null }, cookie);
  agent.ws.close();
});

test('relay: under RELAY_POLICY=plan only plans with relay get TURN, and relay traffic is counted', async () => {
  cfg.relayPolicy = 'plan';
  try {
    const { cookie, team, agent } = await teamDesktop('relay@example.com', 'relaydevice01');
    const turn = (m: { iceServers: { urls: string[] }[] }) => m.iceServers.some((s) => s.urls.some((u) => u.startsWith('turn')));

    const free = connect('/ws/client?id=relaydevice01', { cookie });
    assert.equal(turn(await free.next('config')), false, 'free plan: direct only');
    free.ws.close();
    await agent.next('client-joined');
    await agent.next('client-left');

    await db.workspace.update({ where: { id: team.id }, data: { plan: 'pro' } });
    const v = await viewer('relaydevice01', agent, { cookie });
    const c = connect('/ws/client?id=relaydevice01', { cookie });
    const cm = await c.next('config');
    assert.equal(turn(cm), true, 'pro plan: relay offered');
    assert.equal(turn(await agent.next('client-joined')), true, 'to the agent too');
    c.ws.close();

    // The browser reports its path; relay bytes count against the month.
    v.send({ type: 'path', relay: true, bytes: 1000 });
    v.send({ type: 'path', relay: true, bytes: 5000 });
    v.send({ type: 'path', relay: true, bytes: 300 }); // new candidate pair: counts from zero
    v.send({ type: 'path', relay: true, bytes: -5 });
    await wait();
    let usage = (await api('GET', `/api/workspaces/${team.id}/usage`, null, cookie)).body.usage;
    assert.equal(usage.usage.relayBytes, 5300);
    v.ws.close();
    await wait(200);
    const conns = (await api('GET', '/api/devices/relaydevice01/connections', null, cookie)).body.connections;
    assert.equal(conns[0].path, 'relay');
    assert.equal(conns[0].bytes, 5300);

    // Admins can switch relay off; and a used-up allowance stops it.
    const off = await api('PUT', `/api/workspaces/${team.id}/relay`, { on: false }, cookie);
    assert.equal(off.body.usage.relayOn, false);
    const c2 = connect('/ws/client?id=relaydevice01', { cookie });
    assert.equal(turn(await c2.next('config')), false);
    c2.ws.close();
    await api('PUT', `/api/workspaces/${team.id}/relay`, { on: true }, cookie);
    await db.relayUsage.updateMany({ where: { workspaceId: team.id }, data: { bytes: 21n * 1024n ** 3n } });
    const c3 = connect('/ws/client?id=relaydevice01', { cookie });
    assert.equal(turn(await c3.next('config')), false, 'allowance used up');
    c3.ws.close();
    usage = (await api('GET', `/api/workspaces/${team.id}/usage`, null, cookie)).body.usage;
    assert.equal(usage.relayPolicy, 'plan');

    // Desktops outside any workspace (connect link only) never get relay.
    const loose = await onlineAgent('relaydevice02', 'link');
    const c4 = connect('/ws/client?id=relaydevice02');
    assert.equal(turn(await c4.next('config')), false);
    c4.ws.close();
    loose.ws.close();
    agent.ws.close();
  } finally {
    cfg.relayPolicy = 'all';
  }
});

test('plans: off by default, nothing is limited', async () => {
  assert.equal(loadConfig({}).planLimits, false);
  assert.equal(loadConfig({ PLAN_LIMITS: 'on' }).planLimits, true);
  cfg.planLimits = false;
  cfg.relayPolicy = 'plan';
  try {
    const { cookie, team, agent } = await teamDesktop('selfhost@example.com', 'selfhostdev01');
    const turn = (m: { iceServers: { urls: string[] }[] }) => m.iceServers.some((s) => s.urls.some((u) => u.startsWith('turn')));

    // Past the free plan's 2 desktops, 3 people and 3 share links.
    for (const id of ['selfhostdev02', 'selfhostdev03']) {
      const t = await api('POST', '/api/enroll-tokens', { workspaceId: team.id }, cookie);
      assert.equal(t.status, 200);
      const a = await onlineAgent(id, 'account');
      a.send({ type: 'enroll', token: t.body.token });
      await a.next('enrolled');
      a.ws.close();
    }
    for (const e of ['sh1@example.com', 'sh2@example.com', 'sh3@example.com']) {
      assert.equal((await api('POST', `/api/workspaces/${team.id}/invites`, { email: e, role: 'member' }, cookie)).status, 200);
    }
    for (let i = 0; i < 4; i++) {
      assert.equal((await api('POST', '/api/devices/selfhostdev01/shares', { label: `s${i}`, hours: 1 }, cookie)).status, 200);
    }
    const { usage } = (await api('GET', `/api/workspaces/${team.id}/usage`, null, cookie)).body;
    assert.equal(usage.planLimits, false);
    assert.deepEqual(usage.limits, { devices: null, members: null, sharesPerDevice: null, relay: true, relayBytesPerMonth: null });
    assert.deepEqual(usage.usage, { devices: 3, members: 4, relayBytes: 0 });

    // RELAY_POLICY=plan: no allowance to use up, but the workspace's switch still counts.
    await db.relayUsage.create({ data: { workspaceId: team.id, month: monthStart(), bytes: 500n * 1024n ** 3n } });
    const c = connect('/ws/client?id=selfhostdev01', { cookie });
    assert.equal(turn(await c.next('config')), true);
    c.ws.close();
    await api('PUT', `/api/workspaces/${team.id}/relay`, { on: false }, cookie);
    const c2 = connect('/ws/client?id=selfhostdev01', { cookie });
    assert.equal(turn(await c2.next('config')), false);
    c2.ws.close();
    agent.ws.close();
  } finally {
    cfg.planLimits = true;
    cfg.relayPolicy = 'all';
  }
});

test('plans: owners pick one for nothing until the offer ends', async () => {
  assert.equal(loadConfig({}).plansFreeUntil, '2027-03-31');
  assert.equal(loadConfig({ PLANS_FREE_UNTIL: '' }).plansFreeUntil, '');
  assert.throws(() => loadConfig({ PLANS_FREE_UNTIL: '2027-02-31' }));
  assert.throws(() => loadConfig({ PLANS_FREE_UNTIL: 'March 31' }));
  assert.equal(offerOpen('2027-03-31', Date.parse('2027-03-31T23:59:59Z')), true);
  assert.equal(offerOpen('2027-03-31', Date.parse('2027-04-01T00:00:00Z')), false);
  assert.equal(offerOpen(''), false);
  assert.equal(currentPlan({ plan: 'team', planOffer: false }, ''), 'team', 'given by an operator');

  const until = cfg.plansFreeUntil;
  const { cookie, team, agent } = await teamDesktop('offerowner@example.com', 'planpickdev01');
  agent.ws.close();
  const usage = async () => (await api('GET', `/api/workspaces/${team.id}/usage`, null, cookie)).body.usage;
  const pick = (plan: unknown, c = cookie) => api('PUT', `/api/workspaces/${team.id}/plan`, { plan }, c);
  try {
    assert.equal((await usage()).offer.until, until);
    assert.deepEqual((await usage()).offer.plans.map((p: any) => [p.id, p.price]), [['free', 0], ['pro', 4], ['team', 16]]);
    assert.equal((await pick('gold')).status, 400);
    assert.equal((await pick('pro', await signup('stranger-pick@example.com'))).status, 404);

    // Only owners: not even an admin.
    const inv = (await api('POST', `/api/workspaces/${team.id}/invites`, { email: 'pickadmin@example.com', role: 'admin' }, cookie)).body;
    const admin = await signup('pickadmin@example.com');
    assert.equal((await api('POST', `/api/invites/${inv.token}/accept`, {}, admin)).status, 200);
    assert.equal((await pick('pro', admin)).status, 403);

    const pro = await pick('pro');
    assert.equal(pro.status, 200, JSON.stringify(pro.body));
    assert.deepEqual([pro.body.usage.plan, pro.body.usage.planOffer, pro.body.usage.limits.devices], ['pro', true, 10]);
    assert.equal((await pick('team')).body.usage.plan, 'team');
    const log = (await api('GET', `/api/workspaces/${team.id}/activity`, null, cookie)).body.activity;
    assert.deepEqual([log[0].kind, log[0].data], ['workspace.plan', { from: 'pro', to: 'team' }]);

    // The offer over: the free plan's limits again, and nothing to pick.
    cfg.plansFreeUntil = '2020-01-01';
    const over = await usage();
    assert.deepEqual([over.plan, over.planOffer, over.offer, over.limits.devices], ['free', false, null, 2]);
    const listed = (await api('GET', '/api/workspaces', null, cookie)).body.workspaces.find((w: any) => w.id === team.id);
    assert.equal(listed.plan, 'free');
    assert.equal(listed.devices, 1, 'desktops stay');
    assert.equal((await pick('pro')).status, 403);

    // Back to free by choice.
    cfg.plansFreeUntil = until;
    assert.deepEqual([(await pick('free')).body.usage.plan, (await usage()).planOffer], ['free', false]);

    // A plan an operator gave stays, and isn't swapped for one that ends.
    await db.workspace.update({ where: { id: team.id }, data: { plan: 'pro', planOffer: false } });
    assert.equal((await usage()).offer, null);
    assert.equal((await pick('team')).status, 403);

    // A server without plan limits has no plans to pick.
    await db.workspace.update({ where: { id: team.id }, data: { plan: 'free' } });
    cfg.planLimits = false;
    assert.equal((await usage()).offer, null);
    assert.equal((await pick('pro')).status, 403);
  } finally {
    cfg.plansFreeUntil = until;
    cfg.planLimits = true;
  }
});

test('plans: owners are emailed before the offer ends, once per reminder', async () => {
  const at = (d: string) => Date.parse(d);
  const day = '2027-03-31';
  assert.equal(reminderDue(day, at('2027-03-16T00:00:00Z')), null);
  assert.equal(reminderDue(day, at('2027-03-17T00:00:00Z')), 14);
  assert.equal(reminderDue(day, at('2027-03-27T00:00:00Z')), 14);
  assert.equal(reminderDue(day, at('2027-03-28T00:00:00Z')), 3);
  assert.equal(daysLeft(day, at('2027-03-31T12:00:00Z')), 0);
  assert.equal(reminderDue(day, at('2027-04-01T00:00:00Z')), null);
  assert.equal(reminderDue(''), null);

  const until = cfg.plansFreeUntil;
  const mail = app.get(MailService);
  const reminders = app.get(PlanReminderService);
  const to = 'reminded@example.com';
  const cookie = await signup(to);
  const me = (await api('GET', '/api/workspaces', null, cookie)).body.workspaces[0];
  const team = (await api('POST', '/api/workspaces', { name: 'Reminded team' }, cookie)).body.workspace;
  const given = (await api('POST', '/api/workspaces', { name: 'Given team' }, cookie)).body.workspace;
  const got = () => mail.outbox.filter((m) => m.to === to && /free Tabdoor plan ends/.test(m.subject));
  const send = mail.send;
  try {
    for (const [id, plan] of [[me.id, 'pro'], [team.id, 'team']]) assert.equal((await api('PUT', `/api/workspaces/${id}/plan`, { plan }, cookie)).status, 200);
    await db.workspace.update({ where: { id: given.id }, data: { plan: 'pro' } });
    cfg.plansFreeUntil = day;

    // Without mail nothing goes out, and nothing counts as sent.
    assert.equal(await reminders.run(at('2027-03-20')), 0);
    cfg.smtpUrl = 'memory:';
    assert.equal(await reminders.run(at('2027-03-01')), 0, 'too early');

    // The mail server is down: tried again next time.
    mail.send = async () => {
      throw new Error('connection refused');
    };
    assert.equal(await reminders.run(at('2027-03-20')), 0);
    mail.send = send;
    assert.ok((await reminders.run(at('2027-03-20'))) >= 1);
    assert.equal(got().length, 1, 'one email for both workspaces');
    const { text } = got()[0];
    assert.match(text, /March 31, 2027 \(UTC\)/);
    assert.match(got()[0].html!, /Your free plan ends in 11 days/);
    assert.match(text, /- Your personal workspace: Pro\n- Reminded team: Team\n/);
    assert.ok(!text.includes('Given team'), 'a plan an operator gave doesn’t end');
    assert.equal(await reminders.run(at('2027-03-21')), 0, 'once');

    assert.ok((await reminders.run(at('2027-03-30'))) >= 1);
    assert.equal(got().length, 2);
    assert.equal(await reminders.run(at('2027-04-01')), 0, 'over');

    // A later date has reminders of its own; an address that is refused isn't tried again.
    cfg.plansFreeUntil = '2027-06-30';
    let tries = 0;
    mail.send = async () => {
      tries++;
      throw Object.assign(new Error('no such user'), { command: 'RCPT TO', responseCode: 550 });
    };
    await reminders.run(at('2027-06-20'));
    assert.ok(tries >= 1);
    tries = 0;
    await reminders.run(at('2027-06-20'));
    assert.equal(tries, 0);

    // Back on Free: nothing to say.
    mail.send = send;
    for (const id of [me.id, team.id]) await api('PUT', `/api/workspaces/${id}/plan`, { plan: 'free' }, cookie);
    await reminders.run(at('2027-06-29'));
    assert.equal(got().length, 2);
  } finally {
    mail.send = send;
    cfg.smtpUrl = '';
    cfg.plansFreeUntil = until;
  }
});

/** The token in the last email to `to`. */
function mailedToken(to: string, path: string) {
  const outbox = app.get(MailService).outbox;
  const m = [...outbox].reverse().find((x) => x.to === to && x.text.includes(path));
  assert.ok(m, `an email to ${to} with ${path}`);
  return m.text.match(/#t=(rde_[A-Za-z0-9_-]{32})/)![1];
}

test('email: verification after sign-up and email changes; invites want a verified address', async () => {
  cfg.smtpUrl = 'memory:';
  try {
    assert.deepEqual((await api('GET', '/api/auth-options')).body, { signup: 'open', mail: true });
    const cookie = await signup('verify@example.com');
    assert.equal((await api('GET', '/api/me', null, cookie)).body.user.emailVerified, false);
    const first = mailedToken('verify@example.com', '/verify-email');
    // Resending replaces the earlier link.
    assert.equal((await api('POST', '/api/me/verify-email', {}, cookie)).body.alreadyVerified, false);
    const token = mailedToken('verify@example.com', '/verify-email');
    assert.notEqual(token, first);
    assert.equal((await api('POST', '/api/verify-email', { token: first })).status, 404);
    assert.equal((await api('POST', '/api/verify-email', { token: 'rde_nope' })).status, 404);
    const ok = await api('POST', '/api/verify-email', { token });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.email, 'verify@example.com');
    assert.equal((await api('POST', '/api/verify-email', { token })).status, 410, 'single use');
    assert.equal((await api('GET', '/api/me', null, cookie)).body.user.emailVerified, true);
    assert.equal((await api('POST', '/api/me/verify-email', {}, cookie)).body.alreadyVerified, true);

    // A changed address must be verified again; the old one is told.
    const old = mailedToken('verify@example.com', '/verify-email');
    await api('POST', '/api/me/email', { password: 'correct horse battery', email: 'verified2@example.com' }, cookie);
    assert.equal((await api('GET', '/api/me', null, cookie)).body.user.emailVerified, false);
    assert.ok(app.get(MailService).outbox.some((m) => m.to === 'verify@example.com' && /changed/.test(m.subject)));
    assert.equal((await api('POST', '/api/verify-email', { token: old })).status, 410, 'old links are spent');

    // Invites: only verified accounts may accept, while mail works.
    const host = await signup('inviter@example.com');
    const team = (await api('POST', '/api/workspaces', { name: 'Verified only' }, host)).body.workspace;
    const inv = (await api('POST', `/api/workspaces/${team.id}/invites`, { email: 'verified2@example.com', role: 'member' }, host)).body;
    assert.equal((await api('POST', `/api/invites/${inv.token}/accept`, {}, cookie)).status, 403);
    await api('POST', '/api/verify-email', { token: mailedToken('verified2@example.com', '/verify-email') });
    assert.equal((await api('POST', `/api/invites/${inv.token}/accept`, {}, cookie)).status, 200);
  } finally {
    cfg.smtpUrl = '';
  }
});

test('email: in the language the account uses, as HTML and text', async () => {
  cfg.smtpUrl = 'memory:';
  try {
    const outbox = app.get(MailService).outbox;
    const last = (to: string) => outbox.findLast((m) => m.to === to)!;
    const r = await api('POST', '/api/signup', { email: 'zh@example.com', password: 'correct horse battery', lang: 'zh' });
    const cookie = r.cookie!;
    const verify = last('zh@example.com');
    assert.equal(verify.subject, '确认您的 Tabdoor 邮箱');
    const token = mailedToken('zh@example.com', '/verify-email');
    assert.ok(verify.html!.includes(`/verify-email#t=${token}"`), 'the same link in the HTML');
    assert.equal((await api('GET', '/api/me', null, cookie)).body.user.lang, 'zh');

    assert.equal((await api('POST', '/api/me/lang', { lang: 'tlh' }, cookie)).status, 400);
    assert.equal((await api('POST', '/api/me/lang', { lang: 'ru' })).status, 401);
    assert.equal((await api('POST', '/api/me/lang', { lang: 'ru' }, cookie)).status, 200);
    // The account's own language, whatever the page that asks says.
    await api('POST', '/api/password-reset', { email: 'zh@example.com', lang: 'en' });
    assert.equal(last('zh@example.com').subject, 'Сброс пароля Tabdoor');

    // Not known: the page's language, else English. An unknown one doesn't stop a sign-up.
    const plain = await api('POST', '/api/signup', { email: 'nolang@example.com', password: 'correct horse battery', lang: 'xx' });
    assert.equal(plain.status, 200);
    assert.equal((await api('GET', '/api/me', null, plain.cookie)).body.user.lang, null);
    assert.equal(last('nolang@example.com').subject, 'Confirm your email for Tabdoor');
    await api('POST', '/api/password-reset', { email: 'nolang@example.com', lang: 'zh' });
    assert.equal(last('nolang@example.com').subject, '重置您的 Tabdoor 密码');

    // Names people choose can't add markup.
    const m = mails.planEnds('en', 'https://rdesk.example.com', { until: '2027-03-31', left: 1, workspaces: [{ name: '<img src=x>"&', plan: 'Pro' }], free: { devices: 2, members: 3, sharesPerDevice: 3 } });
    assert.ok(m.html.includes('&lt;img src=x&gt;&quot;&amp;') && !m.html.includes('<img'));
    assert.ok(m.text.includes('- <img src=x>"&: Pro'));
  } finally {
    cfg.smtpUrl = '';
  }
});

test('email: password reset by link, without revealing who has an account', async () => {
  assert.equal((await api('POST', '/api/password-reset', { email: 'nobody@example.com' })).status, 503, 'needs mail');
  cfg.smtpUrl = 'memory:';
  try {
    const cookie = await signup('forgetful@example.com');
    const mails = app.get(MailService).outbox.length;
    const unknown = await api('POST', '/api/password-reset', { email: 'nobody@example.com' });
    assert.equal(unknown.status, 200);
    assert.equal(app.get(MailService).outbox.length, mails, 'no email for unknown addresses');
    assert.equal((await api('POST', '/api/password-reset', { email: 'not an email' })).status, 400);
    assert.equal((await api('POST', '/api/password-reset', { email: 'Forgetful@Example.com' })).status, 200);
    const token = mailedToken('forgetful@example.com', '/reset-password');

    assert.equal((await api('POST', '/api/password-reset/confirm', { token, password: 'short' })).status, 400);
    assert.equal((await api('POST', '/api/password-reset/confirm', { token: 'rde_' + 'x'.repeat(32), password: 'a long new password' })).status, 404);
    const done = await api('POST', '/api/password-reset/confirm', { token, password: 'a long new password' });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal((await api('POST', '/api/password-reset/confirm', { token, password: 'another new password' })).status, 410);
    assert.equal((await api('GET', '/api/me', null, cookie)).status, 401, 'every browser is signed out');
    assert.equal((await api('POST', '/api/login', { email: 'forgetful@example.com', password: 'correct horse battery' })).status, 401);
    const login = await api('POST', '/api/login', { email: 'forgetful@example.com', password: 'a long new password' });
    assert.equal(login.status, 200);
    assert.equal((await api('GET', '/api/me', null, login.cookie)).body.user.emailVerified, true, 'the link proved the address');
    // A verification link can't reset a password.
    await api('POST', '/api/me/email', { password: 'a long new password', email: 'forgetful2@example.com' }, login.cookie);
    const verify = mailedToken('forgetful2@example.com', '/verify-email');
    assert.equal((await api('POST', '/api/password-reset/confirm', { token: verify, password: 'a long new password 2' })).status, 404);

    // Per-address limit.
    for (let i = 0; i < 3; i++) await api('POST', '/api/password-reset', { email: 'forgetful2@example.com' });
    const before = app.get(MailService).outbox.length;
    assert.equal((await api('POST', '/api/password-reset', { email: 'forgetful2@example.com' })).status, 200);
    assert.equal(app.get(MailService).outbox.length, before, 'quietly not sent');
  } finally {
    cfg.smtpUrl = '';
  }
});
