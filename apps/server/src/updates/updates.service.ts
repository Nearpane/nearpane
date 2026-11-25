// Agent updates: the server hosts release files in UPDATES_DIR and serves them
// at /updates/ (app.ts), where agents fetch <platform>.json, its .sig and the
// build it names. Agents check the signature against keys compiled into them,
// so the files here are only as trusted as CI's signing key; this service just
// reads the manifests to tell the dashboard which desktops are behind.

import { Inject, Injectable } from '@nestjs/common';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG, type Config } from '../config.js';

export const PLATFORMS = ['linux-x86_64', 'windows-x86_64'] as const;

export interface Release {
  version: string;
  build: number;
  commit: string;
}

@Injectable()
export class UpdatesService {
  private cache = new Map<string, { mtimeMs: number; release: Release | null; file?: { name: string; size: number; sha256: string } }>();

  constructor(@Inject(CONFIG) private readonly cfg: Config) {}

  /** The release offered for a platform, if any (re-read when the file changes). */
  latest(platform: string | undefined): Release | null {
    return this.read(platform)?.release ?? null;
  }

  /**
   * The agent file a platform's manifest names, for /download/<platform>
   * (installing from this server). Null unless the file is really there.
   */
  download(platform: string | undefined) {
    const m = this.read(platform);
    if (!m?.release || !m.file) return null;
    const path = join(this.cfg.updatesDir, m.file.name);
    try {
      if (!statSync(path).isFile()) return null;
    } catch {
      return null;
    }
    return { ...m.release, file: m.file.name, size: m.file.size, sha256: m.file.sha256, path };
  }

  private read(platform: string | undefined) {
    if (!this.cfg.updatesDir || !platform || !(PLATFORMS as readonly string[]).includes(platform)) return null;
    const file = join(this.cfg.updatesDir, `${platform}.json`);
    let mtimeMs: number;
    try {
      mtimeMs = statSync(file).mtimeMs;
    } catch {
      return null;
    }
    const hit = this.cache.get(platform);
    if (hit?.mtimeMs === mtimeMs) return hit;
    let release: Release | null = null;
    let fileInfo: { name: string; size: number; sha256: string } | undefined;
    try {
      const m = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof m.version === 'string' && Number.isSafeInteger(m.build) && typeof m.commit === 'string') {
        release = { version: m.version.slice(0, 40), build: m.build, commit: m.commit.slice(0, 40) };
      }
      // Same rule as the agent: a plain file name next to the manifest.
      if (
        typeof m.file === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(m.file) &&
        Number.isSafeInteger(m.size) &&
        typeof m.sha256 === 'string' &&
        /^[0-9a-f]{64}$/i.test(m.sha256)
      ) {
        fileInfo = { name: m.file, size: m.size, sha256: m.sha256.toLowerCase() };
      }
    } catch {
      // half-written or not JSON: treat as none until it changes
    }
    const entry = { mtimeMs, release, file: fileInfo };
    this.cache.set(platform, entry);
    return entry;
  }
}
