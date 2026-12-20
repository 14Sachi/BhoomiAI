import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import express from 'express';
import request from 'supertest';
import {
  createMigratedPGlitePool,
  type PGlitePoolAdapter,
} from './testPostgresHelper.ts';

type DbModule = typeof import('../db/index.ts');
type SchemaModule = typeof import('../db/schema.ts');
type AuthServiceModule = typeof import('./authService.ts');
type StorageModule = typeof import('../storage/storageProvider.ts');
type RoutesModule = typeof import('./routes.ts');
type QueueModule = typeof import('./queue/index.ts');
type OrchestratorModule = typeof import('../pipeline/orchestrator.ts');

let pgPool: PGlitePoolAdapter;
let dbMod: DbModule;
let schema: SchemaModule;
let authMod: AuthServiceModule;
let storageMod: StorageModule;
let routesMod: RoutesModule;
let queueMod: QueueModule;
let orchestratorMod: OrchestratorModule;

let server: http.Server;
let baseUrl = '';
let tempStorageDir = '';
let storage: InstanceType<StorageModule['LocalDiskStorageProvider']>;
let mainQueue: InstanceType<QueueModule['DocumentQueue']>;
let officerCookie = '';
let officerUserId = 0;

const runTag = crypto.randomBytes(4).toString('hex');

function makeValidLandRecordText(index: number): Buffer {
  return Buffer.from(
    [
      `Owner Name: Queue Test Holder ${runTag}-${index}`,
      `Survey Number: 700/${index}`,
      `Khasra Number: ${300 + index}`,
      `Khata Number: ${50 + index}`,
      `Area: 2.25 hectares`,
      `Village: QueueGram`,
      `Tehsil: Haveli`,
      `District: Pune`,
      `Land Type: Agricultural`,
    ].join('\n'),
    'utf-8',
  );
}

async function waitForTerminalStatus(
  docId: number,
  timeoutMs = 20000,
): Promise<{
  status: string;
  stage: string;
  errorMessage: string | null;
  landRecordId: number | null;
  pipelineStages: Array<{ stage: string; status: string }>;
}> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await request(server)
      .get(`/api/documents/${docId}/status`)
      .set('Cookie', officerCookie)
      .expect(200);
    if (res.body.status === 'completed' || res.body.status === 'failed') {
      return res.body;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for document #${docId} to reach a terminal status`);
}

before(async () => {
  pgPool = await createMigratedPGlitePool();

  [dbMod, schema, authMod, storageMod, routesMod, queueMod, orchestratorMod] = await Promise.all([
    import('../db/index.ts'),
    import('../db/schema.ts'),
    import('./authService.ts'),
    import('../storage/storageProvider.ts'),
    import('./routes.ts'),
    import('./queue/index.ts'),
    import('../pipeline/orchestrator.ts'),
  ]);

  tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-queue-test-'));
  storage = new storageMod.LocalDiskStorageProvider(tempStorageDir);

  mainQueue = new queueMod.DocumentQueue({
    pglite: pgPool.pglite,
    runExclusive: (fn) => pgPool.runExclusive(fn),
    storage,
    schema: 'pgboss_test',
    concurrency: 2,
    retryLimit: 3,
    retryDelay: 0,
    retryBackoff: false,
    pollingIntervalSeconds: 0.5,
  });
  await mainQueue.start({ startWorker: false });

  const app = express();
  app.use(express.json());
  app.use('/api', routesMod.createApiRouter({ storage, queue: mainQueue }));

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const [officer] = await dbMod.db
    .insert(schema.users)
    .values({
      uid: `local_queue_test_${runTag}`,
      email: `queue-officer-${runTag}@bhoomi.test`,
      fullName: 'Queue Test Officer',
      role: 'officer',
      department: 'Queue Verification Cell',
      passwordHash: await authMod.hashPassword('QueuePass123!'),
      authProvider: 'local',
      isActive: true,
    })
    .returning();

  officerUserId = officer.id;
  const token = authMod.createSessionToken({
    id: officer.id,
    uid: officer.uid,
    role: 'officer',
    tokenVersion: officer.tokenVersion,
  });
  officerCookie = `${authMod.SESSION_COOKIE_NAME}=${token}`;
});

