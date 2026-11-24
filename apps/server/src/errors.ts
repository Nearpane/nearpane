// The API's error shape: {error: "human readable message"}.

import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('api');

  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (e instanceof HttpException) {
      const body = e.getResponse();
      const message = typeof body === 'string' ? body : ((body as { message?: unknown }).message ?? e.message);
      res.status(e.getStatus()).json({ error: Array.isArray(message) ? message.join('; ') : String(message) });
      return;
    }
    // Body parser errors (bad JSON, too large) carry a status.
    const status = (e as { status?: number })?.status;
    if (status && status >= 400 && status < 500) {
      res.status(status).json({ error: status === 413 ? 'Request too large' : 'Invalid JSON' });
      return;
    }
    this.log.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
    res.status(500).json({ error: 'Server error' });
  }
}
