import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDbErrorMessage } from '../db/connectionError.ts';
import { DEFAULT_VALIDATION_SETTINGS } from '../types/bhoomi.ts';
import { formatConfidenceDisplay } from './confidenceDisplay.ts';
import { assessConfidenceAndRoute } from './confidenceRouter.ts';
import {
  attachDocumentKindHintToStages,
  normalizeDocumentKindHint,
  resolveDocumentKindHint,
} from './documentKind.ts';
import { extractLandRecordFields, splitHonorificAndRelation } from './extractor.ts';
import {
  containsSensitiveId,
  maskSensitiveIds,
  sanitizeForLog,
  sanitizeLogMessage,
} from './piiRedaction.ts';
import { validateLandRecord } from './validator.ts';

test('exact English sale deed extracts clean seller, ownerRelation, buyerName, and leaves unlabeled location not_found', () => {
  const deed = `
    BY
    Smt. AARTHI KANNAN D/o V.KANNAN W/o HARISH ANANTHANARAYANAN
    Age: 43 years Occupation: Private Bank Employee
    R/o # P1 SRUTHILAYA APARTMENT, ... CHENNAI 600 087, TAMIL NADU
    hereinafter called the "SELLER" ...
    IN FAVOUR OF
    Sri. B. RAVIKUMAR DAVID S/o BONNIE
    Age: 63 years Occupation: Retired
  `;

  const ext = extractLandRecordFields(deed, 95, { documentKind: 'sale_deed' });
  assert.equal(ext.structured.ownerName, 'AARTHI KANNAN');
  assert.equal(ext.ownerRelation, 'D/o V.KANNAN W/o HARISH ANANTHANARAYANAN');
  assert.equal(ext.structured.ownerRelation, 'D/o V.KANNAN W/o HARISH ANANTHANARAYANAN');
  assert.equal(ext.buyerName, 'B. RAVIKUMAR DAVID');
  assert.equal(ext.structured.buyerName, 'B. RAVIKUMAR DAVID');

  assert.equal(ext.structured.village, null);
  assert.equal(ext.structured.tehsil, null);
  assert.equal(ext.structured.district, null);
  assert.equal(ext.fields.find((f) => f.fieldName === 'village')?.status, 'not_found');
  assert.equal(ext.fields.find((f) => f.fieldName === 'tehsil')?.status, 'not_found');
  assert.equal(ext.fields.find((f) => f.fieldName === 'district')?.status, 'not_found');
});

test('strips all supported honorifics and relation clauses into name and relation', () => {
  assert.deepEqual(splitHonorificAndRelation('Smt. Lakshmi Devi D/o Late Rao'), {
    name: 'Lakshmi Devi',
    relation: 'D/o Late Rao',
  });
  assert.deepEqual(splitHonorificAndRelation('Sri. Ramesh Kumar S/o Suresh Babu'), {
    name: 'Ramesh Kumar',
    relation: 'S/o Suresh Babu',
  });
  assert.deepEqual(splitHonorificAndRelation('Shri. Prakash Rao C/o Shankar Rao'), {
    name: 'Prakash Rao',
    relation: 'C/o Shankar Rao',
  });
  assert.deepEqual(splitHonorificAndRelation('Mr. Arvind Patel S/o Mohan Patel'), {
    name: 'Arvind Patel',
    relation: 'S/o Mohan Patel',
  });
  assert.deepEqual(splitHonorificAndRelation('Mrs. Meera Shah W/o Rajesh Shah'), {
    name: 'Meera Shah',
    relation: 'W/o Rajesh Shah',
  });
  assert.deepEqual(splitHonorificAndRelation('Ms. Anita Nair D/o K. Nair'), {
    name: 'Anita Nair',
    relation: 'D/o K. Nair',
  });
  assert.deepEqual(splitHonorificAndRelation('Dr. Vikram Rao S/o Late R. Rao'), {
    name: 'Vikram Rao',
    relation: 'S/o Late R. Rao',
  });
  assert.deepEqual(splitHonorificAndRelation('M/s. Green Acres Realty'), {
    name: 'Green Acres Realty',
    relation: null,
  });
});

