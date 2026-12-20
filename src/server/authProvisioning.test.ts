import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test, { after, before, mock } from 'node:test';
import express from 'express';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  createMigratedPGlitePool,
  type PGlitePoolAdapter,
} from './testPostgresHelper.ts';

type DbModule = typeof import('../db/index.ts');
type SchemaModule = typeof import('../db/schema.ts');
type FirebaseAdminModule = typeof import('../lib/firebase-admin.ts');
type StorageModule = typeof import('../storage/storageProvider.ts');
type ServerModule = typeof import('../../server.ts');
type AuthServiceModule = typeof import('./authService.ts');
type RoutesModule = typeof import('./routes.ts');
type SampleBatchModule = typeof import('./sampleBatch.ts');

let pgPool: PGlitePoolAdapter;
let db: DbModule['db'];
let auditLogs: SchemaModule['auditLogs'];
let documents: SchemaModule['documents'];
let landRecords: SchemaModule['landRecords'];
let users: SchemaModule['users'];
let adminAuth: FirebaseAdminModule['adminAuth'];
let getStorageProvider: StorageModule['getStorageProvider'];
let originalStorageKey: StorageModule['originalStorageKey'];
let processedStorageKey: StorageModule['processedStorageKey'];
let createHelmetMiddleware: ServerModule['createHelmetMiddleware'];
let createSessionToken: AuthServiceModule['createSessionToken'];
let GoogleAuthError: AuthServiceModule['GoogleAuthError'];
let hashPassword: AuthServiceModule['hashPassword'];
let resolveSessionSecret: AuthServiceModule['resolveSessionSecret'];
let SESSION_COOKIE_NAME: AuthServiceModule['SESSION_COOKIE_NAME'];
let upsertGoogleUser: AuthServiceModule['upsertGoogleUser'];
let createApiRouter: RoutesModule['createApiRouter'];
let FIXTURES_DIR: SampleBatchModule['FIXTURES_DIR'];
let processSampleDocumentBatch: SampleBatchModule['processSampleDocumentBatch'];
let SAMPLE_DOCUMENTS: SampleBatchModule['SAMPLE_DOCUMENTS'];

function extractSessionCookie(res: Response): string {
  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')].filter((v): v is string => Boolean(v));
  const match = setCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
  assert.ok(match, `Expected ${SESSION_COOKIE_NAME} Set-Cookie header`);
  return match;
}

function cookiePair(setCookieHeader: string): string {
  return setCookieHeader.split(';')[0];
}

let server: http.Server;
let baseUrl = '';
const createdUserIds: number[] = [];

const runTag = crypto.randomBytes(4).toString('hex');
const bootstrapEmailA = `test-bootstrap-a-${runTag}@bhoomi.test`;
const bootstrapEmailB = `test-bootstrap-b-${runTag}@bhoomi.test`;
const bootstrapEmailAfter = `test-bootstrap-after-${runTag}@bhoomi.test`;
const googleFirstEmail = `test-google-first-${runTag}@bhoomi.test`;
const officerSeedEmail = `test-officer-seed-${runTag}@bhoomi.test`;
const createdOfficerEmail = `test-created-officer-${runTag}@bhoomi.test`;
const createdReviewerEmail = `test-created-reviewer-${runTag}@bhoomi.test`;
const nonAdminTargetEmail = `test-denied-${runTag}@bhoomi.test`;

let adminEmail = '';
let adminToken = '';
let officerToken = '';

