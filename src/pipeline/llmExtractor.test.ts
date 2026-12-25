import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import express from 'express';
import {
  DEFAULT_VALIDATION_SETTINGS,
  LAND_FIELD_ORDER,
  type PipelineStageRecord,
} from '../types/bhoomi.ts';
import { assessConfidenceAndRoute } from './confidenceRouter.ts';
import { attachDocumentKindHintToStages } from './documentKind.ts';
import {
  extractLandRecordFields,
  mergeWithLlmExtraction,
} from './extractor.ts';
import {
  ALL_LLM_FIELD_NAMES,
  OLLAMA_EXTRACTION_JSON_SCHEMA,
  extractWithOllama,
  findVerbatimEvidenceOffsets,
  groundOllamaOutput,
  normalizeForGrounding,
  validateOllamaBaseUrl,
  type OllamaStructuredOutput,
} from './llmExtractor.ts';
import {
  createMigratedPGlitePool,
  resetPGliteTables,
  type PGlitePoolAdapter,
} from '../server/testPostgresHelper.ts';
import {
  LocalDiskStorageProvider,
  originalStorageKey,
} from '../storage/storageProvider.ts';

function startStubServer(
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
  const srv = await startStubServer((_req, res) => {
    res.writeHead(200);
    res.end();
  });
  const url = srv.url;
  await srv.close();
  return url;
}

function emptyStructuredOutput(
  overrides: Partial<OllamaStructuredOutput> = {},
): OllamaStructuredOutput {
  return {
    ownerName: null,
    surveyNumber: null,
    khasraNumber: null,
    khataNumber: null,
    area: null,
    areaUnit: null,
    village: null,
    tehsil: null,
    district: null,
    landType: null,
    ownershipDetails: null,
    mutationNumber: null,
    registrationNumber: null,
    buyerName: null,
    ownerRelation: null,
    documentKind: null,
    ...overrides,
  };
}

const AUDIT_ENGLISH_SALE_DEED = `
  BY
  Smt. AARTHI KANNAN D/o V.KANNAN W/o HARISH ANANTHANARAYANAN
  Age: 43 years Occupation: Private Bank Employee
  R/o # P1 SRUTHILAYA APARTMENT, ... CHENNAI 600 087, TAMIL NADU
  hereinafter called the "SELLER" ...
  IN FAVOUR OF
  Sri. B. RAVIKUMAR DAVID S/o BONNIE
  Age: 63 years Occupation: Retired
`;

describe('llmExtractor URL validation (localhost-only)', () => {
  it('allows only localhost, 127.0.0.1, and ::1 and strips credentials/query/hash', () => {
    assert.deepEqual(validateOllamaBaseUrl('http://localhost:11434/'), {
      url: 'http://localhost:11434',
      error: null,
      blockedRemote: false,
    });
    assert.deepEqual(
      validateOllamaBaseUrl('http://user:pass@127.0.0.1:11434/sub/?a=1#frag'),
      {
        url: 'http://127.0.0.1:11434/sub',
        error: null,
        blockedRemote: false,
      },
    );
    assert.equal(validateOllamaBaseUrl('http://[::1]:11434').url, 'http://[::1]:11434');
    assert.equal(validateOllamaBaseUrl('').url, null);
    assert.equal(validateOllamaBaseUrl('').blockedRemote, false);
  });

  it('blocks remote hosts, private LAN IPs, metadata IPs, and unsafe schemes', () => {
    for (const bad of [
      'https://example.com',
      'http://10.0.0.1:11434',
      'http://192.168.1.50:11434',
      'http://169.254.169.254/latest/meta-data',
      'http://ollama.internal:11434',
    ]) {
      const res = validateOllamaBaseUrl(bad);
      assert.equal(res.url, null, `expected ${bad} to be blocked`);
      assert.equal(res.blockedRemote, true, `expected ${bad} blockedRemote=true`);
    }
    const ftp = validateOllamaBaseUrl('file:///etc/passwd');
    assert.equal(ftp.url, null);
    assert.equal(ftp.blockedRemote, false);
    const bad = validateOllamaBaseUrl('not a url');
    assert.equal(bad.url, null);
    assert.equal(bad.blockedRemote, false);
  });

  it('refuses to call remote URLs in extractWithOllama without making any network request', async () => {
    let called = false;
    const res = await extractWithOllama('Survey Number: 142/3', {
      baseUrl: 'https://example.com',
      fetchImpl: async () => {
        called = true;
        throw new Error('must not call fetch');
      },
    });
    assert.equal(called, false);
    assert.equal(res.ok, false);
    assert.equal(res.attempts, 0);
    assert.match(res.failureReason ?? '', /localhost/i);
  });
});