test('English Absolute Sale Deed maps clean parties, never guesses R/o location, and respects sale_deed validation rules', () => {
  const deed = `
    ABSOLUTE SALE DEED
    This Deed of Absolute Sale is executed on this 14th day of August 2024 by:
    Smt. Lakshmi Devi D/o Late Venkataramana W/o Narayana Murthy, aged about 58 years,
    R/o Village Rampur, Taluka Hoskote, District Bengaluru Rural, Karnataka
    hereinafter called the SELLER of the ONE PART
    in favour of
    Sri. Ramesh Kumar S/o Suresh Babu, aged about 39 years,
    R/o #14, MG Road, Indiranagar, Bengaluru
    hereinafter called the BUYER of the OTHER PART.
  `;

  const ext = extractLandRecordFields(deed, 95, { documentKind: 'sale_deed' });
  assert.equal(ext.structured.ownerName, 'Lakshmi Devi');
  assert.equal(ext.ownerRelation, 'D/o Late Venkataramana W/o Narayana Murthy');
  assert.equal(ext.buyerName, 'Ramesh Kumar');
  assert.equal(ext.structured.buyerName, 'Ramesh Kumar');
  // Must NOT guess village, tehsil, or district from R/o address text
  assert.equal(ext.structured.village, null);
  assert.equal(ext.structured.tehsil, null);
  assert.equal(ext.structured.district, null);
  assert.equal(ext.structured.surveyNumber, null);
  assert.equal(ext.structured.area, null);

  // Under sale_deed hint, missing surveyNumber and area must be warnings, NOT errors
  const saleVal = validateLandRecord(
    ext.structured,
    ext.fields,
    [],
    DEFAULT_VALIDATION_SETTINGS,
    { documentKind: 'sale_deed' },
  );
  assert.equal(saleVal.issues.find((i) => i.fieldName === 'surveyNumber')?.severity, 'warning');
  assert.equal(saleVal.issues.find((i) => i.fieldName === 'area')?.severity, 'warning');

  // Under default land_record_extract hint, missing surveyNumber and area remain errors
  const extractVal = validateLandRecord(ext.structured, ext.fields, []);
  assert.equal(extractVal.issues.find((i) => i.fieldName === 'surveyNumber')?.severity, 'error');
  assert.equal(extractVal.issues.find((i) => i.fieldName === 'area')?.severity, 'error');
  assert.equal(extractVal.validationStatus, 'failed');

  // When village IS explicitly labeled, it is extracted cleanly
  const labeledDeed = `${deed}\nVillage: Rampur\nTaluka: Hoskote\nDistrict: Bengaluru Rural`;
  const labeledExt = extractLandRecordFields(labeledDeed, 95, { documentKind: 'sale_deed' });
  assert.equal(labeledExt.structured.village, 'Rampur');
  assert.equal(labeledExt.structured.tehsil, 'Hoskote');
  assert.equal(labeledExt.structured.district, 'Bengaluru Rural');

  const labeledVal = validateLandRecord(
    labeledExt.structured,
    labeledExt.fields,
    [],
    DEFAULT_VALIDATION_SETTINGS,
    { documentKind: 'sale_deed' },
  );
  assert.equal(labeledVal.validationStatus, 'warnings');

  const routing = assessConfidenceAndRoute(
    95,
    labeledExt.fields,
    labeledVal.validationStatus,
    labeledVal.hasDuplicateRisk,
    DEFAULT_VALIDATION_SETTINGS,
    { documentKind: 'sale_deed' },
  );
  assert.equal(routing.ocrConfidence, 95);
  assert.ok(routing.extractionConfidence > 80);
  assert.deepEqual(routing.missingRequiredFields, []);
  assert.equal(routing.verificationStatus, 'pending_verification');
});

test('extracts buyer after PURCHASER and VENDEE keywords with clean honorific/relation stripping', () => {
  const purchaserDeed = `
    SALE DEED
    Mr. Arvind Patel S/o Mohan Patel, aged 46 years,
    hereinafter called the VENDOR
    PURCHASER
    Mrs. Meera Shah W/o Rajesh Shah, aged 41 years.
  `;
  const pExt = extractLandRecordFields(purchaserDeed, 92, { documentKind: 'sale_deed' });
  assert.equal(pExt.structured.ownerName, 'Arvind Patel');
  assert.equal(pExt.ownerRelation, 'S/o Mohan Patel');
  assert.equal(pExt.buyerName, 'Meera Shah');

  const vendeeDeed = `
    DEED OF SALE
    Dr. Prakash Rao S/o Shankar Rao,
    hereinafter called the SELLER
    VENDEE: M/s. Green Acres Realty
  `;
  const vExt = extractLandRecordFields(vendeeDeed, 94, { documentKind: 'sale_deed' });
  assert.equal(vExt.structured.ownerName, 'Prakash Rao');
  assert.equal(vExt.ownerRelation, 'S/o Shankar Rao');
  assert.equal(vExt.buyerName, 'Green Acres Realty');
});