before(async () => {
  // Boot isolated in-process PGlite (real PostgreSQL WASM) & apply ./drizzle migrations
  // BEFORE importing modules that initialize the database pool singleton.
  pgPool = await createMigratedPGlitePool();

  const [dbMod, schemaMod, firebaseMod, storageMod, serverMod, authMod, routesMod, sampleMod] =
    await Promise.all([
      import('../db/index.ts'),
      import('../db/schema.ts'),
      import('../lib/firebase-admin.ts'),
      import('../storage/storageProvider.ts'),
      import('../../server.ts'),
      import('./authService.ts'),
      import('./routes.ts'),
      import('./sampleBatch.ts'),
    ]);

  ({ db } = dbMod);
  ({ auditLogs, documents, landRecords, users } = schemaMod);
  ({ adminAuth } = firebaseMod);
  ({ getStorageProvider, originalStorageKey, processedStorageKey } = storageMod);
  ({ createHelmetMiddleware } = serverMod);
  ({
    createSessionToken,
    GoogleAuthError,
    hashPassword,
    resolveSessionSecret,
    SESSION_COOKIE_NAME,
    upsertGoogleUser,
  } = authMod);
  ({ createApiRouter } = routesMod);
  ({ FIXTURES_DIR, processSampleDocumentBatch, SAMPLE_DOCUMENTS } = sampleMod);

  const app = express();
  app.use(createHelmetMiddleware(false));
  app.use(express.json());
  app.use('/api', createApiRouter());

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const [officerRow] = await db
    .insert(users)
    .values({
      uid: `local_test_officer_${runTag}`,
      email: officerSeedEmail,
      fullName: 'Test Officer',
      role: 'officer',
      department: 'District Revenue Office',
      passwordHash: await hashPassword('OfficerPass123!'),
      authProvider: 'local',
      isActive: true,
    })
    .returning();
  createdUserIds.push(officerRow.id);
  officerToken = createSessionToken({
    id: officerRow.id,
    uid: officerRow.uid,
    role: 'officer',
    tokenVersion: officerRow.tokenVersion,
  });
});

after(async () => {
  try {
    if (createdUserIds.length > 0) {
      await db.delete(auditLogs).where(inArray(auditLogs.actorUserId, createdUserIds));
      await db.delete(auditLogs).where(inArray(auditLogs.entityId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pgPool.end();
  }
});

test('upsertGoogleUser creates new verified Google users as inactive non-privileged accounts', async () => {
  const result = await upsertGoogleUser({
    uid: `google_uid_${runTag}`,
    email: googleFirstEmail,
    email_verified: true,
    name: 'First Google Visitor',
  });
  createdUserIds.push(result.user.id);
  assert.notEqual(result.user.role, 'administrator');
  assert.equal(result.user.role, 'reviewer');
  assert.equal(result.user.isActive, false);
});

test('bootstrap fails with 403 when BHOOMI_ADMIN_PASSCODE is unset or omitted/wrong', async () => {
  const prevPasscode = process.env['BHOOMI_ADMIN_PASSCODE'];

  try {
    // 1. Unset BHOOMI_ADMIN_PASSCODE -> 403
    delete process.env['BHOOMI_ADMIN_PASSCODE'];
    const unsetRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: bootstrapEmailA,
        fullName: 'Bootstrap Attempt Unset',
        password: 'AdminPass123!',
      }),
    });
    assert.equal(unsetRes.status, 403);

    // 2. Configured passcode but request omits adminPasscode -> 403
    process.env['BHOOMI_ADMIN_PASSCODE'] = `BootstrapSecret-${runTag}!`;
    const missingRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: bootstrapEmailA,
        fullName: 'Bootstrap Attempt Missing',
        password: 'AdminPass123!',
      }),
    });
    assert.equal(missingRes.status, 403);

    // 3. Configured passcode but request sends wrong adminPasscode -> 403
    const wrongRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: bootstrapEmailA,
        fullName: 'Bootstrap Attempt Wrong',
        password: 'AdminPass123!',
        adminPasscode: 'wrong-passcode',
      }),
    });
    assert.equal(wrongRes.status, 403);
  } finally {
    if (prevPasscode === undefined) {
      delete process.env['BHOOMI_ADMIN_PASSCODE'];
    } else {
      process.env['BHOOMI_ADMIN_PASSCODE'] = prevPasscode;
    }
  }
});

