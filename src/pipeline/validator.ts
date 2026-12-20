import {
  DEFAULT_VALIDATION_SETTINGS,
  type DocumentKindHint,
  type ExtractedFieldDTO,
  type SystemValidationSettings,
  type ValidationIssueDTO,
  type ValidationStatus,
} from '../types/bhoomi.ts';

export interface ValidatableRecordInput {
  recordId?: number;
  ownerName: string | null;
  surveyNumber: string | null;
  khasraNumber: string | null;
  khataNumber: string | null;
  area: number | null;
  areaRaw: string | null;
  areaUnit: string | null;
  village: string | null;
  tehsil: string | null;
  district: string | null;
  landType: string | null;
  ownershipDetails: string | null;
  mutationNumber: string | null;
  registrationNumber: string | null;
}

export interface ExistingRecordCandidate {
  id: number;
  ownerName: string | null;
  surveyNumber: string | null;
  khasraNumber: string | null;
  area: number | null;
  village: string | null;
  tehsil: string | null;
  district: string | null;
}

export interface ValidationReport {
  validationStatus: ValidationStatus;
  hasDuplicateRisk: boolean;
  issues: ValidationIssueDTO[];
}

function normKey(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.,]+$/, '');
}

function convertToApproxHectares(area: number, unit: string | null): number {
  const u = (unit ?? '').toLowerCase();
  if (u.includes('acre')) return area * 0.404686;
  if (u.includes('bigha')) return area * 0.2529;
  if (u.includes('guntha')) return area * 0.010117;
  if (u.includes('are') && !u.includes('hect')) return area * 0.01;
  if (u.includes('sq. meter') || u.includes('sqm')) return area / 10000;
  if (u.includes('sq. feet') || u.includes('sqft')) return area / 107639.1;
  return area; // default assume Hectare
}

/**
 * Deterministic validation and duplicate detection engine.
 * Automated checks surface inconsistencies and duplicate candidates;
 * they do NOT constitute legal verification of land ownership.
 */
