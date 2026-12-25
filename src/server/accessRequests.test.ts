import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import express, { type Express } from 'express';
import request from 'supertest';
import {
  createMigratedPGlitePool,
  type PGlitePoolAdapter,
} from './testPostgresHelper.ts';

type SchemaModule = typeof import('../db/schema.ts');
type DbModule = typeof import('../db/index.ts');
type AuthServiceModule = typeof import('./authService.ts');
type AuthWorkflowModule = typeof import('./services/authWorkflowService.ts');
type StorageModule = typeof import('../storage/storageProvider.ts');
type RoutesModule = typeof import('./routes.ts');
type ServerModule = typeof import('../../server.ts');
type QueueModule = typeof import('./queue/index.ts');
type RateLimitStoreModule = typeof import('./services/postgresRateLimitStore.ts');

let pgPool: PGlitePoolAdapter;
let schema: SchemaModule;
let dbMod: DbModule;
let authMod: AuthServiceModule;
let authWorkflowMod: AuthWorkflowModule;
let storageMod: StorageModule;
let routesMod: RoutesModule;
let serverMod: ServerModule;
let queueMod: QueueModule;
let rateLimitStoreMod: RateLimitStoreModule;
let docQueue: InstanceType<QueueModule['DocumentQueue']>;

let app: Express;
let server: http.Server;
let baseUrl = '';
let tempStorageDir = '';

const runTag = crypto.randomBytes(4).toString('hex');

let adminUser: { id: number; email: string; password: string; cookie: string };
let officerUser: { id: number; email: string; password: string; cookie: string };
let reviewerUser: { id: number; email: string; password: string; cookie: string };

function extractSessionCookiePair(
  setCookieHeaders: string[] | string | undefined,
  cookieName: string,
): string {
  const list = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : setCookieHeaders
      ? [setCookieHeaders]
      : [];
  const full = list.find((header) => header.startsWith(`${cookieName}=`));
  assert.ok(full, `Expected Set-Cookie header for ${cookieName}`);
  return full.split(';')[0];
}

async function loginCookie(email: string, password: string): Promise<string> {
  const res = await request(server)
    .post('/api/auth/login')
    .set('Origin', baseUrl)
    .send({ email, password })
    .expect(200);
  return extractSessionCookiePair(res.headers['set-cookie'], authMod.SESSION_COOKIE_NAME);
}

async function resetAccessRequestRateLimits(): Promise<void> {
  await dbMod.db.execute(sql`DELETE FROM rate_limits WHERE key LIKE 'access_request_ip:%'`);
}