test('two concurrent bootstrap requests create exactly one admin and subsequent bootstrap returns 403 even with valid passcode', async () => {
  const prevPasscode = process.env['BHOOMI_ADMIN_PASSCODE'];
  const validPasscode = `BootstrapConcurrent-${runTag}!`;
  process.env['BHOOMI_ADMIN_PASSCODE'] = validPasscode;

  try {
    const [{ existingAdmins }] = await db
      .select({ existingAdmins: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.role, 'administrator'));
    assert.equal(existingAdmins, 0, 'Precondition: zero administrators before bootstrap race test');

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: bootstrapEmailA,
          fullName: 'Concurrent Admin A',
          password: 'AdminPass123!',
          adminPasscode: validPasscode,
        }),
      }),
      fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: bootstrapEmailB,
          fullName: 'Concurrent Admin B',
          password: 'AdminPass123!',
          adminPasscode: validPasscode,
        }),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 403]);

    const winnerRes = resA.status === 201 ? resA : resB;
    const winnerSetCookie = extractSessionCookie(winnerRes);
    assert.match(winnerSetCookie, /HttpOnly/i);
    assert.doesNotMatch(winnerSetCookie, /;\s*Secure\b/i);
    assert.match(winnerSetCookie, /SameSite=Strict/i);
    const winnerBody = (await winnerRes.json()) as {
      token?: string;
      user: { id: number; email: string; role: string };
    };
    assert.equal(winnerBody.token, undefined, 'Session token must never be exposed in JSON body');
    createdUserIds.push(winnerBody.user.id);
    adminEmail = winnerBody.user.email;
    adminToken = cookiePair(winnerSetCookie);
    assert.equal(winnerBody.user.role, 'administrator');

    const [{ adminCountAfter }] = await db
      .select({ adminCountAfter: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.role, 'administrator'));
    assert.equal(adminCountAfter, 1);

    // Subsequent bootstrap after an administrator exists MUST return 403 even with valid passcode
    const afterRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: bootstrapEmailAfter,
        fullName: 'Second Admin Attempt',
        password: 'AdminPass123!',
        adminPasscode: validPasscode,
      }),
    });
    assert.equal(afterRes.status, 403);
  } finally {
    if (prevPasscode === undefined) {
      delete process.env['BHOOMI_ADMIN_PASSCODE'];
    } else {
      process.env['BHOOMI_ADMIN_PASSCODE'] = prevPasscode;
    }
  }
});

test('unauthenticated POST /api/auth/register returns 404', async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: `public-signup-${runTag}@bhoomi.test`,
      fullName: 'Public Caller',
      password: 'Password123!',
      role: 'officer',
    }),
  });

  assert.equal(res.status, 404);
});

test('non-admin calling POST /api/users returns 403', async () => {
  const res = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: `${SESSION_COOKIE_NAME}=${officerToken}`,
    },
    body: JSON.stringify({
      email: nonAdminTargetEmail,
      fullName: 'Unauthorized Provision',
      password: 'Password123!',
      role: 'officer',
      department: 'Revenue Office',
    }),
  });

  assert.equal(res.status, 403);
});

