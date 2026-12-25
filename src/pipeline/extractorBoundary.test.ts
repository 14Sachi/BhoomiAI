import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanCapturedValue, extractLandRecordFields } from './extractor.ts';

test('cuts Survey Number and Khata Number on the same line separated by spaces', () => {
  const ext = extractLandRecordFields('Survey Number: 142/3    Khata Number: 5521', 95);
  assert.equal(ext.structured.surveyNumber, '142/3');
  assert.equal(ext.structured.khataNumber, '5521');
});

test('cuts Village, Taluka, and District cleanly on one line', () => {
  const ext = extractLandRecordFields(
    'Village: Bhimpura    Taluka: Nagpur Rural    District: Nagpur',
    94,
  );
  assert.equal(ext.structured.village, 'Bhimpura');
  assert.equal(ext.structured.tehsil, 'Nagpur Rural');
  assert.equal(ext.structured.district, 'Nagpur');
});

test('cuts values at tabs, 3+ spaces before a known label even without separator, and before area trailing label', () => {
  const tabbed = extractLandRecordFields(
    'Survey Number: 142/3\tKhata Number: 5521\nArea: 2.5 Hectare    Village: Rampur',
    95,
  );
  assert.equal(tabbed.structured.surveyNumber, '142/3');
  assert.equal(tabbed.structured.khataNumber, '5521');
  assert.equal(tabbed.structured.area, 2.5);
  assert.equal(tabbed.structured.areaUnit, 'Hectare');
  assert.equal(tabbed.structured.village, 'Rampur');

  // 3+ spaces followed by a known label (no colon) still cuts the previous value
  assert.equal(cleanCapturedValue('142/3    Khata Number 5521'), '142/3');
  assert.equal(cleanCapturedValue('142/3\tKhata Number'), '142/3');

  // Single space followed by a known label + colon also cuts
  const singleSpace = extractLandRecordFields(
    'Village: Bhimpura District: Nagpur',
    95,
  );
  assert.equal(singleSpace.structured.village, 'Bhimpura');
  assert.equal(singleSpace.structured.district, 'Nagpur');
});

test('normalizes internal whitespace and trims surrounding punctuation without breaking abbreviations or slashes', () => {
  assert.equal(cleanCapturedValue('  ,  Nagpur   Rural  ;  '), 'Nagpur Rural');
  assert.equal(cleanCapturedValue(' :  142/3  - '), '142/3');
  assert.equal(cleanCapturedValue('M/s.  Green  Acres  Pvt. Ltd.'), 'M/s. Green Acres Pvt. Ltd.');
  assert.equal(cleanCapturedValue('Rampur Block - 2'), 'Rampur Block - 2');
  assert.equal(cleanCapturedValue('Rampur   East   Zone'), 'Rampur East Zone');
});

test('preserves values that legitimately contain colons', () => {
  assert.equal(cleanCapturedValue('10:30'), '10:30');
  const text = [
    'Registration Number: REG:2024:10:30',
    'Registration Time: 10:30',
    'Owner Name: Asha (Ref: 10:30)',
    'Ownership Details: Leasehold: 99 years (Recorded: 10:30)',
  ].join('\n');

  const ext = extractLandRecordFields(text, 95);
  assert.equal(ext.structured.registrationNumber, 'REG:2024:10:30');
  assert.equal(ext.structured.ownerName, 'Asha (Ref: 10:30)');
  assert.equal(
    ext.structured.ownershipDetails,
    'Leasehold: 99 years (Recorded: 10:30)',
  );
});

test('handles mixed Hindi, Marathi, and English labels on the same line', () => {
  const mixed = [
    'Survey Number: 142/3    खाता संख्या: 5521    Village: रामपुर    जिला: नागपुर',
    'खातेदार का नाम: रामलाल    Taluka: Nagpur Rural    गट क्रमांक: 88',
  ].join('\n');

  const ext = extractLandRecordFields(mixed, 93);
  assert.equal(ext.structured.surveyNumber, '142/3');
  assert.equal(ext.structured.khataNumber, '5521');
  assert.equal(ext.structured.village, 'रामपुर');
  assert.equal(ext.structured.district, 'नागपुर');
  assert.equal(ext.structured.ownerName, 'रामलाल');
  assert.equal(ext.structured.tehsil, 'Nagpur Rural');

  // Verify Hindi/Marathi label cuts the English value before it even with single space
  const reverse = extractLandRecordFields(
    'Owner Name: Sita Devi जिला: नागपुर',
    92,
  );
  assert.equal(reverse.structured.ownerName, 'Sita Devi');
  assert.equal(reverse.structured.district, 'नागपुर');
});

test('ABSOLUTE SALE DEED and heading lines never become ownershipDetails', () => {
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
  assert.equal(ext.structured.ownershipDetails, null);

  const headingOnly = extractLandRecordFields(
    'ABSOLUTE SALE DEED\nOWNERSHIP DETAILS\nENCUMBRANCE CERTIFICATE',
    95,
  );
  assert.equal(headingOnly.structured.ownershipDetails, null);
});

test('explicit ownership and encumbrance labels still populate ownershipDetails', () => {
  const ownership = extractLandRecordFields('Ownership Details: Freehold', 95);
  assert.equal(ownership.structured.ownershipDetails, 'Freehold');

  const encumbrance = extractLandRecordFields(
    'Encumbrance Status: Free from mortgage    District: Pune',
    95,
  );
  assert.equal(encumbrance.structured.ownershipDetails, 'Free from mortgage');
  assert.equal(encumbrance.structured.district, 'Pune');
});
