import {
  DEFAULT_VALIDATION_SETTINGS,
  type ConfidenceTier,
  type ExtractedFieldDTO,
  type LandFieldName,
  type SystemValidationSettings,
  type ValidationStatus,
  type VerificationStatus,
} from '../types/bhoomi.ts';

const REQUIRED_FIELDS: LandFieldName[] = ['ownerName', 'surveyNumber', 'area', 'village'];
const CORE_SECONDARY_FIELDS: LandFieldName[] = [
  'khasraNumber',
  'khataNumber',
  'areaUnit',
  'tehsil',
  'district',
];

export interface ConfidenceRoutingDecision {
  overallConfidence: number;
  confidenceTier: ConfidenceTier;
  verificationStatus: VerificationStatus;
  routingReason: string;
}

/**
 * Computes overall extraction confidence from real OCR and field-level extraction signals,
 * classifies confidence tier, and determines whether a record enters automatic processing
 * or the human verification queue.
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

  const presentFields = extractedFields.filter((f) => f.status !== 'not_found' && Boolean(f.extractedValue));
  const presentAvg =
    presentFields.length > 0
      ? presentFields.reduce((acc, f) => acc + f.confidence, 0) / presentFields.length
      : 0;

  const requiredPresentCount = REQUIRED_FIELDS.filter((name) => {
    const field = byName.get(name);
    return Boolean(field && field.extractedValue);
  }).length;

  const secondaryPresentCount = CORE_SECONDARY_FIELDS.filter((name) => {
    const field = byName.get(name);
    return Boolean(field && field.extractedValue);
  }).length;

  const safeOcr = Math.max(0, Math.min(100, Number.isFinite(ocrMeanConfidence) ? ocrMeanConfidence : 0));

  // Measure honest extraction confidence across OCR legibility + extracted fields found on the page.
  // Documents with 4+ legible fields (including Page 1 of multi-page sale deeds) preserve their true
  // OCR/extraction confidence, while sparse/unreadable scans with <3 extracted fields are damped proportionally.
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

  const rawScore = (safeOcr * 0.52 + presentAvg * 0.48) * coverageFactor;
  const overallConfidence = Number(Math.max(0, Math.min(100, rawScore)).toFixed(1));

  let confidenceTier: ConfidenceTier = 'low';
  if (overallConfidence >= settings.highConfidenceThreshold) {
    confidenceTier = 'high';
  } else if (overallConfidence >= settings.mediumConfidenceThreshold) {
    confidenceTier = 'medium';
  }

  // High-confidence records enter `auto_processed` ONLY when validation passes with zero errors and zero duplicate risk
  if (
    settings.enableAutoProcessing &&
    confidenceTier === 'high' &&
    validationStatus === 'passed' &&
    !hasDuplicateRisk
  ) {
    return {
      overallConfidence,
      confidenceTier,
      verificationStatus: 'auto_processed',
      routingReason:
        'High extraction confidence and all automated validation rules passed. Automatically processed (officer sign-off still required for official verification).',
    };
  }

  const reasons: string[] = [];
  if (confidenceTier !== 'high') {
    reasons.push(`overall confidence (${overallConfidence}%) is below auto-processing threshold (${settings.highConfidenceThreshold}%)`);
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
    routingReason: `Routed to Human Verification Queue: ${reasons.join('; ')}.`,
  };
}