describe('llmExtractor schema and grounding', () => {
  it('JSON schema covers all 13 LAND_FIELD_ORDER fields plus buyerName, ownerRelation, documentKind', () => {
    const props = OLLAMA_EXTRACTION_JSON_SCHEMA['properties'] as Record<string, unknown>;
    const required = OLLAMA_EXTRACTION_JSON_SCHEMA['required'] as string[];
    const expectedKeys = [...LAND_FIELD_ORDER, 'buyerName', 'ownerRelation', 'documentKind'];

    assert.equal(LAND_FIELD_ORDER.length, 13);
    assert.equal(ALL_LLM_FIELD_NAMES.length, 15);
    assert.equal(OLLAMA_EXTRACTION_JSON_SCHEMA['additionalProperties'], false);
    for (const key of expectedKeys) {
      assert.ok(key in props, `missing schema property: ${key}`);
      assert.ok(required.includes(key), `missing schema required key: ${key}`);
    }
  });

  it('matches verbatim after whitespace and Devanagari-numeral normalization with exact character offsets', () => {
    const ocr = 'क्षेत्रफल:\n  २.५०   हेक्टेयर\nखाता संख्या: ४४१२';
    assert.equal(normalizeForGrounding('२.५०   हेक्टेयर'), '2.50 हेक्टेयर');

    const areaMatch = findVerbatimEvidenceOffsets(ocr, '2.50 हेक्टेयर');
    assert.ok(areaMatch, 'expected Devanagari numeral match');
    assert.equal(
      normalizeForGrounding(ocr.slice(areaMatch.start, areaMatch.end)),
      '2.50 हेक्टेयर',
    );

    const khataMatch = findVerbatimEvidenceOffsets(ocr, '4412');
    assert.ok(khataMatch);
    assert.equal(ocr.slice(khataMatch.start, khataMatch.end), '४४१२');

    // Case-sensitive mismatch is rejected
    assert.equal(findVerbatimEvidenceOffsets('Village: Bhimpura', 'bhimpura'), null);

    // Hallucinated value not in OCR text is rejected
    assert.equal(findVerbatimEvidenceOffsets('Village: Bhimpura', 'Nagpur'), null);

    // Aadhaar and PAN patterns are never accepted
    assert.equal(findVerbatimEvidenceOffsets('ID: 1234 5678 9012', '1234 5678 9012'), null);
    assert.equal(findVerbatimEvidenceOffsets('PAN: ABCDE1234F', 'ABCDE1234F'), null);
  });

  it('groundOllamaOutput rejects hallucinated values as not_found and counts grounding rejections', () => {
    const ocr = 'Survey Number: 142/3\nVillage: Bhimpura\nArea: 2.50 Acres';
    const grounded = groundOllamaOutput(
      ocr,
      emptyStructuredOutput({
        surveyNumber: '142/3',
        village: 'Bhimpura',
        district: 'Hallucinated District',
        tehsil: '1234 5678 9012',
        documentKind: 'land_record_extract',
      }),
      'qwen2.5:7b-instruct',
      1,
      42,
    );

    assert.equal(grounded.ok, true);
    assert.equal(grounded.proposedCount, 4);
    assert.equal(grounded.acceptedCount, 2);
    assert.equal(grounded.groundingRejectedCount, 2);
    assert.deepEqual(grounded.groundingRejectedFields, ['tehsil', 'district']);

    assert.equal(grounded.fields.surveyNumber?.extractedValue, '142/3');
    assert.equal(grounded.fields.surveyNumber?.source, 'llm');
    assert.equal(grounded.fields.district?.status, 'not_found');
    assert.equal(grounded.fields.district?.extractedValue, null);
    assert.equal(grounded.fields.tehsil?.status, 'not_found');
  });
});

