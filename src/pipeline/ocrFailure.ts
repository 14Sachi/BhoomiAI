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
