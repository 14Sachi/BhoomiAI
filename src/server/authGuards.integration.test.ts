import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, mock } from 'node:test';
import express, { type Express } from 'express';
import JSZip from 'jszip';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import {
  createMigratedPGlitePool,
  type PGlitePoolAdapter,
} from './testPostgresHelper.ts';

type SchemaModule = typeof import('../db/schema.ts');
type DbModule = typeof import('../db/index.ts');
type AuthServiceModule = typeof import('./authService.ts');
type StorageModule = typeof import('../storage/storageProvider.ts');
type RoutesModule = typeof import('./routes.ts');
type FirebaseAdminModule = typeof import('../lib/firebase-admin.ts');
type ServerModule = typeof import('../../server.ts');
type QueueModule = typeof import('./queue/index.ts');

let pgPool: PGlitePoolAdapter;
let schema: SchemaModule;
let dbMod: DbModule;
let authMod: AuthServiceModule;
let storageMod: StorageModule;
let routesMod: RoutesModule;
let firebaseMod: FirebaseAdminModule;
let serverMod: ServerModule;
let queueMod: QueueModule;
let docQueue: InstanceType<QueueModule['DocumentQueue']>;

let app: Express;
let server: http.Server;
let baseUrl = '';
let tempStorageDir = '';
let prevGeminiKey: string | undefined;

const runTag = crypto.randomBytes(4).toString('hex');

let adminUser: { id: number; email: string; password: string; cookie: string };
let officerUser: { id: number; email: string; password: string; cookie: string };
let reviewerUser: { id: number; email: string; password: string; cookie: string };
let seededDocId = 0;
let seededCompleteRecordId = 0;

function extractSessionCookiePair(setCookieHeaders: string[] | string | undefined, cookieName: string): string {
  const list = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : setCookieHeaders
      ? [setCookieHeaders]
      : [];
  const full = list.find((header) => header.startsWith(`${cookieName}=`));
  assert.ok(full, `Expected Set-Cookie header for ${cookieName}`);
  assert.match(full, /HttpOnly/i);
  assert.doesNotMatch(full, /;\s*Secure\b/i);
  assert.match(full, /SameSite=Strict/i);
  return full.split(';')[0];
}

async function loginViaSupertest(email: string, password: string): Promise<string> {
  const res = await request(server)
    .post('/api/auth/login')
    .set('Origin', baseUrl)
    .send({ email, password })
    .expect(200);
  return extractSessionCookiePair(res.headers['set-cookie'], authMod.SESSION_COOKIE_NAME);
}

before(async () => {
  prevGeminiKey = process.env['GEMINI_API_KEY'];
  delete process.env['GEMINI_API_KEY'];

  // Boot an isolated in-process PGlite (real PostgreSQL WASM) & apply ./drizzle migrations
  // BEFORE importing modules that initialize the database pool singleton.
  pgPool = await createMigratedPGlitePool();

  [schema, dbMod, authMod, storageMod, routesMod, firebaseMod, serverMod, queueMod] = await Promise.all([
    import('../db/schema.ts'),
    import('../db/index.ts'),
    import('./authService.ts'),
    import('../storage/storageProvider.ts'),
    import('./routes.ts'),
    import('../lib/firebase-admin.ts'),
    import('../../server.ts'),
    import('./queue/index.ts'),
  ]);

  tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-auth-guards-int-'));
  const storage = new storageMod.LocalDiskStorageProvider(tempStorageDir);
  docQueue = new queueMod.DocumentQueue({
    pglite: pgPool.pglite,
    runExclusive: (fn) => pgPool.runExclusive(fn),
    storage,
    concurrency: 2,
    retryLimit: 1,
    retryDelay: 0,
    pollingIntervalSeconds: 0.5,
  });
  await docQueue.start({ startWorker: true });

  app = express();
  app.use(serverMod.createHelmetMiddleware(false));
  app.use(express.json());
  app.use('/api', routesMod.createApiRouter({ storage, queue: docQueue }));

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (prevGeminiKey === undefined) {
    delete process.env['GEMINI_API_KEY'];
  } else {
    process.env['GEMINI_API_KEY'] = prevGeminiKey;
  }
  await docQueue.stop(5000);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tempStorageDir, { recursive: true, force: true }).catch(() => {});
  await pgPool.end();
});

