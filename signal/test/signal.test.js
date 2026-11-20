// End-to-end test of the signaling relay + auth protocol, with a fake agent
// written against the same protocol module the browser uses.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry, createSignalServer, iceServersFor } from '../server.js';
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
let srv;
let base;

before(async () => {
  srv = createSignalServer({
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
});

after(() => {
  for (const ws of srv.wss.clients) ws.terminate();
  srv.http.close();
});

/** Collects JSON messages and lets a test await the next one of a given type. */
function connect(path) {
  const ws = new WebSocket(base + path);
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

test('claims survive a restart via the state file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rdesk-'));
  try {
    const file = join(dir, 'devices.json');
    const r1 = createRegistry(file);
    assert.ok(r1.claim('dev1', SECRET));
    await r1.flushed();
    const r2 = createRegistry(file);
    assert.equal(r2.size, 1);
    assert.ok(r2.claim('dev1', SECRET));
    assert.equal(r2.claim('dev1', 'x'.repeat(43)), false);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('unused claims expire', () => {
  let t = 0;
  const r = createRegistry('', () => t);
  assert.ok(r.claim('dev1', SECRET));
  t += 179 * 24 * 3600 * 1000;
  assert.equal(r.claim('dev1', 'y'.repeat(43)), false);
  t += 2 * 24 * 3600 * 1000; // 181 days since the owner last registered
  assert.ok(r.claim('dev1', 'y'.repeat(43)));
});
