import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import type { AuthUser, UserRole } from '../types/bhoomi.ts';

export const SESSION_COOKIE_NAME = 'bhoomi_session';
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const SCRYPT_KEYLEN = 64;
const DUMMY_SCRYPT_SALT = 'bhoomi-dummy-scrypt-salt-constant';

export type GoogleAuthErrorCode =
  | 'EMAIL_NOT_VERIFIED'
  | 'ACCOUNT_LINK_CONFLICT'
  | 'PENDING_APPROVAL';

export class GoogleAuthError extends Error {
  statusCode: number;
  code: GoogleAuthErrorCode;

  constructor(statusCode: number, code: GoogleAuthErrorCode, message: string) {
    super(message);
    this.name = 'GoogleAuthError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const scryptAsync = promisify(crypto.scrypt) as (
  password: crypto.BinaryLike,
  salt: crypto.BinaryLike,
  keylen: number,
) => Promise<Buffer>;

let devFallbackSessionKey: string | null = null;

/**
 * Resolves the HMAC session signing key.
 * In production, refuses to start unless SESSION_SECRET is configured with >= 32 characters.
 * In non-production, falls back to an ephemeral in-memory random 32-byte hex secret.
 */
export function resolveSessionSecret(
  env: Record<string, string | undefined> = process.env,
): string {
  const configured = env['SESSION_SECRET'];
  const isProd = (env['NODE_ENV'] || '').trim().toLowerCase() === 'production';

  if (configured && configured.trim().length >= 32) {
    return configured;
  }

  if (isProd) {
    throw new Error(
      'SESSION_SECRET environment variable must be set and at least 32 characters long in production.',
    );
  }

  if (!devFallbackSessionKey) {
    devFallbackSessionKey = crypto.randomBytes(32).toString('hex');
  }
  return devFallbackSessionKey;
}

export async function hashPassword(plainPassword: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(plainPassword, salt, SCRYPT_KEYLEN)).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export async function verifyPassword(
  plainPassword: string,
  storedHash: string | null,
): Promise<boolean> {
  const parts = storedHash?.startsWith('scrypt$') ? storedHash.split('$') : null;
  if (!parts || parts.length !== 3 || !parts[1] || !parts[2]) {
    // Perform dummy scrypt work to equalize timing for unknown emails or passwordless accounts
    await scryptAsync(plainPassword, DUMMY_SCRYPT_SALT, SCRYPT_KEYLEN);
    return false;
  }
  const [, salt, hexDigest] = parts;
  const derived = await scryptAsync(plainPassword, salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(hexDigest, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export interface SessionPayload {
  userId: number;
  uid: string;
  role: UserRole;
  tokenVersion: number;
  exp: number;
}

export function createSessionToken(user: {
  id: number;
  uid: string;
  role: UserRole;
  tokenVersion: number;
}): string {
  const payload: SessionPayload = {
    userId: user.id,
    uid: user.uid,
    role: user.role,
    tokenVersion: user.tokenVersion,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', resolveSessionSecret(process.env))
    .update(encoded)
    .digest('base64url');
  return `bhoomi.${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  if (!token.startsWith('bhoomi.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', resolveSessionSecret(process.env))
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as SessionPayload;
    if (
      !parsed ||
      typeof parsed.userId !== 'number' ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.tokenVersion !== 'number' ||
      !Number.isInteger(parsed.tokenVersion) ||
      parsed.tokenVersion < 0
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function setSessionCookie(
  res: Response,
  user: { id: number; uid: string; role: UserRole; tokenVersion: number },
): string {
  const token = createSessionToken(user);
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: TOKEN_TTL_MS,
  });
  return token;
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
  });
}

export function serializeUser(row: typeof users.$inferSelect): AuthUser {
  return {
    id: row.id,
    uid: row.uid,
    email: row.email,
    fullName: row.fullName,
    role: row.role as UserRole,
    department: row.department,
    authProvider: row.authProvider as 'local' | 'google',
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function upsertGoogleUser(decoded: {
  uid: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}): Promise<{ user: AuthUser; tokenVersion: number }> {
  if (decoded.email_verified !== true || !decoded.email || !decoded.email.trim()) {
    throw new GoogleAuthError(
      403,
      'EMAIL_NOT_VERIFIED',
      'Google sign-in requires a verified email address.',
    );
  }

  const email = decoded.email.trim().toLowerCase();
  const fullName = decoded.name?.trim() || email.split('@')[0];

  const existingByUid = await db.select().from(users).where(eq(users.uid, decoded.uid)).limit(1);
  if (existingByUid.length > 0) {
    if (existingByUid[0].email !== email) {
      const emailOwner = await db.select().from(users).where(eq(users.email, email)).limit(1);
      if (emailOwner.length > 0 && emailOwner[0].id !== existingByUid[0].id) {
        throw new GoogleAuthError(
          409,
          'ACCOUNT_LINK_CONFLICT',
          'An account with this email already exists. Ask an administrator to link or manage your access.',
        );
      }
    }
    const [updated] = await db
      .update(users)
      .set({ email, fullName, updatedAt: new Date() })
      .where(eq(users.id, existingByUid[0].id))
      .returning();
    return { user: serializeUser(updated), tokenVersion: updated.tokenVersion };
  }

  // Never auto-link a Google identity to an existing account by email
  const existingByEmail = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existingByEmail.length > 0) {
    throw new GoogleAuthError(
      409,
      'ACCOUNT_LINK_CONFLICT',
      'An account with this email already exists. Ask an administrator to link or manage your access.',
    );
  }

  // New Google accounts always start inactive (pending admin approval) with a non-privileged role
  try {
    const [created] = await db
      .insert(users)
      .values({
        uid: decoded.uid,
        email,
        fullName,
        role: 'reviewer',
        department: 'Pending Assignment',
        authProvider: 'google',
        isActive: false,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { fullName, updatedAt: new Date() },
      })
      .returning();

    return { user: serializeUser(created), tokenVersion: created.tokenVersion };
  } catch (err) {
    const pgCode =
      (err as { code?: string; cause?: { code?: string } })?.code ??
      (err as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      throw new GoogleAuthError(
        409,
        'ACCOUNT_LINK_CONFLICT',
        'An account with this email already exists. Ask an administrator to link or manage your access.',
      );
    }
    throw err;
  }
}

export interface AuthRequest extends Request {
  authUser?: AuthUser;
}

export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME]?.trim();

  try {
    // 1. Primary path: HttpOnly signed session cookie
    if (cookieToken) {
      const payload = verifySessionToken(cookieToken);
      if (!payload) {
        res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
        return;
      }

      const rows = await db.select().from(users).where(eq(users.id, payload.userId)).limit(1);
      if (rows.length === 0 || !rows[0].isActive) {
        res.status(401).json({ error: 'Account is inactive or not found.' });
        return;
      }

      if (rows[0].tokenVersion !== payload.tokenVersion) {
        res.status(401).json({ error: 'Session has been revoked. Please sign in again.' });
        return;
      }

      req.authUser = serializeUser(rows[0]);
      next();
      return;
    }

    // 2. Fallback path strictly for initial Firebase ID token verification (not local session tokens)
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const bearerToken = authHeader.slice('Bearer '.length).trim();
    if (!bearerToken || bearerToken.startsWith('bhoomi.')) {
      res.status(401).json({ error: 'Authentication required. Session cookie is missing.' });
      return;
    }

    const decoded = await adminAuth.verifyIdToken(bearerToken);
    const synced = await upsertGoogleUser(decoded);
    if (!synced.user.isActive) {
      res.status(403).json({
        error: 'Your account is pending administrator approval or has been deactivated.',
        code: 'PENDING_APPROVAL',
      });
      return;
    }
    req.authUser = synced.user;
    next();
  } catch (error) {
    if (error instanceof GoogleAuthError) {
      res.status(error.statusCode).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Authentication check failed:', error instanceof Error ? error.message : 'unknown');
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!allowedRoles.includes(req.authUser.role)) {
      res.status(403).json({
        error: `Access denied. Required role: ${allowedRoles.join(' or ')}.`,
      });
      return;
    }
    next();
  };
}