test('administrator can create officer and reviewer accounts via POST /api/users and created accounts sign in via HttpOnly cookie', async () => {
  const officerRes = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: adminToken,
    },
    body: JSON.stringify({
      email: createdOfficerEmail,
      fullName: 'Provisioned Officer',
      password: 'OfficerUser123!',
      role: 'officer',
      department: 'Tehsil Office Pune',
    }),
  });
  assert.equal(officerRes.status, 201);
  const officerBody = (await officerRes.json()) as {
    user: { id: number; email: string; role: string };
  };
  createdUserIds.push(officerBody.user.id);
  assert.equal(officerBody.user.email, createdOfficerEmail);
  assert.equal(officerBody.user.role, 'officer');

  const reviewerRes = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: adminToken,
    },
    body: JSON.stringify({
      email: createdReviewerEmail,
      fullName: 'Provisioned Reviewer',
      password: 'ReviewerUser123!',
      role: 'reviewer',
      department: 'Land Audit Desk',
    }),
  });
  assert.equal(reviewerRes.status, 201);
  const reviewerBody = (await reviewerRes.json()) as {
    user: { id: number; email: string; role: string };
  };
  createdUserIds.push(reviewerBody.user.id);
  assert.equal(reviewerBody.user.email, createdReviewerEmail);
  assert.equal(reviewerBody.user.role, 'reviewer');

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({
      email: createdOfficerEmail,
      password: 'OfficerUser123!',
    }),
  });
  assert.equal(loginRes.status, 200);
  const loginSetCookie = extractSessionCookie(loginRes);
  assert.match(loginSetCookie, /HttpOnly/i);
  assert.doesNotMatch(loginSetCookie, /;\s*Secure\b/i);
  assert.match(loginSetCookie, /SameSite=Strict/i);
  const loginBody = (await loginRes.json()) as { token?: string; user: { role: string } };
  assert.equal(loginBody.token, undefined, 'Login response must not expose token in JSON');
  assert.equal(loginBody.user.role, 'officer');

  // Verify /api/auth/me restores session from cookie, and rejects Bearer bhoomi.* header
  const sessionCookie = cookiePair(loginSetCookie);
  const meRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(meRes.status, 200);
  const meBody = (await meRes.json()) as { user: { email: string; role: string } };
  assert.equal(meBody.user.email, createdOfficerEmail);

  const rawCookieToken = sessionCookie.slice(`${SESSION_COOKIE_NAME}=`.length);
  const bearerRejectedRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${rawCookieToken}` },
  });
  assert.equal(bearerRejectedRes.status, 401);
});

test('logging in as an administrator with BHOOMI_ADMIN_PASSCODE as password returns 401 while real password still succeeds', async () => {
  const prevPasscode = process.env['BHOOMI_ADMIN_PASSCODE'];
  const testPasscode = `PasscodeOverride-${runTag}!`;
  process.env['BHOOMI_ADMIN_PASSCODE'] = testPasscode;

  try {
    const passcodeLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: adminEmail,
        password: testPasscode,
      }),
    });
    assert.equal(passcodeLoginRes.status, 401);

    const realLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: adminEmail,
        password: 'AdminPass123!',
      }),
    });
    assert.equal(realLoginRes.status, 200);
    const realCookie = extractSessionCookie(realLoginRes);
    assert.match(realCookie, /HttpOnly/i);
    const realLoginBody = (await realLoginRes.json()) as { token?: string; user: { role: string } };
    assert.equal(realLoginBody.token, undefined);
    assert.equal(realLoginBody.user.role, 'administrator');

    const statusRes = await fetch(`${baseUrl}/api/auth/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as Record<string, unknown>;
    assert.equal(statusBody['hasUsers'], true);
    assert.equal(statusBody['hasAdmin'], true);
    assert.equal('envAdminPasscodeConfigured' in statusBody, false);
  } finally {
    if (prevPasscode === undefined) {
      delete process.env['BHOOMI_ADMIN_PASSCODE'];
    } else {
      process.env['BHOOMI_ADMIN_PASSCODE'] = prevPasscode;
    }
  }
});

test('HTTP responses include Content-Security-Policy and X-Content-Type-Options headers', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy');
  const xcto = res.headers.get('x-content-type-options');
  assert.ok(csp && csp.includes("default-src 'self'"), `Expected CSP header, got ${csp}`);
  assert.ok(csp.includes('https://fonts.googleapis.com'), 'CSP must allow Google Fonts styles');
  assert.ok(csp.includes('https://fonts.gstatic.com'), 'CSP must allow Google Fonts font files');
  assert.ok(csp.includes('https://apis.google.com'), 'CSP must allow Firebase Auth popup scripts');
  assert.equal(xcto, 'nosniff');
});

