import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { type Config, loadConfig } from './config.js';
import { ApiExceptionFilter } from './errors.js';
import { security } from './security.middleware.js';

export async function createApp(cfg: Config = loadConfig(), opts: { logger?: false | ('log' | 'warn' | 'error')[] } = {}) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(cfg), {
    logger: opts.logger ?? ['log', 'warn', 'error'],
    bodyParser: false,
  });
  app.use(security);
  app.useBodyParser('json', { limit: '16kb' });
  // Client addresses and https detection from Caddy's X-Forwarded-* headers.
  if (cfg.trustProxy) app.set('trust proxy', cfg.trustProxy);
  app.disable('x-powered-by');
  // Agent updates (updates/updates.service.ts): plain files, never the web app's
  // index.html for a missing one. Always revalidated, so a new release shows up
  // at once.
  if (cfg.updatesDir) {
    app.useStaticAssets(cfg.updatesDir, {
      prefix: '/updates/',
      index: false,
      dotfiles: 'deny',
      fallthrough: false,
      redirect: false,
      setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
    });
  }
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableShutdownHooks();
  return app;
}