before(async () => {
  pgPool = await createMigratedPGlitePool();

  [
    schema,
    dbMod,
    authMod,
    authWorkflowMod,
    storageMod,
    routesMod,
    serverMod,
    queueMod,
    rateLimitStoreMod,
  ] = await Promise.all([
    import('../db/schema.ts'),
    import('../db/index.ts'),
    import('./authService.ts'),
    import('./services/authWorkflowService.ts'),
    import('../storage/storageProvider.ts'),
    import('./routes.ts'),
    import('../../server.ts'),
    import('./queue/index.ts'),
    import('./services/postgresRateLimitStore.ts'),
  ]);

  tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-access-requests-'));
  const storage = new storageMod.LocalDiskStorageProvider(tempStorageDir);
  docQueue = new queueMod.DocumentQueue({
    pglite: pgPool.pglite,
    runExclusive: (fn) => pgPool.runExclusive(fn),
    storage,
    concurrency: 1,
    retryLimit: 1,
    retryDelay: 0,
    pollingIntervalSeconds: 0.5,
  });
  await docQueue.start({ startWorker: false });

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

  // Seed active admin, officer, and reviewer accounts
  const adminEmail = `admin-${runTag}@revenue.gov.in`;
  const adminPassword = `AdminPass!${runTag}`;
  const officerEmail = `officer-${runTag}@revenue.gov.in`;
  const officerPassword = `OfficerPass!${runTag}`;
  const reviewerEmail = `reviewer-${runTag}@revenue.gov.in`;
  const reviewerPassword = `ReviewerPass!${runTag}`;

  const [adminHash, officerHash, reviewerHash] = await Promise.all([
    authMod.hashPassword(adminPassword),
    authMod.hashPassword(officerPassword),
    authMod.hashPassword(reviewerPassword),
  ]);

  const inserted = await dbMod.db
    .insert(schema.users)
    .values([
      {
        uid: `admin-${runTag}`,
        email: adminEmail,
        fullName: 'Initial Admin',
        role: 'administrator',
        department: 'District HQ',
        authProvider: 'local',
        passwordHash: adminHash,
        isActive: true,
      },
      {
        uid: `officer-${runTag}`,
        email: officerEmail,
        fullName: 'Existing Officer',
        role: 'officer',
        department: 'Tehsil Office',
        authProvider: 'local',
        passwordHash: officerHash,
        isActive: true,
      },
      {
        uid: `reviewer-${runTag}`,
        email: reviewerEmail,
        fullName: 'Existing Reviewer',
        role: 'reviewer',
        department: 'Audit Wing',
        authProvider: 'local',
        passwordHash: reviewerHash,
        isActive: true,
      },
    ])
    .returning();

  adminUser = {
    id: inserted[0].id,
    email: adminEmail,
    password: adminPassword,
    cookie: await loginCookie(adminEmail, adminPassword),
  };
  officerUser = {
    id: inserted[1].id,
    email: officerEmail,
    password: officerPassword,
    cookie: await loginCookie(officerEmail, officerPassword),
  };
  reviewerUser = {
    id: inserted[2].id,
    email: reviewerEmail,
    password: reviewerPassword,
    cookie: await loginCookie(reviewerEmail, reviewerPassword),
  };
});

after(async () => {
  rateLimitStoreMod?.shutdownRateLimitStores?.();
  await docQueue?.stop();
  await new Promise<void>((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
  await pgPool?.end();
  if (tempStorageDir) {
    await fs.rm(tempStorageDir, { recursive: true, force: true });
  }
});

test('POST /api/auth/request-access rejects any role field or extra fields and inserts no row', async () => {
  await resetAccessRequestRateLimits();

  const attemptEmail = `bad-role-${runTag}@revenue.gov.in`;
  const adminRoleRes = await request(server)
    .post('/api/auth/request-access')
    .set('Origin', baseUrl)
    .send({
      name: 'Role Escalator',
      email: attemptEmail,
      department: 'District Office',
      password: 'StrongPassword123',
      role: 'administrator',
    })
    .expect(400);
  assert.match(adminRoleRes.body.error, /role/i);

  const officerRoleRes = await request(server)
    .post('/api/auth/request-access')
    .set('Origin', baseUrl)
    .send({
      name: 'Role Picker',
      email: attemptEmail,
      department: 'District Office',
      password: 'StrongPassword123',
      role: 'officer',
    })
    .expect(400);
  assert.match(officerRoleRes.body.error, /role/i);

  await request(server)
    .post('/api/auth/request-access')
    .set('Origin', baseUrl)
    .send({
      name: 'Extra Field User',
      email: attemptEmail,
      department: 'District Office',
      password: 'StrongPassword123',
      isActive: true,
    })
    .expect(400);

  const rows = await dbMod.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, attemptEmail));
  assert.equal(rows.length, 0);
});

