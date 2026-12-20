import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import express from 'express';
import request from 'supertest';
import {
  createApiGlobalRateLimiter,
  createLoginRateLimiter,
} from './services/httpSecurity.ts';
import {
  PostgresRateLimitStore,
  shutdownRateLimitStores,
} from './services/postgresRateLimitStore.ts';
import {
  createMigratedPGlitePool,
  type PGlitePoolAdapter,
} from './testPostgresHelper.ts';

let pgPool: PGlitePoolAdapter;

before(async () => {
  pgPool = await createMigratedPGlitePool();
});

beforeEach(async () => {
  await pgPool.query('DELETE FROM rate_limits');
});

after(async () => {
  shutdownRateLimitStores();
  await pgPool.end();
});

function createLoginTestApp(pool: PGlitePoolAdapter, options?: { alwaysOk?: boolean }) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  const limiter = createLoginRateLimiter({
    pool: pool as unknown as import('pg').Pool,
    cleanupIntervalMs: 0,
  });
  app.post('/api/auth/login', limiter, (req, res) => {
    const body = req.body as { password?: string } | undefined;
    if (options?.alwaysOk || body?.password === 'CorrectPass123!') {
      res.status(200).json({ ok: true });
      return;
    }
    res.status(401).json({ error: 'Invalid email or password.' });
  });
  return app;
}

function createGlobalTestApp(pool: PGlitePoolAdapter, limit = 4) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(
    '/api',
    createApiGlobalRateLimiter({
      pool: pool as unknown as import('pg').Pool,
      limit,
      windowMs: 60_000,
      cleanupIntervalMs: 0,
    }),
  );
  app.get('/api/ping', (_req, res) => {
    res.json({ ok: true });
  });
  return app;
}

test('two login limiter instances sharing Postgres return 429 on 6th failed login across both instances', async () => {
  const appA = createLoginTestApp(pgPool);
  const appB = createLoginTestApp(pgPool);
  const email = 'officer-shared@bhoomi.test';

  // Split 5 failed login attempts across instance A (3) and instance B (2) from the same IP.
  for (let i = 1; i <= 3; i++) {
    await request(appA)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ email, password: `Wrong${i}` })
      .expect(401);
  }
  for (let i = 4; i <= 5; i++) {
    await request(appB)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ email, password: `Wrong${i}` })
      .expect(401);
  }

  // 6th attempt returns 429 on BOTH instance A and instance B, even with the correct password.
  const blockedOnA = await request(appA)
    .post('/api/auth/login')
    .set('X-Forwarded-For', '203.0.113.10')
    .send({ email, password: 'CorrectPass123!' })
    .expect(429);
  assert.match(blockedOnA.body.error, /too many requests/i);

  const blockedOnB = await request(appB)
    .post('/api/auth/login')
    .set('X-Forwarded-For', '203.0.113.10')
    .send({ email, password: 'CorrectPass123!' })
    .expect(429);
  assert.match(blockedOnB.body.error, /too many requests/i);

  // A different email from the same IP is unaffected.
  await request(appB)
    .post('/api/auth/login')
    .set('X-Forwarded-For', '203.0.113.10')
    .send({ email: 'other-user@bhoomi.test', password: 'CorrectPass123!' })
    .expect(200);
});

