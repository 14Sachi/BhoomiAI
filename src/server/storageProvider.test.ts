import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import test, { after, before } from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { inArray } from 'drizzle-orm';
import { db, pool } from '../db/index.ts';
import { auditLogs, documents, users } from '../db/schema.ts';
import {
  createStorageProvider,
  GcsStorageProvider,
  LocalDiskStorageProvider,
  normalizeStorageKey,
  originalStorageKey,
  processedStorageKey,
  StorageConfigError,
  StorageNotFoundError,
  streamToBuffer,
  type GcsBucketLike,
  type GcsFileLike,
} from '../storage/storageProvider.ts';
import {
  createSessionToken,
  hashPassword,
  SESSION_COOKIE_NAME,
} from './authService.ts';
import { createApiRouter } from './routes.ts';
import { FIXTURES_DIR } from './sampleBatch.ts';

class InMemoryGcsBucket implements GcsBucketLike {
  readonly objects = new Map<string, { data: Buffer; contentType?: string }>();

  file(name: string): GcsFileLike {
    const objects = this.objects;
    return {
      async save(data: Buffer, options?: { resumable?: boolean; contentType?: string }) {
        objects.set(name, { data: Buffer.from(data), contentType: options?.contentType });
      },
      createWriteStream(options?: { resumable?: boolean; contentType?: string }) {
        const chunks: Buffer[] = [];
        const pt = new PassThrough();
        pt.on('data', (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        pt.on('finish', () => {
          objects.set(name, { data: Buffer.concat(chunks), contentType: options?.contentType });
        });
        return pt;
      },
      async exists() {
        return [objects.has(name)];
      },
      createReadStream() {
        const entry = objects.get(name);
        if (!entry) {
          return Readable.from([]);
        }
        return Readable.from([entry.data]);
      },
      async delete() {
        objects.delete(name);
        return [{}];
      },
    };
  }
}

let server: http.Server;
let baseUrl = '';
let tempLocalRoot = '';
let localStorage: LocalDiskStorageProvider;
let gcsBucket: InMemoryGcsBucket;
let gcsStorage: GcsStorageProvider;
let officerToken = '';
let officerUserId = 0;
const createdDocIds: number[] = [];

const runTag = crypto.randomBytes(4).toString('hex');

before(async () => {
  tempLocalRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-storage-test-'));
  localStorage = new LocalDiskStorageProvider(tempLocalRoot);
  gcsBucket = new InMemoryGcsBucket();
  gcsStorage = new GcsStorageProvider({
    bucketName: 'bhoomi-unit-test-bucket',
    keyPrefix: 'env-test',
    bucket: gcsBucket,
  });

  const app = express();
  app.use(express.json());
  app.use('/api-local', createApiRouter({ storage: localStorage }));
  app.use('/api-gcs', createApiRouter({ storage: gcsStorage }));

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const [officer] = await db
    .insert(users)
    .values({
      uid: `local_storage_test_${runTag}`,
      email: `storage-officer-${runTag}@bhoomi.test`,
      fullName: 'Storage Test Officer',
      role: 'officer',
      department: 'Storage Verification Cell',
      passwordHash: await hashPassword('StoragePass123!'),
      authProvider: 'local',
      isActive: true,
    })
    .returning();
  officerUserId = officer.id;
  officerToken = createSessionToken({
    id: officer.id,
    uid: officer.uid,
    role: 'officer',
    tokenVersion: officer.tokenVersion,
  });
});

after(async () => {
  try {
    if (createdDocIds.length > 0) {
      await db.delete(auditLogs).where(inArray(auditLogs.entityId, createdDocIds));
      await db.delete(documents).where(inArray(documents.id, createdDocIds));
    }
    if (officerUserId > 0) {
      await db.delete(auditLogs).where(inArray(auditLogs.actorUserId, [officerUserId]));
      await db.delete(users).where(inArray(users.id, [officerUserId]));
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tempLocalRoot, { recursive: true, force: true }).catch(() => {});
    await pool.end();
  }
});

test('storage key helpers enforce safe confined paths', () => {
  assert.equal(originalStorageKey('abc.pdf'), 'originals/abc.pdf');
  assert.equal(processedStorageKey('abc-processed.png'), 'processed/abc-processed.png');
  assert.equal(normalizeStorageKey('a/b/c.png'), 'a/b/c.png');

  for (const unsafe of ['../secret.txt', '/etc/passwd', 'a\\b.png', '', 'originals//file.txt', 'a\0b.txt']) {
    assert.throws(() => normalizeStorageKey(unsafe), /Invalid|Unsafe/);
  }
  for (const unsafeName of ['../x.png', 'sub/file.png', 'a\\b.png', '']) {
    assert.throws(() => originalStorageKey(unsafeName), /Invalid/);
    assert.throws(() => processedStorageKey(unsafeName), /Invalid/);
  }
});

test('createStorageProvider selects local or gcs by STORAGE_DRIVER and fails closed on invalid config', () => {
  const defaultProvider = createStorageProvider({});
  assert.equal(defaultProvider.driver, 'local');

  const customLocal = createStorageProvider({
    STORAGE_DRIVER: 'local',
    LOCAL_STORAGE_DIR: tempLocalRoot,
  });
  assert.equal(customLocal.driver, 'local');
  assert.ok(customLocal instanceof LocalDiskStorageProvider);
  assert.equal(customLocal.rootDir, path.resolve(tempLocalRoot));

  const gcsProvider = createStorageProvider({
    STORAGE_DRIVER: 'gcs',
    GCS_BUCKET: 'bhoomi-prod-docs',
    GCS_KEY_PREFIX: '/tenant-a/',
  });
  assert.equal(gcsProvider.driver, 'gcs');
  assert.ok(gcsProvider instanceof GcsStorageProvider);
  assert.equal(gcsProvider.bucketName, 'bhoomi-prod-docs');
  assert.equal(gcsProvider.keyPrefix, 'tenant-a');

  assert.throws(
    () => createStorageProvider({ STORAGE_DRIVER: 'gcs' }),
    (err) => err instanceof StorageConfigError && /GCS_BUCKET/.test(err.message),
  );

  assert.throws(
    () => createStorageProvider({ STORAGE_DRIVER: 's3' }),
    (err) => err instanceof StorageConfigError && /Invalid STORAGE_DRIVER/.test(err.message),
  );

  const devPlaceholderFallback = createStorageProvider({
    STORAGE_DRIVER: 'driver',
    NODE_ENV: 'development',
  });
  assert.equal(devPlaceholderFallback.driver, 'local');

  assert.throws(
    () => createStorageProvider({ STORAGE_DRIVER: 'driver', NODE_ENV: 'production' }),
    (err) => err instanceof StorageConfigError && /Invalid STORAGE_DRIVER/.test(err.message),
  );
});

test('LocalDiskStorageProvider supports put/getStream/delete with Buffer and Readable streams', async () => {
  const bufKey = 'originals/unit-buf.txt';
  const bufPayload = Buffer.from('Survey 101 local buffer payload', 'utf-8');
  await localStorage.put(bufKey, bufPayload);
  const readBuf = await streamToBuffer(await localStorage.getStream(bufKey));
  assert.deepEqual(readBuf, bufPayload);

  const streamKey = 'originals/unit-stream.txt';
  const streamPayload = Buffer.from('Survey 102 local stream payload', 'utf-8');
  await localStorage.put(streamKey, Readable.from([streamPayload]));
  const readStream = await streamToBuffer(await localStorage.getStream(streamKey));
  assert.deepEqual(readStream, streamPayload);

  await localStorage.delete(bufKey);
  await assert.rejects(
    () => localStorage.getStream(bufKey),
    (err) => err instanceof StorageNotFoundError && err.statusCode === 404,
  );
  // Deleting an already-missing object is idempotent
  await localStorage.delete(bufKey);
  await localStorage.delete(streamKey);
});

test('GcsStorageProvider supports put/getStream/delete with keyPrefix and missing-object 404', async () => {
  const key = 'originals/unit-gcs.txt';
  const payload = Buffer.from('Survey 201 gcs buffer payload', 'utf-8');
  await gcsStorage.put(key, payload, { contentType: 'text/plain' });

  const storedEntry = gcsBucket.objects.get('env-test/originals/unit-gcs.txt');
  assert.ok(storedEntry, 'Expected prefixed object key in GCS bucket');
  assert.equal(storedEntry.contentType, 'text/plain');

  const roundTrip = await streamToBuffer(await gcsStorage.getStream(key));
  assert.deepEqual(roundTrip, payload);

  const streamKey = 'processed/unit-gcs-stream.png';
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  await gcsStorage.put(streamKey, Readable.from([pngBytes]), { contentType: 'image/png' });
  const roundTripStream = await streamToBuffer(await gcsStorage.getStream(streamKey));
  assert.deepEqual(roundTripStream, pngBytes);

  await gcsStorage.delete(key);
  await assert.rejects(
    () => gcsStorage.getStream(key),
    (err) => err instanceof StorageNotFoundError && err.statusCode === 404,
  );
  await gcsStorage.delete(streamKey);
});

async function runUploadAndViewerFlow(mountPath: string, verifyBackedBy: 'local' | 'gcs') {
  const prevGeminiKey = process.env['GEMINI_API_KEY'];
  delete process.env['GEMINI_API_KEY'];

  try {
    const svgBuffer = await fs.readFile(path.join(FIXTURES_DIR, 'synthetic_scanned_extract.svg'));
    const pngBuffer = await sharp(svgBuffer).png().toBuffer();

    const form = new FormData();
    form.append('languageHint', 'eng');
    form.append(
      'files',
      new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' }),
      'Synthetic_Upload_Test.png',
    );

    const sessionCookie = `${SESSION_COOKIE_NAME}=${officerToken}`;

    const uploadRes = await fetch(`${baseUrl}${mountPath}/documents/upload`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        Cookie: sessionCookie,
      },
      body: form,
    });
    assert.equal(uploadRes.status, 201);

    const uploadBody = (await uploadRes.json()) as {
      results: Array<{ accepted: boolean; documentId: number; processingStatus: string }>;
    };
    assert.equal(uploadBody.results.length, 1);
    assert.equal(uploadBody.results[0].accepted, true);
    const docId = uploadBody.results[0].documentId;
    createdDocIds.push(docId);

    // 1. Document viewer route MUST remain authenticated
    const unauthRes = await fetch(`${baseUrl}${mountPath}/documents/${docId}/file`);
    assert.equal(unauthRes.status, 401);

    // 2. Authenticated GET /documents/:id/file (original) streams exact uploaded bytes
    const origRes = await fetch(`${baseUrl}${mountPath}/documents/${docId}/file?variant=original`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(origRes.status, 200);
    assert.equal(origRes.headers.get('content-type'), 'image/png');
    assert.equal(origRes.headers.get('cache-control'), 'private, no-store');
    const origDownloaded = Buffer.from(await origRes.arrayBuffer());
    assert.deepEqual(origDownloaded, pngBuffer);

    // 3. Authenticated GET /documents/:id/file?variant=processed streams restored PNG from active driver
    const procRes = await fetch(`${baseUrl}${mountPath}/documents/${docId}/file?variant=processed`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(procRes.status, 200);
    assert.equal(procRes.headers.get('content-type'), 'image/png');
    const procDownloaded = Buffer.from(await procRes.arrayBuffer());
    assert.deepEqual(procDownloaded.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    if (verifyBackedBy === 'gcs') {
      const keys = Array.from(gcsBucket.objects.keys());
      assert.ok(keys.some((k) => k.startsWith('env-test/originals/')), 'Original must be stored in GCS');
      assert.ok(keys.some((k) => k.startsWith('env-test/processed/')), 'Processed PNG must be stored in GCS');
    } else {
      const origEntries = await fs.readdir(path.join(tempLocalRoot, 'originals'));
      const procEntries = await fs.readdir(path.join(tempLocalRoot, 'processed'));
      assert.ok(origEntries.length >= 1, 'Original must exist in LocalDisk rootDir/originals');
      assert.ok(procEntries.length >= 1, 'Processed PNG must exist in LocalDisk rootDir/processed');
    }

    // 4. Verify delete removes objects and GET returns 404
    const storage = verifyBackedBy === 'gcs' ? gcsStorage : localStorage;
    const { eq } = await import('drizzle-orm');
    const [docRow] = await db.select().from(documents).where(eq(documents.id, docId)).limit(1);
    assert.ok(docRow);
    await storage.delete(originalStorageKey(docRow.storedFilename));
    if (docRow.processedFilename) {
      await storage.delete(processedStorageKey(docRow.processedFilename));
    }

    const missingAfterDelete = await fetch(
      `${baseUrl}${mountPath}/documents/${docId}/file?variant=original`,
      { headers: { Cookie: sessionCookie } },
    );
    assert.equal(missingAfterDelete.status, 404);
  } finally {
    if (prevGeminiKey === undefined) {
      delete process.env['GEMINI_API_KEY'];
    } else {
      process.env['GEMINI_API_KEY'] = prevGeminiKey;
    }
  }
}

test('upload, processing, and authenticated /documents/:id/file streaming work end-to-end with LocalDisk driver', async () => {
  await runUploadAndViewerFlow('/api-local', 'local');
});

test('upload, processing, and authenticated /documents/:id/file streaming work end-to-end with GCS driver', async () => {
  await runUploadAndViewerFlow('/api-gcs', 'gcs');
});

test('upload endpoint rejects renamed .exe and mismatched-MIME uploads with 400', async () => {
  const sessionCookie = `${SESSION_COOKIE_NAME}=${officerToken}`;
  const fakeExe = Buffer.concat([Buffer.from('MZ\x90\x00\x03\x00\x00\x00'), Buffer.alloc(128)]);

  const exeForm = new FormData();
  exeForm.append('files', new Blob([new Uint8Array(fakeExe)], { type: 'application/pdf' }), 'renamed.pdf');

  const exeRes = await fetch(`${baseUrl}/api-local/documents/upload`, {
    method: 'POST',
    headers: {
      Origin: baseUrl,
      Cookie: sessionCookie,
    },
    body: exeForm,
  });
  assert.equal(exeRes.status, 400);
  const exeBody = (await exeRes.json()) as {
    error?: string;
    results: Array<{ accepted: boolean; error?: string }>;
  };
  assert.equal(exeBody.results[0].accepted, false);
  assert.match(exeBody.error ?? '', /do not match|signature/i);
});
