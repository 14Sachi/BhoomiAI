import type { OcrFailureReason } from '../types/bhoomi.ts';
import { getDisplayOcrFailureText } from './ocrFailure.ts';

export interface ExtractionConfidenceMetrics {
  extractedFieldCount: number;
  extractionConfidence: number;
}

function isExtractedFieldPresent(field: {
  status: string;
  extractedValue?: string | null;
  correctedValue?: string | null;
}): boolean {
  if (field.status === 'not_found') return false;
  const val = field.correctedValue ?? field.extractedValue;
  return val !== null && val !== undefined && String(val).trim().length > 0;
}

export function computeExtractionMetrics(
  fields: Array<{
    status: string;
    extractedValue?: string | null;
    correctedValue?: string | null;
    confidence: number;
  }>,
): ExtractionConfidenceMetrics {
  const present = fields.filter((f) => isExtractedFieldPresent(f));
  if (present.length === 0) {
    return { extractedFieldCount: 0, extractionConfidence: 0 };
  }
  const avg = present.reduce((sum, f) => sum + (Number.isFinite(f.confidence) ? f.confidence : 0), 0) / present.length;
  return {
    extractedFieldCount: present.length,
    extractionConfidence: Number(Math.max(0, Math.min(100, avg)).toFixed(1)),
  };
}

export interface ConfidenceDisplayInput {
  overallConfidence?: number | null;
  ocrConfidence?: number | null;
  extractionConfidence?: number | null;
  extractedFieldCount?: number | null;
  ocrStatus?: string | null;
  processingStatus?: string | null;
  failureReason?: OcrFailureReason | null;
  errorInfo?: string | null;
}

export interface ConfidenceDisplayResult {
  kind: 'ocr_failed' | 'no_fields_extracted' | 'dual' | 'overall_only';
  text: string;
  ocrLabel: string | null;
  fieldsLabel: string | null;
}

/**
 * Formats OCR confidence and field-extraction confidence as two distinct figures.
 * Never displays a single "0%" when OCR succeeded with text.
 */
export function formatConfidenceDisplay(input: ConfidenceDisplayInput): ConfidenceDisplayResult {
  if (input.ocrStatus === 'failed' || input.processingStatus === 'failed') {
    const text = getDisplayOcrFailureText(
      input.failureReason,
      input.errorInfo,
      input.ocrStatus ?? 'failed',
    );
    return {
      kind: 'ocr_failed',
      text,
      ocrLabel: null,
      fieldsLabel: null,
    };
  }

  const hasOcr = typeof input.ocrConfidence === 'number' && Number.isFinite(input.ocrConfidence);
  const safeOcr = hasOcr ? Math.max(0, Math.min(100, input.ocrConfidence!)) : null;
  const hasFieldCount =
    typeof input.extractedFieldCount === 'number' && Number.isFinite(input.extractedFieldCount);
  const hasExtraction =
    typeof input.extractionConfidence === 'number' && Number.isFinite(input.extractionConfidence);
  const safeExtraction = hasExtraction
    ? Math.max(0, Math.min(100, input.extractionConfidence!))
    : null;

  if (safeOcr !== null && safeOcr > 0 && hasFieldCount && input.extractedFieldCount === 0) {
    const ocrPct = Math.round(safeOcr);
    return {
      kind: 'no_fields_extracted',
      text: `OCR ${ocrPct}% - no fields extracted`,
      ocrLabel: `OCR ${ocrPct}%`,
      fieldsLabel: 'Fields 0% (0 extracted)',
    };
  }

  if (safeOcr !== null && safeExtraction !== null) {
    const ocrLabel = `OCR ${Math.round(safeOcr)}%`;
    const fieldsLabel = `Fields ${Math.round(safeExtraction)}%`;
    return {
      kind: 'dual',
      text: `${ocrLabel} · ${fieldsLabel}`,
      ocrLabel,
      fieldsLabel,
    };
  }

  const fallback =
    typeof input.overallConfidence === 'number' && Number.isFinite(input.overallConfidence)
      ? Math.max(0, Math.min(100, input.overallConfidence))
      : 0;
  return {
    kind: 'overall_only',
    text: `${fallback.toFixed(1)}%`,
    ocrLabel: safeOcr !== null ? `OCR ${Math.round(safeOcr)}%` : null,
    fieldsLabel: null,
  };
}
