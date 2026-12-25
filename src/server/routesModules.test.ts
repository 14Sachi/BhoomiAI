import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import express from 'express';
import { getMinTessdataSizeBytes } from '../pipeline/tessdataManager.ts';
import { LAND_FIELD_ORDER } from '../types/bhoomi.ts';
import {
  createMigratedPGlitePool,
  type PGlitePoolAdapter,
} from './testPostgresHelper.ts';

type DbModule = typeof import('../db/index.ts');
type SchemaModule = typeof import('../db/schema.ts');
type StorageModule = typeof import('../storage/storageProvider.ts');
type AuthServiceModule = typeof import('./authService.ts');
type RoutesModule = typeof import('./routes.ts');

let pgPool: PGlitePoolAdapter;
let server: http.Server;
let baseUrl = '';
let tempStorageDir = '';
const runTag = crypto.randomBytes(4).toString('hex');

let adminUserId = 0;
let officerUserId = 0;
let adminCookie = '';
let officerCookie = '';

let completeDocId = 0;
let completeRecordId = 0;
let incompleteDocId = 0;
let incompleteRecordId = 0;

before(async () => {
  pgPool = await createMigratedPGlitePool();

  const [dbMod, schemaMod, storageMod, authMod, routesMod]: [
    DbModule,
    SchemaModule,
    StorageModule,
    AuthServiceModule,
    RoutesModule,
  ] = await Promise.all([
    import('../db/index.ts'),
    import('../db/schema.ts'),
    import('../storage/storageProvider.ts'),
    import('./authService.ts'),
    import('./routes.ts'),
  ]);

  const { db } = dbMod;
  const { documents, landRecords, ocrResults, users } = schemaMod;

  tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-routes-modules-'));
  const storage = new storageMod.LocalDiskStorageProvider(tempStorageDir);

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

  const [adminRow] = await db
    .insert(users)
    .values({
      uid: `local_routes_admin_${runTag}`,
      email: `routes-admin-${runTag}@bhoomi.test`,
      fullName: `Routes Admin ${runTag}`,
      role: 'administrator',
      department: 'IT Directorate',
      passwordHash: await authMod.hashPassword('RoutesAdminPass123!'),
      authProvider: 'local',
      isActive: true,
    })
    .returning();
  adminUserId = adminRow.id;
  adminCookie = `${authMod.SESSION_COOKIE_NAME}=${authMod.createSessionToken({
    id: adminRow.id,
    uid: adminRow.uid,
    role: 'administrator',
    tokenVersion: adminRow.tokenVersion,
  })}`;

  const [officerRow] = await db
    .insert(users)
    .values({
      uid: `local_routes_officer_${runTag}`,
      email: `routes-officer-${runTag}@bhoomi.test`,
      fullName: `Routes Officer ${runTag}`,
      role: 'officer',
      department: 'Tehsil Office',
      passwordHash: await authMod.hashPassword('RoutesOfficerPass123!'),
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

  // Seed two isolated documents + land records (1 complete, 1 missing required fields)
  const [docComplete] = await db
    .insert(documents)
    .values({
      originalFilename: `route-complete-${runTag}.txt`,
      storedFilename: `route-complete-${runTag}.txt`,
      mimeType: 'text/plain',
      fileSizeBytes: 256,
      documentType: 'plain_text',
      languageHint: 'eng',
      uploadedByUserId: officerUserId,
      processingStatus: 'completed',
      currentStage: 'storage',
    })
    .returning();
  completeDocId = docComplete.id;

  await db.insert(ocrResults).values({
    documentId: completeDocId,
    engine: 'local-tesseract',
    languageUsed: 'eng',
    rawText: `Owner Name: Route Test Owner ${runTag}\nSurvey Number: 404/A\nVillage: RoutePur\nArea: 2.50 hectares`,
    meanConfidence: 91.5,
    wordCount: 16,
    lineCount: 4,
    processingStatus: 'completed',
    processingTimeMs: 42,
  });

  const [recComplete] = await db
    .insert(landRecords)
    .values({
      documentId: completeDocId,
      ownerName: `Route Test Owner ${runTag}`,
      surveyNumber: `404/${runTag}`,
      area: 2.5,
      areaRaw: '2.50',
      areaUnit: 'hectares',
      village: `RoutePur_${runTag}`,
      tehsil: 'Sample Tehsil',
      district: 'Sample District',
      landType: 'Agricultural',
      overallConfidence: 90.0,
      confidenceTier: 'high',
      validationStatus: 'passed',
      verificationStatus: 'pending_verification',
    })
    .returning();
  completeRecordId = recComplete.id;

  const [docIncomplete] = await db
    .insert(documents)
    .values({
      originalFilename: `route-incomplete-${runTag}.txt`,
      storedFilename: `route-incomplete-${runTag}.txt`,
      mimeType: 'text/plain',
      fileSizeBytes: 120,
      documentType: 'plain_text',
      languageHint: 'eng',
      uploadedByUserId: officerUserId,
      processingStatus: 'completed',
      currentStage: 'storage',
    })
    .returning();
  incompleteDocId = docIncomplete.id;

  const [recIncomplete] = await db
    .insert(landRecords)
    .values({
      documentId: incompleteDocId,
      ownerName: `Incomplete Owner ${runTag}`,
      surveyNumber: null,
      area: null,
      areaRaw: null,
      village: null,
      overallConfidence: 42.0,
      confidenceTier: 'low',
      validationStatus: 'failed',
      verificationStatus: 'pending_verification',
    })
    .returning();
  incompleteRecordId = recIncomplete.id;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tempStorageDir, { recursive: true, force: true }).catch(() => {});
  await pgPool.end();
});

test('health module returns database connectivity JSON', async () => {
  const prevDir = process.env['BHOOMI_TESSDATA_DIR'];
  const fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-routes-health-tessdata-'));
  try {
    await fs.writeFile(
      path.join(fixtureDir, 'eng.traineddata'),
      Buffer.alloc(getMinTessdataSizeBytes('eng'), 1),
    );
    await fs.writeFile(
      path.join(fixtureDir, 'hin.traineddata'),
      Buffer.alloc(getMinTessdataSizeBytes('hin'), 1),
    );
    process.env['BHOOMI_TESSDATA_DIR'] = fixtureDir;

    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      status: string;
      database: string;
      timestamp: string;
      tessdata: { allAvailable: boolean; missing: string[] };
    };
    assert.equal(body.status, 'connected');
    assert.equal(body.database, 'postgresql');
    assert.equal(body.tessdata.allAvailable, true);
    assert.equal(body.tessdata.missing.length, 0);
    assert.ok(Date.parse(body.timestamp) > 0);
  } finally {
    if (prevDir === undefined) delete process.env['BHOOMI_TESSDATA_DIR'];
    else process.env['BHOOMI_TESSDATA_DIR'] = prevDir;
    await fs.rm(fixtureDir, { recursive: true, force: true });
  }
});