test('1. Bootstrap admin enforces passcode and serializes concurrent race via pg_advisory_xact_lock', async () => {
  const prevPasscode = process.env['BHOOMI_ADMIN_PASSCODE'];
  const validPasscode = `BootstrapRace-${runTag}!`;

  try {
    // Missing passcode -> 403
    delete process.env['BHOOMI_ADMIN_PASSCODE'];
    await request(server)
      .post('/api/auth/bootstrap-admin')
      .set('Origin', baseUrl)
      .send({
        email: `bootstrap-disabled-${runTag}@bhoomi.test`,
        fullName: 'Disabled Admin',
        password: 'AdminPassword123!',
      })
      .expect(403);

    // Wrong passcode -> 403
    process.env['BHOOMI_ADMIN_PASSCODE'] = validPasscode;
    await request(server)
      .post('/api/auth/bootstrap-admin')
      .set('Origin', baseUrl)
      .send({
        email: `bootstrap-wrong-${runTag}@bhoomi.test`,
        fullName: 'Wrong Passcode Admin',
        password: 'AdminPassword123!',
        adminPasscode: 'invalid-passcode',
      })
      .expect(403);

    // Concurrent race against clean Postgres: strictly one 201 and one 403
    const emailA = `admin-race-a-${runTag}@bhoomi.test`;
    const emailB = `admin-race-b-${runTag}@bhoomi.test`;
    const adminPassword = 'AdminRacePassword123!';

    const [resA, resB] = await Promise.all([
      request(server)
        .post('/api/auth/bootstrap-admin')
        .set('Origin', baseUrl)
        .send({
          email: emailA,
          fullName: 'Primary Administrator',
          password: adminPassword,
          department: 'Directorate of Land Records',
          adminPasscode: validPasscode,
        }),
      request(server)
        .post('/api/auth/bootstrap-admin')
        .set('Origin', baseUrl)
        .send({
          email: emailB,
          fullName: 'Competing Administrator',
          password: adminPassword,
          department: 'Directorate of Land Records',
          adminPasscode: validPasscode,
        }),
    ]);

    const sortedStatuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(sortedStatuses, [201, 403]);

    const winner = resA.status === 201 ? resA : resB;
    const winnerCookie = extractSessionCookiePair(
      winner.headers['set-cookie'],
      authMod.SESSION_COOKIE_NAME,
    );
    assert.equal(winner.body.token, undefined, 'Bootstrap JSON must never leak token');
    assert.equal(winner.body.user.role, 'administrator');

    adminUser = {
      id: winner.body.user.id as number,
      email: winner.body.user.email as string,
      password: adminPassword,
      cookie: winnerCookie,
    };

    const [{ adminCount }] = await dbMod.db
      .select({ adminCount: sql<number>`count(*)::int` })
      .from(schema.users)
      .where(eq(schema.users.role, 'administrator'));
    assert.equal(adminCount, 1);

    // Subsequent bootstrap permanently locked (403 even with valid passcode)
    await request(server)
      .post('/api/auth/bootstrap-admin')
      .set('Origin', baseUrl)
      .send({
        email: `admin-after-${runTag}@bhoomi.test`,
        fullName: 'Late Bootstrap',
        password: adminPassword,
        adminPasscode: validPasscode,
      })
      .expect(403);
  } finally {
    if (prevPasscode === undefined) {
      delete process.env['BHOOMI_ADMIN_PASSCODE'];
    } else {
      process.env['BHOOMI_ADMIN_PASSCODE'] = prevPasscode;
    }
  }
});

