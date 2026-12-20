import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_VALIDATION_SETTINGS } from '../types/bhoomi.ts';
import { formatConfidenceDisplay } from './confidenceDisplay.ts';
import { assessConfidenceAndRoute } from './confidenceRouter.ts';
import {
  attachDocumentKindHintToStages,
  normalizeDocumentKindHint,
  resolveDocumentKindHint,
} from './documentKind.ts';
import { extractLandRecordFields } from './extractor.ts';
import { validateLandRecord } from './validator.ts';

test('English Absolute Sale Deed extracts seller as ownerName, buyer separately, and unambiguous R/o location', () => {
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

  const ext = extractLandRecordFields(deed, 95);
  assert.equal(
    ext.structured.ownerName,
    'Smt. Lakshmi Devi D/o Late Venkataramana W/o Narayana Murthy',
  );
  assert.equal(ext.buyerName, 'Sri. Ramesh Kumar S/o Suresh Babu');
  assert.equal(ext.structured.buyerName, 'Sri. Ramesh Kumar S/o Suresh Babu');
  assert.equal(ext.structured.village, 'Rampur');
  assert.equal(ext.structured.tehsil, 'Hoskote');
  assert.equal(ext.structured.district, 'Bengaluru Rural');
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
  const surveyIssue = saleVal.issues.find((i) => i.fieldName === 'surveyNumber');
  const areaIssue = saleVal.issues.find((i) => i.fieldName === 'area');
  assert.equal(surveyIssue?.severity, 'warning');
  assert.equal(areaIssue?.severity, 'warning');
  assert.equal(saleVal.validationStatus, 'warnings');

  // Under default land_record_extract hint, missing surveyNumber and area remain errors
  const extractVal = validateLandRecord(ext.structured, ext.fields, []);
  assert.equal(extractVal.issues.find((i) => i.fieldName === 'surveyNumber')?.severity, 'error');
  assert.equal(extractVal.issues.find((i) => i.fieldName === 'area')?.severity, 'error');
  assert.equal(extractVal.validationStatus, 'failed');

  // Dual confidence numbers reported separately
  const routing = assessConfidenceAndRoute(
    95,
    ext.fields,
    saleVal.validationStatus,
    saleVal.hasDuplicateRisk,
    DEFAULT_VALIDATION_SETTINGS,
    { documentKind: 'sale_deed' },
  );
  assert.equal(routing.ocrConfidence, 95);
  assert.ok(routing.extractionConfidence > 80);
  assert.ok(routing.extractedFieldCount >= 4);
  assert.deepEqual(routing.missingRequiredFields, []);
  assert.equal(routing.verificationStatus, 'pending_verification');
});

test('English sale deed with conflicting R/o addresses leaves village, taluka, and district not_found instead of guessing', () => {
  const deed = `
    SALE DEED
    Mr. Arvind Patel S/o Mohan Patel, aged 46 years,
    R/o Village Kalol, Taluka Kalol, District Gandhinagar
    hereinafter called the VENDOR
    in favour of
    Mrs. Meera Shah W/o Rajesh Shah, aged 41 years,
    R/o Village Sanand, Taluka Sanand, District Ahmedabad
    hereinafter called the PURCHASER.
  `;

  const ext = extractLandRecordFields(deed, 92);
  assert.equal(ext.structured.ownerName, 'Mr. Arvind Patel S/o Mohan Patel');
  assert.equal(ext.buyerName, 'Mrs. Meera Shah W/o Rajesh Shah');
  assert.equal(ext.structured.village, null);
  assert.equal(ext.structured.tehsil, null);
  assert.equal(ext.structured.district, null);
});

test('English sale deed prefers unambiguous property schedule location over differing party addresses', () => {
  const deed = `
    DEED OF ABSOLUTE SALE
    Shri. Prakash Rao S/o Shankar Rao, R/o Village Hubli, Taluka Hubli, District Dharwad,
    hereinafter called the SELLER
    in favour of
    M/s. Green Acres Realty, R/o Village Yelahanka, Taluka North, District Bengaluru,
    hereinafter called the BUYER.
    SCHEDULE OF PROPERTY
    Agricultural land situated at Village Devanahalli, Taluka Devanahalli, District Bengaluru Rural.
  `;

  const ext = extractLandRecordFields(deed, 94);
  assert.equal(ext.structured.ownerName, 'Shri. Prakash Rao S/o Shankar Rao');
  assert.equal(ext.buyerName, 'M/s. Green Acres Realty');
  assert.equal(ext.structured.village, 'Devanahalli');
  assert.equal(ext.structured.tehsil, 'Devanahalli');
  assert.equal(ext.structured.district, 'Bengaluru Rural');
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
