import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { DEFAULT_VALIDATION_SETTINGS, type ExtractedFieldDTO, type OcrFailureReason } from '../types/bhoomi.ts';
import { assessConfidenceAndRoute } from './confidenceRouter.ts';
import {
  rasterizePdfPages,
  resolveGhostscriptBinary,
  runOcrEngine,
  type TessdataDownloaderFn,
} from './ocrEngine.ts';
import {
  classifyOcrFailureReason,
  encodeOcrFailureInfo,
  formatOcrFailureLabel,
  getDisplayOcrFailureText,
  parseOcrFailureReason,
  stripOcrFailureTag,
} from './ocrFailure.ts';

async function createSampleEnglishPngBuffer(): Promise<Buffer> {
  const svg = `
    <svg width="900" height="280" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="40" y="70" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" fill="#000000">Owner Name: Rajesh Sharma</text>
      <text x="40" y="130" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" fill="#000000">Survey Number: 128/4A</text>
      <text x="40" y="190" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" fill="#000000">Village: Rampur</text>
      <text x="40" y="250" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" fill="#000000">Area: 2.50 hectares</text>
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

test('ocrFailure helpers classify, encode, parse, and strip all failure reasons', () => {
  const reasons: OcrFailureReason[] = [
    'language_data_unavailable',
    'engine_error',
    'preprocess_error',
    'no_text',
  ];

  for (const reason of reasons) {
    const encoded = encodeOcrFailureInfo(reason, `detail for ${reason}`);
    assert.equal(parseOcrFailureReason(encoded, 'failed'), reason);
    const stripped = stripOcrFailureTag(encoded);
    assert.ok(stripped && !stripped.includes('[ocr_failure_reason:'));
    assert.equal(
      stripped,
      `${formatOcrFailureLabel(reason)} — detail for ${reason}`,
    );
    assert.equal(
      getDisplayOcrFailureText(reason, encoded, 'failed'),
      formatOcrFailureLabel(reason),
    );
  }

  assert.equal(
    classifyOcrFailureReason(new Error('fetch failed while loading traineddata')),
    'language_data_unavailable',
  );
  assert.equal(
    classifyOcrFailureReason(new Error('Input buffer contains unsupported image format')),
    'preprocess_error',
  );
  assert.equal(
    classifyOcrFailureReason(new Error('Worker crashed unexpectedly')),
    'engine_error',
  );
});

test('runOcrEngine returns failed status and language_data_unavailable when tessdata downloader fails', async () => {
  const prevTessDir = process.env['BHOOMI_TESSDATA_DIR'];
  const tempTessDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-empty-tess-'));
  const imgBuf = await createSampleEnglishPngBuffer();

  const failingDownloader: TessdataDownloaderFn = async (langs) => {
    throw new Error(`mock download failed for ${langs.join('+')}`);
  };

  try {
    process.env['BHOOMI_TESSDATA_DIR'] = tempTessDir;
    const result = await runOcrEngine('sample.png', 'scanned_image', 'eng', {
      fileBuffer: imgBuf,
      restoredBuffer: imgBuf,
      originalMimeType: 'image/png',
      ocrMode: 'local_only',
      tessdataDownloader: failingDownloader,
    });

    assert.equal(result.processingStatus, 'failed');
    assert.equal(result.failureReason, 'language_data_unavailable');
    assert.equal(result.meanConfidence, 0);
    assert.equal(result.wordCount, 0);
    assert.equal(parseOcrFailureReason(result.errorInfo, result.processingStatus), 'language_data_unavailable');
    assert.match(stripOcrFailureTag(result.errorInfo) ?? '', /^OCR failed: language data unavailable/);
  } finally {
    if (prevTessDir === undefined) delete process.env['BHOOMI_TESSDATA_DIR'];
    else process.env['BHOOMI_TESSDATA_DIR'] = prevTessDir;
    await fs.rm(tempTessDir, { recursive: true, force: true });
  }
});

test('runOcrEngine degrades eng+hin to eng with a visible warning when hin data is unavailable', async () => {
  const realTessDir = path.resolve(process.cwd(), 'uploads', 'tessdata');
  const tempTessDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-eng-only-tess-'));
  const prevTessDir = process.env['BHOOMI_TESSDATA_DIR'];
  const imgBuf = await createSampleEnglishPngBuffer();

  const hinFailingDownloader: TessdataDownloaderFn = async (langs, cacheDir) => {
    if (langs.includes('hin')) {
      throw new Error('simulated hin download failure');
    }
    const targetDir = cacheDir ?? tempTessDir;
    const src = path.join(realTessDir, 'eng.traineddata');
    const dst = path.join(targetDir, 'eng.traineddata');
    await fs.mkdir(targetDir, { recursive: true });
    await fs.copyFile(src, dst);
    return [dst];
  };

  try {
    process.env['BHOOMI_TESSDATA_DIR'] = tempTessDir;
    const result = await runOcrEngine('sample-bilingual.png', 'scanned_image', 'eng+hin', {
      fileBuffer: imgBuf,
      restoredBuffer: imgBuf,
      originalMimeType: 'image/png',
      ocrMode: 'local_only',
      tessdataDownloader: hinFailingDownloader,
    });

    assert.notEqual(result.processingStatus, 'failed');
    assert.equal(result.languageUsed, 'eng');
    assert.equal(result.degradedFromLanguage, 'eng+hin');
    assert.ok(result.warning && /hin/i.test(result.warning) && /eng/i.test(result.warning));
    assert.ok(result.meanConfidence > 0);
    assert.ok(result.wordCount > 0);
  } finally {
    if (prevTessDir === undefined) delete process.env['BHOOMI_TESSDATA_DIR'];
    else process.env['BHOOMI_TESSDATA_DIR'] = prevTessDir;
    await fs.rm(tempTessDir, { recursive: true, force: true });
  }
});

test('assessConfidenceAndRoute caps tier at low and prevents auto_processed when forceLowTier is set', () => {
  const fields: ExtractedFieldDTO[] = [
    {
      fieldName: 'ownerName',
      extractedValue: 'Rajesh Sharma',
      correctedValue: null,
      status: 'extracted',
      confidence: 96,
      sourceSnippet: 'Owner Name: Rajesh Sharma',
      extractionMethod: 'label_regex',
    },
    {
      fieldName: 'surveyNumber',
      extractedValue: '128/4A',
      correctedValue: null,
      status: 'extracted',
      confidence: 96,
      sourceSnippet: 'Survey Number: 128/4A',
      extractionMethod: 'label_regex',
    },
    {
      fieldName: 'area',
      extractedValue: '2.50 hectares',
      correctedValue: null,
      status: 'extracted',
      confidence: 96,
      sourceSnippet: 'Area: 2.50 hectares',
      extractionMethod: 'label_regex',
    },
    {
      fieldName: 'village',
      extractedValue: 'Rampur',
      correctedValue: null,
      status: 'extracted',
      confidence: 96,
      sourceSnippet: 'Village: Rampur',
      extractionMethod: 'label_regex',
    },
  ];

  const normal = assessConfidenceAndRoute(96, fields, 'passed', false, {
    ...DEFAULT_VALIDATION_SETTINGS,
    enableAutoProcessing: true,
    highConfidenceThreshold: 80,
  });
  assert.equal(normal.confidenceTier, 'high');
  assert.equal(normal.verificationStatus, 'auto_processed');

  const capped = assessConfidenceAndRoute(
    96,
    fields,
    'passed',
    false,
    {
      ...DEFAULT_VALIDATION_SETTINGS,
      enableAutoProcessing: true,
      highConfidenceThreshold: 80,
    },
    { forceLowTier: true },
  );
  assert.equal(capped.confidenceTier, 'low');
  assert.equal(capped.verificationStatus, 'pending_verification');
});

test('resolveGhostscriptBinary handles Windows gswin64c.exe / gswin32c.exe lookup and missing binary', () => {
  const gs64 = resolveGhostscriptBinary({
    platform: 'win32',
    pathEnv: 'C:\\Windows\\System32;C:\\Tools\\gs\\bin',
    programFilesDirs: [],
    existsSync: (p) => p === 'C:\\Tools\\gs\\bin\\gswin64c.exe',
  });
  assert.equal(gs64, 'C:\\Tools\\gs\\bin\\gswin64c.exe');

  const gs32 = resolveGhostscriptBinary({
    platform: 'win32',
    pathEnv: 'C:\\Windows\\System32;C:\\Tools\\gs\\bin',
    programFilesDirs: [],
    existsSync: (p) => p === 'C:\\Tools\\gs\\bin\\gswin32c.exe',
  });
  assert.equal(gs32, 'C:\\Tools\\gs\\bin\\gswin32c.exe');

  const fromProgramFiles = resolveGhostscriptBinary({
    platform: 'win32',
    pathEnv: 'C:\\Windows\\System32',
    programFilesDirs: ['C:\\Program Files'],
    readdirSync: (dir) => (dir === 'C:\\Program Files\\gs' ? ['gs10.03.1'] : []),
    existsSync: (p) => p === 'C:\\Program Files\\gs\\gs10.03.1\\bin\\gswin64c.exe',
  });
  assert.equal(fromProgramFiles, 'C:\\Program Files\\gs\\gs10.03.1\\bin\\gswin64c.exe');

  const missing = resolveGhostscriptBinary({
    platform: 'win32',
    pathEnv: 'C:\\Windows\\System32',
    programFilesDirs: [],
    existsSync: () => false,
  });
  assert.equal(missing, null);
});

test('rasterizePdfPages fails clearly when Ghostscript is missing, while plain text does not depend on it', async () => {
  const prevPath = process.env['PATH'];
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-no-gs-'));
  try {
    process.env['PATH'] = '';
    await assert.rejects(
      () => rasterizePdfPages(Buffer.from('%PDF-1.4\n'), tempDir),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Ghostscript binary not found/i);
        assert.match(err.message, /standalone images, DOCX files, and text-layer PDFs do not depend on it/i);
        return true;
      },
    );

    const textResult = await runOcrEngine('deed.txt', 'plain_text', 'eng', {
      fileBuffer: Buffer.from('Owner Name: Sita Devi\nSurvey Number: 99/1\nVillage: Khera\nArea: 1.25 hectares'),
    });
    assert.equal(textResult.processingStatus, 'completed');
    assert.ok(textResult.wordCount > 0);
  } finally {
    if (prevPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = prevPath;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