describe('llmExtractor HTTP protocol with local stub Ollama server', () => {
  it('sends temperature 0, stream false, JSON schema, masks PII, and extracts audit English sale deed with offsets', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    const deedWithPii = `${AUDIT_ENGLISH_SALE_DEED}\nAadhaar: 1234 5678 9012 PAN: ABCDE1234F`;

    const srv = await startStubServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/chat') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          capturedBody = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              message: {
                role: 'assistant',
                content: JSON.stringify(
                  emptyStructuredOutput({
                    ownerName: 'AARTHI KANNAN',
                    ownerRelation: 'D/o V.KANNAN W/o HARISH ANANTHANARAYANAN',
                    buyerName: 'B. RAVIKUMAR DAVID',
                    documentKind: 'sale_deed',
                  }),
                ),
              },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const res = await extractWithOllama(deedWithPii, {
        baseUrl: srv.url,
        model: 'qwen2.5:7b-instruct',
        documentKindHint: 'sale_deed',
      });

      assert.ok(capturedBody);
      assert.equal(capturedBody['stream'], false);
      assert.deepEqual(capturedBody['options'], { temperature: 0 });
      assert.deepEqual(capturedBody['format'], OLLAMA_EXTRACTION_JSON_SCHEMA);

      // Verify Aadhaar and PAN were masked before sending to Ollama
      const sentMessages = JSON.stringify(capturedBody['messages']);
      assert.ok(!sentMessages.includes('1234 5678 9012'), 'Aadhaar leaked to Ollama prompt');
      assert.ok(!sentMessages.includes('ABCDE1234F'), 'PAN leaked to Ollama prompt');

      assert.equal(res.ok, true);
      assert.equal(res.documentKind, 'sale_deed');
      assert.equal(res.fields.ownerName?.extractedValue, 'AARTHI KANNAN');
      assert.equal(res.buyerField?.extractedValue, 'B. RAVIKUMAR DAVID');
      assert.equal(res.ownerRelation, 'D/o V.KANNAN W/o HARISH ANANTHANARAYANAN');
      assert.equal(res.groundingRejectedCount, 0);

      // Every extracted value carries valid character offsets into the original text
      for (const f of [res.fields.ownerName, res.buyerField]) {
        assert.ok(f);
        assert.equal(typeof f.evidenceStart, 'number');
        assert.equal(typeof f.evidenceEnd, 'number');
        assert.equal(
          deedWithPii.slice(f.evidenceStart!, f.evidenceEnd!),
          f.extractedValue,
        );
      }
      assert.ok(res.ownerRelationEvidence);
      assert.equal(
        deedWithPii.slice(res.ownerRelationEvidence.start, res.ownerRelationEvidence.end),
        res.ownerRelation,
      );
    } finally {
      await srv.close();
    }
  });

  it('retries twice (3 attempts) on invalid JSON, schema mismatch, or 503 and fails safe', async () => {
    let attempts = 0;
    const srv = await startStubServer((req, res) => {
      attempts += 1;
      req.resume();
      req.on('end', () => {
        if (attempts === 1) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'loading' }));
          return;
        }
        if (attempts === 2) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: { content: 'not valid json{{' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: { content: JSON.stringify({ unexpected: true }) } }));
      });
    });

    try {
      const res = await extractWithOllama('Survey Number: 142/3', {
        baseUrl: srv.url,
        model: 'qwen2.5:7b-instruct',
        retries: 2,
      });
      assert.equal(attempts, 3);
      assert.equal(res.ok, false);
      assert.equal(res.attempts, 3);
      assert.match(res.failureReason ?? '', /schema/i);
    } finally {
      await srv.close();
    }
  });

  it('does not retry non-429 4xx responses and fails safe on closed port or timeout', async () => {
    let attempts400 = 0;
    const badSrv = await startStubServer((req, res) => {
      attempts400 += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad request' }));
      });
    });
    try {
      const r400 = await extractWithOllama('Survey Number: 142/3', {
        baseUrl: badSrv.url,
        retries: 2,
      });
      assert.equal(attempts400, 1);
      assert.equal(r400.ok, false);
      assert.match(r400.failureReason ?? '', /HTTP 400/);
    } finally {
      await badSrv.close();
    }

    const closedUrl = await getClosedLocalUrl();
    const rClosed = await extractWithOllama('Survey Number: 142/3', {
      baseUrl: closedUrl,
      timeoutMs: 500,
      retries: 1,
    });
    assert.equal(rClosed.ok, false);
    assert.ok(rClosed.failureReason);

    const slowSrv = await startStubServer((req, res) => {
      req.resume();
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end('{}');
        }
      }, 1500);
    });
    try {
      const rTimeout = await extractWithOllama('Survey Number: 142/3', {
        baseUrl: slowSrv.url,
        timeoutMs: 500,
        retries: 0,
      });
      assert.equal(rTimeout.ok, false);
      assert.match(rTimeout.failureReason ?? '', /timed out/i);
    } finally {
      await slowSrv.close();
    }
  });
});