test('records module: dashboard, paginated list, details, and field corrections preserve contracts', async () => {
  const unauthDash = await fetch(`${baseUrl}/api/dashboard`);
  assert.equal(unauthDash.status, 401);

  const dashRes = await fetch(`${baseUrl}/api/dashboard`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(dashRes.status, 200);
  const dashBody = (await dashRes.json()) as {
    totals: Record<string, number>;
    verificationDistribution: unknown[];
    pipelineOverview: unknown[];
    recentActivity: unknown[];
  };
  assert.ok(dashBody.totals.totalLandRecords >= 2);
  assert.equal(dashBody.pipelineOverview.length, 7);
  assert.ok(Array.isArray(dashBody.verificationDistribution));

  const listRes = await fetch(
    `${baseUrl}/api/records?search=${encodeURIComponent(runTag)}&page=1&pageSize=10&sortBy=createdAt&sortDir=desc`,
    { headers: { Cookie: officerCookie } },
  );
  assert.equal(listRes.status, 200);
  const listBody = (await listRes.json()) as {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    records: Array<{ id: number; ownerName: string }>;
  };
  assert.equal(listBody.page, 1);
  assert.equal(listBody.total, 2);
  assert.ok(listBody.records.some((r) => r.id === completeRecordId));

  const badIdRes = await fetch(`${baseUrl}/api/records/not-a-number`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(badIdRes.status, 400);

  const missingIdRes = await fetch(`${baseUrl}/api/records/99999999`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(missingIdRes.status, 404);

  const detailRes = await fetch(`${baseUrl}/api/records/${completeRecordId}`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(detailRes.status, 200);
  const detailBody = (await detailRes.json()) as {
    record: {
      id: number;
      extractedFields: Array<{ fieldName: string }>;
      ocr: { engine: string } | null;
      document: { id: number };
    };
  };
  assert.equal(detailBody.record.id, completeRecordId);
  assert.equal(detailBody.record.document.id, completeDocId);
  assert.equal(detailBody.record.ocr?.engine, 'local-tesseract');
  assert.deepEqual(
    detailBody.record.extractedFields.map((f) => f.fieldName),
    [...LAND_FIELD_ORDER],
  );

  // PATCH /api/records/:id updates record, moves pending_verification -> in_review, logs history
  const badPatchRes = await fetch(`${baseUrl}/api/records/${completeRecordId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: officerCookie,
    },
    body: JSON.stringify({ fields: 'invalid' }),
  });
  assert.equal(badPatchRes.status, 400);

  const patchRes = await fetch(`${baseUrl}/api/records/${completeRecordId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: officerCookie,
    },
    body: JSON.stringify({
      fields: {
        ownerName: `Corrected Owner ${runTag}`,
        area: '3.25',
      },
      notes: `Verified area ${runTag}`,
    }),
  });
  assert.equal(patchRes.status, 200);
  const patchBody = (await patchRes.json()) as { ok: boolean; modifiedFields: string[] };
  assert.equal(patchBody.ok, true);
  assert.deepEqual(patchBody.modifiedFields.sort(), ['area', 'ownerName']);

  const afterDetailRes = await fetch(`${baseUrl}/api/records/${completeRecordId}`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(afterDetailRes.status, 200);
  const afterDetail = (await afterDetailRes.json()) as {
    record: {
      ownerName: string;
      area: number;
      verificationStatus: string;
      verificationHistory: Array<{ action: string }>;
    };
  };
  assert.equal(afterDetail.record.ownerName, `Corrected Owner ${runTag}`);
  assert.equal(afterDetail.record.area, 3.25);
  assert.equal(afterDetail.record.verificationStatus, 'in_review');
  assert.equal(afterDetail.record.verificationHistory[0]?.action, 'correction_saved');
});

test('verification module enforces required fields and transitions verified status', async () => {
  const queueRes = await fetch(`${baseUrl}/api/verification/queue`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(queueRes.status, 200);
  const queueBody = (await queueRes.json()) as { records: Array<{ id: number }> };
  assert.ok(queueBody.records.some((r) => r.id === completeRecordId));
  assert.ok(queueBody.records.some((r) => r.id === incompleteRecordId));

  // Missing required fields cannot be marked verified
  const failVerifyRes = await fetch(`${baseUrl}/api/records/${incompleteRecordId}/verify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: officerCookie,
    },
    body: JSON.stringify({ decision: 'verified', notes: 'Try verify incomplete' }),
  });
  assert.equal(failVerifyRes.status, 400);

  // Invalid decision rejected by Zod
  const badDecisionRes = await fetch(`${baseUrl}/api/records/${completeRecordId}/verify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: officerCookie,
    },
    body: JSON.stringify({ decision: 'approved_override' }),
  });
  assert.equal(badDecisionRes.status, 400);

  // Valid complete record transitions cleanly to verified
  const okVerifyRes = await fetch(`${baseUrl}/api/records/${completeRecordId}/verify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: officerCookie,
    },
    body: JSON.stringify({ decision: 'verified', notes: 'Confirmed complete fields' }),
  });
  assert.equal(okVerifyRes.status, 200);
  const okVerifyBody = (await okVerifyRes.json()) as { ok: boolean; verificationStatus: string };
  assert.equal(okVerifyBody.ok, true);
  assert.equal(okVerifyBody.verificationStatus, 'verified');
});

test('documents module supports paginated, filtered, and sorted processing history', async () => {
  const res = await fetch(
    `${baseUrl}/api/documents?search=${encodeURIComponent(runTag)}&page=1&pageSize=1&sortBy=fileSizeBytes&sortDir=desc`,
    { headers: { Cookie: officerCookie } },
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    documents: Array<{ id: number; originalFilename: string; processingStatus: string }>;
  };
  assert.equal(body.page, 1);
  assert.equal(body.pageSize, 1);
  assert.equal(body.total, 2);
  assert.equal(body.totalPages, 2);
  assert.equal(body.documents.length, 1);
  assert.equal(body.documents[0]?.id, completeDocId);
  assert.equal(body.documents[0]?.originalFilename, `route-complete-${runTag}.txt`);
  assert.equal(body.documents[0]?.processingStatus, 'completed');

  const page2Res = await fetch(
    `${baseUrl}/api/documents?search=${encodeURIComponent(runTag)}&page=2&pageSize=1&sortBy=fileSizeBytes&sortDir=desc`,
    { headers: { Cookie: officerCookie } },
  );
  assert.equal(page2Res.status, 200);
  const page2Body = (await page2Res.json()) as {
    page: number;
    documents: Array<{ id: number }>;
  };
  assert.equal(page2Body.page, 2);
  assert.equal(page2Body.documents.length, 1);
  assert.equal(page2Body.documents[0]?.id, incompleteDocId);
});

test('admin, settings, and ml modules preserve RBAC, validation, headers, pagination, and state isolation', async () => {
  // Officer gets scoped paginated audit logs; Admin gets system_wide
  const officerLogsRes = await fetch(
    `${baseUrl}/api/audit-logs?page=1&pageSize=2&sortBy=createdAt&sortDir=desc`,
    { headers: { Cookie: officerCookie } },
  );
  assert.equal(officerLogsRes.status, 200);
  const officerLogsBody = (await officerLogsRes.json()) as {
    scope: string;
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    logs: Array<{ entityType: string }>;
  };
  assert.equal(officerLogsBody.scope, 'record_operations');
  assert.equal(officerLogsBody.page, 1);
  assert.equal(officerLogsBody.pageSize, 2);
  assert.ok(officerLogsBody.total >= 1);
  assert.equal(
    officerLogsBody.totalPages,
    Math.max(1, Math.ceil(officerLogsBody.total / officerLogsBody.pageSize)),
  );
  for (const log of officerLogsBody.logs) {
    assert.ok(log.entityType === 'land_record' || log.entityType === 'document');
  }

  const adminLogsRes = await fetch(
    `${baseUrl}/api/audit-logs?action=record_verified&search=${encodeURIComponent(`Routes Officer ${runTag}`)}`,
    { headers: { Cookie: adminCookie } },
  );
  assert.equal(adminLogsRes.status, 200);
  const adminLogsBody = (await adminLogsRes.json()) as {
    scope: string;
    total: number;
    logs: Array<{ action: string }>;
  };
  assert.equal(adminLogsBody.scope, 'system_wide');
  assert.ok(adminLogsBody.total >= 1);
  assert.ok(adminLogsBody.logs.every((l) => l.action === 'record_verified'));

  // GET /api/users RBAC & self-deactivation guard
  const officerUsersRes = await fetch(`${baseUrl}/api/users`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(officerUsersRes.status, 403);

  const adminUsersRes = await fetch(`${baseUrl}/api/users`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminUsersRes.status, 200);
  const adminUsersBody = (await adminUsersRes.json()) as { users: Array<{ id: number }> };
  assert.ok(adminUsersBody.users.some((u) => u.id === adminUserId));

  const selfDeactivateRes = await fetch(`${baseUrl}/api/users/${adminUserId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: adminCookie,
    },
    body: JSON.stringify({ isActive: false }),
  });
  assert.equal(selfDeactivateRes.status, 400);

  // Settings GET + validation + PATCH
  const getSettingsRes = await fetch(`${baseUrl}/api/settings`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(getSettingsRes.status, 200);
  const currentSettings = ((await getSettingsRes.json()) as {
    settings: {
      highConfidenceThreshold: number;
      mediumConfidenceThreshold: number;
      surveyNumberPattern: string;
      maxAreaHectares: number;
      defaultOcrLanguage: 'eng' | 'hin' | 'eng+hin';
      enableAutoProcessing: boolean;
      ocrMode: 'hybrid_tiered' | 'local_only' | 'vision_first';
      localEscalationConfidenceThreshold: number;
    };
  }).settings;

  const officerPatchSettings = await fetch(`${baseUrl}/api/settings`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: officerCookie,
    },
    body: JSON.stringify(currentSettings),
  });
  assert.equal(officerPatchSettings.status, 403);

  const badThresholdRes = await fetch(`${baseUrl}/api/settings`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: adminCookie,
    },
    body: JSON.stringify({
      ...currentSettings,
      highConfidenceThreshold: 70,
      mediumConfidenceThreshold: 70,
    }),
  });
  assert.equal(badThresholdRes.status, 400);

  const badRegexRes = await fetch(`${baseUrl}/api/settings`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: adminCookie,
    },
    body: JSON.stringify({
      ...currentSettings,
      surveyNumberPattern: '[unclosed',
    }),
  });
  assert.equal(badRegexRes.status, 400);

  const validPatchSettings = await fetch(`${baseUrl}/api/settings`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: adminCookie,
    },
    body: JSON.stringify({
      ...currentSettings,
      maxAreaHectares: currentSettings.maxAreaHectares,
    }),
  });
  assert.equal(validPatchSettings.status, 200);

  // ML status, retrain RBAC & export NDJSON contract
  const mlStatusRes = await fetch(`${baseUrl}/api/ml/status`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(mlStatusRes.status, 200);
  const mlStatusBody = (await mlStatusRes.json()) as {
    routingMetrics: { totalProcessedOcr: number };
    localClassifier: { version: string };
  };
  assert.ok(typeof mlStatusBody.routingMetrics.totalProcessedOcr === 'number');
  assert.ok(mlStatusBody.localClassifier.version.length > 0);

  const officerRetrainRes = await fetch(`${baseUrl}/api/ml/retrain`, {
    method: 'POST',
    headers: { Origin: baseUrl, Cookie: officerCookie },
  });
  assert.equal(officerRetrainRes.status, 403);

  const adminRetrainRes = await fetch(`${baseUrl}/api/ml/retrain`, {
    method: 'POST',
    headers: { Origin: baseUrl, Cookie: adminCookie },
  });
  assert.equal(adminRetrainRes.status, 200);
  const retrainBody = (await adminRetrainRes.json()) as {
    ok: boolean;
    localClassifier: { totalSamples: number };
  };
  assert.equal(retrainBody.ok, true);
  assert.ok(retrainBody.localClassifier.totalSamples > 0);

  const officerExportRes = await fetch(`${baseUrl}/api/ml/export-dataset`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(officerExportRes.status, 403);

  const adminExportRes = await fetch(`${baseUrl}/api/ml/export-dataset?scope=verified`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminExportRes.status, 200);
  assert.match(adminExportRes.headers.get('content-type') ?? '', /application\/x-ndjson/);
  assert.match(
    adminExportRes.headers.get('content-disposition') ?? '',
    /bhoomiai-finetune-dataset\.jsonl/,
  );
  const exportCount = Number(adminExportRes.headers.get('x-export-count'));
  assert.ok(exportCount >= 1);
  const ndjsonText = await adminExportRes.text();
  const parsedLines = ndjsonText
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { recordId: number; verificationStatus: string });
  assert.equal(parsedLines.length, exportCount);
  assert.ok(
    parsedLines.some((l) => l.recordId === completeRecordId && l.verificationStatus === 'verified'),
  );
});