test('2. Provision officer & reviewer, verify login success/failure, deactivated users, and rate limiting', async () => {
  // Provision active officer and reviewer via administrator endpoint
  const officerEmail = `officer-${runTag}@bhoomi.test`;
  const officerPassword = 'OfficerPass123!';
  const officerCreateRes = await request(server)
    .post('/api/users')
    .set('Origin', baseUrl)
    .set('Cookie', adminUser.cookie)
    .send({
      email: officerEmail,
      fullName: 'District Land Officer',
      password: officerPassword,
      role: 'officer',
      department: 'Tehsil Revenue Office',
    })
    .expect(201);

  officerUser = {
    id: officerCreateRes.body.user.id as number,
    email: officerEmail,
    password: officerPassword,
    cookie: await loginViaSupertest(officerEmail, officerPassword),
  };

  const reviewerEmail = `reviewer-${runTag}@bhoomi.test`;
  const reviewerPassword = 'ReviewerPass123!';
  const reviewerCreateRes = await request(server)
    .post('/api/users')
    .set('Origin', baseUrl)
    .set('Cookie', adminUser.cookie)
    .send({
      email: reviewerEmail,
      fullName: 'Senior Field Reviewer',
      password: reviewerPassword,
      role: 'reviewer',
      department: 'Audit & Quality Cell',
    })
    .expect(201);

  reviewerUser = {
    id: reviewerCreateRes.body.user.id as number,
    email: reviewerEmail,
    password: reviewerPassword,
    cookie: await loginViaSupertest(reviewerEmail, reviewerPassword),
  };

  // Unknown email vs wrong password -> identical 401 error
  const unknownRes = await request(server)
    .post('/api/auth/login')
    .set('Origin', baseUrl)
    .send({ email: `nobody-${runTag}@bhoomi.test`, password: 'SomePassword123!' })
    .expect(401);

  const wrongPwRes = await request(server)
    .post('/api/auth/login')
    .set('Origin', baseUrl)
    .send({ email: officerEmail, password: 'WrongPassword123!' })
    .expect(401);

  assert.equal(unknownRes.body.error, wrongPwRes.body.error);

  // Deactivated user -> 403 on login
  const inactiveEmail = `inactive-${runTag}@bhoomi.test`;
  const inactivePassword = 'InactivePass123!';
  const inactiveCreate = await request(server)
    .post('/api/users')
    .set('Origin', baseUrl)
    .set('Cookie', adminUser.cookie)
    .send({
      email: inactiveEmail,
      fullName: 'Suspended User',
      password: inactivePassword,
      role: 'reviewer',
      department: 'Suspended Cell',
    })
    .expect(201);

  await request(server)
    .patch(`/api/users/${inactiveCreate.body.user.id}`)
    .set('Origin', baseUrl)
    .set('Cookie', adminUser.cookie)
    .send({ isActive: false })
    .expect(200);

  const inactiveLoginRes = await request(server)
    .post('/api/auth/login')
    .set('Origin', baseUrl)
    .send({ email: inactiveEmail, password: inactivePassword })
    .expect(403);
  assert.match(inactiveLoginRes.body.error, /deactivated/i);

  // Rate limiting on /api/auth/login: 5 failed attempts return 401, 6th returns 429
  const rateLimitEmail = `ratelimit-${runTag}@bhoomi.test`;
  await request(server)
    .post('/api/users')
    .set('Origin', baseUrl)
    .set('Cookie', adminUser.cookie)
    .send({
      email: rateLimitEmail,
      fullName: 'Rate Limit Target',
      password: 'CorrectTargetPass123!',
      role: 'reviewer',
      department: 'Test Cell',
    })
    .expect(201);

  for (let i = 1; i <= 5; i++) {
    await request(server)
      .post('/api/auth/login')
      .set('Origin', baseUrl)
      .send({ email: rateLimitEmail, password: `BadAttempt${i}!` })
      .expect(401);
  }

  const sixthRes = await request(server)
    .post('/api/auth/login')
    .set('Origin', baseUrl)
    .send({ email: rateLimitEmail, password: 'CorrectTargetPass123!' })
    .expect(429);
  assert.match(sixthRes.body.error, /too many requests/i);

  // Different email from the same IP is NOT locked out
  await request(server)
    .post('/api/auth/login')
    .set('Origin', baseUrl)
    .send({ email: adminUser.email, password: adminUser.password })
    .expect(200);
});

