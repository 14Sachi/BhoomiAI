import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { parseCookieHeader, SESSION_COOKIE_NAME } from '../authService.ts';
import {
  PostgresRateLimitStore,
  type RateLimitPoolLike,
} from './postgresRateLimitStore.ts';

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

export interface RateLimiterOptions {
  pool?: RateLimitPoolLike;
  windowMs?: number;
  limit?: number;
  cleanupIntervalMs?: number;
}

const DEFAULT_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MESSAGE = { error: 'Too many requests. Please try again later.' };

function extractNormalizedEmail(req: Request): string {
  const body = req.body as Record<string, unknown> | undefined;
  return typeof body?.['email'] === 'string' ? body['email'].trim().toLowerCase() : '';
}

function getClientIpKey(req: Request): string {
  return ipKeyGenerator(req.ip || req.socket.remoteAddress || 'unknown');
}

export function createApiGlobalRateLimiter(options: RateLimiterOptions = {}): RequestHandler {
  const windowMs = options.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
  const store = new PostgresRateLimitStore({
    prefix: 'api_global',
    pool: options.pool,
    windowMs,
    cleanupIntervalMs: options.cleanupIntervalMs,
  });

  return rateLimit({
    windowMs,
    limit: options.limit ?? 300,
    standardHeaders: true,
    legacyHeaders: false,
    store,
    keyGenerator: (req) => getClientIpKey(req),
    message: RATE_LIMIT_MESSAGE,
  });
}

export function createLoginRateLimiter(options: RateLimiterOptions = {}): RequestHandler {
  const windowMs = options.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
  const limit = options.limit ?? 5;

  const ipEmailStore = new PostgresRateLimitStore({
    prefix: 'login_ip_email',
    pool: options.pool,
    windowMs,
    cleanupIntervalMs: options.cleanupIntervalMs,
  });
  const emailStore = new PostgresRateLimitStore({
    prefix: 'login_email',
    pool: options.pool,
    windowMs,
    cleanupIntervalMs: options.cleanupIntervalMs,
  });

  const ipEmailLimiter = rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    store: ipEmailStore,
    keyGenerator: (req) => `${getClientIpKey(req)}:${extractNormalizedEmail(req)}`,
    message: RATE_LIMIT_MESSAGE,
  });

  // Intentionally keyed on normalized email alone so rotating IPs cannot bypass the per-account limit.
  const emailLimiter = rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    store: emailStore,
    skip: (req) => extractNormalizedEmail(req).length === 0,
    keyGenerator: (req) => extractNormalizedEmail(req),
    validate: { keyGeneratorIpFallback: false },
    message: RATE_LIMIT_MESSAGE,
  });

  return (req, res, next) => {
    ipEmailLimiter(req, res, (err) => {
      if (err) {
        next(err);
        return;
      }
      emailLimiter(req, res, next);
    });
  };
}

export function createAccessRequestRateLimiter(
  options: RateLimiterOptions = {},
): RequestHandler {
  const windowMs = options.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
  const limit = options.limit ?? 5;
  const store = new PostgresRateLimitStore({
    prefix: 'access_request_ip',
    pool: options.pool,
    windowMs,
    cleanupIntervalMs: options.cleanupIntervalMs,
  });

  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    // Count all access requests (including 202 neutral responses) to stop flooding and enumeration.
    skipSuccessfulRequests: false,
    store,
    keyGenerator: (req) => getClientIpKey(req),
    message: RATE_LIMIT_MESSAGE,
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