test('docs module serves OpenAPI 3.0.3 spec at /api/docs behind administrator auth', async () => {
  const unauthDocs = await fetch(`${baseUrl}/api/docs`);
  assert.equal(unauthDocs.status, 401);

  const officerDocs = await fetch(`${baseUrl}/api/docs`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(officerDocs.status, 403);

  const officerJsonDocs = await fetch(`${baseUrl}/api/docs/openapi.json`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(officerJsonDocs.status, 403);

  const adminJsonDocs = await fetch(`${baseUrl}/api/docs`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminJsonDocs.status, 200);
  const spec = (await adminJsonDocs.json()) as {
    openapi: string;
    info: { title: string };
    paths: Record<string, unknown>;
    components: { securitySchemes: Record<string, unknown> };
  };
  assert.equal(spec.openapi, '3.0.3');
  assert.match(spec.info.title, /BhoomiAI/);
  assert.ok(spec.paths['/api/documents']);
  assert.ok(spec.paths['/api/audit-logs']);
  assert.ok(spec.paths['/api/records']);
  assert.ok(spec.paths['/api/docs']);
  assert.ok(spec.components.securitySchemes.cookieAuth);

  const adminHtmlDocs = await fetch(`${baseUrl}/api/docs?format=html`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminHtmlDocs.status, 200);
  assert.match(adminHtmlDocs.headers.get('content-type') ?? '', /text\/html/);
  const html = await adminHtmlDocs.text();
  assert.match(html, /OpenAPI 3\.0\.3/);
  assert.match(html, /\/api\/documents/);
});