export function validateLandRecord(
  record: ValidatableRecordInput,
  extractedFields: ExtractedFieldDTO[],
  existingRecords: ExistingRecordCandidate[],
  settings: SystemValidationSettings = DEFAULT_VALIDATION_SETTINGS,
  options?: { documentKind?: DocumentKindHint },
): ValidationReport {
  const issues: ValidationIssueDTO[] = [];
  const documentKind: DocumentKindHint = options?.documentKind ?? 'land_record_extract';
  const isSaleDeed = documentKind === 'sale_deed';

  // 1. Required field checks
  const requiredChecks: Array<{
    field: keyof ValidatableRecordInput;
    label: string;
    suggestion: string;
    warningOnlyForSaleDeed?: boolean;
  }> = [
    {
      field: 'ownerName',
      label: 'Owner Name',
      suggestion: 'Review the original document and enter the landowner or khatedar name.',
    },
    {
      field: 'surveyNumber',
      label: 'Survey Number',
      suggestion: 'Enter the Survey / Gat number from the source register.',
      warningOnlyForSaleDeed: true,
    },
    {
      field: 'village',
      label: 'Village / Mauza',
      suggestion: 'Verify the village or mauza name on the land record header.',
    },
  ];

  for (const check of requiredChecks) {
    const val = record[check.field];
    if (val === null || val === undefined || String(val).trim() === '') {
      const asWarning = Boolean(isSaleDeed && check.warningOnlyForSaleDeed);
      issues.push({
        fieldName: String(check.field),
        ruleCode: asWarning ? 'SALE_DEED_FIELD_MISSING' : 'REQUIRED_FIELD_MISSING',
        severity: asWarning ? 'warning' : 'error',
        description: asWarning
          ? `Sale deed is missing "${check.label}" (often listed on a later page or property schedule).`
          : `Required field "${check.label}" could not be extracted from the document.`,
        suggestedCorrection: check.suggestion,
      });
    }
  }

  // 2. Owner name sanity check
  if (record.ownerName && record.ownerName.trim().length > 0) {
    const trimmedOwner = record.ownerName.trim();
    if (trimmedOwner.length < 3 || /^\d+$/.test(trimmedOwner)) {
      issues.push({
        fieldName: 'ownerName',
        ruleCode: 'SUSPICIOUS_OWNER_NAME',
        severity: 'warning',
        description: `Extracted owner name "${trimmedOwner}" appears incomplete or numeric.`,
        suggestedCorrection: 'Compare against the scanned original to verify full landowner name.',
      });
    }
  }

  // 3. Area numeric validation & consistency
  if (record.areaRaw === null || record.areaRaw.trim() === '') {
    if (record.area === null || !Number.isFinite(record.area)) {
      issues.push({
        fieldName: 'area',
        ruleCode: isSaleDeed ? 'SALE_DEED_AREA_MISSING' : 'REQUIRED_AREA_MISSING',
        severity: isSaleDeed ? 'warning' : 'error',
        description: isSaleDeed
          ? 'Sale deed is missing "Plot Area" (often listed on a later page or property schedule).'
          : 'Required field "Plot Area" is missing.',
        suggestedCorrection: 'Enter the numeric land area along with its measurement unit.',
      });
    }
  } else if (record.area === null || !Number.isFinite(record.area)) {
    issues.push({
      fieldName: 'area',
      ruleCode: 'INVALID_NUMERIC_AREA',
      severity: 'error',
      description: `Area value "${record.areaRaw}" is not a valid numeric measurement.`,
      suggestedCorrection: 'Replace malformed characters with a valid positive number (e.g., 1.75).',
    });
  }

  if (record.area !== null && Number.isFinite(record.area)) {
    if (record.area <= 0) {
      issues.push({
        fieldName: 'area',
        ruleCode: 'NON_POSITIVE_AREA',
        severity: 'error',
        description: `Area value (${record.area}) must be a positive number greater than zero.`,
        suggestedCorrection: 'Verify the decimal point and sign against the original record.',
      });
    } else {
      const approxHa = convertToApproxHectares(record.area, record.areaUnit);
      if (approxHa > settings.maxAreaHectares) {
        issues.push({
          fieldName: 'area',
          ruleCode: 'SUSPICIOUS_AREA_MAGNITUDE',
          severity: 'warning',
          description: `Plot area (${record.area} ${record.areaUnit || 'unspecified unit'}, ~${approxHa.toFixed(1)} ha) exceeds the configured threshold of ${settings.maxAreaHectares} hectares.`,
          suggestedCorrection: 'Confirm whether a decimal point was omitted during OCR (e.g., 245 vs 2.45).',
        });
      }
      if (!record.areaUnit || record.areaUnit.trim() === '') {
        issues.push({
          fieldName: 'areaUnit',
          ruleCode: 'MISSING_AREA_UNIT',
          severity: 'warning',
          description: 'Numeric plot area was extracted without a measurement unit (Hectare, Acre, Bigha, etc.).',
          suggestedCorrection: 'Specify the original measurement unit from the document.',
        });
      }
    }
  }

  // 4. Configurable survey number format validation
  if (record.surveyNumber && record.surveyNumber.trim().length > 0) {
    let surveyRegex: RegExp;
    try {
      surveyRegex = new RegExp(settings.surveyNumberPattern);
    } catch {
      surveyRegex = new RegExp(DEFAULT_VALIDATION_SETTINGS.surveyNumberPattern);
    }
    const trimmedSurvey = record.surveyNumber.trim();
    if (!surveyRegex.test(trimmedSurvey) || !/\d/.test(trimmedSurvey)) {
      issues.push({
        fieldName: 'surveyNumber',
        ruleCode: 'INVALID_SURVEY_FORMAT',
        severity: 'error',
        description: `Survey number "${trimmedSurvey}" does not match configured alphanumeric survey format rules.`,
        suggestedCorrection: 'Verify survey identifier format (e.g., 142/2A, SY-408/B, or 84/1).',
      });
    }
  }

  // 5. Administrative hierarchy completeness
  if (!record.tehsil || !record.district) {
    const missingAdmin = [!record.tehsil ? 'Tehsil/Taluka' : null, !record.district ? 'District' : null]
      .filter(Boolean)
      .join(' and ');
    issues.push({
      fieldName: !record.district ? 'district' : 'tehsil',
      ruleCode: 'INCOMPLETE_ADMIN_LOCATION',
      severity: 'warning',
      description: `Administrative location metadata is missing: ${missingAdmin}.`,
      suggestedCorrection: 'Add Tehsil and District to strengthen duplicate detection across jurisdictions.',
    });
  }

  // 6. Field-level low-confidence warnings
  for (const field of extractedFields) {
    if (field.status === 'uncertain' || (field.extractedValue && field.confidence > 0 && field.confidence < settings.mediumConfidenceThreshold)) {
      issues.push({
        fieldName: field.fieldName,
        ruleCode: 'LOW_EXTRACTION_CONFIDENCE',
        severity: 'warning',
        description: `Low extraction confidence (${Math.round(field.confidence)}%) for "${field.fieldName}".`,
        suggestedCorrection: 'Verify extracted value directly against the source document image or OCR text.',
      });
    }
  }

  // 7. Duplicate detection (distinguishing confirmed duplicate candidates vs possible duplicates)
  let hasDuplicateRisk = false;
  const targetSurvey = normKey(record.surveyNumber);
  const targetKhasra = normKey(record.khasraNumber);
  const targetVillage = normKey(record.village);
  const targetTehsil = normKey(record.tehsil);
  const targetDistrict = normKey(record.district);
  const targetOwner = normKey(record.ownerName);

  for (const existing of existingRecords) {
    if (record.recordId !== undefined && existing.id === record.recordId) continue;

    const exSurvey = normKey(existing.surveyNumber);
    const exKhasra = normKey(existing.khasraNumber);
    const exVillage = normKey(existing.village);
    const exTehsil = normKey(existing.tehsil);
    const exDistrict = normKey(existing.district);
    const exOwner = normKey(existing.ownerName);

    const sameSurvey = Boolean(targetSurvey && exSurvey && targetSurvey === exSurvey);
    const sameKhasra = Boolean(targetKhasra && exKhasra && targetKhasra === exKhasra);
    const sameVillage = Boolean(targetVillage && exVillage && targetVillage === exVillage);
    const sameTehsil = Boolean(targetTehsil && exTehsil && targetTehsil === exTehsil);
    const sameDistrict = Boolean(targetDistrict && exDistrict && targetDistrict === exDistrict);

    if (sameSurvey && sameVillage && (sameDistrict || sameTehsil)) {
      hasDuplicateRisk = true;
      const areaConflict =
        record.area !== null &&
        existing.area !== null &&
        Math.abs(record.area - existing.area) > 0.01;

      issues.push({
        fieldName: 'surveyNumber',
        ruleCode: 'DUPLICATE_CONFIRMED_CANDIDATE',
        severity: 'error',
        description: areaConflict
          ? `Confirmed duplicate candidate with Record #${existing.id} (Survey "${existing.surveyNumber}", Village "${existing.village}") with conflicting area (${record.area} vs ${existing.area}).`
          : `Confirmed duplicate candidate with Record #${existing.id} matching Survey "${existing.surveyNumber}", Village "${existing.village}", and jurisdiction.`,
        suggestedCorrection: `Inspect Record #${existing.id} before verifying to determine whether this is a duplicate scan or a subsequent mutation.`,
        duplicateRecordId: existing.id,
        duplicateType: 'confirmed_candidate',
      });
    } else if (
      (sameSurvey && sameVillage) ||
      (sameKhasra && sameVillage && (sameDistrict || !targetDistrict || !exDistrict))
    ) {
      hasDuplicateRisk = true;
      issues.push({
        fieldName: sameSurvey ? 'surveyNumber' : 'khasraNumber',
        ruleCode: 'DUPLICATE_POSSIBLE_MATCH',
        severity: 'warning',
        description: `Possible duplicate with Record #${existing.id} sharing ${sameSurvey ? `Survey "${existing.surveyNumber}"` : `Khasra "${existing.khasraNumber}"`} in Village "${existing.village}".`,
        suggestedCorrection: `Compare Tehsil, District, and Mutation Number against Record #${existing.id}.`,
        duplicateRecordId: existing.id,
        duplicateType: 'possible',
      });
    } else if (
      sameVillage &&
      targetOwner &&
      exOwner &&
      targetOwner === exOwner &&
      record.area !== null &&
      existing.area !== null &&
      Math.abs(record.area - existing.area) < 0.01
    ) {
      hasDuplicateRisk = true;
      issues.push({
        fieldName: 'ownerName',
        ruleCode: 'DUPLICATE_OWNER_AREA_MATCH',
        severity: 'warning',
        description: `Possible duplicate with Record #${existing.id} (same owner "${existing.ownerName}", village "${existing.village}", and area ${existing.area}).`,
        suggestedCorrection: `Cross-check survey and khasra numbers against Record #${existing.id}.`,
        duplicateRecordId: existing.id,
        duplicateType: 'possible',
      });
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  const hasWarning = issues.some((i) => i.severity === 'warning');
  const validationStatus: ValidationStatus = hasError
    ? 'failed'
    : hasWarning
      ? 'warnings'
      : 'passed';

  return {
    validationStatus,
    hasDuplicateRisk,
    issues,
  };
}