test('Hindi narrative sale deed keeps extracting owner, location, ownershipDetails, and buyerName', () => {
  const hindiDeed = `
    भारतीय गैर न्यायिक INDIA NON JUDICIAL
    दस्तावेज बैयनामा (विक्रय-पत्र)
    मालयती-16,80,000/-रु.
    आज दिनांक 05.07.2022 को हंसराज पुत्र श्री गणेशाराम उम्र 56 वर्ष जाति बिश्नोई निवासी भोगपुरा तहसील रायसिंहनगर जिला श्रीगंगानगर (राज.) ने-
    बहक अभिनव बिश्नोई पुत्र श्री शिवराज बिश्नोई उम्र 44 वर्ष निवासी जयपुर के पक्ष में यह बैयनामा करवा दिया है।
  `;

  const ext = extractLandRecordFields(hindiDeed, 93);
  assert.equal(ext.structured.ownerName, 'हंसराज पुत्र श्री गणेशाराम');
  assert.equal(ext.buyerName, 'अभिनव बिश्नोई पुत्र श्री शिवराज बिश्नोई');
  assert.equal(ext.structured.village, 'भोगपुरा');
  assert.equal(ext.structured.tehsil, 'रायसिंहनगर');
  assert.equal(ext.structured.district, 'श्रीगंगानगर');
  assert.ok(ext.structured.ownershipDetails?.includes('16,80,000'));
});

test('Labeled 7/12 extract parses all core fields and passes validation', () => {
  const form712 = `
    Village Form 7/12 Extract
    Owner Name: Rajeshwar Kulkarni
    Survey No: 142/2A
    Khasra No: 88
    Area: 2.50 Hectare
    Village: Baramati
    Taluka: Baramati
    District: Pune
    Land Type: Irrigated Agricultural
  `;

  const ext = extractLandRecordFields(form712, 96);
  assert.equal(ext.structured.ownerName, 'Rajeshwar Kulkarni');
  assert.equal(ext.structured.surveyNumber, '142/2A');
  assert.equal(ext.structured.area, 2.5);
  assert.equal(ext.structured.areaUnit, 'Hectare');
  assert.equal(ext.structured.village, 'Baramati');
  assert.equal(ext.structured.tehsil, 'Baramati');
  assert.equal(ext.structured.district, 'Pune');

  const val = validateLandRecord(ext.structured, ext.fields, []);
  assert.equal(val.validationStatus, 'passed');

  const routing = assessConfidenceAndRoute(
    96,
    ext.fields,
    val.validationStatus,
    val.hasDuplicateRisk,
    DEFAULT_VALIDATION_SETTINGS,
  );
  assert.equal(routing.ocrConfidence, 96);
  assert.ok(routing.extractionConfidence >= 90);
  assert.equal(routing.confidenceTier, 'high');
});

test('no Aadhaar or PAN value appears in extracted fields, snippets, logs, or error messages', () => {
  const sampleAadhaarSpaced = '2345 6789 0123';
  const sampleAadhaarCompact = '987654321098';
  const samplePan = 'ABCDE1234F';

  const deedWithPii = `
    BY
    Smt. AARTHI KANNAN D/o V.KANNAN W/o HARISH ANANTHANARAYANAN
    Aadhaar No: ${sampleAadhaarSpaced}  PAN: ${samplePan}
    Owner Name: Smt. AARTHI KANNAN D/o V.KANNAN PAN: ${samplePan}
    Registration Number: REG-900    Aadhaar: ${sampleAadhaarCompact}
    hereinafter called the "SELLER"
    IN FAVOUR OF
    Sri. B. RAVIKUMAR DAVID S/o BONNIE PAN ${samplePan} Aadhaar ${sampleAadhaarCompact}
  `;

  const ext = extractLandRecordFields(deedWithPii, 95, { documentKind: 'sale_deed' });
  const serializedExt = JSON.stringify(ext);

  assert.equal(containsSensitiveId(serializedExt), false, `Found unmasked PII in ${serializedExt}`);
  assert.ok(!serializedExt.includes(sampleAadhaarSpaced));
  assert.ok(!serializedExt.includes(sampleAadhaarCompact));
  assert.ok(!serializedExt.includes(samplePan));

  // Ensure none of the fields are named aadhaar/pan
  for (const field of ext.fields) {
    assert.ok(!/aadha?ar|pan/i.test(field.fieldName));
  }
  assert.equal(ext.structured.ownerName, 'AARTHI KANNAN');
  assert.equal(ext.structured.registrationNumber, 'REG-900');

  // Verify masking in logs and error helpers
  const rawLog = `Failed processing Aadhaar ${sampleAadhaarSpaced} / ${sampleAadhaarCompact} and PAN ${samplePan}`;
  const maskedLog = maskSensitiveIds(rawLog);
  assert.ok(!maskedLog.includes(sampleAadhaarSpaced));
  assert.ok(!maskedLog.includes(sampleAadhaarCompact));
  assert.ok(!maskedLog.includes(samplePan));
  assert.match(maskedLog, /\[REDACTED_AADHAAR\]/);
  assert.match(maskedLog, /\[REDACTED_PAN\]/);

  const sanitizedErr = sanitizeLogMessage(new Error(rawLog));
  assert.equal(containsSensitiveId(sanitizedErr), false);

  const sanitizedObj = sanitizeForLog({
    nested: { pan: samplePan, aadhaar: '2345-6789-0123' },
  }) as { nested: { pan: string; aadhaar: string } };
  assert.equal(sanitizedObj.nested.pan, '[REDACTED_PAN]');
  assert.equal(sanitizedObj.nested.aadhaar, '[REDACTED_AADHAAR]');

  const dbErr = formatDbErrorMessage(
    new Error(`duplicate value ${sampleAadhaarSpaced} or ${samplePan}`),
    {},
  );
  assert.equal(containsSensitiveId(dbErr), false);
});