test('unknown email and wrong password return identical error and execute async scrypt, and 6th failed login returns 429', async () => {
  const unknownEmail = `unknown-${runTag}@bhoomi.test`;

  const tUnknownStart = performance.now();
  const unknownRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: unknownEmail, password: 'WrongPassword1!' }),
  });
  const unknownMs = performance.now() - tUnknownStart;
  assert.equal(unknownRes.status, 401);
  const unknownBody = (await unknownRes.json()) as { error: string };

  const tWrongStart = performance.now();
  const wrongPwRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: officerSeedEmail, password: 'WrongPassword1!' }),
  });
  const wrongPwMs = performance.now() - tWrongStart;
  assert.equal(wrongPwRes.status, 401);
  const wrongPwBody = (await wrongPwRes.json()) as { error: string };

  assert.equal(unknownBody.error, wrongPwBody.error);
  // Both paths must perform real async scrypt work (not an instant sub-millisecond short-circuit)
  assert.ok(unknownMs >= 10, `Expected unknown-email scrypt work (>=10ms), got ${unknownMs.toFixed(1)}ms`);
  assert.ok(wrongPwMs >= 10, `Expected wrong-password scrypt work (>=10ms), got ${wrongPwMs.toFixed(1)}ms`);

  // Exhaust remaining 4 failed attempts for officerSeedEmail (attempt 1 was above -> attempts 2..5 return 401)
  for (let i = 2; i <= 5; i++) {
    const attemptRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: officerSeedEmail, password: `WrongPassword${i}!` }),
    });
    assert.equal(attemptRes.status, 401, `Attempt ${i} should return 401`);
  }

  // 6th failed attempt in the 15-minute window must return 429 with a generic message
  const sixthRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: officerSeedEmail, password: 'WrongPassword6!' }),
  });
  assert.equal(sixthRes.status, 429);
  const sixthBody = (await sixthRes.json()) as { error: string };
  assert.equal(sixthBody.error, 'Too many requests. Please try again later.');

  // Per IP+email isolation: a different email from the same IP is not blocked by officerSeedEmail's lockout
  const otherEmailRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: createdOfficerEmail, password: 'OfficerUser123!' }),
  });
  assert.equal(otherEmailRes.status, 200);
});

test('unverified-email Google tokens are rejected by upsertGoogleUser, POST /api/auth/google, and protected routes', async () => {
  const unverifiedEmail = `unverified-google-${runTag}@bhoomi.test`;

  await assert.rejects(
    () =>
      upsertGoogleUser({
        uid: `google_unverified_false_${runTag}`,
        email: unverifiedEmail,
        email_verified: false,
        name: 'Unverified User',
      }),
    (err: unknown) =>
      err instanceof GoogleAuthError &&
      err.statusCode === 403 &&
      err.code === 'EMAIL_NOT_VERIFIED',
  );

  await assert.rejects(
    () =>
      upsertGoogleUser({
        uid: `google_unverified_missing_${runTag}`,
        email: unverifiedEmail,
        name: 'Missing Verification Claim',
      }),
    (err: unknown) =>
      err instanceof GoogleAuthError &&
      err.statusCode === 403 &&
      err.code === 'EMAIL_NOT_VERIFIED',
  );

  mock.method(adminAuth, 'verifyIdToken', async () => ({
    uid: `google_unverified_http_${runTag}`,
    email: unverifiedEmail,
    email_verified: false,
    name: 'Unverified HTTP Caller',
  }));

  try {
    const authRes = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { Authorization: 'Bearer fake-firebase-token-unverified' },
    });
    assert.equal(authRes.status, 403);
    const authBody = (await authRes.json()) as { code?: string };
    assert.equal(authBody.code, 'EMAIL_NOT_VERIFIED');

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer fake-firebase-token-unverified' },
    });
    assert.equal(meRes.status, 403);

    const rows = await db.select().from(users).where(eq(users.email, unverifiedEmail));
    assert.equal(rows.length, 0, 'Unverified Google token must not create a user row');
  } finally {
    mock.restoreAll();
  }
});

