import {
  DEFAULT_VALIDATION_SETTINGS,
  REQUIRED_LAND_FIELDS,
  type ConfidenceTier,
  type ExtractedFieldDTO,
  type LandFieldName,
  type SystemValidationSettings,
  type ValidationStatus,
  type VerificationStatus,
} from '../types/bhoomi.ts';

const REQUIRED_FIELDS: LandFieldName[] = REQUIRED_LAND_FIELDS;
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
): ConfidenceRoutingDecision {
  const byName = new Map(extractedFields.map((f) => [f.fieldName, f]));

  const presentFields = extractedFields.filter((f) => isFieldPresent(f));
  const presentAvg =
    presentFields.length > 0
      ? presentFields.reduce((acc, f) => acc + f.confidence, 0) / presentFields.length
      : 0;

  const missingRequiredFields = REQUIRED_FIELDS.filter((name) => !isFieldPresent(byName.get(name)));
  const requiredPresentCount = REQUIRED_FIELDS.length - missingRequiredFields.length;

  const secondaryPresentCount = CORE_SECONDARY_FIELDS.filter((name) =>
    isFieldPresent(byName.get(name)),
  ).length;

  const safeOcr = Math.max(
    0,
    Math.min(100, Number.isFinite(ocrMeanConfidence) ? ocrMeanConfidence : 0),
  );

  // Measure extraction confidence across OCR legibility + extracted fields found,
  // damping sparse scans and explicitly penalizing every missing required field.
  const totalMeaningfulFields = presentFields.length;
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

  // Honest tier caps: validation failure caps at 'low'; any missing required field caps at 'medium'.
  if (validationStatus === 'failed') {
    confidenceTier = 'low';
  } else if (missingRequiredFields.length > 0 && confidenceTier === 'high') {
    confidenceTier = 'medium';
  }

  // High-confidence records enter `auto_processed` ONLY when complete, validation passed, and zero duplicate risk
  if (
    settings.enableAutoProcessing &&
    confidenceTier === 'high' &&
    validationStatus === 'passed' &&
    missingRequiredFields.length === 0 &&
    !hasDuplicateRisk
  ) {
    return {
      overallConfidence,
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
  if (!settings.enableAutoProcessing) {
    reasons.push('automatic processing is disabled in system settings');
  }

  return {
    overallConfidence,
    confidenceTier,
    verificationStatus: 'pending_verification',
    missingRequiredFields,
    routingReason: `Routed to Human Verification Queue: ${reasons.join('; ')}.`,
  };
}