test('access request creates inactive pending user, returns identical neutral 202 for new & existing emails, and blocks login & protected routes', async () => {
  await resetAccessRequestRateLimits();

  const reqEmail = `new-officer-${runTag}@revenue.gov.in`;
  const reqPassword = `PendingPass!${runTag}`;

  const createRes = await request(server)
    .post('/api/auth/request-access')
    .set('Origin', baseUrl)
    .send({
      name: 'Asha Kulkarni',
      email: reqEmail,
      department: 'Nagpur Tehsil Office',
      password: reqPassword,
    })
    .expect(202);

  assert.deepEqual(createRes.body, {
    ok: true,
    message: authWorkflowMod.ACCESS_REQUEST_NEUTRAL_MESSAGE,
  });
  assert.equal(createRes.headers['set-cookie'], undefined);

  // Duplicate pending email returns exact same neutral 202
  const dupPendingRes = await request(server)
    .post('/api/auth/request-access')
    .set('Origin', baseUrl)
    .send({
      name: 'Asha Kulkarni Duplicate',
      email: reqEmail.toUpperCase(),
      department: 'Other Office',
      password: 'DifferentPassword999',
    })
    .expect(202);
  assert.deepEqual(dupPendingRes.body, createRes.body);

  // Existing active admin email returns exact same neutral 202 and stays untouched
  const dupAdminRes = await request(server)
    .post('/api/auth/request-access')
    .set('Origin', baseUrl)
    .send({
      name: 'Spoof Admin',
      email: adminUser.email,
      department: 'Fake Dept',
      password: 'AttackerPassword999',
    })
    .expect(202);
  assert.deepEqual(dupAdminRes.body, createRes.body);

  // Admin account remains active with original role & password
  const [adminRow] = await dbMod.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, adminUser.email));
  assert.equal(adminRow.role, 'administrator');
  assert.equal(adminRow.isActive, true);
  assert.equal(await authMod.verifyPassword(adminUser.password, adminRow.passwordHash!), true);

  // Verify stored pending row has no usable role and is inactive
  const [pendingRow] = await dbMod.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, reqEmail));
  assert.ok(pendingRow, 'Pending user row should exist');
  assert.equal(pendingRow.role, authMod.PENDING_USER_ROLE);
  assert.equal(pendingRow.isActive, false);
  assert.equal(pendingRow.fullName, 'Asha Kulkarni');
  assert.equal(pendingRow.department, 'Nagpur Tehsil Office');
  assert.notEqual(pendingRow.passwordHash, reqPassword);

  // Cannot sign in before approval and gets clear pending approval message
  const loginRes = await request(server)
    .post('/api/auth/login')
    .set('Origin', baseUrl)
    .send({ email: reqEmail, password: reqPassword })
    .expect(403);
  assert.equal(loginRes.body.code, 'PENDING_APPROVAL');
  assert.match(loginRes.body.error, /pending administrator approval/i);
  assert.equal(loginRes.headers['set-cookie'], undefined);

  // Even with a minted HMAC session cookie, pending user cannot reach any protected route
  const forgedToken = authMod.createSessionToken({
    id: pendingRow.id,
    uid: pendingRow.uid,
    role: authMod.PENDING_USER_ROLE as unknown as 'officer',
    tokenVersion: pendingRow.tokenVersion,
  });
  const pendingCookie = `${authMod.SESSION_COOKIE_NAME}=${forgedToken}`;

  for (const protectedPath of [
    '/api/auth/me',
    '/api/records',
    '/api/documents',
    '/api/settings',
    '/api/users',
    '/api/users/pending',
  ]) {
    await request(server).get(protectedPath).set('Cookie', pendingCookie).expect(401);
  }
});

test('non-administrators cannot view, approve, or reject pending requests', async () => {
  const [pending] = await dbMod.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.role, authMod.PENDING_USER_ROLE));
  assert.ok(pending);

  // Unauthenticated -> 401
  await request(server).get('/api/users/pending').expect(401);
  await request(server)
    .post(`/api/users/pending/${pending.id}/approve`)
    .set('Origin', baseUrl)
    .send({ role: 'officer' })
    .expect(401);
  await request(server)
    .delete(`/api/users/pending/${pending.id}`)
    .set('Origin', baseUrl)
    .expect(401);

  // Officer and Reviewer -> 403
  for (const actorCookie of [officerUser.cookie, reviewerUser.cookie]) {
    await request(server).get('/api/users/pending').set('Cookie', actorCookie).expect(403);
    await request(server)
      .post(`/api/users/pending/${pending.id}/approve`)
      .set('Cookie', actorCookie)
      .set('Origin', baseUrl)
      .send({ role: 'officer' })
      .expect(403);
    await request(server)
      .delete(`/api/users/pending/${pending.id}`)
      .set('Cookie', actorCookie)
      .set('Origin', baseUrl)
      .expect(403);
  }
});

