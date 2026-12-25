import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { eq } from 'drizzle-orm';
import express from 'express';
import sharp from 'sharp';
import { getMinTessdataSizeBytes } from '../pipeline/tessdataManager.ts';
import {
  createMigratedPGlitePool,
  type PGlitePoolAdapter,
} from './testPostgresHelper.ts';

type DbModule = typeof import('../db/index.ts');
type SchemaModule = typeof import('../db/schema.ts');
type StorageModule = typeof import('../storage/storageProvider.ts');
type AuthServiceModule = typeof import('./authService.ts');
type RoutesModule = typeof import('./routes.ts');
type OrchestratorModule = typeof import('../pipeline/orchestrator.ts');

let pgPool: PGlitePoolAdapter;
let server: http.Server;
let baseUrl = '';
let tempStorageDir = '';
let db: DbModule['db'];
let schema: SchemaModule;
let storage: InstanceType<StorageModule['LocalDiskStorageProvider']>;
let orchestrator: OrchestratorModule;
const runTag = crypto.randomBytes(4).toString('hex');

let officerUserId = 0;
let officerCookie = '';
let reviewerCookie = '';

async function createSampleEnglishPngBuffer(): Promise<Buffer> {
  const svg = `
    <svg width="900" height="280" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="40" y="70" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" fill="#000000">Owner Name: Mohan Lal</text>
      <text x="40" y="130" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" fill="#000000">Survey Number: 55/2B</text>
      <text x="40" y="190" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" fill="#000000">Village: Sundarpur</text>
      <text x="40" y="250" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" fill="#000000">Area: 3.10 hectares</text>
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

before(async () => {
  pgPool = await createMigratedPGlitePool();

  const [dbMod, schemaMod, storageMod, authMod, routesMod, orchMod]: [
    DbModule,
    SchemaModule,
    StorageModule,
    AuthServiceModule,
    RoutesModule,
    OrchestratorModule,
  ] = await Promise.all([
    import('../db/index.ts'),
    import('../db/schema.ts'),
    import('../storage/storageProvider.ts'),
    import('./authService.ts'),
    import('./routes.ts'),
    import('../pipeline/orchestrator.ts'),
  ]);

  db = dbMod.db;
  schema = schemaMod;
  orchestrator = orchMod;

  tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-ocr-rerun-'));
  storage = new storageMod.LocalDiskStorageProvider(tempStorageDir);

  const app = express();
  app.use(express.json());
  app.use('/api', routesMod.createApiRouter({ storage }));

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const [officerRow] = await db
    .insert(schema.users)
    .values({
      uid: `local_rerun_officer_${runTag}`,
      email: `rerun-officer-${runTag}@bhoomi.test`,
      fullName: `Rerun Officer ${runTag}`,
      role: 'officer',
      department: 'Tehsil Office',
      passwordHash: await authMod.hashPassword('RerunOfficerPass123!'),
      authProvider: 'local',
      isActive: true,
    })
    .returning();
  officerUserId = officerRow.id;
  officerCookie = `${authMod.SESSION_COOKIE_NAME}=${authMod.createSessionToken({
    id: officerRow.id,
    uid: officerRow.uid,
    role: 'officer',
    tokenVersion: officerRow.tokenVersion,
  })}`;

  const [reviewerRow] = await db
    .insert(schema.users)
    .values({
      uid: `local_rerun_reviewer_${runTag}`,
      email: `rerun-reviewer-${runTag}@bhoomi.test`,
      fullName: `Rerun Reviewer ${runTag}`,
      role: 'reviewer',
      department: 'Audit Wing',
      passwordHash: await authMod.hashPassword('RerunReviewerPass123!'),
      authProvider: 'local',
      isActive: true,
    })
    .returning();
  reviewerCookie = `${authMod.SESSION_COOKIE_NAME}=${authMod.createSessionToken({
    id: reviewerRow.id,
    uid: reviewerRow.uid,
    role: 'reviewer',
    tokenVersion: reviewerRow.tokenVersion,
  })}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tempStorageDir, { recursive: true, force: true }).catch(() => {});
  await pgPool.end();
});