test('3. Token revocation (logout, password change, deactivation, reset), CSRF & Google auth guards', async () => {
  // Tampered session cookie -> 401
  await request(server)
    .get('/api/auth/me')
    .set('Cookie', `${authMod.SESSION_COOKIE_NAME}=bhoomi.tampered.sig`)
    .expect(401);

  // Dedicated revocation test account
  const revokeEmail = `revoke-${runTag}@bhoomi.test`;
  const revokePassword = 'InitialRevokePass123!';
  const created = await request(server)
    .post('/api/users')
    .set('Origin', baseUrl)
    .set('Cookie', adminUser.cookie)
    .send({
      email: revokeEmail,
      fullName: 'Revocation Subject',
      password: revokePassword,
      role: 'reviewer',
      department: 'Audit Cell',
    })
    .expect(201);
  const revokeUserId = created.body.user.id as number;

  const cookie1 = await loginViaSupertest(revokeEmail, revokePassword);
  await request(server).get('/api/auth/me').set('Cookie', cookie1).expect(200);

  // CSRF check: missing Origin/Referer or cross-origin Origin rejected with 403
  await request(server)
    .post('/api/auth/logout')
    .set('Cookie', cookie1)
    .expect(403);

  await request(server)
    .post('/api/auth/logout')
    .set('Origin', 'https://evil.example')
    .set('Cookie', cookie1)
    .expect(403);

  // cookie1 still works because CSRF rejected the forged calls
  await request(server).get('/api/auth/me').set('Cookie', cookie1).expect(200);

  // Logout increments tokenVersion and immediately invalidates cookie1
  await request(server)
    .post('/api/auth/logout')
    .set('Origin', baseUrl)
    .set('Cookie', cookie1)
    .expect(200);

  await request(server).get('/api/auth/me').set('Cookie', cookie1).expect(401);

  // Re-login & change password -> invalidates cookie2 and rotates to cookie3
  const cookie2 = await loginViaSupertest(revokeEmail, revokePassword);
  const updatedPassword = 'ChangedRevokePass456!';
  const pwRes = await request(server)
    .post('/api/auth/change-password')
    .set('Origin', baseUrl)
    .set('Cookie', cookie2)
    .send({ currentPassword: revokePassword, newPassword: updatedPassword })
    .expect(200);

  const cookie3 = extractSessionCookiePair(
    pwRes.headers['set-cookie'],
    authMod.SESSION_COOKIE_NAME,
  );
  await request(server).get('/api/auth/me').set('Cookie', cookie2).expect(401);
  await request(server).get('/api/auth/me').set('Cookie', cookie3).expect(200);

  // Admin deactivation increments tokenVersion -> cookie3 rejected even if later reactivated
  await request(server)
    .patch(`/api/users/${revokeUserId}`)
    .set('Origin', baseUrl)
    .set('Cookie', adminUser.cookie)
    .send({ isActive: false })
    .expect(200);

  await request(server).get('/api/auth/me').set('Cookie', cookie3).expect(401);

  await request(server)
    .patch(`/api/users/${revokeUserId}`)
    .set('Origin', baseUrl)
    .set('Cookie', adminUser.cookie)
    .send({ isActive: true })
    .expect(200);

  await request(server).get('/api/auth/me').set('Cookie', cookie3).expect(401);

  // Admin password reset also increments tokenVersion
  const cookie4 = await loginViaSupertest(revokeEmail, updatedPassword);
  await request(server).get('/api/auth/me').set('Cookie', cookie4).expect(200);
  await request(server)
    .patch(`/api/users/${revokeUserId}`)
    .set('Origin', baseUrl)
    .set('Cookie', adminUser.cookie)
    .send({ password: 'AdminResetPass789!' })
    .expect(200);
  await request(server).get('/api/auth/me').set('Cookie', cookie4).expect(401);

  // Google Auth token guards (missing Bearer, unverified email, pending approval, local collision)
  await request(server).post('/api/auth/google').set('Origin', baseUrl).expect(401);

  const googlePendingEmail = `google-pending-${runTag}@bhoomi.test`;
  const googleUid = `google_uid_${runTag}`;

  mock.method(firebaseMod.adminAuth, 'verifyIdToken', async (token: string) => {
    if (token === 'unverified-token') {
      return {
        uid: `google_unverified_${runTag}`,
        email: `unverified-${runTag}@bhoomi.test`,
        email_verified: false,
        name: 'Unverified Caller',
      };
    }
    if (token === 'takeover-token') {
      return {
        uid: `google_takeover_${runTag}`,
        email: officerUser.email,
        email_verified: true,
        name: 'Takeover Attempt',
      };
    }
    return {
      uid: googleUid,
      email: googlePendingEmail,
      email_verified: true,
      name: 'Google Pending Reviewer',
    };
  });

  try {
    const unverifiedRes = await request(server)
      .post('/api/auth/google')
      .set('Origin', baseUrl)
      .set('Authorization', 'Bearer unverified-token')
      .expect(403);
    assert.equal(unverifiedRes.body.code, 'EMAIL_NOT_VERIFIED');

    const conflictRes = await request(server)
      .post('/api/auth/google')
      .set('Origin', baseUrl)
      .set('Authorization', 'Bearer takeover-token')
      .expect(409);
    assert.equal(conflictRes.body.code, 'ACCOUNT_LINK_CONFLICT');

    const pendingRes = await request(server)
      .post('/api/auth/google')
      .set('Origin', baseUrl)
      .set('Authorization', 'Bearer pending-token')
      .expect(403);
    assert.equal(pendingRes.body.code, 'PENDING_APPROVAL');
  } finally {
    mock.restoreAll();
  }
});

