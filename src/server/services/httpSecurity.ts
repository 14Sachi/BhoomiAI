import type { RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { parseCookieHeader, SESSION_COOKIE_NAME } from '../authService.ts';

function isSameOriginUrl(
  candidateUrl: string,
  expectedHost: string,
  appUrlOrigin: string,
): boolean {
  try {
    const parsed = new URL(candidateUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (expectedHost && parsed.host.toLowerCase() === expectedHost) {
      return true;
    }
    if (appUrlOrigin && parsed.origin.toLowerCase() === appUrlOrigin) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function createApiGlobalRateLimiter(): RequestHandler {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please try again later.' },
  });
}

export function createLoginRateLimiter(): RequestHandler {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => {
      const ipKey = ipKeyGenerator(req.ip || req.socket.remoteAddress || 'unknown');
      const body = req.body as Record<string, unknown> | undefined;
      const emailKey =
        typeof body?.['email'] === 'string' ? body['email'].trim().toLowerCase() : '';
      return `${ipKey}:${emailKey}`;
    },
    message: { error: 'Too many requests. Please try again later.' },
  });
}

export function createCsrfOriginMiddleware(): RequestHandler {
  let appUrlOrigin = '';
  if (process.env['APP_URL']) {
    try {
      appUrlOrigin = new URL(process.env['APP_URL']).origin.toLowerCase();
    } catch {
      appUrlOrigin = '';
    }
  }

  return (req, res, next) => {
    const method = req.method.toUpperCase();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      next();
      return;
    }

    const expectedHost = (
      req.get('x-forwarded-host')?.split(',')[0]?.trim() ||
      req.get('host') ||
      ''
    ).toLowerCase();
    const originHeader = req.get('origin');
    const refererHeader = req.get('referer');

    if (originHeader !== undefined) {
      if (originHeader === 'null' || !isSameOriginUrl(originHeader, expectedHost, appUrlOrigin)) {
        res.status(403).json({ error: 'Cross-origin state-changing request rejected.' });
        return;
      }
      next();
      return;
    }

    if (refererHeader !== undefined) {
      if (!isSameOriginUrl(refererHeader, expectedHost, appUrlOrigin)) {
        res.status(403).json({ error: 'Cross-origin state-changing request rejected.' });
        return;
      }
      next();
      return;
    }

    // Require Origin or Referer whenever a session cookie is sent on state-changing requests
    const cookies = parseCookieHeader(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      res.status(403).json({ error: 'Missing Origin or Referer header on state-changing request.' });
      return;
    }

    next();
  };
}
