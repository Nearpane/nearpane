// Installing agents from this server, so nobody needs access to where CI
// publishes them:
//
//   GET /download/<platform>   the newest agent this server offers (no login;
//                              the same files agents update from at /updates/)
//   GET /install.sh           the one-line installer from the home page; also at
//                              /download/install.sh, which every proxy routes here
//   GET /api/agent-setup       what the dashboard's "Add desktop" needs: the
//                              downloads available, and this server's own CA
//                              certificate if it has one (private networks)

import { Controller, Get, Inject, Logger, NotFoundException, Param, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { readFile } from 'node:fs/promises';
import { SessionGuard } from '../auth/session.guard.js';
import { CONFIG, type Config } from '../config.js';
import { installScript } from './install-script.js';
import { PLATFORMS, UpdatesService } from './updates.service.js';

const CA_CACHE_MS = 3600_000;

@Controller()
export class SetupController {
  private readonly log = new Logger('setup');
  private ca: { pem: string | null; at: number } = { pem: null, at: 0 };

  constructor(
    private readonly updates: UpdatesService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  // Before download/:platform, which would match it too.
  @Get(['install.sh', 'download/install.sh'])
  script(@Res() res: Response) {
    const d = this.updates.download('linux-x86_64');
    if (!d) throw new NotFoundException('No agent for linux-x86_64 on this server');
    res.set('cache-control', 'no-cache');
    res.type('text/plain').send(installScript(this.cfg.publicUrl, d.sha256));
  }

  @Get('download/:platform')
  download(@Param('platform') platform: string, @Res() res: Response) {
    const d = this.updates.download(platform);
    if (!d) throw new NotFoundException(`No agent for ${platform} on this server`);
    res.set('cache-control', 'no-cache');
    res.download(d.path, d.file);
  }

  @Get('api/agent-setup')
  @UseGuards(SessionGuard)
  async setup() {
    const downloads = PLATFORMS.flatMap((platform) => {
      const d = this.updates.download(platform);
      return d ? [{ platform, version: d.version, commit: d.commit, file: d.file, size: d.size, sha256: d.sha256, url: `/download/${platform}` }] : [];
    });
    const pem = await this.caCert();
    return { downloads, ca: pem ? Buffer.from(pem).toString('base64') : null };
  }

  /** The CA root certificate (PEM), from CA_FILE or CA_URL; cached for an hour. */
  private async caCert(): Promise<string | null> {
    if (!this.cfg.caFile && !this.cfg.caUrl) return null;
    if (this.ca.pem && Date.now() - this.ca.at < CA_CACHE_MS) return this.ca.pem;
    try {
      const text = this.cfg.caFile
        ? await readFile(this.cfg.caFile, 'utf8')
        : await (await fetch(this.cfg.caUrl, { signal: AbortSignal.timeout(3000) })).text();
      const pem = text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)?.[0] ?? null;
      if (pem) this.ca = { pem: `${pem}\n`, at: Date.now() };
      return pem ? this.ca.pem : null;
    } catch (e) {
      this.log.warn(`CA certificate (${this.cfg.caFile || this.cfg.caUrl}): ${e}`);
      return null;
    }
  }
}
