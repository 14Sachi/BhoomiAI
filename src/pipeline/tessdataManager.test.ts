import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  ensureTessdataDownloaded,
  formatActionableTessdataError,
  formatTessdataStatusSummary,
  getConfiguredTessdataLanguages,
  getTessdataUrl,
  inspectTessdataStatus,
  verifyStartupTessdata,
} from './tessdataManager.ts';

function makeGzipPayload(sizeBytes: number): Uint8Array<ArrayBuffer> {
  const gz = gzipSync(Buffer.alloc(sizeBytes, 0x41));
  return new Uint8Array(gz);
}

test('getConfiguredTessdataLanguages defaults to eng+hin and parses comma/plus/space including mar', () => {
  const prev = process.env['BHOOMI_TESSDATA_LANGS'];
  try {
    delete process.env['BHOOMI_TESSDATA_LANGS'];
    assert.deepEqual(getConfiguredTessdataLanguages(), ['eng', 'hin']);

    process.env['BHOOMI_TESSDATA_LANGS'] = 'eng,hin,mar';
    assert.deepEqual(getConfiguredTessdataLanguages(), ['eng', 'hin', 'mar']);

    process.env['BHOOMI_TESSDATA_LANGS'] = 'eng+hin mar+eng';
    assert.deepEqual(getConfiguredTessdataLanguages(), ['eng', 'hin', 'mar']);
  } finally {
    if (prev === undefined) delete process.env['BHOOMI_TESSDATA_LANGS'];
    else process.env['BHOOMI_TESSDATA_LANGS'] = prev;
  }
});