after(async () => {
  await mainQueue.stop(5000);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tempStorageDir, { recursive: true, force: true }).catch(() => {});
  await pgPool.end();
});

test('(a) upload returns 202 in under 1 second for 5 valid files and 400 for invalid files', async () => {
  // Invalid upload still returns 400 synchronously
  const fakeExe = Buffer.concat([Buffer.from('MZ\x90\x00\x03\x00\x00\x00'), Buffer.alloc(128)]);
  await request(server)
    .post('/api/documents/upload')
    .set('Origin', baseUrl)
    .set('Cookie', officerCookie)
    .attach('files', fakeExe, { filename: 'bad.pdf', contentType: 'application/pdf' })
    .expect(400);

  // Status route requires authentication and validates IDs
  await request(server).get('/api/documents/1/status').expect(401);
  await request(server)
    .get('/api/documents/not-a-number/status')
    .set('Cookie', officerCookie)
    .expect(400);
  await request(server)
    .get('/api/documents/999999/status')
    .set('Cookie', officerCookie)
    .expect(404);

  const req = request(server)
    .post('/api/documents/upload')
    .set('Origin', baseUrl)
    .set('Cookie', officerCookie)
    .field('languageHint', 'eng');

  for (let i = 1; i <= 5; i++) {
    req.attach('files', makeValidLandRecordText(i), {
      filename: `batch-${runTag}-${i}.txt`,
      contentType: 'text/plain',
    });
  }

  const startMs = Date.now();
  const res = await req.expect(202);
  const elapsedMs = Date.now() - startMs;

  assert.ok(elapsedMs < 1000, `Expected 5-file 202 upload in < 1000ms, got ${elapsedMs}ms`);
  assert.equal(res.body.documentIds.length, 5);
  assert.equal(res.body.results.length, 5);
  for (const item of res.body.results) {
    assert.equal(item.accepted, true);
    assert.equal(item.processingStatus, 'queued');
    assert.ok(item.documentId > 0);
  }

  const firstId = res.body.documentIds[0] as number;
  const queuedStatus = await request(server)
    .get(`/api/documents/${firstId}/status`)
    .set('Cookie', officerCookie)
    .expect(200);
  assert.equal(queuedStatus.body.status, 'queued');
  assert.equal(queuedStatus.body.stage, 'upload');
  assert.equal(queuedStatus.body.errorMessage, null);
});

test('(b) queued jobs complete via pg-boss worker and create strictly one land_records and one ocr_results row per document', async () => {
  await mainQueue.startWorker();

  const docs = await dbMod.db
    .select({ id: schema.documents.id })
    .from(schema.documents);
  assert.ok(docs.length >= 5);

  for (const doc of docs) {
    const status = await waitForTerminalStatus(doc.id);
    assert.equal(status.status, 'completed', `Doc #${doc.id} failed: ${status.errorMessage}`);
    assert.equal(status.stage, 'storage');
    assert.equal(status.errorMessage, null);
    assert.ok(status.landRecordId && status.landRecordId > 0);
    assert.ok(Array.isArray(status.pipelineStages) && status.pipelineStages.length >= 6);

    const [{ recordCount }] = await dbMod.db
      .select({ recordCount: sql<number>`count(*)::int` })
      .from(schema.landRecords)
      .where(eq(schema.landRecords.documentId, doc.id));
    const [{ ocrCount }] = await dbMod.db
      .select({ ocrCount: sql<number>`count(*)::int` })
      .from(schema.ocrResults)
      .where(eq(schema.ocrResults.documentId, doc.id));

    assert.equal(recordCount, 1, `Expected 1 land_records row for doc #${doc.id}`);
    assert.equal(ocrCount, 1, `Expected 1 ocr_results row for doc #${doc.id}`);
  }
});