test('GET /api/health reports missing tessdata languages when BHOOMI_TESSDATA_DIR is empty', async () => {
  const prevDir = process.env['BHOOMI_TESSDATA_DIR'];
  const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-health-empty-'));
  const populatedDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-health-populated-'));

  try {
    process.env['BHOOMI_TESSDATA_DIR'] = emptyDir;
    const missingRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(missingRes.status, 200);
    const missingBody = (await missingRes.json()) as {
      status: string;
      database: string;
      tessdata: {
        allAvailable: boolean;
        missing: string[];
        languages: Record<string, { available: boolean; sizeBytes: number }>;
      };
    };
    assert.equal(missingBody.status, 'degraded');
    assert.equal(missingBody.database, 'postgresql');
    assert.equal(missingBody.tessdata.allAvailable, false);
    assert.deepEqual(missingBody.tessdata.missing.sort(), ['eng', 'hin']);
    assert.equal(missingBody.tessdata.languages.eng.available, false);
    assert.equal(missingBody.tessdata.languages.hin.available, false);

    // Populate an isolated temp fixture dir with valid-sized eng + hin files
    await fs.writeFile(
      path.join(populatedDir, 'eng.traineddata'),
      Buffer.alloc(getMinTessdataSizeBytes('eng'), 1),
    );
    await fs.writeFile(
      path.join(populatedDir, 'hin.traineddata'),
      Buffer.alloc(getMinTessdataSizeBytes('hin'), 1),
    );
    process.env['BHOOMI_TESSDATA_DIR'] = populatedDir;
    const okRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      status: string;
      tessdata: { allAvailable: boolean; missing: string[] };
    };
    assert.equal(okBody.status, 'connected');
    assert.equal(okBody.tessdata.allAvailable, true);
    assert.equal(okBody.tessdata.missing.length, 0);
  } finally {
    if (prevDir === undefined) delete process.env['BHOOMI_TESSDATA_DIR'];
    else process.env['BHOOMI_TESSDATA_DIR'] = prevDir;
    await fs.rm(emptyDir, { recursive: true, force: true });
    await fs.rm(populatedDir, { recursive: true, force: true });
  }
});

