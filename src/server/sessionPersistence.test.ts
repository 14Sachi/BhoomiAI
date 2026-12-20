import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import {
  clearSessionCookie,
  resetDevSessionSecretCache,
  resolveSessionSecret,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  shouldUseSecureSessionCookie,
} from './authService.ts';

const TSX_BIN = path.resolve(
  process.cwd(),
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsx.cmd' : 'tsx',
);
const AUTH_SERVICE_URL = new URL('./authService.ts', import.meta.url).href;

function runInFreshProcess(code: string, cwd: string, envOverrides: Record<string, string | undefined> = {}): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['SESSION_SECRET'];
  delete env['NODE_ENV'];
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return execFileSync(TSX_BIN, ['-e', code], {
    cwd,
    env,
    encoding: 'utf-8',
  }).trim();
}

test('resolveSessionSecret persists 32-byte dev secret (0600), logs warning once, and reuses across restarts', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-dev-secret-'));
  const secretFile = path.join(tempDir, '.data', 'dev-session-secret');

  try {
    resetDevSessionSecretCache();
    const warningsBoot1: string[] = [];
    const secret1 = resolveSessionSecret(
      { NODE_ENV: 'development' },
      { secretFilePath: secretFile, warn: (msg) => warningsBoot1.push(msg) },
    );
    assert.match(secret1, /^[0-9a-f]{64}$/);
    assert.equal(warningsBoot1.length, 1);
    assert.match(warningsBoot1[0], /SESSION_SECRET/);

    // Repeated call in same process returns cached secret without logging again
    const secret1Again = resolveSessionSecret(
      { NODE_ENV: 'development' },
      { secretFilePath: secretFile, warn: (msg) => warningsBoot1.push(msg) },
    );
    assert.equal(secret1Again, secret1);
    assert.equal(warningsBoot1.length, 1);

    // Check strict permissions on POSIX
    if (process.platform !== 'win32') {
      const stat = await fs.stat(secretFile);
      assert.equal(stat.mode & 0o777, 0o600);
    }

    // Simulate process restart: clear in-memory cache, reuse same file
    resetDevSessionSecretCache();
    const warningsBoot2: string[] = [];
    const secret2 = resolveSessionSecret(
      { NODE_ENV: 'development' },
      { secretFilePath: secretFile, warn: (msg) => warningsBoot2.push(msg) },
    );
    assert.equal(secret2, secret1);
    assert.equal(warningsBoot2.length, 1);

    // Production mode still throws when SESSION_SECRET is unset or too short
    assert.throws(
      () => resolveSessionSecret({ NODE_ENV: 'production' }, { secretFilePath: secretFile }),
      /SESSION_SECRET/,
    );
    assert.throws(
      () =>
        resolveSessionSecret(
          { NODE_ENV: 'production', SESSION_SECRET: 'too-short' },
          { secretFilePath: secretFile },
        ),
      /32 characters/,
    );
  } finally {
    resetDevSessionSecretCache();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('session token survives a real dev process restart and is rejected after deleting .data/dev-session-secret', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-restart-proc-'));
  const secretFile = path.join(tempDir, '.data', 'dev-session-secret');

  try {
    // Process 1: create token with persisted dev secret
    const token = runInFreshProcess(
      `
      import(${JSON.stringify(AUTH_SERVICE_URL)}).then((m) => {
        const tok = m.createSessionToken({ id: 42, uid: 'u42', role: 'administrator', tokenVersion: 0 });
        process.stdout.write(tok);
      });
      `,
      tempDir,
      { NODE_ENV: 'development' },
    );
    assert.ok(token.startsWith('bhoomi.'));

    // Ensure secret file was created inside tempDir/.data/dev-session-secret
    const fileContents = (await fs.readFile(secretFile, 'utf-8')).trim();
    assert.match(fileContents, /^[0-9a-f]{64}$/);

    // Process 2 (simulated restart): same secret file -> token still accepted
    const verifiedJson = runInFreshProcess(
      `
      import(${JSON.stringify(AUTH_SERVICE_URL)}).then((m) => {
        const payload = m.verifySessionToken(${JSON.stringify(token)});
        process.stdout.write(JSON.stringify(payload));
      });
      `,
      tempDir,
      { NODE_ENV: 'development' },
    );
    const parsed = JSON.parse(verifiedJson) as { userId: number; role: string } | null;
    assert.ok(parsed);
    assert.equal(parsed.userId, 42);
    assert.equal(parsed.role, 'administrator');

    // Delete persisted dev secret and simulate Process 3 -> old token rejected
    await fs.unlink(secretFile);
    const rejectedJson = runInFreshProcess(
      `
      import(${JSON.stringify(AUTH_SERVICE_URL)}).then((m) => {
        const payload = m.verifySessionToken(${JSON.stringify(token)});
        process.stdout.write(JSON.stringify(payload));
      });
      `,
      tempDir,
      { NODE_ENV: 'development' },
    );
    assert.equal(rejectedJson, 'null');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('shouldUseSecureSessionCookie and Express Set-Cookie enforce Secure in prod/HTTPS and omit only on dev HTTP', async () => {
  // Pure matrix
  assert.equal(shouldUseSecureSessionCookie({ secure: false, protocol: 'http' }, { NODE_ENV: 'production' }), true);
  assert.equal(shouldUseSecureSessionCookie({ secure: true, protocol: 'https' }, { NODE_ENV: 'production' }), true);
  assert.equal(shouldUseSecureSessionCookie({ secure: true, protocol: 'https' }, { NODE_ENV: 'development' }), true);
  assert.equal(shouldUseSecureSessionCookie({ secure: false, protocol: 'https' }, { NODE_ENV: 'development' }), true);
  assert.equal(shouldUseSecureSessionCookie({ secure: false, protocol: 'http' }, { NODE_ENV: 'development' }), false);
  assert.equal(shouldUseSecureSessionCookie(undefined, { NODE_ENV: 'development' }), true);

  const prevNodeEnv = process.env['NODE_ENV'];
  const prevSecret = process.env['SESSION_SECRET'];
  const testUser = { id: 1, uid: 'u1', role: 'officer' as const, tokenVersion: 0 };

  const makeApp = (trustProxy: boolean) => {
    const app = express();
    if (trustProxy) app.set('trust proxy', 1);
    app.post('/set', (req, res) => {
      setSessionCookie(res, testUser, req);
      res.json({ ok: true });
    });
    app.post('/clear', (req, res) => {
      clearSessionCookie(res, req);
      res.json({ ok: true });
    });
    return app;
  };

  const withServer = async (app: express.Express, fn: (url: string) => Promise<void>) => {
    const srv = http.createServer(app);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const { port } = srv.address() as AddressInfo;
    try {
      await fn(`http://127.0.0.1:${port}`);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  };

  try {
    process.env['SESSION_SECRET'] = 'x'.repeat(32);

    // 1. Development + plain HTTP (no trust proxy): no Secure; keeps HttpOnly & SameSite=Strict
    process.env['NODE_ENV'] = 'development';
    await withServer(makeApp(false), async (url) => {
      const setRes = await fetch(`${url}/set`, { method: 'POST' });
      const setCookie = setRes.headers.get('set-cookie') ?? '';
      assert.ok(setCookie.startsWith(`${SESSION_COOKIE_NAME}=`));
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Strict/i);
      assert.doesNotMatch(setCookie, /;\s*Secure\b/i);

      // Spoofed X-Forwarded-Proto without trust proxy must NOT flip Secure on
      const spoofRes = await fetch(`${url}/set`, {
        method: 'POST',
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      const spoofCookie = spoofRes.headers.get('set-cookie') ?? '';
      assert.doesNotMatch(spoofCookie, /;\s*Secure\b/i);

      const clearRes = await fetch(`${url}/clear`, { method: 'POST' });
      const clearCookie = clearRes.headers.get('set-cookie') ?? '';
      assert.match(clearCookie, /HttpOnly/i);
      assert.match(clearCookie, /SameSite=Strict/i);
      assert.doesNotMatch(clearCookie, /;\s*Secure\b/i);
    });

    // 2. Development + HTTPS behind trusted proxy (trust proxy = 1): Secure MUST be set
    await withServer(makeApp(true), async (url) => {
      const httpsRes = await fetch(`${url}/set`, {
        method: 'POST',
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      const httpsCookie = httpsRes.headers.get('set-cookie') ?? '';
      assert.match(httpsCookie, /HttpOnly/i);
      assert.match(httpsCookie, /SameSite=Strict/i);
      assert.match(httpsCookie, /;\s*Secure\b/i);
    });

    // 3. Production + plain HTTP: Secure MUST still be set
    process.env['NODE_ENV'] = 'production';
    await withServer(makeApp(false), async (url) => {
      const prodRes = await fetch(`${url}/set`, { method: 'POST' });
      const prodCookie = prodRes.headers.get('set-cookie') ?? '';
      assert.match(prodCookie, /HttpOnly/i);
      assert.match(prodCookie, /SameSite=Strict/i);
      assert.match(prodCookie, /;\s*Secure\b/i);

      const clearRes = await fetch(`${url}/clear`, { method: 'POST' });
      const clearCookie = clearRes.headers.get('set-cookie') ?? '';
      assert.match(clearCookie, /HttpOnly/i);
      assert.match(clearCookie, /SameSite=Strict/i);
      assert.match(clearCookie, /;\s*Secure\b/i);
    });
  } finally {
    if (prevNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = prevNodeEnv;
    if (prevSecret === undefined) delete process.env['SESSION_SECRET'];
    else process.env['SESSION_SECRET'] = prevSecret;
  }
});
