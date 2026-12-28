#!/usr/bin/env node
// Capture-to-screen latency of the video under a list of network conditions.
//
//   node bench/latency.mjs --link '<connect link>' [options]
//
// Starts a Chrome viewer on the link (headless unless --show), applies each
// netem condition in turn with bench/netem.sh (asks for sudo), lets the stream
// settle, then reads what the viewer measured (window.rdeskBench, see
// apps/web/src/remote/session.ts) and prints a table.
//
//   --link URL          connect link (`tabdoor-agent link`); required
//   --dev IF            interface for netem (default lo: both ends on this machine)
//   --scenarios LIST    comma-separated delay/loss[/rate], or "off"
//                       (default: off,25ms/0%,75ms/1%,75ms/2%/3mbit)
//   --warmup S          seconds to settle after each change (default 10)
//   --duration S        seconds measured per scenario (default 30)
//   --animate DISPLAY   open bench/clock.html on that X display (e.g. :20), so
//                       the remote screen changes every frame
//   --no-netem          measure as is, under the label "as is"
//   --out FILE          also write the rows as JSON
//   --show              show the viewer window
//   --chrome PATH       Chrome binary (default google-chrome)
//
// Something on the remote screen must keep moving (--animate, or a video):
// a still screen sends no frames, so there is nothing to time.
//
// The browser maps the agent's clock to its own assuming equal delay both
// ways. On `lo` netem delays each direction alike; across two machines,
// shape both ends the same, or the figure is off by half the difference.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const { values: o } = parseArgs({
  options: {
    link: { type: 'string' },
    dev: { type: 'string', default: 'lo' },
    scenarios: { type: 'string', default: 'off,25ms/0%,75ms/1%,75ms/2%/3mbit' },
    warmup: { type: 'string', default: '10' },
    duration: { type: 'string', default: '30' },
    animate: { type: 'string' },
    'no-netem': { type: 'boolean', default: false },
    out: { type: 'string' },
    show: { type: 'boolean', default: false },
    chrome: { type: 'string', default: 'google-chrome' },
  },
});
if (!o.link) {
  console.error('usage: node bench/latency.mjs --link <connect link> [--animate :20] [--scenarios off,75ms/1%]');
  process.exit(2);
}
const warmup = Number(o.warmup) * 1000;
const duration = Number(o.duration) * 1000;
const scenarios = o['no-netem'] ? ['as is'] : o.scenarios.split(',').map((s) => s.trim());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cleanups = [];
const cleanup = () => {
  while (cleanups.length) {
    try {
      cleanups.pop()();
    } catch {
      // best effort
    }
  }
};
process.on('SIGINT', () => {
  cleanup();
  process.exit(130);
});

function netem(s) {
  if (s === 'as is') return;
  const args = s === 'off' ? ['off', o.dev] : ['on', o.dev, ...s.split('/')];
  // Already root (e.g. in a network namespace of one's own, `unshare -rn`): no sudo.
  const cmd = process.getuid?.() === 0 ? [join(here, 'netem.sh'), ...args] : ['sudo', join(here, 'netem.sh'), ...args];
  const r = spawnSync(cmd[0], cmd.slice(1), { stdio: ['inherit', 'ignore', 'inherit'] });
  if (r.status !== 0) throw new Error(`netem.sh ${args.join(' ')} failed`);
}