test('4. Upload validation rejects spoofed .exe, MIME mismatch, invalid DOCX, and zip bombs; accepts valid record', async () => {
  // Missing files -> 400
  await request(server)
    .post('/api/documents/upload')
    .set('Origin', baseUrl)
    .set('Cookie', officerUser.cookie)
    .expect(400);

  // 1) Spoofed Windows PE executable (.exe) renamed to .pdf
  const fakeExe = Buffer.concat([Buffer.from('MZ\x90\x00\x03\x00\x00\x00'), Buffer.alloc(128)]);
  const exeRes = await request(server)
    .post('/api/documents/upload')
    .set('Origin', baseUrl)
    .set('Cookie', officerUser.cookie)
    .attach('files', fakeExe, { filename: 'spoofed.pdf', contentType: 'application/pdf' })
    .expect(400);
  assert.equal(exeRes.body.results[0].accepted, false);
  assert.match(exeRes.body.error, /signature|match/i);

  // 2) Valid PNG magic bytes uploaded with .jpg extension & image/jpeg MIME
  const pngHeader = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const mimeMismatchRes = await request(server)
    .post('/api/documents/upload')
    .set('Origin', baseUrl)
    .set('Cookie', officerUser.cookie)
    .attach('files', pngHeader, { filename: 'mismatch.jpg', contentType: 'image/jpeg' })
    .expect(400);
  assert.equal(mimeMismatchRes.body.results[0].accepted, false);
  assert.match(mimeMismatchRes.body.error, /do not match|signature/i);

  // 3) Invalid DOCX archive missing word/document.xml
  const invalidDocxZip = new JSZip();
  invalidDocxZip.file('[Content_Types].xml', '<Types></Types>');
  const invalidDocxBuf = await invalidDocxZip.generateAsync({ type: 'nodebuffer' });
  const invalidDocxRes = await request(server)
    .post('/api/documents/upload')
    .set('Origin', baseUrl)
    .set('Cookie', officerUser.cookie)
    .attach('files', invalidDocxBuf, {
      filename: 'missing-body.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
    .expect(400);
  assert.equal(invalidDocxRes.body.results[0].accepted, false);
  assert.match(invalidDocxRes.body.error, /word\/document\.xml/i);

  // 4) Zip-bomb DOCX exceeding 200x compression ratio threshold (>2MB decompressed from tiny archive)
  const bombZip = new JSZip();
  bombZip.file(
    'word/document.xml',
    `<w:document><w:body>${'A'.repeat(3 * 1024 * 1024)}</w:body></w:document>`,
  );
  const bombDocxBuf = await bombZip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
  const bombRes = await request(server)
    .post('/api/documents/upload')
    .set('Origin', baseUrl)
    .set('Cookie', officerUser.cookie)
    .attach('files', bombDocxBuf, {
      filename: 'zip-bomb.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
    .expect(400);
  assert.equal(bombRes.body.results[0].accepted, false);
  assert.match(bombRes.body.error, /zip bomb|compression ratio/i);

  // 5) Valid plain-text land record extract -> 202 queued, then worker completes record
  const validTxt = Buffer.from(
    [
      `Owner Name: Integration Holder ${runTag}`,
      `Survey Number: 808/B`,
      `Khasra Number: 121`,
      `Khata Number: 44`,
      `Area: 1.75 hectares`,
      `Village: TestGram`,
      `Tehsil: Haveli`,
      `District: Pune`,
      `Land Type: Agricultural`,
    ].join('\n'),
    'utf-8',
  );

  const validRes = await request(server)
    .post('/api/documents/upload')
    .set('Origin', baseUrl)
    .set('Cookie', officerUser.cookie)
    .field('languageHint', 'eng')
    .attach('files', validTxt, { filename: `valid-extract-${runTag}.txt`, contentType: 'text/plain' })
    .expect(202);

  assert.equal(validRes.body.results[0].accepted, true);
  assert.equal(validRes.body.results[0].processingStatus, 'queued');
  seededDocId = validRes.body.results[0].documentId as number;
  assert.ok(seededDocId > 0);
  assert.deepEqual(validRes.body.documentIds, [seededDocId]);

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const statusRes = await request(server)
      .get(`/api/documents/${seededDocId}/status`)
      .set('Cookie', officerUser.cookie)
      .expect(200);
    if (statusRes.body.status === 'completed') {
      seededCompleteRecordId = statusRes.body.landRecordId as number;
      break;
    }
    if (statusRes.body.status === 'failed') {
      assert.fail(`Queued document failed unexpectedly: ${statusRes.body.errorMessage}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.ok(seededCompleteRecordId > 0, 'Expected background worker to create a land record');
});

test('5. Role access matrix enforces 401/403/permitted statuses across every API endpoint', async () => {
  type Caller = 'unauth' | 'reviewer' | 'officer' | 'administrator';

  const cookieFor = (caller: Caller): string | null => {
    if (caller === 'administrator') return adminUser.cookie;
    if (caller === 'officer') return officerUser.cookie;
    if (caller === 'reviewer') return reviewerUser.cookie;
    return null;
  };

  async function expectStatus(
    method: 'get' | 'post' | 'patch',
    endpoint: string,
    caller: Caller,
    expectedStatus: number,
    configure?: (req: request.Test) => request.Test,
  ) {
    let req = request(server)[method](endpoint);
    if (method !== 'get') {
      req = req.set('Origin', baseUrl);
    }
    const cookie = cookieFor(caller);
    if (cookie) {
      req = req.set('Cookie', cookie);
    }
    if (configure) {
      req = configure(req);
    }
    const res = await req;
    assert.equal(
      res.status,
      expectedStatus,
      `${method.toUpperCase()} ${endpoint} as ${caller} expected ${expectedStatus}, got ${res.status} (${JSON.stringify(res.body)})`,
    );
    return res;
  }

  // Public health & auth status endpoints
  for (const caller of ['unauth', 'reviewer', 'officer', 'administrator'] as const) {
    await expectStatus('get', '/api/health', caller, 200);
    await expectStatus('get', '/api/auth/status', caller, 200);
    await expectStatus('post', '/api/auth/bootstrap-admin', caller, 403, (r) =>
      r.send({
        email: `matrix-boot-${caller}-${runTag}@bhoomi.test`,
        fullName: 'Blocked Bootstrap',
        password: 'AdminPassword123!',
      }),
    );
  }

  // Standard authenticated read endpoints (all active roles permitted; unauth -> 401)
  const allRoleReadEndpoints = [
    '/api/auth/me',
    '/api/documents',
    `/api/documents/${seededDocId}/status`,
    `/api/documents/${seededDocId}/file?variant=original`,
    '/api/dashboard',
    '/api/records',
    `/api/records/${seededCompleteRecordId}`,
    '/api/verification/queue',
    '/api/audit-logs',
    '/api/settings',
    '/api/ml/status',
  ];

  for (const endpoint of allRoleReadEndpoints) {
    await expectStatus('get', endpoint, 'unauth', 401);
    for (const role of ['reviewer', 'officer', 'administrator'] as const) {
      const res = await expectStatus('get', endpoint, role, 200);
      if (endpoint === '/api/audit-logs') {
        assert.equal(
          res.body.scope,
          role === 'administrator' ? 'system_wide' : 'record_operations',
        );
      }
    }
  }

  // Upload & sample intake: require administrator | officer -> reviewer gets 403
  const validUploadPayload = Buffer.from(
    `Owner Name: Role Matrix Holder\nSurvey Number: 901/C\nArea: 1.0 hectares\nVillage: GramMatrix`,
    'utf-8',
  );
  await expectStatus('post', '/api/documents/upload', 'unauth', 401);
  await expectStatus('post', '/api/documents/upload', 'reviewer', 403, (r) =>
    r.attach('files', validUploadPayload, { filename: 'reviewer-denied.txt', contentType: 'text/plain' }),
  );
  await expectStatus('post', '/api/documents/upload', 'officer', 202, (r) =>
    r.attach('files', validUploadPayload, { filename: 'officer-ok.txt', contentType: 'text/plain' }),
  );
  await expectStatus('post', '/api/documents/upload', 'administrator', 202, (r) =>
    r.attach('files', validUploadPayload, { filename: 'admin-ok.txt', contentType: 'text/plain' }),
  );

  await expectStatus('post', '/api/documents/load-samples', 'unauth', 401);
  await expectStatus('post', '/api/documents/load-samples', 'reviewer', 403);
  await expectStatus('post', '/api/documents/load-samples', 'officer', 201);

  // Record correction & verification decisions: require administrator | officer | reviewer
  await expectStatus('patch', `/api/records/${seededCompleteRecordId}`, 'unauth', 401);
  for (const role of ['reviewer', 'officer', 'administrator'] as const) {
    await expectStatus('patch', `/api/records/${seededCompleteRecordId}`, role, 200, (r) =>
      r.send({ fields: { tehsil: `Tehsil-${role}` }, notes: `Matrix check by ${role}` }),
    );
  }

  await expectStatus('post', `/api/records/${seededCompleteRecordId}/verify`, 'unauth', 401);
  for (const role of ['reviewer', 'officer', 'administrator'] as const) {
    await expectStatus('post', `/api/records/${seededCompleteRecordId}/verify`, role, 200, (r) =>
      r.send({ decision: 'in_review', notes: `Matrix review by ${role}` }),
    );
  }

  // Administrator-only endpoints: officer & reviewer MUST receive 403
  await expectStatus('get', '/api/users', 'unauth', 401);
  await expectStatus('get', '/api/users', 'reviewer', 403);
  await expectStatus('get', '/api/users', 'officer', 403);
  await expectStatus('get', '/api/users', 'administrator', 200);

  await expectStatus('post', '/api/users', 'unauth', 401);
  await expectStatus('post', '/api/users', 'reviewer', 403, (r) =>
    r.send({
      email: `denied-rev-${runTag}@bhoomi.test`,
      fullName: 'Denied Create',
      password: 'Password123!',
      role: 'officer',
    }),
  );
  await expectStatus('post', '/api/users', 'officer', 403, (r) =>
    r.send({
      email: `denied-off-${runTag}@bhoomi.test`,
      fullName: 'Denied Create',
      password: 'Password123!',
      role: 'officer',
    }),
  );
  const createdByAdmin = await expectStatus('post', '/api/users', 'administrator', 201, (r) =>
    r.send({
      email: `matrix-created-${runTag}@bhoomi.test`,
      fullName: 'Matrix Created User',
      password: 'Password123!',
      role: 'officer',
    }),
  );

  const targetUserId = createdByAdmin.body.user.id as number;
  await expectStatus('patch', `/api/users/${targetUserId}`, 'unauth', 401);
  await expectStatus('patch', `/api/users/${targetUserId}`, 'reviewer', 403, (r) =>
    r.send({ department: 'Tampered' }),
  );
  await expectStatus('patch', `/api/users/${targetUserId}`, 'officer', 403, (r) =>
    r.send({ department: 'Tampered' }),
  );
  await expectStatus('patch', `/api/users/${targetUserId}`, 'administrator', 200, (r) =>
    r.send({ department: 'Updated Matrix Office' }),
  );

  const currentSettingsRes = await request(server)
    .get('/api/settings')
    .set('Cookie', adminUser.cookie)
    .expect(200);
  const settingsPayload = currentSettingsRes.body.settings;

  await expectStatus('patch', '/api/settings', 'unauth', 401);
  await expectStatus('patch', '/api/settings', 'reviewer', 403, (r) => r.send(settingsPayload));
  await expectStatus('patch', '/api/settings', 'officer', 403, (r) => r.send(settingsPayload));
  await expectStatus('patch', '/api/settings', 'administrator', 200, (r) => r.send(settingsPayload));

  await expectStatus('post', '/api/ml/retrain', 'unauth', 401);
  await expectStatus('post', '/api/ml/retrain', 'reviewer', 403);
  await expectStatus('post', '/api/ml/retrain', 'officer', 403);
  await expectStatus('post', '/api/ml/retrain', 'administrator', 200);

  await expectStatus('get', '/api/ml/export-dataset', 'unauth', 401);
  await expectStatus('get', '/api/ml/export-dataset', 'reviewer', 403);
  await expectStatus('get', '/api/ml/export-dataset', 'officer', 403);
  await expectStatus('get', '/api/ml/export-dataset', 'administrator', 200);

  // Password change & logout auth guards (401 unauth; valid roles 401 on wrong current pw / 200 on valid)
  await expectStatus('post', '/api/auth/change-password', 'unauth', 401);
  await expectStatus('post', '/api/auth/logout', 'unauth', 401);
  await expectStatus('post', '/api/auth/change-password', 'reviewer', 401, (r) =>
    r.send({ currentPassword: 'WrongCurrentPassword!', newPassword: 'NewPassword123!' }),
  );
  await expectStatus('post', '/api/auth/logout', 'reviewer', 200);
});
