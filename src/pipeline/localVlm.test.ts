import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import {
  LocalVlmError,
  checkLocalVlmHealth,
  parseOcrTierOrder,
  runLocalVlmOcr,
  validateSidecarBaseUrl,
} from './localVlmClient.ts';
import { runOcrEngine } from './ocrEngine.ts';
import { parseOcrFailureReason, getOcrNotice } from './ocrFailure.ts';

async function createSamplePng(): Promise<Buffer> {
  const svg = `
    <svg width="700" height="220" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="24" y="68" font-family="DejaVu Sans, sans-serif" font-size="28" fill="#000000">Survey Number: 142/3</text>
      <text x="24" y="120" font-family="DejaVu Sans, sans-serif" font-size="28" fill="#000000">Village: Bhimpura</text>
      <text x="24" y="172" font-family="DejaVu Sans, sans-serif" font-size="28" fill="#000000">District: Nagpur</text>
    </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function startHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}

async function getClosedLocalUrl(): Promise<string> {
  const srv = await startHttpServer((_req, res) => {
    res.writeHead(200);
    res.end();
  });
  const url = srv.url;
  await srv.close();
  return url;
}

describe('localVlmClient helpers', () => {
  it('validates sidecar base URLs and strips credentials/query/hash', () => {
    assert.equal(validateSidecarBaseUrl('http://127.0.0.1:8001/'), 'http://127.0.0.1:8001');
    assert.equal(
      validateSidecarBaseUrl('https://user:secret@ocr.internal:8443/v1/?foo=bar#frag'),
      'https://ocr.internal:8443/v1',
    );
    assert.equal(validateSidecarBaseUrl('file:///etc/passwd'), null);
    assert.equal(validateSidecarBaseUrl('ftp://example.com'), null);
    assert.equal(validateSidecarBaseUrl('not-a-url'), null);
    assert.equal(validateSidecarBaseUrl('   '), null);
  });

  it('parses OCR_TIER_ORDER cleanly with defaults and deduplication', () => {
    assert.deepEqual(parseOcrTierOrder(''), ['tesseract', 'local_vlm', 'vision']);
    assert.deepEqual(parseOcrTierOrder('local_vlm, tesseract, local_vlm, invalid, vision'), [
      'local_vlm',
      'tesseract',
      'vision',
    ]);
    assert.deepEqual(parseOcrTierOrder('unknown_only'), ['tesseract', 'local_vlm', 'vision']);
  });
});

describe('checkLocalVlmHealth', () => {
  it('reports unconfigured, ready, degraded, and unreachable accurately', async () => {
    const uncfg = await checkLocalVlmHealth({ baseUrl: '' });
    assert.equal(uncfg.configured, false);
    assert.equal(uncfg.status, 'unconfigured');

    const badUrl = await checkLocalVlmHealth({ baseUrl: 'javascript:alert(1)' });
    assert.equal(badUrl.configured, true);
    assert.equal(badUrl.status, 'degraded');

    const readySrv = await startHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ready',
          ready: true,
          modelLoaded: true,
          model: 'PaddlePaddle/PaddleOCR-VL-1.6',
          device: 'cpu',
        }),
      );
    });
    try {
      const ready = await checkLocalVlmHealth({ baseUrl: readySrv.url });
      assert.equal(ready.status, 'ready');
      assert.equal(ready.reachable, true);
      assert.equal(ready.model, 'PaddlePaddle/PaddleOCR-VL-1.6');
      assert.equal(ready.device, 'cpu');
    } finally {
      await readySrv.close();
    }

    const degSrv = await startHttpServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'loading' }));
    });
    try {
      const deg = await checkLocalVlmHealth({ baseUrl: degSrv.url });
      assert.equal(deg.status, 'degraded');
      assert.equal(deg.reachable, true);
    } finally {
      await degSrv.close();
    }

    const closedUrl = await getClosedLocalUrl();
    const down = await checkLocalVlmHealth({ baseUrl: closedUrl, timeoutMs: 500 });
    assert.equal(down.status, 'unreachable');
    assert.equal(down.reachable, false);
  });
});

describe('runLocalVlmOcr HTTP protocol (stub server)', () => {
  it('parses text, lines, boxes, forwards X-Sidecar-Key, and retries 503', async () => {
    let attempts = 0;
    let seenKey: string | undefined;
    const srv = await startHttpServer((req, res) => {
      if (req.url === '/ocr' && req.method === 'POST') {
        attempts += 1;
        seenKey = typeof req.headers['x-sidecar-key'] === 'string'
          ? req.headers['x-sidecar-key']
          : undefined;
        req.resume();
        req.on('end', () => {
          if (attempts === 1) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'warming up' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              text: 'Survey Number: 142/3\nVillage: Bhimpura',
              meanConfidence: 93.4,
              lines: [
                { text: 'Survey Number: 142/3', confidence: 94.2, box: [10, 20, 300, 50] },
                { text: 'Village: Bhimpura', confidence: 92.6, box: null },
              ],
              model: 'PaddlePaddle/PaddleOCR-VL-1.6',
              device: 'cpu',
              processingTimeMs: 420,
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const png = await createSamplePng();
      const out = await runLocalVlmOcr(png, {
        baseUrl: srv.url,
        apiKey: 'stub-sidecar-secret',
        retries: 1,
        timeoutMs: 2000,
      });
      assert.equal(attempts, 2);
      assert.equal(seenKey, 'stub-sidecar-secret');
      assert.equal(out.model, 'PaddlePaddle/PaddleOCR-VL-1.6');
      assert.equal(out.meanConfidence, 93.4);
      assert.equal(out.lines.length, 2);
      assert.deepEqual(out.lines[0].box, [10, 20, 300, 50]);
      assert.equal(out.lines[1].box, null);
    } finally {
      await srv.close();
    }
  });

  it('does not retry 400 errors and aborts on timeout', async () => {
    let badReqCount = 0;
    const srv400 = await startHttpServer((req, res) => {
      badReqCount += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(400);
        res.end('bad image');
      });
    });

    const slowSrv = await startHttpServer((req, _res) => {
      req.resume();
      // Intentionally hold connection past timeout
    });

    try {
      const png = await createSamplePng();
      await assert.rejects(
        () => runLocalVlmOcr(png, { baseUrl: srv400.url, retries: 2, timeoutMs: 1000 }),
        (err: unknown) => err instanceof LocalVlmError && err.code === 'http_error' && err.statusCode === 400,
      );
      assert.equal(badReqCount, 1);

      await assert.rejects(
        () => runLocalVlmOcr(png, { baseUrl: slowSrv.url, retries: 0, timeoutMs: 500 }),
        (err: unknown) => err instanceof LocalVlmError && err.code === 'timeout',
      );
    } finally {
      await srv400.close();
      await slowSrv.close();
    }
  });
});

describe('runOcrEngine local_vlm integration & fallback', () => {
  it('completes via Tesseract and records local_vlm_unavailable when sidecar is stopped', async () => {
    const png = await createSamplePng();
    const closedUrl = await getClosedLocalUrl();
    const prevUrl = process.env['OCR_SIDECAR_URL'];
    const prevRetries = process.env['OCR_SIDECAR_RETRIES'];
    const prevTimeout = process.env['OCR_SIDECAR_TIMEOUT_MS'];
    process.env['OCR_SIDECAR_URL'] = closedUrl;
    process.env['OCR_SIDECAR_RETRIES'] = '0';
    process.env['OCR_SIDECAR_TIMEOUT_MS'] = '500';

    try {
      const res = await runOcrEngine('sample.png', 'scanned_image', 'eng', {
        fileBuffer: png,
        restoredBuffer: png,
        originalMimeType: 'image/png',
        qualityAssessment: 'unclear',
        ocrMode: 'hybrid_tiered',
        tierOrder: ['tesseract', 'local_vlm', 'vision'],
      });
      assert.equal(res.processingStatus, 'completed');
      assert.equal(res.engineTier, 'local');
      assert.match(res.rawText, /142\/3/);
      assert.equal(res.failureReason, 'local_vlm_unavailable');
      assert.equal(parseOcrFailureReason(res.errorInfo, res.processingStatus), 'local_vlm_unavailable');
      assert.match(res.warning ?? '', /Local VLM sidecar unavailable/i);
      // A successful Tesseract fallback must be worded as a warning, never as "OCR failed".
      assert.doesNotMatch(res.errorInfo ?? '', /OCR failed/i);
      const notice = getOcrNotice({
        failureReason: res.failureReason,
        errorInfo: res.errorInfo,
        ocrStatus: res.processingStatus,
        processingStatus: 'completed',
      });
      assert.equal(notice?.severity, 'warning');
      assert.equal(notice?.text, 'Local OCR model unavailable; read with Tesseract');
    } finally {
      if (prevUrl === undefined) delete process.env['OCR_SIDECAR_URL'];
      else process.env['OCR_SIDECAR_URL'] = prevUrl;
      if (prevRetries === undefined) delete process.env['OCR_SIDECAR_RETRIES'];
      else process.env['OCR_SIDECAR_RETRIES'] = prevRetries;
      if (prevTimeout === undefined) delete process.env['OCR_SIDECAR_TIMEOUT_MS'];
      else process.env['OCR_SIDECAR_TIMEOUT_MS'] = prevTimeout;
    }
  });

  it('uses local_vlm when sidecar responds for both direct and unclear-scan escalation', async () => {
    const png = await createSamplePng();
    const stubCaller = async () => ({
      text: 'Survey Number: 142/3\nVillage: Bhimpura\nDistrict: Nagpur',
      meanConfidence: 95.1,
      lines: [
        { text: 'Survey Number: 142/3', confidence: 95.1, box: [10, 10, 200, 40] as [number, number, number, number] },
      ],
      model: 'PaddlePaddle/PaddleOCR-VL-1.6',
      device: 'cpu',
      processingTimeMs: 123,
    });

    const direct = await runOcrEngine('sample.png', 'scanned_image', 'eng', {
      fileBuffer: png,
      restoredBuffer: png,
      originalMimeType: 'image/png',
      qualityAssessment: 'clear',
      ocrMode: 'hybrid_tiered',
      forceLocalVlm: true,
      localVlmCaller: stubCaller,
    });
    assert.equal(direct.engineTier, 'local_vlm');
    assert.equal(direct.routingTier, 'local_vlm_direct');
    assert.equal(direct.failureReason, null);
    assert.equal(direct.meanConfidence, 95.1);

    const escalated = await runOcrEngine('sample.png', 'scanned_image', 'eng', {
      fileBuffer: png,
      restoredBuffer: png,
      originalMimeType: 'image/png',
      qualityAssessment: 'unclear',
      ocrMode: 'hybrid_tiered',
      tierOrder: ['tesseract', 'local_vlm', 'vision'],
      localVlmCaller: stubCaller,
    });
    assert.equal(escalated.engineTier, 'local_vlm');
    assert.equal(escalated.routingTier, 'escalated_to_local_vlm');
    assert.equal(escalated.failureReason, null);
  });
});