test('admin cannot grant administrator role through pending approval or PATCH /api/users/:id bypass', async () => {
  await resetAccessRequestRateLimits();

  const [pending] = await dbMod.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.role, authMod.PENDING_USER_ROLE));
  assert.ok(pending);

  // Pending request appears in /api/users/pending (without passwordHash) and NOT in /api/users
  const listRes = await request(server)
    .get('/api/users/pending')
    .set('Cookie', adminUser.cookie)
    .expect(200);
  const found = listRes.body.requests.find((r: { id: number }) => r.id === pending.id);
  assert.ok(found, 'Expected pending request in /api/users/pending');
  assert.equal(found.fullName, 'Asha Kulkarni');
  assert.equal(found.department, 'Nagpur Tehsil Office');
  assert.ok(found.createdAt);
  assert.equal('passwordHash' in found, false);

  const usersRes = await request(server)
    .get('/api/users')
    .set('Cookie', adminUser.cookie)
    .expect(200);
  assert.equal(
    usersRes.body.users.some((u: { id: number }) => u.id === pending.id),
    false,
    'Pending user must not appear in active /api/users list',
  );

  // Approve as administrator rejected -> 400
  await request(server)
    .post(`/api/users/pending/${pending.id}/approve`)
    .set('Cookie', adminUser.cookie)
    .set('Origin', baseUrl)
    .send({ role: 'administrator' })
    .expect(400);

  // Approve with unknown role rejected -> 400
  await request(server)
    .post(`/api/users/pending/${pending.id}/approve`)
    .set('Cookie', adminUser.cookie)
    .set('Origin', baseUrl)
    .send({ role: 'pending' })
    .expect(400);

  // PATCH /api/users/:id cannot bypass pending workflow to grant administrator -> 400
  const bypassRes = await request(server)
    .patch(`/api/users/${pending.id}`)
    .set('Cookie', adminUser.cookie)
    .set('Origin', baseUrl)
    .send({ role: 'administrator', isActive: true })
    .expect(400);
  assert.match(bypassRes.body.error, /pending/i);

  // Confirm row remained pending and inactive
  const [stillPending] = await dbMod.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, pending.id));
  assert.equal(stillPending.role, authMod.PENDING_USER_ROLE);
  assert.equal(stillPending.isActive, false);
});

test('approval grants only the chosen role (officer / reviewer), logs audit entries, and admin promotion remains separate', async () => {
  await resetAccessRequestRateLimits();

  // Approve Asha as officer
  const [ashaPending] = await dbMod.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, `new-officer-${runTag}@revenue.gov.in`));
  assert.ok(ashaPending);

  const approveOfficerRes = await request(server)
    .post(`/api/users/pending/${ashaPending.id}/approve`)
    .set('Cookie', adminUser.cookie)
    .set('Origin', baseUrl)
    .send({ role: 'officer' })
    .expect(200);
  assert.equal(approveOfficerRes.body.user.role, 'officer');
  assert.equal(approveOfficerRes.body.user.isActive, true);

  const ashaCookie = await loginCookie(
    `new-officer-${runTag}@revenue.gov.in`,
    `PendingPass!${runTag}`,
  );
  // Officer can access /api/records but NOT /api/users or /api/users/pending
  await request(server).get('/api/records').set('Cookie', ashaCookie).expect(200);
  await request(server).get('/api/users').set('Cookie', ashaCookie).expect(403);
  await request(server).get('/api/users/pending').set('Cookie', ashaCookie).expect(403);

  // Submit and approve a second requester as reviewer
  const reviewerReqEmail = `new-reviewer-${runTag}@revenue.gov.in`;
  const reviewerReqPass = `RevPass!${runTag}`;
  await request(server)
    .post('/api/auth/request-access')
    .set('Origin', baseUrl)
    .send({
      name: 'Rohan Joshi',
      email: reviewerReqEmail,
      department: 'Pune Audit Division',
      password: reviewerReqPass,
    })
    .expect(202);

  const [rohanPending] = await dbMod.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, reviewerReqEmail));
  assert.ok(rohanPending);

  const approveReviewerRes = await request(server)
    .post(`/api/users/pending/${rohanPending.id}/approve`)
    .set('Cookie', adminUser.cookie)
    .set('Origin', baseUrl)
    .send({ role: 'reviewer' })
    .expect(200);
  assert.equal(approveReviewerRes.body.user.role, 'reviewer');
  assert.equal(approveReviewerRes.body.user.isActive, true);

  const rohanCookie = await loginCookie(reviewerReqEmail, reviewerReqPass);
  await request(server).get('/api/records').set('Cookie', rohanCookie).expect(200);
  // Reviewer cannot upload or access admin routes
  await request(server)
    .post('/api/documents/upload')
    .set('Cookie', rohanCookie)
    .set('Origin', baseUrl)
    .expect(403);
  await request(server).get('/api/users').set('Cookie', rohanCookie).expect(403);

  // Verify audit log entries for approvals
  const auditRows = await dbMod.db
    .select()
    .from(schema.auditLogs)
    .where(eq(schema.auditLogs.action, 'access_request_approved'));
  assert.equal(auditRows.length, 2);

  // Separate explicit promotion to administrator still works for already-approved active users
  const promoteRes = await request(server)
    .patch(`/api/users/${ashaPending.id}`)
    .set('Cookie', adminUser.cookie)
    .set('Origin', baseUrl)
    .send({ role: 'administrator' })
    .expect(200);
  assert.equal(promoteRes.body.user.role, 'administrator');
});

