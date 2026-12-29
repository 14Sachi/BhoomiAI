import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { formatConfidenceDisplay } from './confidenceDisplay.ts';
import {
  encodeOcrFailureInfo,
  encodeOcrWarningInfo,
  formatOcrWarningLabel,
  getOcrNotice,
  parseOcrFailureReason,
  stripOcrFailureTag,
} from './ocrFailure.ts';

const SIDECAR_DETAIL =
  'Local VLM sidecar unavailable (OCR sidecar returned HTTP 503.); fell back to Tesseract.';
const FALLBACK_WORDING = 'Local OCR model unavailable; read with Tesseract';

describe('getOcrNotice: successful Tesseract fallback is a warning, not a failure', () => {
  it('uses neutral wording and keeps the technical reason as detail', () => {
    const errorInfo = encodeOcrWarningInfo('local_vlm_unavailable', SIDECAR_DETAIL);
    const notice = getOcrNotice({
      failureReason: 'local_vlm_unavailable',
      errorInfo,
      ocrStatus: 'completed',
      processingStatus: 'completed',
    });
    assert.ok(notice);
    assert.equal(notice.severity, 'warning');
    assert.equal(notice.text, FALLBACK_WORDING);
    assert.doesNotMatch(notice.text, /OCR failed/i);
    assert.match(notice.detail ?? '', /HTTP 503/);
    assert.equal(notice.reason, 'local_vlm_unavailable');
  });

  it('stays a warning for low-confidence (partial) results and while the document is still processing', () => {
    const errorInfo = encodeOcrWarningInfo('local_vlm_unavailable', SIDECAR_DETAIL);
    for (const [ocrStatus, processingStatus] of [
      ['partial', 'completed'],
      ['completed', 'processing'],
      ['completed', 'queued'],
    ] as const) {
      const notice = getOcrNotice({ failureReason: null, errorInfo, ocrStatus, processingStatus });
      assert.equal(notice?.severity, 'warning', `${ocrStatus}/${processingStatus}`);
      assert.equal(notice?.text, FALLBACK_WORDING);
    }
  });

  it('re-labels rows stored before this change (old "OCR failed: ..." text) as a warning', () => {
    const legacyErrorInfo = encodeOcrFailureInfo('local_vlm_unavailable', SIDECAR_DETAIL);
    assert.match(legacyErrorInfo, /^OCR failed: local VLM sidecar unavailable/);
    const notice = getOcrNotice({
      errorInfo: legacyErrorInfo,
      ocrStatus: 'completed',
      processingStatus: 'completed',
    });
    assert.equal(notice?.severity, 'warning');
    assert.equal(notice?.text, FALLBACK_WORDING);
    assert.doesNotMatch(notice?.detail ?? '', /^OCR failed/i);
    assert.match(notice?.detail ?? '', /fell back to Tesseract/);
  });

  it('does not change the confidence display: a fallback result still shows real OCR numbers', () => {
    const display = formatConfidenceDisplay({
      ocrConfidence: 58,
      extractionConfidence: 57,
      extractedFieldCount: 4,
      ocrStatus: 'completed',
      processingStatus: 'completed',
      failureReason: 'local_vlm_unavailable',
      errorInfo: encodeOcrWarningInfo('local_vlm_unavailable', SIDECAR_DETAIL),
    });
    assert.notEqual(display.kind, 'ocr_failed');
    assert.equal(display.text, 'OCR 58% \u00b7 Fields 57%');
  });
});

describe('getOcrNotice: total failure is still an error', () => {
  it('shows "OCR failed" when OCR produced no usable result', () => {
    const notice = getOcrNotice({
      failureReason: 'no_text',
      errorInfo: encodeOcrFailureInfo('no_text', 'Scanned PDF pages contained no legible printed text.'),
      ocrStatus: 'failed',
      processingStatus: 'failed',
    });
    assert.equal(notice?.severity, 'error');
    assert.equal(notice?.text, 'OCR failed: no legible text found');
    assert.match(notice?.detail ?? '', /no legible printed text/);
    assert.doesNotMatch(notice?.detail ?? '', /^OCR failed/);
  });

  it('treats a failed document as an error even if the OCR row status is missing', () => {
    const notice = getOcrNotice({
      errorInfo: 'Worker crashed unexpectedly',
      ocrStatus: null,
      processingStatus: 'failed',
    });
    assert.equal(notice?.severity, 'error');
    assert.equal(notice?.text, 'OCR failed: engine error');
  });

  it('uses the language-data wording for a failed tessdata download', () => {
    const notice = getOcrNotice({
      failureReason: 'language_data_unavailable',
      errorInfo: encodeOcrFailureInfo('language_data_unavailable', 'OCR engine error: fetch failed'),
      ocrStatus: 'failed',
      processingStatus: 'completed',
    });
    assert.equal(notice?.severity, 'error');
    assert.equal(notice?.text, 'OCR failed: language data unavailable');
  });
});

describe('getOcrNotice: other cases', () => {
  it('shows an untagged informational message as a warning and nothing when there is no message', () => {
    const note = getOcrNotice({
      errorInfo: 'Low OCR confidence on unclear image. Record flagged for human verification.',
      ocrStatus: 'partial',
      processingStatus: 'completed',
    });
    assert.equal(note?.severity, 'warning');
    assert.match(note?.text ?? '', /^Low OCR confidence/);
    assert.equal(getOcrNotice({ ocrStatus: 'completed', processingStatus: 'completed' }), null);
  });

  it('keeps the machine-readable reason in stored data for audit', () => {
    const encoded = encodeOcrWarningInfo('local_vlm_unavailable', SIDECAR_DETAIL);
    assert.match(encoded, /\[ocr_failure_reason:local_vlm_unavailable\]$/);
    assert.doesNotMatch(encoded, /OCR failed/i);
    assert.equal(parseOcrFailureReason(encoded, 'completed'), 'local_vlm_unavailable');
    const stripped = stripOcrFailureTag(encoded);
    assert.ok(stripped && !stripped.includes('[ocr_failure_reason:'));
    assert.ok(stripped.startsWith(formatOcrWarningLabel('local_vlm_unavailable')));
  });
});

describe('all screens use the same OCR notice component', () => {
  for (const page of [
    'UploadPage.tsx',
    'ProcessingHistoryPage.tsx',
    'VerificationWorkspacePage.tsx',
    'RecordDetailsPage.tsx',
  ]) {
    it(`${page} renders OCR conditions through OcrNoticeText`, () => {
      const source = fs.readFileSync(path.resolve(process.cwd(), 'src', 'pages', page), 'utf8');
      assert.match(source, /<OcrNoticeText\b/);
    });
  }
});
