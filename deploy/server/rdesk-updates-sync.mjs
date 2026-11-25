#!/usr/bin/env node
// Copy the latest agent release (file, signed manifest) from a GitHub release
// into UPDATES_DIR, which the rdesk service serves at /updates/ for agents.
// Settings in /etc/rdesk/updates.env (install-server.sh --updates-from):
//   UPDATES_REPO=owner/repo   UPDATES_TAG=nightly   GITHUB_TOKEN=... (private repos)
//   UPDATES_DIR=/opt/rdesk/updates
// Run by rdesk-updates-sync.timer. Agents check the manifest's signature
// themselves; the size and SHA-256 checks here only catch broken downloads.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PLATFORMS = ['linux-x86_64', 'windows-x86_64'];
const repo = process.env.UPDATES_REPO ?? '';
const tag = process.env.UPDATES_TAG || 'nightly';
const dir = process.env.UPDATES_DIR || '/opt/rdesk/updates';
const token = process.env.GITHUB_TOKEN ?? '';
if (!repo) {
  // Not set up (e.g. the Kubernetes sidecar without UPDATES_REPO): nothing to do.
  console.log('UPDATES_REPO not set; agent updates are off');
  process.exit(0);
}
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  console.error('set UPDATES_REPO=owner/repo');
  process.exit(2);
}

const headers = { 'user-agent': 'rdesk-updates-sync', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) };

async function get(url, accept) {
  const res = await fetch(url, { headers: { ...headers, accept } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Write via a temporary file, so the service never serves half a file. */
function put(name, data) {
  const tmp = join(dir, `.${name}.tmp`);
  writeFileSync(tmp, data);
  renameSync(tmp, join(dir, name));
}

const release = JSON.parse(await get(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, 'application/vnd.github+json'));
const asset = (name) => release.assets.find((a) => a.name === name);
const download = (a) => get(a.url, 'application/octet-stream');
const keep = new Set();
for (const p of PLATFORMS) {
  const [json, sig] = [asset(`${p}.json`), asset(`${p}.json.sig`)];
  if (!json || !sig) {
    console.log(`${p}: no signed manifest in ${repo}@${tag}`);
    continue;
  }
  const body = await download(json);
  const m = JSON.parse(body);
  keep.add(`${p}.json`).add(`${p}.json.sig`).add(m.file);
  const local = join(dir, `${p}.json`);
  if (existsSync(local) && readFileSync(local).equals(body) && existsSync(join(dir, m.file))) continue;
  const file = asset(m.file);
  if (!file) throw new Error(`${p}: the manifest names ${m.file}, which the release doesn't have`);
  const data = await download(file);
  if (data.length !== m.size || createHash('sha256').update(data).digest('hex') !== m.sha256) {
    throw new Error(`${p}: ${m.file} doesn't match its manifest (still uploading? next run retries)`);
  }
  // The file first, then the signature, then the manifest that points at both.
  put(m.file, data);
  put(`${p}.json.sig`, await download(sig));
  put(`${p}.json`, body);
  console.log(`${p}: now offering ${m.version} (build ${m.build}, ${m.commit})`);
}
// Drop files no manifest names any more.
for (const name of readdirSync(dir)) {
  if (!keep.has(name) && !name.startsWith('.') && keep.size) rmSync(join(dir, name), { force: true });
}