test('Google login cannot auto-link or take over an existing local account and returns 409', async () => {
  const [beforeLocal] = await db
    .select()
    .from(users)
    .where(eq(users.email, officerSeedEmail))
    .limit(1);
  assert.ok(beforeLocal, 'Seeded local officer account must exist');
  assert.equal(beforeLocal.authProvider, 'local');

  mock.method(adminAuth, 'verifyIdToken', async () => ({
    uid: `google_takeover_uid_${runTag}`,
    email: officerSeedEmail,
    email_verified: true,
    name: 'Attempted Google Takeover',
  }));

  try {
    const authRes = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { Authorization: 'Bearer fake-firebase-token-conflict' },
    });
    assert.equal(authRes.status, 409);
    const authBody = (await authRes.json()) as { error: string; code?: string };
    assert.equal(authBody.code, 'ACCOUNT_LINK_CONFLICT');
    assert.match(authBody.error, /administrator/i);

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer fake-firebase-token-conflict' },
    });
    assert.equal(meRes.status, 409);

    const [afterLocal] = await db
      .select()
      .from(users)
      .where(eq(users.id, beforeLocal.id))
      .limit(1);
    assert.equal(afterLocal.uid, beforeLocal.uid);
    assert.equal(afterLocal.authProvider, 'local');
    assert.equal(afterLocal.passwordHash, beforeLocal.passwordHash);
    assert.equal(afterLocal.role, beforeLocal.role);
  } finally {
    mock.restoreAll();
  }
});