test('reject deletes the pending request, writes audit log, and never deletes active users', async () => {
  await resetAccessRequestRateLimits();

  const rejectEmail = `reject-me-${runTag}@revenue.gov.in`;
  await request(server)
    .post('/api/auth/request-access')
    .set('Origin', baseUrl)
    .send({
      name: 'Temp Applicant',
      email: rejectEmail,
      department: 'Thane Branch',
      password: `TempPass!${runTag}`,
    })
    .expect(202);

  const [pendingRow] = await dbMod.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, rejectEmail));
  assert.ok(pendingRow);

  // Cannot delete an active user through pending reject endpoint
  await request(server)
    .delete(`/api/users/pending/${officerUser.id}`)
    .set('Cookie', adminUser.cookie)
    .set('Origin', baseUrl)
    .expect(404);

  const delRes = await request(server)
    .delete(`/api/users/pending/${pendingRow.id}`)
    .set('Cookie', adminUser.cookie)
    .set('Origin', baseUrl)
    .expect(200);
  assert.deepEqual(delRes.body, { ok: true, id: pendingRow.id });

  const afterDel = await dbMod.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, pendingRow.id));
  assert.equal(afterDel.length, 0);

  const rejectAudits = await dbMod.db
    .select()
    .from(schema.auditLogs)
    .where(eq(schema.auditLogs.action, 'access_request_rejected'));
  assert.equal(rejectAudits.length, 1);
  assert.equal(rejectAudits[0].entityId, pendingRow.id);
});

test('POST /api/auth/request-access rate limits per IP and returns 429 after 5 requests', async () => {
  await resetAccessRequestRateLimits();

  for (let i = 1; i <= 5; i += 1) {
    await request(server)
      .post('/api/auth/request-access')
      .set('Origin', baseUrl)
      .send({
        name: `Rate Limit Applicant ${i}`,
        email: `ratelimit-${i}-${runTag}@revenue.gov.in`,
        department: 'Rate Test Office',
        password: 'ValidPassword123!',
      })
      .expect(202);
  }

  const limitedRes = await request(server)
    .post('/api/auth/request-access')
    .set('Origin', baseUrl)
    .send({
      name: 'Rate Limit Applicant 6',
      email: `ratelimit-6-${runTag}@revenue.gov.in`,
      department: 'Rate Test Office',
      password: 'ValidPassword123!',
    })
    .expect(429);
  assert.match(limitedRes.body.error, /too many requests/i);
});