test('inspectTessdataStatus reports missing, empty, too_small, and ok', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-tessdata-inspect-'));
  try {
    await fs.writeFile(path.join(dir, 'empty.traineddata'), Buffer.alloc(0));
    await fs.writeFile(path.join(dir, 'small.traineddata'), Buffer.alloc(50, 1));
    await fs.writeFile(path.join(dir, 'eng.traineddata'), Buffer.alloc(200, 1));

    const status = await inspectTessdataStatus(['missing', 'empty', 'small', 'eng'], dir, {
      missing: 100,
      empty: 100,
      small: 100,
      eng: 100,
    });

    assert.equal(status.dir, path.resolve(dir));
    assert.equal(status.allAvailable, false);
    assert.deepEqual(status.missing, ['missing', 'empty', 'small']);
    assert.equal(status.languages.missing.reason, 'missing');
    assert.equal(status.languages.empty.reason, 'empty');
    assert.equal(status.languages.small.reason, 'too_small');
    assert.equal(status.languages.eng.available, true);
    assert.equal(status.languages.eng.sizeBytes, 200);

    const summary = formatTessdataStatusSummary(status);
    assert.match(summary, /missing=MISSING/);
    assert.match(summary, /empty=EMPTY\(0B\)/);
    assert.match(summary, /small=TOO_SMALL\(50B < min 100B\)/);
    assert.match(summary, /eng=ok\(200B\)/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('getTessdataUrl supports default CDN, plain mirror, and {lang} template mirror', () => {
  const prev = process.env['BHOOMI_TESSDATA_BASE_URL'];
  try {
    delete process.env['BHOOMI_TESSDATA_BASE_URL'];
    assert.equal(
      getTessdataUrl('eng'),
      'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
    );
    assert.equal(
      getTessdataUrl('mar'),
      'https://cdn.jsdelivr.net/npm/@tesseract.js-data/mar/4.0.0_best_int/mar.traineddata.gz',
    );

    assert.equal(
      getTessdataUrl('hin', 'https://mirror.example.org/tessdata/'),
      'https://mirror.example.org/tessdata/hin.traineddata.gz',
    );
    assert.equal(
      getTessdataUrl('hin', 'https://mirror.example.org/pkg/{lang}/4.0.0'),
      'https://mirror.example.org/pkg/hin/4.0.0/hin.traineddata.gz',
    );

    process.env['BHOOMI_TESSDATA_BASE_URL'] = 'https://env-mirror.example.org/files';
    assert.equal(getTessdataUrl('eng'), 'https://env-mirror.example.org/files/eng.traineddata.gz');
  } finally {
    if (prev === undefined) delete process.env['BHOOMI_TESSDATA_BASE_URL'];
    else process.env['BHOOMI_TESSDATA_BASE_URL'] = prev;
  }
});

test('ensureTessdataDownloaded retries 3 times with exponential backoff and succeeds on later attempt', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-tessdata-retry-'));
  const delays: number[] = [];
  const warnings: string[] = [];
  const calls: string[] = [];
  const validGz = makeGzipPayload(256);

  try {
    const paths = await ensureTessdataDownloaded(['hin'], dir, {
      baseUrl: 'https://mirror.test/tessdata',
      minSizeBytesByLang: { hin: 200 },
      maxRetries: 3,
      baseDelayMs: 50,
      sleepFn: async (ms) => {
        delays.push(ms);
      },
      warnFn: (msg) => warnings.push(msg),
      fetchFn: async (input) => {
        calls.push(String(input));
        if (calls.length < 4) {
          return new Response('server error', { status: 503, statusText: 'Service Unavailable' });
        }
        return new Response(validGz, { status: 200 });
      },
    });

    assert.equal(calls.length, 4);
    assert.ok(calls.every((u) => u === 'https://mirror.test/tessdata/hin.traineddata.gz'));
    assert.deepEqual(delays, [50, 100, 200]);
    assert.equal(warnings.length, 3);
    assert.equal(paths.length, 1);

    const stat = await fs.stat(paths[0]);
    assert.equal(stat.size, 256);
    const entries = await fs.readdir(dir);
    assert.deepEqual(entries, ['hin.traineddata']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('ensureTessdataDownloaded rejects undersized payloads, replaces truncated files, cleans temp files, and throws actionable error', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-tessdata-invalid-'));
  const warnings: string[] = [];
  const tinyGz = makeGzipPayload(20);
  const validGz = makeGzipPayload(300);

  try {
    // 1. Existing truncated file triggers re-download and gets replaced
    await fs.writeFile(path.join(dir, 'eng.traineddata'), Buffer.alloc(10, 0));
    let attempt = 0;
    await ensureTessdataDownloaded(['eng'], dir, {
      baseUrl: 'https://mirror.test/data',
      minSizeBytesByLang: { eng: 200 },
      maxRetries: 2,
      baseDelayMs: 0,
      warnFn: (msg) => warnings.push(msg),
      fetchFn: async () => {
        attempt += 1;
        if (attempt === 1) return new Response(new Uint8Array(0), { status: 200 });
        if (attempt === 2) return new Response(tinyGz, { status: 200 });
        return new Response(validGz, { status: 200 });
      },
    });
    assert.equal(attempt, 3);
    assert.ok(warnings.some((w) => w.includes('is invalid')));
    const engStat = await fs.stat(path.join(dir, 'eng.traineddata'));
    assert.equal(engStat.size, 300);

    // 2. Exhausting retries leaves no .tmp files and throws actionable message
    await assert.rejects(
      ensureTessdataDownloaded(['mar'], dir, {
        baseUrl: 'https://blocked.test/tessdata',
        minSizeBytesByLang: { mar: 200 },
        maxRetries: 3,
        baseDelayMs: 0,
        warnFn: () => {},
        fetchFn: async () => new Response(tinyGz, { status: 200 }),
      }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /mar\.traineddata/);
        assert.match(err.message, /https:\/\/blocked\.test\/tessdata\/mar\.traineddata\.gz/);
        assert.match(err.message, /4 attempt\(s\)/);
        assert.match(err.message, /BHOOMI_TESSDATA_BASE_URL/);
        assert.match(err.message, /too small/);
        return true;
      },
    );

    const entries = await fs.readdir(dir);
    assert.deepEqual(entries, ['eng.traineddata']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('verifyStartupTessdata logs path/status, warns in dev, and refuses to start in production when missing', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-tessdata-startup-'));
  const logs: string[] = [];
  const warnings: string[] = [];

  try {
    // Dev mode: warns loudly with absolute path and status, does not throw
    const devResult = await verifyStartupTessdata({
      isProduction: false,
      langs: ['eng', 'hin'],
      cacheDir: dir,
      logFn: (m) => logs.push(m),
      warnFn: (m) => warnings.push(m),
      options: {
        baseUrl: 'https://blocked.test/tessdata',
        minSizeBytesByLang: { eng: 100, hin: 100 },
        maxRetries: 0,
        baseDelayMs: 0,
        fetchFn: async () => {
          throw new Error('network blocked');
        },
      },
    });
    assert.equal(devResult.allAvailable, false);
    assert.ok(logs.some((l) => l.includes(path.resolve(dir))));
    assert.ok(warnings.some((w) => w.includes('eng=MISSING') && w.includes('hin=MISSING')));

    // Production mode: throws actionable error and refuses to start
    await assert.rejects(
      verifyStartupTessdata({
        isProduction: true,
        langs: ['eng', 'hin'],
        cacheDir: dir,
        logFn: () => {},
        warnFn: () => {},
        options: {
          baseUrl: 'https://blocked.test/tessdata',
          minSizeBytesByLang: { eng: 100, hin: 100 },
          maxRetries: 0,
          baseDelayMs: 0,
          fetchFn: async () => {
            throw new Error('network blocked');
          },
        },
      }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Missing or invalid Tesseract language data/);
        assert.match(err.message, /eng\.traineddata/);
        assert.match(err.message, /hin\.traineddata/);
        assert.match(err.message, /network blocked/);
        assert.match(err.message, /BHOOMI_TESSDATA_BASE_URL/);
        return true;
      },
    );

    const formatted = formatActionableTessdataError(devResult, 'offline');
    assert.match(formatted, /npm run prepare-tessdata/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