function launchChrome(args, env) {
  const profile = mkdtempSync(join(tmpdir(), 'rdesk-bench-'));
  const p = spawn(
    o.chrome,
    [
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--autoplay-policy=no-user-gesture-required',
      // Chrome won't run as root with its sandbox (as in `unshare -rn`).
      ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      ...args,
    ],
    { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  cleanups.push(() => {
    p.kill();
    rmSync(profile, { recursive: true, force: true });
  });
  return p;
}

/** A Chrome page to evaluate expressions in, over the DevTools protocol. */
async function viewer() {
  const p = launchChrome(['--remote-debugging-port=0', '--window-size=1600,900', ...(o.show ? [] : ['--headless=new']), o.link]);
  const ws = await new Promise((resolve, reject) => {
    let buf = '';
    p.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) resolve(m[1]);
    });
    p.on('exit', (c) => reject(new Error(`chrome exited (${c})`)));
  });
  const port = new URL(ws).port;
  let page;
  for (let i = 0; i < 50 && !page; i++) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    page = list.find((t) => t.type === 'page');
    if (!page) await sleep(100);
  }
  const sock = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    sock.onopen = r;
    sock.onerror = j;
  });
  let id = 0;
  const waiting = new Map();
  sock.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)(m);
      waiting.delete(m.id);
    }
  };
  return async (expression) => {
    const n = ++id;
    sock.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    const m = await new Promise((r) => waiting.set(n, r));
    if (m.error || m.result?.exceptionDetails) throw new Error(JSON.stringify(m.error ?? m.result.exceptionDetails));
    return m.result.result.value;
  };
}

async function main() {
  if (o.animate) {
    launchChrome([`--app=file://${join(here, 'clock.html')}`, '--start-maximized'], { DISPLAY: o.animate });
  }
  const evaluate = await viewer();
  process.stderr.write('connecting');
  let snap = null;
  for (let i = 0; i < 60 && !snap?.latency; i++) {
    await sleep(1000);
    process.stderr.write('.');
    snap = await evaluate('window.rdeskBench?.snapshot(3000) ?? null');
  }
  process.stderr.write('\n');
  if (!snap) throw new Error('no video after 60 s: is the agent running and the link right?');
  if (!snap.latency) {
    throw new Error('video but no latency figures: does the remote screen change (--animate), and is the agent new enough to send clock messages?');
  }
  console.error(`viewer: ${snap.width}x${snap.height} ${snap.codec} (${snap.encoder}), ${snap.route}`);

  const rows = [];
  if (!o['no-netem']) cleanups.push(() => netem('off'));
  for (const s of scenarios) {
    netem(s);
    console.error(`${s}: settling ${warmup / 1000} s, measuring ${duration / 1000} s`);
    await sleep(warmup);
    await evaluate('window.rdeskBench.reset()');
    const a = await evaluate('window.rdeskBench.snapshot()');
    await sleep(duration);
    const b = await evaluate(`window.rdeskBench.snapshot(${duration})`);
    if (!a || !b) throw new Error('the session ended');
    const secs = duration / 1000;
    rows.push({
      scenario: s,
      ...(b.latency ?? {}),
      fps: b.latency ? +(b.latency.frames / secs).toFixed(1) : 0,
      rttMs: b.rttMs,
      kbps: b.kbps,
      targetKbps: b.targetKbps,
      lostPkts: b.packetsLost - a.packetsLost,
      nack: b.nack - a.nack,
      pli: b.pli - a.pli,
      freezes: b.freezes - a.freezes,
      route: b.route,
      codec: b.codec,
      encoder: b.encoder,
    });
  }

  const cols = [
    ['scenario', 'scenario'],
    ['p50', 'p50 ms'],
    ['p95', 'p95 ms'],
    ['max', 'max ms'],
    ['net', 'net'],
    ['decode', 'decode'],
    ['display', 'display'],
    ['fps', 'fps'],
    ['rttMs', 'rtt'],
    ['kbps', 'kbps'],
    ['lostPkts', 'lost'],
    ['nack', 'nack'],
    ['pli', 'pli'],
    ['freezes', 'freezes'],
  ];
  console.log(`| ${cols.map((c) => c[1]).join(' | ')} |`);
  console.log(`|${cols.map(() => '---').join('|')}|`);
  for (const r of rows) console.log(`| ${cols.map(([k]) => r[k] ?? '-').join(' | ')} |`);
  if (o.out) writeFileSync(o.out, JSON.stringify({ at: new Date().toISOString(), dev: o.dev, rows }, null, 2));
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e));
    process.exitCode = 1;
  })
  .finally(cleanup);
