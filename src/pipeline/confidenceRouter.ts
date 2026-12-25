import {
  DEFAULT_VALIDATION_SETTINGS,
  REQUIRED_LAND_FIELDS,
  SALE_DEED_REQUIRED_FIELDS,
  type ConfidenceTier,
  type DocumentKindHint,
  type ExtractedFieldDTO,
  type LandFieldName,
  type SystemValidationSettings,
  type ValidationStatus,
  type VerificationStatus,
} from '../types/bhoomi.ts';
import { computeExtractionMetrics } from './confidenceDisplay.ts';

const CORE_SECONDARY_FIELDS: LandFieldName[] = [
  'khasraNumber',
  'khataNumber',
  'areaUnit',
  'tehsil',
  'district',
];
const MISSING_REQUIRED_PENALTY_PER_FIELD = 15;

export interface ConfidenceRoutingDecision {
  overallConfidence: number;
  ocrConfidence: number;
  extractionConfidence: number;
  extractedFieldCount: number;
  confidenceTier: ConfidenceTier;
  verificationStatus: VerificationStatus;
  missingRequiredFields: LandFieldName[];
  routingReason: string;
}

function isFieldPresent(field: ExtractedFieldDTO | undefined): boolean {
  if (!field || field.status === 'not_found') return false;
  const val = field.correctedValue ?? field.extractedValue;
  return val !== null && val !== undefined && String(val).trim().length > 0;
}

/**
 * Computes overall extraction confidence from real OCR, field-level extraction signals,
 * and required-field completeness; classifies confidence tier with strict caps; and
 * determines whether a record enters automatic processing or the human verification queue.
 *
 * IMPORTANT: Confidence represents system extraction uncertainty, NOT legal ownership validity.
 * Records are NEVER marked `verified` automatically.
 */
export function assessConfidenceAndRoute(
  ocrMeanConfidence: number,
  extractedFields: ExtractedFieldDTO[],
  validationStatus: ValidationStatus,
  hasDuplicateRisk: boolean,
  settings: SystemValidationSettings = DEFAULT_VALIDATION_SETTINGS,
  options?: { forceLowTier?: boolean; usedLlm?: boolean; documentKind?: DocumentKindHint },
): ConfidenceRoutingDecision {
  const coreFields = extractedFields.filter((f) => f.fieldName !== 'buyerName');
  const byName = new Map(coreFields.map((f) => [f.fieldName, f]));
  const requiredFields: LandFieldName[] =
    options?.documentKind === 'sale_deed' ? SALE_DEED_REQUIRED_FIELDS : REQUIRED_LAND_FIELDS;

  const { extractedFieldCount, extractionConfidence } = computeExtractionMetrics(coreFields);
  const presentAvg = extractionConfidence;

  const missingRequiredFields = requiredFields.filter((name) => !isFieldPresent(byName.get(name)));
  const requiredPresentCount = requiredFields.length - missingRequiredFields.length;

  const secondaryPresentCount = CORE_SECONDARY_FIELDS.filter((name) =>
    isFieldPresent(byName.get(name)),
  ).length;

  const safeOcr = Number(
    Math.max(0, Math.min(100, Number.isFinite(ocrMeanConfidence) ? ocrMeanConfidence : 0)).toFixed(
      1,
    ),
  );

  // Measure extraction confidence across OCR legibility + extracted fields found,
  // damping sparse scans and explicitly penalizing every missing required field.
  const totalMeaningfulFields = extractedFieldCount;
  const coverageFactor =
    totalMeaningfulFields >= 4 || (requiredPresentCount >= 3 && secondaryPresentCount >= 1)
      ? 1.0
      : totalMeaningfulFields === 3
        ? 0.92
        : totalMeaningfulFields === 2
          ? 0.78
          : totalMeaningfulFields === 1
            ? 0.58
            : 0.35;

  const missingRequiredPenalty = missingRequiredFields.length * MISSING_REQUIRED_PENALTY_PER_FIELD;
  const rawScore = (safeOcr * 0.52 + presentAvg * 0.48) * coverageFactor - missingRequiredPenalty;
  const overallConfidence = Number(Math.max(0, Math.min(100, rawScore)).toFixed(1));

  let confidenceTier: ConfidenceTier = 'low';
  if (overallConfidence >= settings.highConfidenceThreshold) {
    confidenceTier = 'high';
  } else if (overallConfidence >= settings.mediumConfidenceThreshold) {
    confidenceTier = 'medium';
  }

  // Honest tier caps: validation failure or degraded OCR language caps at 'low';
  // missing required fields or LLM-assisted extraction caps at 'medium'.
  if (validationStatus === 'failed' || options?.forceLowTier) {
    confidenceTier = 'low';
  } else if ((missingRequiredFields.length > 0 || options?.usedLlm) && confidenceTier === 'high') {
    confidenceTier = 'medium';
  }

  // High-confidence records enter `auto_processed` ONLY when complete, validation passed, zero duplicate risk, and no LLM fallback used
  if (
    settings.enableAutoProcessing &&
    !options?.usedLlm &&
    confidenceTier === 'high' &&
    validationStatus === 'passed' &&
    missingRequiredFields.length === 0 &&
    !hasDuplicateRisk
  ) {
    return {
      overallConfidence,
      ocrConfidence: safeOcr,
      extractionConfidence,
      extractedFieldCount,
      confidenceTier,
      verificationStatus: 'auto_processed',
      missingRequiredFields,
      routingReason:
        'High extraction confidence and all automated validation rules passed. Automatically processed (officer sign-off still required for official verification).',
    };
  }

  const reasons: string[] = [];
  if (missingRequiredFields.length > 0) {
    reasons.push(`missing required fields (${missingRequiredFields.join(', ')})`);
  }
  if (confidenceTier !== 'high') {
    reasons.push(
      `overall confidence (${overallConfidence}%) is below auto-processing threshold (${settings.highConfidenceThreshold}%)`,
    );
  }
  if (validationStatus === 'failed') {
    reasons.push('one or more required validation checks failed');
  } else if (validationStatus === 'warnings') {
    reasons.push('validation warnings require officer confirmation');
  }
  if (hasDuplicateRisk) {
    reasons.push('potential duplicate record detected');
  }
  if (options?.forceLowTier) {
    reasons.push('OCR degraded due to unavailable language data (confidence tier capped at low)');
  }
  if (options?.usedLlm) {
    reasons.push('one or more fields were filled by the local LLM tier (confidence tier capped at medium; manual review required)');
  }
  if (!settings.enableAutoProcessing) {
    reasons.push('automatic processing is disabled in system settings');
  }

  return {
    overallConfidence,
    ocrConfidence: safeOcr,
    extractionConfidence,
    extractedFieldCount,
    confidenceTier,
    verificationStatus: 'pending_verification',
    missingRequiredFields,
    routingReason: `Routed to Human Verification Queue: ${reasons.join('; ')}.`,
  };
}