test('Page with OCR 95% and zero extractable fields never displays a single 0%', () => {
  const noiseText = `
    GOVERNMENT STAMP PAPER
    Rs. 100 ONLY
    India Non Judicial
    Serial No. AA 882193
    Treasurer Signature Verified
  `;

  const ext = extractLandRecordFields(noiseText, 95);
  const present = ext.fields.filter((f) => f.status !== 'not_found');
  assert.equal(present.length, 0);

  const val = validateLandRecord(ext.structured, ext.fields, []);
  const routing = assessConfidenceAndRoute(
    95,
    ext.fields,
    val.validationStatus,
    val.hasDuplicateRisk,
    DEFAULT_VALIDATION_SETTINGS,
  );
  assert.equal(routing.ocrConfidence, 95);
  assert.equal(routing.extractionConfidence, 0);
  assert.equal(routing.extractedFieldCount, 0);

  const display = formatConfidenceDisplay({
    overallConfidence: routing.overallConfidence,
    ocrConfidence: routing.ocrConfidence,
    extractionConfidence: routing.extractionConfidence,
    extractedFieldCount: routing.extractedFieldCount,
    ocrStatus: 'completed',
    processingStatus: 'completed',
  });
  assert.equal(display.kind, 'no_fields_extracted');
  assert.equal(display.text, 'OCR 95% - no fields extracted');

  const dualDisplay = formatConfidenceDisplay({
    overallConfidence: 88,
    ocrConfidence: 95,
    extractionConfidence: 91,
    extractedFieldCount: 5,
    ocrStatus: 'completed',
    processingStatus: 'completed',
  });
  assert.equal(dualDisplay.kind, 'dual');
  assert.equal(dualDisplay.text, 'OCR 95% · Fields 91%');

  const failedDisplay = formatConfidenceDisplay({
    overallConfidence: 0,
    ocrConfidence: 0,
    extractionConfidence: 0,
    extractedFieldCount: 0,
    ocrStatus: 'failed',
    processingStatus: 'failed',
    failureReason: 'language_data_unavailable',
  });
  assert.equal(failedDisplay.kind, 'ocr_failed');
  assert.match(failedDisplay.text, /OCR failed/i);
});

test('documentKindHint helper normalizes and survives stage persistence round-trip', () => {
  assert.equal(normalizeDocumentKindHint('sale_deed'), 'sale_deed');
  assert.equal(normalizeDocumentKindHint('other'), 'land_record_extract');
  assert.equal(normalizeDocumentKindHint(undefined), 'land_record_extract');

  const stages = attachDocumentKindHintToStages(
    [
      {
        stage: 'upload',
        label: 'Upload',
        status: 'completed',
        durationMs: 12,
        summary: 'Validated file.',
      },
    ],
    'sale_deed',
  );
  assert.equal(resolveDocumentKindHint(stages, { applied: true, operations: [] }), 'sale_deed');
  assert.equal(resolveDocumentKindHint([], null), 'land_record_extract');
});