test('failed OCR marks document failed with reason, and Re-run OCR updates the same rows once with audit log', async () => {
  const imgBuf = await createSampleEnglishPngBuffer();
  const storedFilename = `rerun-sample-${runTag}.png`;
  const { originalStorageKey } = await import('../storage/storageProvider.ts');
  await storage.put(originalStorageKey(storedFilename), imgBuf);

  const [docRow] = await db
    .insert(schema.documents)
    .values({
      originalFilename: `sale-deed-${runTag}.png`,
      storedFilename,
      mimeType: 'image/png',
      fileSizeBytes: imgBuf.length,
      documentType: 'scanned_image',
      languageHint: 'eng',
      uploadedByUserId: officerUserId,
      processingStatus: 'queued',
      currentStage: 'upload',
      pipelineStages: [],
    })
    .returning();

  const prevDir = process.env['BHOOMI_TESSDATA_DIR'];
  const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-rerun-empty-'));

  let initialOcrId = 0;
  let initialRecordId = 0;

  try {
    // 1. Run initial processing with missing tessdata + failing mocked downloader
    process.env['BHOOMI_TESSDATA_DIR'] = emptyDir;
    const failedOutcome = await orchestrator.processQueuedDocument(docRow.id, {
      storage,
      ocrModeOverride: 'local_only',
      tessdataDownloader: async (langs) => {
        throw new Error(`mock network failure for ${langs.join('+')}`);
      },
    });

    assert.equal(failedOutcome.processingStatus, 'failed');
    assert.equal(failedOutcome.ocrStatus, 'failed');
    assert.equal(failedOutcome.failureReason, 'language_data_unavailable');

    const [docAfterFail] = await db
      .select()
      .from(schema.documents)
      .where(eq(schema.documents.id, docRow.id));
    assert.equal(docAfterFail.processingStatus, 'failed');
    assert.match(docAfterFail.errorMessage ?? '', /OCR failed: language data unavailable/);

    const ocrRowsAfterFail = await db
      .select()
      .from(schema.ocrResults)
      .where(eq(schema.ocrResults.documentId, docRow.id));
    assert.equal(ocrRowsAfterFail.length, 1);
    assert.equal(ocrRowsAfterFail[0].processingStatus, 'failed');
    initialOcrId = ocrRowsAfterFail[0].id;

    const recordRowsAfterFail = await db
      .select()
      .from(schema.landRecords)
      .where(eq(schema.landRecords.documentId, docRow.id));
    assert.equal(recordRowsAfterFail.length, 1);
    initialRecordId = recordRowsAfterFail[0].id;

    // API status response exposes failureReason and strips internal tags
    const statusRes = await fetch(`${baseUrl}/api/documents/${docRow.id}/status`, {
      headers: { Cookie: officerCookie },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as {
      processingStatus: string;
      ocrStatus: string;
      ocrFailureReason: string | null;
      ocrErrorInfo: string | null;
      errorMessage: string | null;
    };
    assert.equal(statusBody.processingStatus, 'failed');
    assert.equal(statusBody.ocrStatus, 'failed');
    assert.equal(statusBody.ocrFailureReason, 'language_data_unavailable');
    assert.ok(!(statusBody.errorMessage ?? '').includes('[ocr_failure_reason:'));
    assert.ok(!(statusBody.ocrErrorInfo ?? '').includes('[ocr_failure_reason:'));

    // 2. Role check: unauth -> 401, reviewer -> 403
    const unauthRes = await fetch(`${baseUrl}/api/documents/${docRow.id}/rerun-ocr`, {
      method: 'POST',
      headers: { Origin: baseUrl },
    });
    assert.equal(unauthRes.status, 401);

    const reviewerRes = await fetch(`${baseUrl}/api/documents/${docRow.id}/rerun-ocr`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: reviewerCookie },
    });
    assert.equal(reviewerRes.status, 403);
    const reviewerErr = (await reviewerRes.json()) as { error?: string };
    assert.match(reviewerErr.error ?? '', /Required role/i);

    // 3. Restore real tessdata and call POST /api/documents/:id/rerun-ocr as officer
    delete process.env['BHOOMI_TESSDATA_DIR'];
    const rerunRes = await fetch(`${baseUrl}/api/documents/${docRow.id}/rerun-ocr`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: officerCookie },
    });
    assert.equal(rerunRes.status, 200);
    const rerunBody = (await rerunRes.json()) as {
      documentId: number;
      landRecordId: number;
      processingStatus: string;
      ocrStatus: string;
      meanConfidence: number;
    };
    assert.equal(rerunBody.documentId, docRow.id);
    assert.equal(rerunBody.landRecordId, initialRecordId);
    assert.equal(rerunBody.processingStatus, 'completed');
    assert.notEqual(rerunBody.ocrStatus, 'failed');
    assert.ok(rerunBody.meanConfidence > 0);

    // Idempotency check: same row count (1) and same primary key IDs!
    const ocrRowsAfterRerun = await db
      .select()
      .from(schema.ocrResults)
      .where(eq(schema.ocrResults.documentId, docRow.id));
    assert.equal(ocrRowsAfterRerun.length, 1);
    assert.equal(ocrRowsAfterRerun[0].id, initialOcrId);
    assert.ok(ocrRowsAfterRerun[0].meanConfidence > 0);

    const recordRowsAfterRerun = await db
      .select()
      .from(schema.landRecords)
      .where(eq(schema.landRecords.documentId, docRow.id));
    assert.equal(recordRowsAfterRerun.length, 1);
    assert.equal(recordRowsAfterRerun[0].id, initialRecordId);
    assert.ok(recordRowsAfterRerun[0].overallConfidence > 0);

    // Audit log check
    const logs = await db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.entityId, docRow.id));
    assert.ok(logs.some((l) => l.action === 'ocr_failed'));
    assert.ok(logs.some((l) => l.action === 'ocr_rerun' && l.actorUserId === officerUserId));

    // Re-running a completed document is rejected with 409
    const secondRerunRes = await fetch(`${baseUrl}/api/documents/${docRow.id}/rerun-ocr`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: officerCookie },
    });
    assert.equal(secondRerunRes.status, 409);
  } finally {
    if (prevDir === undefined) delete process.env['BHOOMI_TESSDATA_DIR'];
    else process.env['BHOOMI_TESSDATA_DIR'] = prevDir;
    await fs.rm(emptyDir, { recursive: true, force: true });
  }
});
