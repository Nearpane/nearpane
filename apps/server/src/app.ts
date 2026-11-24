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
  if (cfg.trustProxy) app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableShutdownHooks();
  return app;
}