describe('merge precedence and confidence cap', () => {
  it('keeps rule-based values on conflict and fills only gaps with source=llm', () => {
    const text = 'Survey Number: 142/3\nVillage: Bhimpura\nSold by Ramesh Kumar to Suresh Patel';
    const deterministic = extractLandRecordFields(text, 92, { documentKind: 'sale_deed' });
    const llmRes = groundOllamaOutput(
      text,
      emptyStructuredOutput({
        surveyNumber: '999/9', // ungrounded conflict
        village: 'Bhimpura', // rule already found this
        ownerName: 'Ramesh Kumar', // gap filled by LLM
        buyerName: 'Suresh Patel', // gap filled by LLM
        documentKind: 'sale_deed',
      }),
      'qwen2.5:7b-instruct',
      1,
      50,
    );

    const merged = mergeWithLlmExtraction(deterministic, llmRes);
    assert.equal(merged.usedLlm, true);
    assert.equal(merged.structured.surveyNumber, '142/3');
    assert.equal(merged.structured.village, 'Bhimpura');
    assert.equal(merged.fields.find((f) => f.fieldName === 'village')?.source, 'rules');

    const owner = merged.fields.find((f) => f.fieldName === 'ownerName');
    assert.equal(owner?.extractedValue, 'Ramesh Kumar');
    assert.equal(owner?.source, 'llm');
    assert.equal(owner?.extractionMethod, 'ollama_llm');
    assert.ok((owner?.confidence ?? 100) <= 72);

    assert.equal(merged.structured.buyerName, 'Suresh Patel');
    assert.equal(merged.buyerField?.source, 'llm');
  });

  it('caps confidence tier at medium and never auto-verifies when usedLlm is true', () => {
    const fields = LAND_FIELD_ORDER.map((fieldName) => ({
      fieldName,
      extractedValue: 'val',
      status: 'extracted' as const,
      confidence: 99,
      sourceSnippet: 'val',
      extractionMethod: 'rule',
    }));

    const withoutLlm = assessConfidenceAndRoute(
      98,
      fields,
      'passed',
      false,
      DEFAULT_VALIDATION_SETTINGS,
      { usedLlm: false },
    );
    assert.equal(withoutLlm.confidenceTier, 'high');
    assert.equal(withoutLlm.verificationStatus, 'auto_processed');

    const withLlm = assessConfidenceAndRoute(
      98,
      fields,
      'passed',
      false,
      DEFAULT_VALIDATION_SETTINGS,
      { usedLlm: true },
    );
    assert.equal(withLlm.confidenceTier, 'medium');
    assert.equal(withLlm.verificationStatus, 'pending_verification');
    assert.match(withLlm.routingReason, /LLM/i);
  });
});