test('(c) forced failure retries through pg-boss retryLimit and lands in failed with errorMessage', async () => {
  const [failingDoc] = await dbMod.db
    .insert(schema.documents)
    .values({
      originalFilename: `forced-fail-${runTag}.txt`,
      storedFilename: `missing-${crypto.randomUUID()}.txt`,
      mimeType: 'text/plain',
      fileSizeBytes: 64,
      documentType: 'plain_text',
      languageHint: 'eng',
      uploadedByUserId: officerUserId,
      processingStatus: 'queued',
      currentStage: 'upload',
      pipelineStages: [],
    })
    .returning();

  const attempts: number[] = [];
  const retryQueue = new queueMod.DocumentQueue({
    pglite: pgPool.pglite,
    runExclusive: (fn) => pgPool.runExclusive(fn),
    storage,
    schema: 'pgboss_retry_test',
    concurrency: 1,
    retryLimit: 3,
    retryDelay: 0,
    retryBackoff: false,
    pollingIntervalSeconds: 0.5,
    processor: async (_payload, ctx) => {
      attempts.push(ctx.retryCount);
      throw new Error('Forced transient OCR engine crash');
    },
  });

  try {
    await retryQueue.start({ startWorker: true });
    await retryQueue.enqueueDocument({
      documentId: failingDoc.id,
      actorLabel: 'Queue Test Officer (officer)',
      uploadedByUserId: officerUserId,
    });

    const finalStatus = await waitForTerminalStatus(failingDoc.id, 20000);
    assert.equal(finalStatus.status, 'failed');
    assert.match(finalStatus.errorMessage ?? '', /Forced transient OCR engine crash/);
    // Initial attempt (0) + 3 retries (1, 2, 3) = 4 total attempts
    assert.equal(attempts.length, 4, `Expected 4 attempts (1 initial + 3 retries), got ${attempts.length}`);
  } finally {
    await retryQueue.stop(5000);
  }
});

test('(d) re-running a completed job is an idempotent no-op with no duplicate records', async () => {
  const [completedDoc] = await dbMod.db
    .select()
    .from(schema.documents)
    .where(eq(schema.documents.processingStatus, 'completed'))
    .limit(1);
  assert.ok(completedDoc);

  const [beforeRecord] = await dbMod.db
    .select()
    .from(schema.landRecords)
    .where(eq(schema.landRecords.documentId, completedDoc.id))
    .limit(1);
  assert.ok(beforeRecord);

  // Re-run directly via processQueuedDocument
  const directReplay = await orchestratorMod.processQueuedDocument(completedDoc.id, {
    storage,
    actorLabel: 'Replay Check',
    isFinalAttempt: true,
    throwOnError: true,
  });
  assert.equal(directReplay.processingStatus, 'completed');
  assert.equal(directReplay.landRecordId, beforeRecord.id);
  assert.equal(directReplay.skipped, true);

  // Also re-enqueue and let the live pg-boss worker consume it
  const jobId = await mainQueue.enqueueDocument({
    documentId: completedDoc.id,
    actorLabel: 'Replay Check',
    uploadedByUserId: officerUserId,
  });
  assert.ok(jobId);

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const job = await mainQueue.getJobById(jobId);
    if (job && (job.state === 'completed' || job.state === 'failed')) {
      assert.equal(job.state, 'completed');
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const [{ recordCount }] = await dbMod.db
    .select({ recordCount: sql<number>`count(*)::int` })
    .from(schema.landRecords)
    .where(eq(schema.landRecords.documentId, completedDoc.id));
  const [{ ocrCount }] = await dbMod.db
    .select({ ocrCount: sql<number>`count(*)::int` })
    .from(schema.ocrResults)
    .where(eq(schema.ocrResults.documentId, completedDoc.id));

  assert.equal(recordCount, 1);
  assert.equal(ocrCount, 1);
});
