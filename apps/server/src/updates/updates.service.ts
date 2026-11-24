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
  private cache = new Map<string, { mtimeMs: number; release: Release | null }>();

  constructor(@Inject(CONFIG) private readonly cfg: Config) {}

  /** The release offered for a platform, if any (re-read when the file changes). */
  latest(platform: string | undefined): Release | null {
    if (!this.cfg.updatesDir || !platform || !(PLATFORMS as readonly string[]).includes(platform)) return null;
    const file = join(this.cfg.updatesDir, `${platform}.json`);
    let mtimeMs: number;
    try {
      mtimeMs = statSync(file).mtimeMs;
    } catch {
      return null;
    }
    const hit = this.cache.get(platform);
    if (hit?.mtimeMs === mtimeMs) return hit.release;
    let release: Release | null = null;
    try {
      const m = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof m.version === 'string' && Number.isSafeInteger(m.build) && typeof m.commit === 'string') {
        release = { version: m.version.slice(0, 40), build: m.build, commit: m.commit.slice(0, 40) };
      }
    } catch {
      // half-written or not JSON: treat as none until it changes
    }
    this.cache.set(platform, { mtimeMs, release });
    return release;
  }
}
