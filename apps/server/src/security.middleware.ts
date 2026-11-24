// Headers on every response, and CSRF protection for the API. Installed with
// app.use() (createApp), so it runs before routing for every request.
//
// State-changing API requests must be JSON (cross-site forms can't send that
// without a CORS preflight, which we never grant) and, when the browser says
// where they come from, same-origin. Session cookies are also SameSite=Lax.

import type { NextFunction, Request, Response } from 'express';

export function security(req: Request, res: Response, next: NextFunction) {
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  if (req.path.startsWith('/api/')) {
    res.setHeader('cache-control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) {
        res.status(415).json({ error: 'JSON only' });
        return;
      }
      const origin = req.headers.origin;
      if (origin) {
        let host = '';
        try {
          host = new URL(origin).host;
        } catch {
          // not a URL: treated as foreign
        }
        if (host !== req.headers.host) {
          res.status(403).json({ error: 'cross-origin request' });
          return;
        }
      }
    }
  }
  next();
}
