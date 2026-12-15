import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import type { AuthUser, UserRole } from '../types/bhoomi.ts';

const INITIAL_ADMIN_EMAIL = 'gogulwarsachi@gmail.com';
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// Session signing key kept exclusively in server memory / env (never exposed to clients)
const SESSION_SIGNING_KEY =
  process.env['SESSION_SECRET'] && process.env['SESSION_SECRET'].length >= 32
    ? process.env['SESSION_SECRET']
    : crypto.randomBytes(32).toString('hex');

export function hashPassword(plainPassword: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plainPassword, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(plainPassword: string, storedHash: string | null): boolean {
  if (!storedHash || !storedHash.startsWith('scrypt$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hexDigest] = parts;
  const derived = crypto.scryptSync(plainPassword, salt, 64);
  const expected = Buffer.from(hexDigest, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

interface SessionPayload {
  userId: number;
  uid: string;
  role: UserRole;
  exp: number;
}

export function createSessionToken(user: { id: number; uid: string; role: UserRole }): string {
  const payload: SessionPayload = {
    userId: user.id,
    uid: user.uid,
    role: user.role,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_KEY)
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
    .createHmac('sha256', SESSION_SIGNING_KEY)
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as SessionPayload;
    if (!parsed || typeof parsed.userId !== 'number' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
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
  name?: string;
}): Promise<AuthUser> {
  const email = (decoded.email || `${decoded.uid}@bhoomi.local`).toLowerCase();
  const fullName = decoded.name || email.split('@')[0];

  const existingByUid = await db.select().from(users).where(eq(users.uid, decoded.uid)).limit(1);
  if (existingByUid.length > 0) {
    const [updated] = await db
      .update(users)
      .set({ email, fullName, updatedAt: new Date() })
      .where(eq(users.id, existingByUid[0].id))
      .returning();
    return serializeUser(updated);
  }

  const existingByEmail = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existingByEmail.length > 0) {
    const [updated] = await db
      .update(users)
      .set({ uid: decoded.uid, fullName, authProvider: 'google', updatedAt: new Date() })
      .where(eq(users.id, existingByEmail[0].id))
      .returning();
    return serializeUser(updated);
  }

  const anyUsers = await db.select({ id: users.id }).from(users).limit(1);
  const role: UserRole =
    email === INITIAL_ADMIN_EMAIL || anyUsers.length === 0 ? 'administrator' : 'officer';

  const [created] = await db
    .insert(users)
    .values({
      uid: decoded.uid,
      email,
      fullName,
      role,
      department: role === 'administrator' ? 'State Land Administration' : 'Revenue & Land Records',
      authProvider: 'google',
      isActive: true,
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: { email, fullName, updatedAt: new Date() },
    })
    .returning();

  return serializeUser(created);
}

export interface AuthRequest extends Request {
  authUser?: AuthUser;
}

export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Empty token.' });
    return;
  }

  try {
    // 1. Local HMAC session token (Officer / Reviewer / Admin email+password sessions)
    if (token.startsWith('bhoomi.')) {
      const payload = verifySessionToken(token);
      if (!payload) {
        res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
        return;
      }
      const rows = await db.select().from(users).where(eq(users.id, payload.userId)).limit(1);
      if (rows.length === 0 || !rows[0].isActive) {
        res.status(401).json({ error: 'Account is inactive or not found.' });
        return;
      }
      req.authUser = serializeUser(rows[0]);
      next();
      return;
    }

    // 2. Firebase Auth ID Token (Google Sign-In verified cryptographically via firebase-admin)
    const decoded = await adminAuth.verifyIdToken(token);
    const syncedUser = await upsertGoogleUser(decoded);
    if (!syncedUser.isActive) {
      res.status(403).json({ error: 'User account has been deactivated by an administrator.' });
      return;
    }
    req.authUser = syncedUser;
    next();
  } catch (error) {
    console.error('Authentication check failed:', error);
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
