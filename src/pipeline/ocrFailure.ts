import type { OcrFailureReason } from '../types/bhoomi.ts';

export const OCR_FAILURE_LABELS: Record<OcrFailureReason, string> = {
  language_data_unavailable: 'language data unavailable',
  local_vlm_unavailable: 'local VLM sidecar unavailable',
  engine_error: 'engine error',
  preprocess_error: 'preprocessing error',
  no_text: 'no legible text found',
};

const REASON_TAG_REGEX = /\[ocr_failure_reason:(language_data_unavailable|local_vlm_unavailable|engine_error|preprocess_error|no_text)\]/;

export function formatOcrFailureLabel(reason: OcrFailureReason): string {
  return `OCR failed: ${OCR_FAILURE_LABELS[reason]}`;
}

export function classifyOcrFailureReason(error: unknown, fallback: OcrFailureReason = 'engine_error'): OcrFailureReason {
  if (!error) return fallback;
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  if (
    lower.includes('traineddata') ||
    lower.includes('tessdata') ||
    lower.includes('language data') ||
    lower.includes('failed to download') ||
    lower.includes('fetch failed') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('etimedout') ||
    lower.includes('network error') ||
    lower.includes('network error while fetching') ||
    lower.includes('could not download')
  ) {
    return 'language_data_unavailable';
  }

  if (
    lower.includes('sharp') ||
    lower.includes('preprocess') ||
    lower.includes('unsupported image format') ||
    lower.includes('input buffer contains unsupported image') ||
    lower.includes('corrupt') ||
    lower.includes('bad seek') ||
    lower.includes('vips')
  ) {
    return 'preprocess_error';
  }

  if (
    lower.includes('no legible') ||
    lower.includes('no readable') ||
    lower.includes('no text extracted') ||
    lower.includes('contains no readable')
  ) {
    return 'no_text';
  }

  return fallback;
}

export function encodeOcrFailureInfo(reason: OcrFailureReason, detail?: string | null): string {
  const headline = formatOcrFailureLabel(reason);
  const cleanDetail = detail?.trim();
  const base = cleanDetail
    ? cleanDetail.toLowerCase().startsWith('ocr failed:')
      ? cleanDetail
      : `${headline} — ${cleanDetail}`
    : headline;
  return `${base} [ocr_failure_reason:${reason}]`;
}

export function stripOcrFailureTag(errorInfo: string | null | undefined): string | null {
  if (!errorInfo) return null;
  const stripped = errorInfo.replace(REASON_TAG_REGEX, '').trim();
  return stripped || null;
}

export function parseOcrFailureReason(
  errorInfo: string | null | undefined,
  ocrStatus: string | null | undefined,
): OcrFailureReason | null {
  if (errorInfo) {
    const match = errorInfo.match(REASON_TAG_REGEX);
    if (match) {
      return match[1] as OcrFailureReason;
    }
    if (ocrStatus === 'failed') {
      return classifyOcrFailureReason(errorInfo, 'engine_error');
    }
  }
  if (ocrStatus === 'failed') {
    return 'engine_error';
  }
  return null;
}

export function getDisplayOcrFailureText(
  failureReason?: OcrFailureReason | null,
  errorInfo?: string | null,
  ocrStatus?: string | null,
): string {
  const resolved = failureReason ?? parseOcrFailureReason(errorInfo, ocrStatus) ?? 'engine_error';
  return formatOcrFailureLabel(resolved);
}

/**
 * Wording used when OCR still produced text (for example after the local VLM sidecar was
 * unavailable and Tesseract read the page). These are warnings, never "OCR failed".
 */
export const OCR_WARNING_LABELS: Record<OcrFailureReason, string> = {
  local_vlm_unavailable: 'Local OCR model unavailable; read with Tesseract',
  language_data_unavailable: 'OCR language data unavailable; read with available languages',
  engine_error: 'OCR completed with an engine warning',
  preprocess_error: 'OCR completed with a preprocessing warning',
  no_text: 'OCR found very little legible text',
};

export function formatOcrWarningLabel(reason: OcrFailureReason): string {
  return OCR_WARNING_LABELS[reason];
}

/**
 * Encodes a non-fatal OCR condition (text was produced). The machine-readable reason tag is kept
 * for audit and filtering, but the human-readable part never claims that OCR failed.
 */
export function encodeOcrWarningInfo(reason: OcrFailureReason, detail?: string | null): string {
  const headline = formatOcrWarningLabel(reason);
  const cleanDetail = detail?.trim();
  const base = cleanDetail
    ? cleanDetail.toLowerCase().startsWith(headline.toLowerCase())
      ? cleanDetail
      : `${headline} \u2014 ${cleanDetail}`
    : headline;
  return `${base} [ocr_failure_reason:${reason}]`;
}

export type OcrNoticeSeverity = 'error' | 'warning';

export interface OcrNotice {
  severity: OcrNoticeSeverity;
  /** Short, user-facing wording. Identical on every screen. */
  text: string;
  /** Technical detail for tooltips and audit views, never repeating the short wording. */
  detail: string | null;
  reason: OcrFailureReason | null;
}

export interface OcrNoticeInput {
  failureReason?: OcrFailureReason | null;
  errorInfo?: string | null;
  ocrStatus?: string | null;
  processingStatus?: string | null;
}

function removeLeadingLabel(detail: string | null, labels: string[]): string | null {
  if (!detail) return null;
  let result = detail.trim();
  for (const label of labels) {
    if (result.toLowerCase().startsWith(label.toLowerCase())) {
      result = result.slice(label.length).replace(/^\s*[\u2014\u2013-]\s*/, '').trim();
    }
  }
  return result.length > 0 ? result : null;
}

/**
 * Single source of truth for how an OCR condition is worded in the UI.
 * - severity 'error' only when OCR produced no usable result (status 'failed').
 * - severity 'warning' when OCR succeeded but something degraded (fallback engine, language fallback, ...).
 */
export function getOcrNotice(input: OcrNoticeInput): OcrNotice | null {
  const failed = input.ocrStatus === 'failed' || input.processingStatus === 'failed';
  const detail = stripOcrFailureTag(input.errorInfo);

  if (failed) {
    const reason =
      input.failureReason ?? parseOcrFailureReason(input.errorInfo, 'failed') ?? 'engine_error';
    const text = formatOcrFailureLabel(reason);
    return {
      severity: 'error',
      text,
      detail: removeLeadingLabel(detail, [text]),
      reason,
    };
  }

  const reason = input.failureReason ?? parseOcrFailureReason(input.errorInfo, input.ocrStatus);
  if (reason) {
    const text = formatOcrWarningLabel(reason);
    return {
      severity: 'warning',
      text,
      detail: removeLeadingLabel(detail, [text, formatOcrFailureLabel(reason)]),
      reason,
    };
  }

  if (detail) {
    return { severity: 'warning', text: detail, detail: null, reason: null };
  }
  return null;
}