test('rotating IPs cannot bypass per-account login limit across two instances and email normalization applies', async () => {
  const appA = createLoginTestApp(pgPool);
  const appB = createLoginTestApp(pgPool);

  const variants = [
    { app: appA, ip: '198.51.100.1', email: 'Victim@Bhoomi.TEST' },
    { app: appB, ip: '198.51.100.2', email: '  victim@bhoomi.test  ' },
    { app: appA, ip: '198.51.100.3', email: 'victim@BHOOMI.test' },
    { app: appB, ip: '198.51.100.4', email: ' VICTIM@bhoomi.test' },
    { app: appA, ip: '198.51.100.5', email: 'victim@bhoomi.test' },
  ];

  for (const attempt of variants) {
    await request(attempt.app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', attempt.ip)
      .send({ email: attempt.email, password: 'WrongPassword!' })
      .expect(401);
  }

  // 6th attempt from a brand-new IP on instance B is still blocked by the normalized-email bucket.
  const blocked = await request(appB)
    .post('/api/auth/login')
    .set('X-Forwarded-For', '198.51.100.99')
    .send({ email: '  victim@bhoomi.test ', password: 'CorrectPass123!' })
    .expect(429);
  assert.match(blocked.body.error, /too many requests/i);

  // Keys stored in Postgres must be hashed (no plaintext email or IP stored).
  const storedRows = await pgPool.query('SELECT key FROM rate_limits');
  assert.ok(storedRows.rows.length > 0);
  for (const row of storedRows.rows as Array<{ key: string }>) {
    assert.ok(!row.key.includes('victim@bhoomi.test'), 'Email must not be stored in plaintext');
    assert.ok(!row.key.includes('198.51.100.'), 'IP must not be stored in plaintext');
  }
});

test('successful logins are not counted against either IP+email or email-only login buckets', async () => {
  const app = createLoginTestApp(pgPool);
  const email = 'legit@bhoomi.test';

  for (let i = 1; i <= 7; i++) {
    await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', `192.0.2.${i}`)
      .send({ email, password: 'CorrectPass123!' })
      .expect(200);
  }
});

test('global API rate limiter shares counts across instances and still scopes limits per IP', async () => {
  const appA = createGlobalTestApp(pgPool, 4);
  const appB = createGlobalTestApp(pgPool, 4);

  // IP A sends 4 requests split across instance A and instance B -> all 200
  await request(appA).get('/api/ping').set('X-Forwarded-For', '203.0.113.50').expect(200);
  await request(appB).get('/api/ping').set('X-Forwarded-For', '203.0.113.50').expect(200);
  await request(appA).get('/api/ping').set('X-Forwarded-For', '203.0.113.50').expect(200);
  await request(appB).get('/api/ping').set('X-Forwarded-For', '203.0.113.50').expect(200);

  // 5th request from IP A returns 429 on both instances
  await request(appA).get('/api/ping').set('X-Forwarded-For', '203.0.113.50').expect(429);
  await request(appB).get('/api/ping').set('X-Forwarded-For', '203.0.113.50').expect(429);

  // IP B has its own independent counter and is NOT blocked
  await request(appA).get('/api/ping').set('X-Forwarded-For', '203.0.113.51').expect(200);
  await request(appB).get('/api/ping').set('X-Forwarded-For', '203.0.113.51').expect(200);
});

test('PostgresRateLimitStore expires stale windows on increment and removes expired rows during cleanup', async () => {
  const store = new PostgresRateLimitStore({
    prefix: 'unit_cleanup',
    pool: pgPool as unknown as import('pg').Pool,
    windowMs: 60_000,
    cleanupIntervalMs: 0,
  });

  try {
    await pgPool.query(
      `INSERT INTO rate_limits (key, hits, reset_at)
       VALUES
         ('unit_cleanup:expired', 9, NOW() - INTERVAL '10 seconds'),
         ('unit_cleanup:active', 2, NOW() + INTERVAL '5 minutes')`,
    );

    const deleted = await store.cleanupExpired();
    assert.equal(deleted, 1);

    const remaining = await pgPool.query('SELECT key FROM rate_limits ORDER BY key');
    assert.deepEqual(
      (remaining.rows as Array<{ key: string }>).map((r) => r.key),
      ['unit_cleanup:active'],
    );

    // Expired row reset atomically to hits=1 even before cleanup runs
    const first = await store.increment('rotating-key');
    assert.equal(first.totalHits, 1);
    await pgPool.query(
      `UPDATE rate_limits SET reset_at = NOW() - INTERVAL '1 second' WHERE key LIKE 'unit_cleanup:%' AND key <> 'unit_cleanup:active'`,
    );
    const reset = await store.increment('rotating-key');
    assert.equal(reset.totalHits, 1);
  } finally {
    store.shutdown();
  }
});