describe('orchestrator & /api/health integration (PGlite)', () => {
  let pgPool: PGlitePoolAdapter;
  let storageDir: string;
  let storage: LocalDiskStorageProvider;
  let officerUserId = 0;

  let db: typeof import('../db/index.ts')['db'];
  let schema: typeof import('../db/schema.ts');
  let orchestrator: typeof import('./orchestrator.ts');
  let healthModule: typeof import('../server/routes/health.ts');

  before(async () => {
    pgPool = await createMigratedPGlitePool();
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-llm-storage-'));
    storage = new LocalDiskStorageProvider(storageDir);
    db = (await import('../db/index.ts')).db;
    schema = await import('../db/schema.ts');
    orchestrator = await import('./orchestrator.ts');
    healthModule = await import('../server/routes/health.ts');
  });

  beforeEach(async () => {
    await resetPGliteTables(pgPool);
    const [u] = await db
      .insert(schema.users)
      .values({
        uid: 'local_llm_test_officer',
        fullName: 'Test Officer',
        email: 'officer@test.local',
        passwordHash: 'not-used-in-this-test',
        authProvider: 'local',
        department: 'Tehsil Office',
        role: 'officer',
        isActive: true,
      })
      .returning();
    officerUserId = u.id;
  });

  after(async () => {
    await pgPool.end();
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  it('completes upload with fallback reason when Ollama is stopped, and fills gaps with medium cap when Ollama is running', async () => {
    const prevUrl = process.env['OLLAMA_URL'];
    const prevModel = process.env['OLLAMA_MODEL'];
    const prevRetries = process.env['OLLAMA_RETRIES'];

    const sampleText = 'Conveyance between Asha Verma and Mohan Das for Plot 44 near River Road.';
    const closedUrl = await getClosedLocalUrl();

    const makeDoc = async (name: string) => {
      const buf = Buffer.from(sampleText, 'utf-8');
      const storedFilename = `${name}.txt`;
      await storage.put(originalStorageKey(storedFilename), buf);
      const [doc] = await db
        .insert(schema.documents)
        .values({
          originalFilename: `${name}.txt`,
          storedFilename,
          mimeType: 'text/plain',
          fileSizeBytes: buf.length,
          documentType: 'plain_text',
          languageHint: 'eng',
          uploadedByUserId: officerUserId,
          processingStatus: 'queued',
          currentStage: 'upload',
          pipelineStages: attachDocumentKindHintToStages([], 'sale_deed'),
        })
        .returning();
      return doc;
    };

    const stubSrv = await startStubServer((req, res) => {
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b-instruct' }] }));
        return;
      }
      if (req.url === '/api/chat' && req.method === 'POST') {
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              message: {
                content: JSON.stringify(
                  emptyStructuredOutput({
                    ownerName: 'Asha Verma',
                    buyerName: 'Mohan Das',
                    documentKind: 'sale_deed',
                  }),
                ),
              },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      // Case A: Ollama stopped -> upload still completes, fallback reason recorded
      process.env['OLLAMA_URL'] = closedUrl;
      process.env['OLLAMA_MODEL'] = 'qwen2.5:7b-instruct';
      process.env['OLLAMA_RETRIES'] = '0';

      const docDown = await makeDoc('ollama-down');
      const outDown = await orchestrator.processQueuedDocument(docDown.id, {
        storage,
      });
      assert.equal(outDown.processingStatus, 'completed');
      const [persistedDown] = await db
        .select()
        .from(schema.documents)
        .where(eq(schema.documents.id, docDown.id));
      const stagesDown = (persistedDown.pipelineStages ?? []) as PipelineStageRecord[];
      const extStageDown = stagesDown.find((s) => s.stage === 'extraction');
      assert.match(extStageDown?.summary ?? '', /Local LLM skipped/i);

      // Case B: Ollama running -> gap fields filled with source='llm', offsets persisted, capped at medium
      process.env['OLLAMA_URL'] = stubSrv.url;
      const docUp = await makeDoc('ollama-up');
      const outUp = await orchestrator.processQueuedDocument(docUp.id, {
        storage,
      });
      assert.equal(outUp.processingStatus, 'completed');

      const [recUp] = await db
        .select()
        .from(schema.landRecords)
        .where(eq(schema.landRecords.documentId, docUp.id));
      assert.equal(recUp.ownerName, 'Asha Verma');
      assert.equal(recUp.buyerName, 'Mohan Das');
      assert.notEqual(recUp.confidenceTier, 'high');
      assert.equal(recUp.verificationStatus, 'pending_verification');

      const fieldRows = await db
        .select()
        .from(schema.extractedFields)
        .where(eq(schema.extractedFields.landRecordId, recUp.id));
      const ownerRow = fieldRows.find((r) => r.fieldName === 'ownerName');
      assert.ok(ownerRow);
      assert.equal(ownerRow.extractionSource, 'llm');
      assert.equal(ownerRow.evidenceStart, sampleText.indexOf('Asha Verma'));
      assert.equal(
        ownerRow.evidenceEnd,
        sampleText.indexOf('Asha Verma') + 'Asha Verma'.length,
      );

      // Health endpoint reports ollama status
      const app = express();
      app.use('/api', healthModule.createHealthRouter());
      const apiSrv = await startStubServer((req, res) => {
        app(req, res);
      });
      try {
        const readyHealth = (await (await fetch(`${apiSrv.url}/api/health`)).json()) as {
          ollama?: { status: string; modelInstalled?: boolean };
        };
        assert.equal(readyHealth.ollama?.status, 'ready');
        assert.equal(readyHealth.ollama?.modelInstalled, true);

        process.env['OLLAMA_URL'] = closedUrl;
        const downHealth = (await (await fetch(`${apiSrv.url}/api/health`)).json()) as {
          ollama?: { status: string };
        };
        assert.equal(downHealth.ollama?.status, 'unreachable');

        process.env['OLLAMA_URL'] = 'https://example.com';
        const blockedHealth = (await (await fetch(`${apiSrv.url}/api/health`)).json()) as {
          ollama?: { status: string };
        };
        assert.equal(blockedHealth.ollama?.status, 'blocked_non_localhost');

        delete process.env['OLLAMA_URL'];
        const uncfgHealth = (await (await fetch(`${apiSrv.url}/api/health`)).json()) as {
          ollama?: { status: string; configured: boolean };
        };
        assert.equal(uncfgHealth.ollama?.status, 'unconfigured');
        assert.equal(uncfgHealth.ollama?.configured, false);
      } finally {
        await apiSrv.close();
      }
    } finally {
      await stubSrv.close();
      if (prevUrl === undefined) delete process.env['OLLAMA_URL'];
      else process.env['OLLAMA_URL'] = prevUrl;
      if (prevModel === undefined) delete process.env['OLLAMA_MODEL'];
      else process.env['OLLAMA_MODEL'] = prevModel;
      if (prevRetries === undefined) delete process.env['OLLAMA_RETRIES'];
      else process.env['OLLAMA_RETRIES'] = prevRetries;
    }
  });
});
