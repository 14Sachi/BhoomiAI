import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { eq } from 'drizzle-orm';
import {
  createMigratedPGlitePool,
  type PGlitePoolAdapter,
} from './testPostgresHelper.ts';

let pgPool: PGlitePoolAdapter;
let dbMod: typeof import('../db/index.ts');
let schema: typeof import('../db/schema.ts');
let storageMod: typeof import('../storage/storageProvider.ts');
let queueMod: typeof import('./queue/index.ts');
let tempDir = '';

async function createSampleDocument(filename: string): Promise<number> {
  const [doc] = await dbMod.db
    .insert(schema.documents)
    .values({
      originalFilename: filename,
      storedFilename: filename,
      mimeType: 'text/plain',
      fileSizeBytes: 64,
      documentType: 'plain_text',
      languageHint: 'eng',
      processingStatus: 'queued',
      currentStage: 'upload',
      pipelineStages: [],
    })
    .returning();
  return doc.id;
}

before(async () => {
  pgPool = await createMigratedPGlitePool();
  [dbMod, schema, storageMod, queueMod] = await Promise.all([
    import('../db/index.ts'),
    import('../db/schema.ts'),
    import('../storage/storageProvider.ts'),
    import('./queue/index.ts'),
  ]);
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-table-queue-'));
});

after(async () => {
  await pgPool.end();
  if (tempDir) {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('isQueuePermissionError detects PostgreSQL 42501 and permission denied errors only', () => {
  assert.equal(queueMod.isQueuePermissionError({ code: '42501', message: 'error' }), true);
  assert.equal(
    queueMod.isQueuePermissionError(
      new Error('permission denied for database cloud_sql_development_database'),
    ),
    true,
  );
  assert.equal(
    queueMod.isQueuePermissionError({ cause: { code: '42501', message: 'denied' } }),
    true,
  );
  assert.equal(queueMod.isQueuePermissionError(new Error('ECONNREFUSED 127.0.0.1:5432')), false);
  assert.equal(queueMod.isQueuePermissionError(null), false);
});

test('TableDocumentQueue enqueues idempotently, retries failures with backoff, and marks terminal failed status', async () => {
  const storage = new storageMod.LocalDiskStorageProvider(tempDir);
  const docId = await createSampleDocument('retry-doc.txt');

  let attempts = 0;
  const queue = new queueMod.TableDocumentQueue({
    pool: pgPool as unknown as import('pg').Pool,
    storage,
    concurrency: 2,
    retryLimit: 2,
    retryDelay: 0,
    retryBackoff: false,
    pollingIntervalSeconds: 0.25,
    processor: async () => {
      attempts += 1;
      throw new Error(`forced failure attempt ${attempts}`);
    },
  });

  await queue.start({ startWorker: false });
  const firstJobId = await queue.enqueueDocument({
    documentId: docId,
    actorLabel: 'Test Officer',
    uploadedByUserId: null,
  });
  const duplicateJobId = await queue.enqueueDocument({
    documentId: docId,
    actorLabel: 'Test Officer',
    uploadedByUserId: null,
  });

  assert.ok(firstJobId, 'First enqueue should return a job ID');
  assert.equal(duplicateJobId, null, 'Duplicate enqueue for same document must be an idempotent no-op');

  // Run all 3 attempts (1 initial + 2 retries) deterministically
  for (let i = 0; i < 3; i += 1) {
    await queue.drainAvailable();
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  await queue.stop(2000);

  assert.equal(attempts, 3, 'Expected 1 initial attempt plus 2 retries');

  const [doc] = await dbMod.db
    .select()
    .from(schema.documents)
    .where(eq(schema.documents.id, docId));
  assert.equal(doc.processingStatus, 'failed');
  assert.equal(doc.errorMessage, 'forced failure attempt 3');

  const jobRows = await dbMod.db
    .select()
    .from(schema.documentJobs)
    .where(eq(schema.documentJobs.documentId, docId));
  assert.equal(jobRows.length, 1);
  assert.equal(jobRows[0].status, 'failed');
  assert.equal(jobRows[0].attempts, 3);
});

test('TableDocumentQueue completes jobs and transitions document_jobs row to completed', async () => {
  const storage = new storageMod.LocalDiskStorageProvider(tempDir);
  const docId = await createSampleDocument('complete-doc.txt');

  let seenDocId = 0;
  const queue = new queueMod.TableDocumentQueue({
    pool: pgPool as unknown as import('pg').Pool,
    storage,
    concurrency: 1,
    retryLimit: 1,
    retryDelay: 0,
    pollingIntervalSeconds: 0.25,
    processor: async (payload) => {
      seenDocId = payload.documentId;
    },
  });

  await queue.start({ startWorker: false });
  await queue.enqueueDocument({
    documentId: docId,
    actorLabel: 'Test Officer',
    uploadedByUserId: null,
  });

  await queue.drainAvailable();
  await new Promise((resolve) => setTimeout(resolve, 60));
  await queue.stop(2000);

  assert.equal(seenDocId, docId);
  const [jobRow] = await dbMod.db
    .select()
    .from(schema.documentJobs)
    .where(eq(schema.documentJobs.documentId, docId));
  assert.equal(jobRow.status, 'completed');
  assert.equal(jobRow.lastError, null);
});

test('TableDocumentQueue deduplicates transient Cloud SQL socket ENOENT errors and logs recovery', async () => {
  const storage = new storageMod.LocalDiskStorageProvider(tempDir);
  const warnings: string[] = [];
  const errors: string[] = [];
  const infos: string[] = [];

  const socketErr = Object.assign(
    new Error('connect ENOENT /app/cloudsql/project:region:instance/.s.PGSQL.5432'),
    { code: 'ENOENT' },
  );
  assert.equal(dbMod.isDbConnectionError(socketErr), true);
  assert.equal(dbMod.isTransientIdleDisconnect(socketErr), true);

  let failNext = true;
  const flakyPool = {
    query: async () => {
      if (failNext) throw socketErr;
      return { rows: [], rowCount: 0 };
    },
  };

  const queue = new queueMod.TableDocumentQueue({
    pool: flakyPool as unknown as import('pg').Pool,
    storage,
    pollingIntervalSeconds: 0.25,
    logger: {
      info: (msg: unknown) => infos.push(String(msg)),
      warn: (msg: unknown) => warnings.push(String(msg)),
      error: (msg: unknown) => errors.push(String(msg)),
    },
  });

  // Two consecutive socket ENOENT failures should emit only one warning and zero errors
  await queue.drainAvailable();
  await queue.drainAvailable();
  assert.equal(errors.length, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /waiting for database reconnection/i);
  assert.match(warnings[0], /\.s\.PGSQL\.5432/);

  // Recovery logs once
  failNext = false;
  await queue.drainAvailable();
  assert.equal(infos.length, 1);
  assert.match(infos[0], /recovered after 2 transient error/i);
});