test('new Google user is pending approval and blocked from protected routes until an administrator approves them', async () => {
  const pendingEmail = `google-pending-${runTag}@bhoomi.test`;
  const pendingUid = `google_pending_uid_${runTag}`;

  mock.method(adminAuth, 'verifyIdToken', async () => ({
    uid: pendingUid,
    email: pendingEmail,
    email_verified: true,
    name: 'Pending Google Reviewer',
  }));

  try {
    // 1. Initial Google sign-in creates inactive non-privileged user and returns 403 PENDING_APPROVAL
    const initialSignIn = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { Authorization: 'Bearer fake-firebase-token-pending' },
    });
    assert.equal(initialSignIn.status, 403);
    const initialBody = (await initialSignIn.json()) as { error: string; code?: string };
    assert.equal(initialBody.code, 'PENDING_APPROVAL');

    const [pendingRow] = await db
      .select()
      .from(users)
      .where(eq(users.uid, pendingUid))
      .limit(1);
    assert.ok(pendingRow, 'Pending Google user row should be created');
    createdUserIds.push(pendingRow.id);
    assert.equal(pendingRow.isActive, false);
    assert.equal(pendingRow.authProvider, 'google');
    assert.notEqual(pendingRow.role, 'administrator');

    // 2. While pending approval, protected routes MUST reject the user with 403
    const meBlocked = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer fake-firebase-token-pending' },
    });
    assert.equal(meBlocked.status, 403);

    const dashboardBlocked = await fetch(`${baseUrl}/api/dashboard`, {
      headers: { Authorization: 'Bearer fake-firebase-token-pending' },
    });
    assert.equal(dashboardBlocked.status, 403);

    // 3. Administrator approves the pending Google account in Settings (PATCH /api/users/:id)
    const approveRes = await fetch(`${baseUrl}/api/users/${pendingRow.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: adminToken,
      },
      body: JSON.stringify({ isActive: true }),
    });
    assert.equal(approveRes.status, 200);
    const approveBody = (await approveRes.json()) as { user: { isActive: boolean } };
    assert.equal(approveBody.user.isActive, true);

    // 4. After administrator approval, Google sign-in and protected routes succeed
    const approvedSignIn = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { Authorization: 'Bearer fake-firebase-token-pending' },
    });
    assert.equal(approvedSignIn.status, 200);

    const meAllowed = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer fake-firebase-token-pending' },
    });
    assert.equal(meAllowed.status, 200);

    const dashboardAllowed = await fetch(`${baseUrl}/api/dashboard`, {
      headers: { Authorization: 'Bearer fake-firebase-token-pending' },
    });
    assert.equal(dashboardAllowed.status, 200);
  } finally {
    mock.restoreAll();
  }
});

test('synthetic fixtures contain no Aadhaar/PAN patterns and processSampleDocumentBatch succeeds end-to-end', async () => {
  const piiPattern = /[0-9]{4} ?[0-9]{4} ?[0-9]{4}|[A-Z]{5}[0-9]{4}[A-Z]/;

  for (const sample of SAMPLE_DOCUMENTS) {
    const content = await fs.readFile(path.join(FIXTURES_DIR, sample.fixtureFile), 'utf-8');
    assert.equal(
      piiPattern.test(content),
      false,
      `Fixture ${sample.fixtureFile} must not match Aadhaar/PAN patterns`,
    );
  }

  const prevGeminiKey = process.env['GEMINI_API_KEY'];
  delete process.env['GEMINI_API_KEY'];

  let docIds: number[] = [];
  let recordIds: number[] = [];

  try {
    const batchResults = await processSampleDocumentBatch({
      userId: null,
      actorLabel: `Synthetic Batch Test (${runTag})`,
    });

    docIds = batchResults.map((r) => r.documentId);
    recordIds = batchResults
      .map((r) => r.landRecordId)
      .filter((id): id is number => typeof id === 'number');

    assert.equal(batchResults.length, SAMPLE_DOCUMENTS.length);
    for (const item of batchResults) {
      assert.ok(item.documentId > 0, `Expected documentId for ${item.filename}`);
      assert.ok(item.landRecordId && item.landRecordId > 0, `Expected landRecordId for ${item.filename}`);
      assert.notEqual(item.status, 'failed', `Sample ${item.filename} should not fail processing`);
    }

    const storedRecords = await db
      .select()
      .from(landRecords)
      .where(inArray(landRecords.id, recordIds));
    const ownerNames = storedRecords.map((r) => r.ownerName).filter(Boolean);
    assert.ok(ownerNames.includes('Demo Holder Alpha'), 'Expected synthetic English owner extracted');
    assert.ok(ownerNames.includes('Demo Holder Gamma'), 'Expected synthetic scanned PNG owner extracted');
  } finally {
    if (prevGeminiKey === undefined) {
      delete process.env['GEMINI_API_KEY'];
    } else {
      process.env['GEMINI_API_KEY'] = prevGeminiKey;
    }
    if (docIds.length > 0) {
      const storedDocs = await db
        .select()
        .from(documents)
        .where(inArray(documents.id, docIds));
      const storage = getStorageProvider();
      for (const d of storedDocs) {
        await storage.delete(originalStorageKey(d.storedFilename));
        if (d.processedFilename) {
          await storage.delete(processedStorageKey(d.processedFilename));
        }
      }
      await db.delete(auditLogs).where(inArray(auditLogs.entityId, [...docIds, ...recordIds]));
      await db.delete(documents).where(inArray(documents.id, docIds));
    }
  }
});

test('resolveSessionSecret refuses to start in production if missing or under 32 chars', () => {
  assert.throws(
    () => resolveSessionSecret({ NODE_ENV: 'production' }),
    /SESSION_SECRET/,
  );
  assert.throws(
    () => resolveSessionSecret({ NODE_ENV: 'production', SESSION_SECRET: 'short-secret-123' }),
    /32 characters/,
  );
  const validSecret = 'a'.repeat(32);
  assert.equal(
    resolveSessionSecret({ NODE_ENV: 'production', SESSION_SECRET: validSecret }),
    validSecret,
  );
});

test('CSRF check rejects cross-origin and missing Origin/Referer on cookie-authenticated mutations', async () => {
  const badOriginRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: {
      Origin: 'https://evil.example',
      Cookie: `${SESSION_COOKIE_NAME}=${officerToken}`,
    },
  });
  assert.equal(badOriginRes.status, 403);

  const badRefererRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: {
      Referer: 'https://evil.example/csrf.html',
      Cookie: `${SESSION_COOKIE_NAME}=${officerToken}`,
    },
  });
  assert.equal(badRefererRes.status, 403);

  const missingHeadersRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${officerToken}`,
    },
  });
  assert.equal(missingHeadersRes.status, 403);

  // Officer session token is still valid because CSRF rejected all 3 attacks
  const stillValidRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${officerToken}` },
  });
  assert.equal(stillValidRes.status, 200);
});

test('logout, password change, and deactivation increment tokenVersion and reject previously issued tokens', async () => {
  // Create a dedicated revocation test user
  const revokeEmail = `revoke-test-${runTag}@bhoomi.test`;
  const [revokeUser] = await db
    .insert(users)
    .values({
      uid: `local_revoke_${runTag}`,
      email: revokeEmail,
      fullName: 'Revocation Target User',
      role: 'reviewer',
      department: 'Audit Cell',
      passwordHash: await hashPassword('InitialPass123!'),
      authProvider: 'local',
      isActive: true,
    })
    .returning();
  createdUserIds.push(revokeUser.id);

  // 1. Login -> capture session cookie A (tokenVersion = 0)
  const login1 = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ email: revokeEmail, password: 'InitialPass123!' }),
  });
  assert.equal(login1.status, 200);
  const cookieA = cookiePair(extractSessionCookie(login1));

  const meBeforeLogout = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: cookieA },
  });
  assert.equal(meBeforeLogout.status, 200);

  // 2. Logout with Cookie A -> must increment tokenVersion, clear cookie, and reject Cookie A afterwards
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Origin: baseUrl, Cookie: cookieA },
  });
  assert.equal(logoutRes.status, 200);
  const logoutSetCookie = extractSessionCookie(logoutRes);
  assert.match(logoutSetCookie, /Max-Age=0|Expires=Thu, 01 Jan 1970/i);

  const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: cookieA },
  });
  assert.equal(meAfterLogout.status, 401, 'Old session token MUST be rejected after logout');

  // 3. Re-login -> capture session cookie B (tokenVersion = 1)
  const login2 = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ email: revokeEmail, password: 'InitialPass123!' }),
  });
  assert.equal(login2.status, 200);
  const cookieB = cookiePair(extractSessionCookie(login2));

  // Change password -> increments tokenVersion to 2 and rotates cookie
  const pwRes = await fetch(`${baseUrl}/api/auth/change-password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: cookieB,
    },
    body: JSON.stringify({
      currentPassword: 'InitialPass123!',
      newPassword: 'UpdatedPass456!',
    }),
  });
  assert.equal(pwRes.status, 200);
  const cookieC = cookiePair(extractSessionCookie(pwRes));

  // Prior cookie B MUST be rejected (tokenVersion mismatch)
  const meAfterPwChangeOld = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: cookieB },
  });
  assert.equal(meAfterPwChangeOld.status, 401, 'Token issued before password change MUST be rejected');

  // Rotated cookie C works until deactivation
  const meAfterPwChangeNew = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: cookieC },
  });
  assert.equal(meAfterPwChangeNew.status, 200);

  // 4. Deactivate user via PATCH /api/users/:id -> increments tokenVersion to 3
  const deactivateRes = await fetch(`${baseUrl}/api/users/${revokeUser.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: adminToken,
    },
    body: JSON.stringify({ isActive: false }),
  });
  assert.equal(deactivateRes.status, 200);

  const meAfterDeactivate = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: cookieC },
  });
  assert.equal(meAfterDeactivate.status, 401);

  // Even if reactivated later, cookie C (tokenVersion=2) remains permanently revoked because tokenVersion is now 3
  const reactivateRes = await fetch(`${baseUrl}/api/users/${revokeUser.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: adminToken,
    },
    body: JSON.stringify({ isActive: true }),
  });
  assert.equal(reactivateRes.status, 200);

  const meOldCookieAfterReactivate = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: cookieC },
  });
  assert.equal(
    meOldCookieAfterReactivate.status,
    401,
    'Pre-deactivation token must remain invalid even after reactivation',
  );
});



