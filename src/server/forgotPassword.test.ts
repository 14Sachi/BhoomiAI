import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import { eq } from 'drizzle-orm';
import express from 'express';
import {
  createMigratedPGlitePool,
  type PGlitePoolAdapter,
} from './testPostgresHelper.ts';

let pgPool: PGlitePoolAdapter;
let server: http.Server;
let baseUrl = '';
let dbMod: typeof import('../db/index.ts');
let schema: typeof import('../db/schema.ts');
let authMod: typeof import('./authService.ts');
let rateLimitMod: typeof import('./services/postgresRateLimitStore.ts');

before(async () => {
  pgPool = await createMigratedPGlitePool();
  const [dbModule, schemaModule, authModule, routesModule, rlModule] = await Promise.all([
    import('../db/index.ts'),
    import('../db/schema.ts'),
    import('./authService.ts'),
    import('./routes.ts'),
    import('./services/postgresRateLimitStore.ts'),
  ]);
  dbMod = dbModule;
  schema = schemaModule;
  authMod = authModule;
  rateLimitMod = rlModule;

  const app = express();
  app.use(express.json());
  app.use('/api', routesModule.createApiRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  rateLimitMod.shutdownRateLimitStores();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pgPool.end();
});

test('POST /api/auth/reset-password fails closed without BHOOMI_ADMIN_PASSCODE', async () => {
  const prev = process.env['BHOOMI_ADMIN_PASSCODE'];
  delete process.env['BHOOMI_ADMIN_PASSCODE'];
  try {
    const res = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@bhoomi.test',
        adminPasscode: 'anything',
        newPassword: 'NewStrongPassword!1',
      }),
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /BHOOMI_ADMIN_PASSCODE/);
  } finally {
    if (prev === undefined) delete process.env['BHOOMI_ADMIN_PASSCODE'];
    else process.env['BHOOMI_ADMIN_PASSCODE'] = prev;
  }
});

test('POST /api/auth/reset-password rejects invalid passcode, unknown email, and Google accounts uniformly; resets local user and revokes old session', async () => {
  const prev = process.env['BHOOMI_ADMIN_PASSCODE'];
  const passcode = 'RecoveryPasscode!2026';
  process.env['BHOOMI_ADMIN_PASSCODE'] = passcode;

  try {
    const oldPassword = 'OldAdminPassword!1';
    const newPassword = 'NewAdminPassword!2';
    const [localUser] = await dbMod.db
      .insert(schema.users)
      .values({
        uid: 'local_reset_test_admin',
        email: 'reset-admin@bhoomi.test',
        fullName: 'Reset Test Admin',
        role: 'administrator',
        department: 'Recovery Test',
        passwordHash: await authMod.hashPassword(oldPassword),
        authProvider: 'local',
        isActive: true,
      })
      .returning();

    await dbMod.db.insert(schema.users).values({
      uid: 'google_reset_test_user',
      email: 'reset-google@bhoomi.test',
      fullName: 'Reset Google User',
      role: 'reviewer',
      department: 'Recovery Test',
      authProvider: 'google',
      isActive: true,
    });

    const oldToken = authMod.createSessionToken({
      id: localUser.id,
      uid: localUser.uid,
      role: 'administrator',
      tokenVersion: localUser.tokenVersion,
    });

    // Wrong passcode
    const wrongPassRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'reset-admin@bhoomi.test',
        adminPasscode: 'wrong-passcode',
        newPassword,
      }),
    });
    assert.equal(wrongPassRes.status, 401);
    const wrongPassBody = (await wrongPassRes.json()) as { error: string };

    // Unknown email with valid passcode -> identical 401 error
    const unknownRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'missing@bhoomi.test',
        adminPasscode: passcode,
        newPassword,
      }),
    });
    assert.equal(unknownRes.status, 401);
    const unknownBody = (await unknownRes.json()) as { error: string };
    assert.equal(unknownBody.error, wrongPassBody.error);

    // Google account with valid passcode -> identical 401 error
    const googleRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'reset-google@bhoomi.test',
        adminPasscode: passcode,
        newPassword,
      }),
    });
    assert.equal(googleRes.status, 401);
    const googleBody = (await googleRes.json()) as { error: string };
    assert.equal(googleBody.error, wrongPassBody.error);

    // Valid reset for local admin
    const okRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'RESET-ADMIN@bhoomi.test',
        adminPasscode: passcode,
        newPassword,
      }),
    });
    assert.equal(okRes.status, 200);

    // Previous session token must be revoked (tokenVersion incremented)
    const meOldRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `${authMod.SESSION_COOKIE_NAME}=${oldToken}` },
    });
    assert.equal(meOldRes.status, 401);

    // Old password rejected, new password accepted
    const oldLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'reset-admin@bhoomi.test', password: oldPassword }),
    });
    assert.equal(oldLoginRes.status, 401);

    const newLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'reset-admin@bhoomi.test', password: newPassword }),
    });
    assert.equal(newLoginRes.status, 200);

    // Audit log recorded without leaking secrets
    const auditRows = await dbMod.db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.action, 'password_reset'));
    assert.equal(auditRows.length, 1);
    const detailsText = JSON.stringify(auditRows[0].details ?? {});
    assert.equal(detailsText.includes(passcode), false);
    assert.equal(detailsText.includes(newPassword), false);
    assert.equal(detailsText.includes(oldPassword), false);
  } finally {
    if (prev === undefined) delete process.env['BHOOMI_ADMIN_PASSCODE'];
    else process.env['BHOOMI_ADMIN_PASSCODE'] = prev;
  }
});
