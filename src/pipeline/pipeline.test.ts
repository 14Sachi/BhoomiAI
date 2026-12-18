import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import sharp from 'sharp';
import {
  MAX_PDF_PAGES,
  validateUploadedFile,
} from './fileValidator.ts';
import { extractLandRecordFields, normalizeDevanagariNumerals } from './extractor.ts';
import { validateLandRecord } from './validator.ts';
import { assessConfidenceAndRoute } from './confidenceRouter.ts';
import {
  computeLaplacianSharpness,
  computeOtsuThreshold,
  preprocessImageBuffer,
} from './preprocessor.ts';
import {
  buildGhostscriptPdfArgs,
  rasterizePdfPages,
  runOcrEngine,
} from './ocrEngine.ts';
import {
  getConfiguredVisionModel,
  isGeminiVisionAvailable,
  resetGeminiVisionStateForTest,
  runGeminiVisionOcr,
  validateGeminiVisionConfig,
  type GeminiVisionClientLike,
} from './geminiVisionOcr.ts';
import {
  classifyLandDocument,
  computeMlDuplicateProbability,
  trainDocumentClassifier,
} from './localMlEngine.ts';
import {
  DEFAULT_VALIDATION_SETTINGS,
  isRecordIncomplete,
  REQUIRED_LAND_FIELDS,
} from '../types/bhoomi.ts';

const execFileAsync = promisify(execFile);

function isGhostscriptAvailable(): boolean {
  try {
    execFileSync('gs', ['--version'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

const HAS_GHOSTSCRIPT = isGhostscriptAvailable();
const GHOSTSCRIPT_SKIP_REASON = HAS_GHOSTSCRIPT
  ? false
  : 'Ghostscript (gs) binary is not available in PATH';

async function renderLandRecordPng(
  lines: string[],
  options: { unclear?: boolean } = {},
): Promise<Buffer> {
  const svgLines = lines
    .map(
      (line, idx) =>
        `<text x="64" y="${120 + idx * 54}" font-family="DejaVu Sans, Arial, sans-serif" font-size="30" fill="#111111">${line
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')}</text>`,
    )
    .join('\n');

  const svg = `<svg width="1240" height="720" xmlns="http://www.w3.org/2000/svg">
    <rect width="1240" height="720" fill="#FFFFFF" />
    ${svgLines}
  </svg>`;

  const cleanPng = await sharp(Buffer.from(svg)).png().toBuffer();
  if (!options.unclear) {
    return cleanPng;
  }

  // Simulate an unclear scan: low resolution, soft focus blur, faded low contrast, slight skew
  return sharp(cleanPng)
    .resize({ width: 720 })
    .blur(1.2)
    .linear(0.55, 85)
    .rotate(2, { background: { r: 225, g: 225, b: 225, alpha: 1 } })
    .png()
    .toBuffer();
}

async function createImageOnlyPdfFromImage(
  imageBuffer: Buffer,
  outputPdfPath: string,
): Promise<void> {
  // Convert image to raw RGB and embed as PostScript colorimage -> Ghostscript pdfwrite (zero embedded text)
  const { data, info } = await sharp(imageBuffer)
    .flatten({ background: '#ffffff' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const psPath = `${outputPdfPath}.ps`;
  const hex = data.toString('hex');
  const pageW = 612;
  const pageH = Math.round((info.height / info.width) * pageW);
  const psContent = [
    '%!PS-Adobe-3.0',
    `<< /PageSize [${pageW} ${pageH}] >> setpagedevice`,
    'gsave',
    `${pageW} ${pageH} scale`,
    `${info.width} ${info.height} 8 [${info.width} 0 0 -${info.height} 0 ${info.height}]`,
    `{ currentfile ${info.width * 3} string readhexstring pop } false 3 colorimage`,
    hex,
    'grestore',
    'showpage',
    '%%EOF',
  ].join('\n');

  await fs.writeFile(psPath, psContent, 'ascii');
  try {
    await execFileAsync(
      'gs',
      [
        '-dSAFER',
        '-dBATCH',
        '-dNOPAUSE',
        '-dQUIET',
        '-sDEVICE=pdfwrite',
        `-sOutputFile=${outputPdfPath}`,
        psPath,
      ],
      { timeout: 20000 },
    );
  } finally {
    await fs.unlink(psPath).catch(() => {});
  }
}

async function createDocxWithEmbeddedImage(
  typedParagraph: string,
  imageBuffer: Buffer,
  outputDocxPath: string,
): Promise<void> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>${typedParagraph}</w:t></w:r></w:p>
  </w:body>
</w:document>`,
  );
  zip.file('word/media/scan1.png', imageBuffer);

  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  await fs.writeFile(outputDocxPath, buf);
}

function createSyntheticPdfBuffer(pageCount: number): Buffer {
  const objs: string[] = [];
  objs.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  const kids = Array.from({ length: pageCount }, (_, i) => `${3 + i} 0 R`).join(' ');
  objs.push(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>\nendobj\n`);
  for (let i = 0; i < pageCount; i++) {
    objs.push(`${3 + i} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n`);
  }
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(body, 'ascii'));
    body += obj;
  }
  const xrefStart = Buffer.byteLength(body, 'ascii');
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body, 'ascii');
}

async function createMinimalDocxBuffer(options: {
  includeWordXml?: boolean;
  extraPayload?: { name: string; data: Buffer; compress?: boolean };
} = {}): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  if (options.includeWordXml !== false) {
    zip.file(
      'word/document.xml',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Khatauni 101</w:t></w:r></w:p></w:body></w:document>',
    );
  }
  if (options.extraPayload) {
    zip.file(options.extraPayload.name, options.extraPayload.data, {
      compression: options.extraPayload.compress === false ? 'STORE' : 'DEFLATE',
      compressionOptions: options.extraPayload.compress === false ? null : { level: 9 },
    });
  }
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
}

test('fileValidator validates magic bytes for every supported format and rejects renamed executables, MIME mismatches, fake DOCX, zip bombs, and oversized PDFs', async () => {
  const blankImg = sharp({
    create: { width: 8, height: 8, channels: 3, background: '#ffffff' },
  });
  const pngBuf = await blankImg.clone().png().toBuffer();
  const jpgBuf = await blankImg.clone().jpeg().toBuffer();
  const webpBuf = await blankImg.clone().webp().toBuffer();
  const tiffBuf = await blankImg.clone().tiff().toBuffer();
  // Valid minimal 1x1 24-bit BMP buffer
  const bmpBuf = Buffer.from('424d1e000000000000001a0000000c000000010001000100180000000000', 'hex');
  const pdfBuf = createSyntheticPdfBuffer(1);
  const docxBuf = await createMinimalDocxBuffer({ includeWordXml: true });
  const txtBuf = Buffer.from('Owner Name: Asha Devi\nSurvey Number: 104/1', 'utf-8');

  // 1. Valid synthetic files of every supported type pass
  const validPng = await validateUploadedFile('khatauni_scan.png', 'image/png', pngBuf);
  assert.equal(validPng.valid, true);
  assert.equal(validPng.documentType, 'scanned_image');

  const validJpg = await validateUploadedFile('khatauni_scan.jpg', 'image/jpeg', jpgBuf);
  assert.equal(validJpg.valid, true);
  assert.equal(validJpg.documentType, 'scanned_image');

  const validWebp = await validateUploadedFile('khatauni_scan.webp', 'image/webp', webpBuf);
  assert.equal(validWebp.valid, true);
  assert.equal(validWebp.documentType, 'scanned_image');

  const validTiff = await validateUploadedFile('register_scan.tiff', 'image/tiff', tiffBuf);
  assert.equal(validTiff.valid, true);
  assert.equal(validTiff.documentType, 'scanned_image');

  const validBmp = await validateUploadedFile('khasra_page.bmp', 'image/bmp', bmpBuf);
  assert.equal(validBmp.valid, true);
  assert.equal(validBmp.documentType, 'scanned_image');

  const validPdf = await validateUploadedFile('7_12_extract.pdf', 'application/pdf', pdfBuf);
  assert.equal(validPdf.valid, true);
  assert.equal(validPdf.documentType, 'pdf_document');

  const validDocx = await validateUploadedFile(
    'mutation_bundle.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    docxBuf,
  );
  assert.equal(validDocx.valid, true);
  assert.equal(validDocx.documentType, 'docx_document');

  const validTxt = await validateUploadedFile('record.txt', 'text/plain', txtBuf);
  assert.equal(validTxt.valid, true);
  assert.equal(validTxt.documentType, 'plain_text');

  // 2. Unsupported extension & empty/oversized guards
  const unsupported = await validateUploadedFile('archive.zip', 'application/zip', docxBuf);
  assert.equal(unsupported.valid, false);
  assert.match(unsupported.error ?? '', /Unsupported file format/);

  const tooLarge = await validateUploadedFile(
    'scan.png',
    'image/png',
    pngBuf,
    { maxFileSizeBytes: Math.max(10, pngBuf.byteLength - 5) },
  );
  assert.equal(tooLarge.valid, false);
  assert.match(tooLarge.error ?? '', /maximum allowed size/);

  // 3. Renamed PE (.exe) & ELF executables disguised under allowed extensions are rejected
  const fakeExe = Buffer.concat([Buffer.from('MZ\x90\x00\x03\x00\x00\x00'), Buffer.alloc(128)]);
  for (const [name, mime] of [
    ['payload.pdf', 'application/pdf'],
    ['payload.png', 'image/png'],
    ['payload.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['payload.txt', 'text/plain'],
  ] as const) {
    const res = await validateUploadedFile(name, mime, fakeExe);
    assert.equal(res.valid, false, `Expected renamed .exe (${name}) to be rejected`);
    assert.match(res.error ?? '', /do not match|signature/i);
  }

  // 4. Mismatched MIME & spoofed magic bytes are rejected
  const mimeMismatch = await validateUploadedFile('khatauni_scan.png', 'image/jpeg', pngBuf);
  assert.equal(mimeMismatch.valid, false);
  assert.match(mimeMismatch.error ?? '', /MIME type/);

  const extMagicMismatch = await validateUploadedFile('khatauni_scan.jpg', 'image/jpeg', pngBuf);
  assert.equal(extMagicMismatch.valid, false);
  assert.match(extMagicMismatch.error ?? '', /do not match/);

  const textAsPdf = await validateUploadedFile('notes.pdf', 'application/pdf', txtBuf);
  assert.equal(textAsPdf.valid, false);
  assert.match(textAsPdf.error ?? '', /magic-byte file signature/i);

  // 5. DOCX missing word/document.xml (plain zip disguised as .docx) is rejected
  const fakeDocxZip = await createMinimalDocxBuffer({ includeWordXml: false });
  const missingWordXml = await validateUploadedFile(
    'fake.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    fakeDocxZip,
  );
  assert.equal(missingWordXml.valid, false);
  assert.match(missingWordXml.error ?? '', /word\/document\.xml/);

  // 6. Small synthetic DOCX zip-bomb fixture (tiny ~53 KB compressed archive expanding > 50 MB) is rejected
  const zipBomb = await createMinimalDocxBuffer({
    includeWordXml: true,
    extraPayload: {
      name: 'word/media/bomb.bin',
      data: Buffer.alloc(52 * 1024 * 1024, 0),
      compress: true,
    },
  });
  assert.ok(zipBomb.byteLength < 512 * 1024, `Expected small compressed fixture, got ${zipBomb.byteLength}`);
  const zipBombResult = await validateUploadedFile(
    'bomb.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    zipBomb,
  );
  assert.equal(zipBombResult.valid, false);
  assert.match(zipBombResult.error ?? '', /zip bomb|decompressed size|compression ratio/i);

  // 7. PDF exceeding page-count limit is rejected
  const oversizedPagePdf = createSyntheticPdfBuffer(MAX_PDF_PAGES + 1);
  const pageCapRes = await validateUploadedFile('too_many_pages.pdf', 'application/pdf', oversizedPagePdf);
  assert.equal(pageCapRes.valid, false);
  assert.match(pageCapRes.error ?? '', /exceeding the maximum allowed/i);
});

test('Otsu threshold and Laplacian sharpness distinguish crisp edges from blurred low-contrast regions', () => {
  // High-contrast bimodal distribution (ink ~30, paper ~220)
  const bimodal = new Uint8Array(1000);
  bimodal.fill(220);
  bimodal.fill(30, 0, 250);
  const threshold = computeOtsuThreshold(bimodal);
  assert.ok(threshold >= 70 && threshold <= 215, `Expected clamped threshold, got ${threshold}`);

  // Sharp checkerboard vs flat blurry patch
  const sharpBuf = new Uint8Array(20 * 20);
  const blurryBuf = new Uint8Array(20 * 20);
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 20; x++) {
      sharpBuf[y * 20 + x] = (x + y) % 2 === 0 ? 20 : 235;
      blurryBuf[y * 20 + x] = 140 + ((x + y) % 2);
    }
  }
  const sharpScore = computeLaplacianSharpness(sharpBuf, 20, 20);
  const blurScore = computeLaplacianSharpness(blurryBuf, 20, 20);
  assert.ok(sharpScore > blurScore * 100, `Expected sharp (${sharpScore}) >> blurry (${blurScore})`);
});

test('extractor parses English land record accurately with source snippets', () => {
  const sampleEnglish = `
    STATE REVENUE DEPARTMENT — LAND RECORD EXTRACT (7/12)
    Owner Name: Ramesh Kumar Deshmukh
    Survey Number: 142/2A
    Khasra Number: 88/4
    Khata Number: KH-2041
    Total Area: 2.45 Hectares
    Village: Shirur
    Tehsil: Haveli
    District: Pune
    Land Type: Irrigated Agricultural
    Ownership Details: Bhumidhar with transferable rights
    Mutation Number: MUT-2024-8841
    Registration Number: REG-MH-2021-44102
  `;

  const result = extractLandRecordFields(sampleEnglish, 95);
  assert.equal(result.structured.ownerName, 'Ramesh Kumar Deshmukh');
  assert.equal(result.structured.surveyNumber, '142/2A');
  assert.equal(result.structured.khasraNumber, '88/4');
  assert.equal(result.structured.khataNumber, 'KH-2041');
  assert.equal(result.structured.area, 2.45);
  assert.equal(result.structured.areaUnit, 'Hectare');
  assert.equal(result.structured.village, 'Shirur');
  assert.equal(result.structured.tehsil, 'Haveli');
  assert.equal(result.structured.district, 'Pune');
  assert.equal(result.structured.landType, 'Irrigated Agricultural');
  assert.equal(result.structured.mutationNumber, 'MUT-2024-8841');
  assert.equal(result.structured.registrationNumber, 'REG-MH-2021-44102');

  const ownerField = result.fields.find((f) => f.fieldName === 'ownerName');
  assert.ok(ownerField?.sourceSnippet?.includes('Ramesh Kumar Deshmukh'));
});

test('extractor parses Hindi Devanagari land records and converts Devanagari numerals', () => {
  assert.equal(normalizeDevanagariNumerals('२४५/३'), '245/3');

  const sampleHindi = `
    उत्तर प्रदेश राजस्व परिषद — खतौनी उद्धरण
    भूमि स्वामी का नाम: श्रीमती कमला देवी शर्मा
    सर्वे क्रमांक: २४५/३
    खसरा संख्या: ११२/क
    खाता संख्या: ००४१८
    कुल क्षेत्रफल: ३.७५ हेक्टेयर
    ग्राम: रामपुर कलां
    तहसील: सदर
    जिला: लखनऊ
    भूमि का प्रकार: कृषि
    स्वामित्व विवरण: संक्रमणीय भूमिधर
    नामांतरण संख्या: नाम-२०२३-७१२
  `;

  const result = extractLandRecordFields(sampleHindi, 91);
  assert.equal(result.structured.ownerName, 'श्रीमती कमला देवी शर्मा');
  assert.equal(result.structured.surveyNumber, '245/3');
  assert.equal(result.structured.khasraNumber, '112/क');
  assert.equal(result.structured.khataNumber, '00418');
  assert.equal(result.structured.area, 3.75);
  assert.equal(result.structured.areaUnit, 'Hectare');
  assert.equal(result.structured.village, 'रामपुर कलां');
  assert.equal(result.structured.tehsil, 'सदर');
  assert.equal(result.structured.district, 'लखनऊ');
  assert.equal(result.structured.landType, 'Agricultural');

  // Registration Number was absent and must never be fabricated
  const regField = result.fields.find((f) => f.fieldName === 'registrationNumber');
  assert.equal(regField?.status, 'not_found');
  assert.equal(regField?.extractedValue, null);
});

test('validator flags missing required fields, malformed numeric areas, and duplicate candidates', () => {
  const brokenText = `
    Owner Name: Suresh Patel
    Survey Number: 142/2A
    Area: four-point-two Acres
    Village: Shirur
    District: Pune
  `;
  const extraction = extractLandRecordFields(brokenText, 88);

  const existing = [
    {
      id: 10,
      ownerName: 'Ramesh Kumar Deshmukh',
      surveyNumber: '142/2A',
      khasraNumber: '88/4',
      area: 2.45,
      village: 'Shirur',
      tehsil: 'Haveli',
      district: 'Pune',
    },
  ];

  const report = validateLandRecord(extraction.structured, extraction.fields, existing);
  assert.equal(report.validationStatus, 'failed');
  assert.equal(report.hasDuplicateRisk, true);
  assert.ok(report.issues.some((i) => i.ruleCode === 'INVALID_NUMERIC_AREA'));

  // Regression check: smudged token attached to number ("4.5? (smudged)") must be rejected
  const smudgedExt = extractLandRecordFields(
    'Owner Name: Maheshwar Patil\nSurvey Number: 308/1\nArea: 4.5? (smudged)\nVillage: Sinnar',
    90,
  );
  assert.equal(smudgedExt.structured.area, null);
  const smudgedVal = validateLandRecord(smudgedExt.structured, smudgedExt.fields, []);
  assert.ok(smudgedVal.issues.some((i) => i.ruleCode === 'INVALID_NUMERIC_AREA'));
  assert.ok(
    report.issues.some(
      (i) =>
        i.ruleCode === 'DUPLICATE_CONFIRMED_CANDIDATE' &&
        i.duplicateRecordId === 10 &&
        i.duplicateType === 'confirmed_candidate',
    ),
  );
});

test('confidenceRouter never auto-verifies records and routes invalid or low-confidence records to human queue', () => {
  const cleanText = `
    Owner Name: Anita Kulkarni
    Survey Number: 77/1B
    Khasra Number: 19/2
    Khata Number: KH-901
    Area: 1.60 Hectares
    Village: Mulshi
    Tehsil: Mulshi
    District: Pune
    Land Type: Agricultural
  `;
  const ext = extractLandRecordFields(cleanText, 95);
  const val = validateLandRecord(ext.structured, ext.fields, []);
  const autoDecision = assessConfidenceAndRoute(
    95,
    ext.fields,
    val.validationStatus,
    val.hasDuplicateRisk,
    DEFAULT_VALIDATION_SETTINGS,
  );
  assert.equal(autoDecision.confidenceTier, 'high');
  assert.equal(autoDecision.verificationStatus, 'auto_processed');
  assert.notEqual(autoDecision.verificationStatus, 'verified');

  // Same record with duplicate risk must enter human verification queue
  const dupDecision = assessConfidenceAndRoute(
    95,
    ext.fields,
    val.validationStatus,
    true,
    DEFAULT_VALIDATION_SETTINGS,
  );
  assert.equal(dupDecision.verificationStatus, 'pending_verification');

  // Low OCR confidence record must enter human verification queue
  const lowOcrExt = extractLandRecordFields(cleanText, 54);
  const lowDecision = assessConfidenceAndRoute(
    54,
    lowOcrExt.fields,
    'passed',
    false,
    DEFAULT_VALIDATION_SETTINGS,
  );
  assert.equal(lowDecision.confidenceTier, 'low');
  assert.equal(lowDecision.verificationStatus, 'pending_verification');

  // Missing required fields (Survey Number & Area) must explicitly penalize score and NEVER yield 'high' tier
  const incompleteText = `
    Owner Name: Rameshwar Patil
    Khasra Number: 19/2
    Khata Number: KH-901
    Village: Mulshi
    Tehsil: Mulshi
    District: Pune
    Land Type: Agricultural
  `;
  const incompleteExt = extractLandRecordFields(incompleteText, 96);
  const incompleteDecision = assessConfidenceAndRoute(
    96,
    incompleteExt.fields,
    'passed',
    false,
    { ...DEFAULT_VALIDATION_SETTINGS, highConfidenceThreshold: 40 },
  );
  assert.deepEqual(incompleteDecision.missingRequiredFields, ['surveyNumber', 'area']);
  assert.ok(
    incompleteDecision.overallConfidence <= 70,
    `Expected explicit missing-field penalty to lower score (got ${incompleteDecision.overallConfidence})`,
  );
  assert.notEqual(incompleteDecision.confidenceTier, 'high');
  assert.equal(incompleteDecision.confidenceTier, 'medium');
  assert.equal(incompleteDecision.verificationStatus, 'pending_verification');

  // Even a single missing required field caps tier at 'medium' and cannot be auto-processed
  const missingVillageText = `
    Owner Name: Anita Kulkarni
    Survey Number: 77/1B
    Khasra Number: 19/2
    Khata Number: KH-901
    Area: 1.60 Hectares
    Tehsil: Mulshi
    District: Pune
  `;
  const missingVillageExt = extractLandRecordFields(missingVillageText, 98);
  const missingVillageDecision = assessConfidenceAndRoute(
    98,
    missingVillageExt.fields,
    'warnings',
    false,
    { ...DEFAULT_VALIDATION_SETTINGS, highConfidenceThreshold: 60 },
  );
  assert.deepEqual(missingVillageDecision.missingRequiredFields, ['village']);
  assert.notEqual(missingVillageDecision.confidenceTier, 'high');
  assert.equal(missingVillageDecision.confidenceTier, 'medium');
  assert.equal(missingVillageDecision.verificationStatus, 'pending_verification');

  // Validation failure caps tier at 'low' even when all required fields are present at 98% OCR confidence
  const failedValidationDecision = assessConfidenceAndRoute(
    98,
    ext.fields,
    'failed',
    false,
    DEFAULT_VALIDATION_SETTINGS,
  );
  assert.equal(failedValidationDecision.confidenceTier, 'low');
  assert.equal(failedValidationDecision.verificationStatus, 'pending_verification');

  // isRecordIncomplete mirrors REQUIRED_LAND_FIELDS completeness check for UI badges
  assert.deepEqual(REQUIRED_LAND_FIELDS, ['ownerName', 'surveyNumber', 'area', 'village']);
  assert.equal(
    isRecordIncomplete({ ownerName: 'Anita', surveyNumber: '77/1B', area: 1.6, village: 'Mulshi' }),
    false,
  );
  assert.equal(
    isRecordIncomplete({ ownerName: 'Anita', surveyNumber: null, area: null, village: 'Mulshi' }),
    true,
  );
  assert.equal(
    isRecordIncomplete({ ownerName: '  ', surveyNumber: '77/1B', area: 1.6, village: 'Mulshi' }),
    true,
  );
});

test('pipeline processes clear PNG, unclear blurred/faded PNG, and DOCX with embedded unclear image', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-e2e-test-'));
  const processedDir = path.join(tmpDir, 'processed');
  await fs.mkdir(processedDir, { recursive: true });

  const sampleLines = [
    'REVENUE RECORD EXTRACT',
    'Owner Name: Prakash Narayan Joshi',
    'Survey Number: 512/4B',
    'Khasra Number: 91/2',
    'Total Area: 3.25 Hectares',
    'Village: Baramati',
    'District: Pune',
  ];

  try {
    // 1. Clear PNG (local deterministic OCR test)
    const clearPng = await renderLandRecordPng(sampleLines, { unclear: false });
    const clearPrep = await preprocessImageBuffer(clearPng, processedDir, 'clear-img');
    assert.ok(clearPrep.processedFilePath);
    const clearOcr = await runOcrEngine(clearPrep.processedFilePath, 'scanned_image', 'eng', {
      secondaryBinarizedPath: clearPrep.secondaryBinarizedPath,
      qualityAssessment: clearPrep.metadata.qualityAssessment,
      preferLocalOcrOnly: true,
    });
    assert.equal(clearOcr.processingStatus, 'completed');
    assert.equal(clearOcr.engineTier, 'local');
    const clearExt = extractLandRecordFields(clearOcr.rawText, clearOcr.meanConfidence);
    assert.match(clearExt.structured.ownerName ?? '', /Prakash/i);
    assert.match(clearExt.structured.surveyNumber ?? '', /512/);
    assert.equal(clearExt.structured.area, 3.25);
    assert.match(clearExt.structured.village ?? '', /Baramati/i);

    // 2. Unclear degraded PNG (blurred, low-contrast, low-res, skewed)
    const unclearPng = await renderLandRecordPng(sampleLines, { unclear: true });
    const unclearPrep = await preprocessImageBuffer(unclearPng, processedDir, 'unclear-img');
    assert.equal(unclearPrep.metadata.qualityAssessment, 'unclear');
    assert.ok((unclearPrep.metadata.qualityIssues?.length ?? 0) >= 2);
    assert.ok(unclearPrep.secondaryBinarizedPath, 'Unclear scan must produce Otsu binarized variant');
    assert.ok(unclearPrep.processedFilePath);

    const unclearOcr = await runOcrEngine(unclearPrep.processedFilePath, 'scanned_image', 'eng', {
      secondaryBinarizedPath: unclearPrep.secondaryBinarizedPath,
      qualityAssessment: unclearPrep.metadata.qualityAssessment,
      preferLocalOcrOnly: true,
    });
    assert.notEqual(unclearOcr.processingStatus, 'failed');
    assert.equal(unclearOcr.engineTier, 'local');
    assert.ok(unclearOcr.wordCount >= 10, `Expected restored OCR words >= 10, got ${unclearOcr.wordCount}`);
    const unclearExt = extractLandRecordFields(unclearOcr.rawText, unclearOcr.meanConfidence);
    assert.match(unclearExt.structured.ownerName ?? '', /Prakash/i);
    assert.match(unclearExt.structured.village ?? '', /Baramati/i);

    // 3. DOCX containing typed metadata + embedded unclear PNG scan
    const docxPath = path.join(tmpDir, 'land-record-with-scan.docx');
    await createDocxWithEmbeddedImage('District: Pune', unclearPng, docxPath);
    const docxOcr = await runOcrEngine(docxPath, 'docx_document', 'eng', {
      processedDir,
      outputBasename: 'docx-scan',
      preferLocalOcrOnly: true,
    });
    assert.equal(docxOcr.engineTier, 'local');
    assert.equal(docxOcr.routingTier, 'local_only_mode');
    assert.ok(docxOcr.generatedProcessedFilename, 'DOCX with image must persist restored preview image');
    assert.equal(docxOcr.generatedPreprocessingMeta?.embeddedImagesFound, 1);
    const docxExt = extractLandRecordFields(docxOcr.rawText, docxOcr.meanConfidence);
    assert.match(docxExt.structured.ownerName ?? '', /Prakash/i);
    assert.match(docxExt.structured.village ?? '', /Baramati/i);
    assert.match(docxExt.structured.district ?? '', /Pune/i);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test(
  'pipeline rasterizes and OCRs scanned image-only PDF via Ghostscript',
  { skip: GHOSTSCRIPT_SKIP_REASON },
  async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-pdf-gs-test-'));
    const processedDir = path.join(tmpDir, 'processed');
    await fs.mkdir(processedDir, { recursive: true });

    const sampleLines = [
      'REVENUE RECORD EXTRACT',
      'Owner Name: Prakash Narayan Joshi',
      'Survey Number: 512/4B',
      'Khasra Number: 91/2',
      'Total Area: 3.25 Hectares',
      'Village: Baramati',
      'District: Pune',
    ];

    try {
      const unclearPng = await renderLandRecordPng(sampleLines, { unclear: true });
      const scannedPdfPath = path.join(tmpDir, 'scanned-unclear.pdf');
      await createImageOnlyPdfFromImage(unclearPng, scannedPdfPath);
      const pdfOcr = await runOcrEngine(scannedPdfPath, 'pdf_document', 'eng', {
        processedDir,
        outputBasename: 'pdf-scan',
        preferLocalOcrOnly: true,
      });
      assert.equal(pdfOcr.engineTier, 'local');
      assert.equal(pdfOcr.routingTier, 'local_only_mode');
      assert.ok(pdfOcr.generatedProcessedFilename, 'Scanned PDF must persist restored preview image');
      assert.ok(pdfOcr.generatedPreprocessingMeta?.applied);
      assert.equal(pdfOcr.generatedPreprocessingMeta?.sourcePagesProcessed, 1);
      const pdfExt = extractLandRecordFields(pdfOcr.rawText, pdfOcr.meanConfidence);
      assert.match(pdfExt.structured.ownerName ?? '', /Prakash/i);
      assert.match(pdfExt.structured.village ?? '', /Baramati/i);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  },
);

test('Hindi Sale Deed (दस्तावेज बैयनामा) narrative prose extracts accurately while capping tier and routing missing Page-2 fields to verification', () => {
  const deedPage1 = `
    भारतीय गैर न्यायिक INDIA NON JUDICIAL
    दस्तावेज बैयनामा (विक्रय-पत्र)
    मालयती-16,80,000/-रु.
    स्टाम्प-15,000/-रु. + सरचार्ज-4,500/-रु.
    आज दिनांक 05.07.2022 को हंसराज पुत्र श्री गणेशाराम उम्र 56 वर्ष जाति बिश्नोई निवासी भोगपुरा तहसील रायसिंहनगर जिला श्रीगंगानगर (राज.) ने-
    बहक अभिनव बिश्नोई पुत्र श्री शिवराज बिश्नोई उम्र 44 वर्ष निवासी जयपुर के पक्ष में यह बैयनामा करवा दिया है।
    क्रमशः ..... पेज 2 पर
  `;

  const ext = extractLandRecordFields(deedPage1, 93);
  assert.equal(ext.structured.ownerName, 'हंसराज पुत्र श्री गणेशाराम');
  assert.equal(ext.structured.village, 'भोगपुरा');
  assert.equal(ext.structured.tehsil, 'रायसिंहनगर');
  assert.equal(ext.structured.district, 'श्रीगंगानगर');
  assert.ok(ext.structured.ownershipDetails?.includes('16,80,000'));
  assert.equal(ext.structured.surveyNumber, null);
  assert.equal(ext.structured.area, null);

  const val = validateLandRecord(ext.structured, ext.fields, []);
  assert.equal(val.validationStatus, 'failed');
  const routing = assessConfidenceAndRoute(
    93,
    ext.fields,
    val.validationStatus,
    val.hasDuplicateRisk,
    DEFAULT_VALIDATION_SETTINGS,
  );
  assert.deepEqual(routing.missingRequiredFields, ['surveyNumber', 'area']);
  assert.equal(routing.confidenceTier, 'low');
  assert.ok(
    routing.overallConfidence < 70,
    `Expected missing Survey Number & Area penalty to reduce overallConfidence below 70, got ${routing.overallConfidence}`,
  );
  // Missing Page-2 Survey Number & Area must never be 'high' and must route to Human Verification Queue
  assert.notEqual(routing.confidenceTier, 'high');
  assert.equal(routing.verificationStatus, 'pending_verification');
});

test('local ML engine classifies Indian land-record categories, supports verified retraining, and scores duplicate probability', () => {
  const saleDeedCls = classifyLandDocument(
    'भारतीय गैर न्यायिक दस्तावेज बैयनामा (विक्रय-पत्र) मालयती-16,80,000 स्टाम्प-15,000 विक्रेता क्रेता',
  );
  assert.equal(saleDeedCls.category, 'sale_deed');
  assert.ok(saleDeedCls.confidence >= 40);

  const khatauniCls = classifyLandDocument(
    'उत्तर प्रदेश राजस्व परिषद खतौनी उद्धरण खाता संख्या 00418 खसरा संख्या 112 भूमि स्वामी संक्रमणीय भूमिधर',
  );
  assert.equal(khatauniCls.category, 'khatauni');

  const form712Cls = classifyLandDocument(
    'Maharashtra Revenue Department Form 7/12 Extract Satbara Survey Number 142/2A Kabjedar Village Shirur',
  );
  assert.equal(form712Cls.category, 'form_7_12');

  const mutationCls = classifyLandDocument(
    'Mutation Register नामांतरण आदेश दाखिल खारिज Mutation Number MUT-2024-8841 succession transfer',
  );
  assert.equal(mutationCls.category, 'mutation_register');

  // Retraining incorporates verified samples and bumps version & sample counts
  const retrained = trainDocumentClassifier([
    {
      category: 'sale_deed',
      text: 'रजिस्ट्री विक्रय-पत्र मुद्रांक शुल्क रायसिंहनगर श्रीगंगानगर बैयनामा',
    },
    {
      category: 'khatauni',
      text: 'खतौनी नकल फसली वर्ष खाता संख्या खसरा संख्या लखनऊ',
    },
  ]);
  assert.equal(retrained.verifiedSampleCount, 2);
  assert.match(retrained.version, /\+2verified/);
  assert.ok(retrained.vocabularySize > 50);

  // Logistic duplicate probability scorer
  const highDupProb = computeMlDuplicateProbability({
    surveyExactMatch: true,
    khasraExactMatch: true,
    villageSimilarity: 1.0,
    ownerSimilarity: 0.92,
    areaCloseness: 1.0,
  });
  const lowDupProb = computeMlDuplicateProbability({
    surveyExactMatch: false,
    khasraExactMatch: false,
    villageSimilarity: 0.1,
    ownerSimilarity: 0.15,
    areaCloseness: 0.2,
  });
  assert.ok(highDupProb > 90, `Expected matching parcel probability > 90%, got ${highDupProb}`);
  assert.ok(lowDupProb < 15, `Expected unrelated parcel probability < 15%, got ${lowDupProb}`);
});

test('hybrid_tiered OCR stays on local fast-path for clear English scans and local_only never calls external Vision', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-hybrid-route-'));
  const processedDir = path.join(tmpDir, 'processed');
  await fs.mkdir(processedDir, { recursive: true });

  const clearLines = [
    'STATE REVENUE RECORD EXTRACT',
    'Owner Name: Suresh Kumar Kulkarni',
    'Survey Number: 304/1A',
    'Khasra Number: 44/2',
    'Total Area: 1.85 Hectares',
    'Village: Baramati',
    'District: Pune',
  ];

  try {
    const clearPng = await renderLandRecordPng(clearLines, { unclear: false });
    const clearPrep = await preprocessImageBuffer(clearPng, processedDir, 'hybrid-clear');
    assert.ok(clearPrep.processedFilePath);

    const hybridFast = await runOcrEngine(clearPrep.processedFilePath, 'scanned_image', 'eng', {
      secondaryBinarizedPath: clearPrep.secondaryBinarizedPath,
      qualityAssessment: 'clear',
      ocrMode: 'hybrid_tiered',
      escalationThreshold: 70,
    });
    assert.equal(hybridFast.routingTier, 'local_fast_path');
    assert.equal(hybridFast.engineTier, 'local');

    const unclearPng = await renderLandRecordPng(clearLines, { unclear: true });
    const unclearPrep = await preprocessImageBuffer(unclearPng, processedDir, 'local-only-unclear');
    assert.ok(unclearPrep.processedFilePath);

    const localOnly = await runOcrEngine(unclearPrep.processedFilePath, 'scanned_image', 'eng', {
      secondaryBinarizedPath: unclearPrep.secondaryBinarizedPath,
      qualityAssessment: unclearPrep.metadata.qualityAssessment,
      ocrMode: 'local_only',
    });
    assert.equal(localOnly.routingTier, 'local_only_mode');
    assert.equal(localOnly.engineTier, 'local');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test(
  'Ghostscript runner uses -dSAFER, never interpolates user paths, and enforces timeout & output size limits',
  { skip: GHOSTSCRIPT_SKIP_REASON },
  async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-gs-hardening-'));
    try {
      const built = buildGhostscriptPdfArgs(tmpDir, 3);
      assert.ok(built.args.includes('-dSAFER'));
      assert.ok(built.args.includes('--'));
      assert.equal(path.basename(built.inputPdfPath), 'input.pdf');
      assert.ok(!built.args.some((arg) => arg.includes(';')));

      const samplePng = await renderLandRecordPng(['Owner Name: Kavita Rao', 'Survey Number: 99/1']);
      const maliciousNamedPdf = path.join(tmpDir, 'evil;id`uname` -sDEVICE=nullpage.pdf');
      await createImageOnlyPdfFromImage(samplePng, maliciousNamedPdf);

      // Stages under fixed internal input.pdf even when source path contains shell/flag metacharacters
      const outDirNormal = path.join(tmpDir, 'normal');
      await fs.mkdir(outDirNormal, { recursive: true });
      const pages = await rasterizePdfPages(maliciousNamedPdf, outDirNormal);
      assert.equal(pages.length, 1);

      // Enforces output byte limit
      const outDirSized = path.join(tmpDir, 'size-limit');
      await fs.mkdir(outDirSized, { recursive: true });
      await assert.rejects(
        () => rasterizePdfPages(maliciousNamedPdf, outDirSized, { maxOutputBytes: 256 }),
        /maximum allowed size limit/i,
      );

      // Enforces timeout
      const outDirTimeout = path.join(tmpDir, 'timeout');
      await fs.mkdir(outDirTimeout, { recursive: true });
      await assert.rejects(
        () => rasterizePdfPages(maliciousNamedPdf, outDirTimeout, { timeoutMs: 1 }),
        /timed out/i,
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  },
);

test('GEMINI_VISION_MODEL validation disables vision tier with warning on invalid model and preserves local-only pipeline', async () => {
  const prevModel = process.env['GEMINI_VISION_MODEL'];
  const prevKey = process.env['GEMINI_API_KEY'];
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-vision-val-'));
  const processedDir = path.join(tmpDir, 'processed');
  await fs.mkdir(processedDir, { recursive: true });

  try {
    // 1. Unset GEMINI_VISION_MODEL -> no hardcoded fallback model, vision tier disabled
    resetGeminiVisionStateForTest();
    delete process.env['GEMINI_VISION_MODEL'];
    process.env['GEMINI_API_KEY'] = 'test-fake-key-12345';
    const missingWarnings: string[] = [];
    const missingRes = await validateGeminiVisionConfig({
      warn: (msg) => missingWarnings.push(msg),
    });
    assert.equal(getConfiguredVisionModel(), null);
    assert.equal(missingRes.enabled, false);
    assert.equal(isGeminiVisionAvailable(), false);
    assert.ok(
      missingWarnings.some((w) => w.includes('GEMINI_VISION_MODEL')),
      'Expected visible warning when API key is set without GEMINI_VISION_MODEL',
    );

    // 2. Valid GEMINI_VISION_MODEL passes lightweight models.get() check and runs with configured model ID
    resetGeminiVisionStateForTest();
    process.env['GEMINI_VISION_MODEL'] = 'gemini-2.5-flash';
    let checkedModel: string | null = null;
    let generateModel: string | null = null;
    const validClient: GeminiVisionClientLike = {
      models: {
        get: async ({ model }) => {
          checkedModel = model;
          return { name: `models/${model}` };
        },
        generateContent: async ({ model }) => {
          generateModel = model;
          return {
            text: JSON.stringify({
              verbatimText: 'Owner Name: Sita Verma\nSurvey Number: 10/1\nArea: 1.5 Hectare\nVillage: Mulshi',
              detectedLanguage: 'eng',
              documentCategory: 'Land Extract',
              ocrConfidence: 91,
              notes: null,
              fields: {
                ownerName: { value: 'Sita Verma', confidence: 92, sourceSnippet: 'Owner Name: Sita Verma', status: 'extracted' },
                surveyNumber: { value: '10/1', confidence: 90, sourceSnippet: 'Survey Number: 10/1', status: 'extracted' },
                khasraNumber: { value: null, confidence: 0, sourceSnippet: null, status: 'not_found' },
                khataNumber: { value: null, confidence: 0, sourceSnippet: null, status: 'not_found' },
                area: { value: '1.5', confidence: 90, sourceSnippet: 'Area: 1.5 Hectare', status: 'extracted' },
                areaUnit: { value: 'Hectare', confidence: 90, sourceSnippet: 'Area: 1.5 Hectare', status: 'extracted' },
                village: { value: 'Mulshi', confidence: 91, sourceSnippet: 'Village: Mulshi', status: 'extracted' },
                tehsil: { value: null, confidence: 0, sourceSnippet: null, status: 'not_found' },
                district: { value: null, confidence: 0, sourceSnippet: null, status: 'not_found' },
                landType: { value: null, confidence: 0, sourceSnippet: null, status: 'not_found' },
                ownershipDetails: { value: null, confidence: 0, sourceSnippet: null, status: 'not_found' },
                mutationNumber: { value: null, confidence: 0, sourceSnippet: null, status: 'not_found' },
                registrationNumber: { value: null, confidence: 0, sourceSnippet: null, status: 'not_found' },
              },
            }),
          };
        },
      },
    };
    const validWarnings: string[] = [];
    const validRes = await validateGeminiVisionConfig({
      client: validClient,
      warn: (msg) => validWarnings.push(msg),
    });
    assert.equal(checkedModel, 'gemini-2.5-flash');
    assert.equal(validRes.enabled, true);
    assert.equal(validWarnings.length, 0);
    assert.equal(isGeminiVisionAvailable(), true);

    const clearPng = await renderLandRecordPng([
      'REVENUE RECORD EXTRACT',
      'Owner Name: Prakash Narayan Joshi',
      'Survey Number: 512/4B',
      'Total Area: 3.25 Hectares',
      'Village: Baramati',
    ]);
    const ocrFromValid = await runGeminiVisionOcr({
      primaryImageBuffer: clearPng,
      primaryMimeType: 'image/png',
      languageHint: 'eng',
      client: validClient,
    });
    assert.ok(ocrFromValid);
    assert.equal(generateModel, 'gemini-2.5-flash');
    assert.equal(ocrFromValid.model, 'gemini-2.5-flash');

    // 1b. Placeholder GEMINI_VISION_MODEL="model" in non-production warns cleanly without calling client.models.get
    resetGeminiVisionStateForTest();
    process.env['GEMINI_VISION_MODEL'] = 'model';
    let placeholderLookupCalled = false;
    const placeholderWarnings: string[] = [];
    const placeholderRes = await validateGeminiVisionConfig({
      client: {
        models: {
          get: async () => {
            placeholderLookupCalled = true;
            throw new Error('Should not probe placeholder model');
          },
          generateContent: async () => ({ text: '{}' }),
        },
      },
      warn: (msg) => placeholderWarnings.push(msg),
    });
    assert.equal(placeholderLookupCalled, false);
    assert.equal(placeholderRes.enabled, false);
    assert.equal(getConfiguredVisionModel(), null);
    assert.equal(isGeminiVisionAvailable(), false);
    assert.match(placeholderWarnings[0] ?? '', /placeholder "model"/i);

    // 3. Invalid GEMINI_VISION_MODEL produces clear warning, disables vision tier, and keeps local-only pipeline working
    resetGeminiVisionStateForTest();
    process.env['GEMINI_VISION_MODEL'] = 'gemini-nonexistent-invalid-model';
    let generateCalledAfterInvalid = false;
    const invalidClient: GeminiVisionClientLike = {
      models: {
        get: async ({ model }) => {
          throw new Error(
            JSON.stringify({
              error: {
                code: 404,
                message: `Model is not found: models/${model} for api version v1 (key ${process.env['GEMINI_API_KEY']})`,
                status: 'NOT_FOUND',
              },
            }),
          );
        },
        generateContent: async () => {
          generateCalledAfterInvalid = true;
          throw new Error('Should not be called when vision tier is disabled');
        },
      },
    };
    const invalidWarnings: string[] = [];
    const invalidRes = await validateGeminiVisionConfig({
      client: invalidClient,
      warn: (msg) => invalidWarnings.push(msg),
    });
    assert.equal(invalidRes.enabled, false);
    assert.equal(isGeminiVisionAvailable(), false);
    assert.equal(invalidWarnings.length, 1);
    assert.match(invalidWarnings[0], /gemini-nonexistent-invalid-model/);
    assert.match(invalidWarnings[0], /status 404/i);
    assert.match(invalidWarnings[0], /Disabling Gemini Vision OCR tier/i);
    assert.ok(
      !invalidWarnings[0].includes('test-fake-key-12345'),
      'Warning message must never expose GEMINI_API_KEY',
    );

    const skippedVision = await runGeminiVisionOcr({
      primaryImageBuffer: clearPng,
      primaryMimeType: 'image/png',
      languageHint: 'eng',
      client: invalidClient,
    });
    assert.equal(skippedVision, null);
    assert.equal(generateCalledAfterInvalid, false);

    // Even when hybrid_tiered / vision_first is requested, pipeline succeeds cleanly in local-only mode
    const prep = await preprocessImageBuffer(clearPng, processedDir, 'vision-disabled-local');
    assert.ok(prep.processedFilePath);
    const localFallbackOcr = await runOcrEngine(prep.processedFilePath, 'scanned_image', 'eng', {
      secondaryBinarizedPath: prep.secondaryBinarizedPath,
      qualityAssessment: prep.metadata.qualityAssessment,
      ocrMode: 'vision_first',
    });
    assert.equal(localFallbackOcr.processingStatus, 'completed');
    assert.equal(localFallbackOcr.engineTier, 'local');
    const ext = extractLandRecordFields(localFallbackOcr.rawText, localFallbackOcr.meanConfidence);
    assert.match(ext.structured.ownerName ?? '', /Prakash/i);
    assert.match(ext.structured.village ?? '', /Baramati/i);
  } finally {
    resetGeminiVisionStateForTest();
    if (prevModel === undefined) {
      delete process.env['GEMINI_VISION_MODEL'];
    } else {
      process.env['GEMINI_VISION_MODEL'] = prevModel;
    }
    if (prevKey === undefined) {
      delete process.env['GEMINI_API_KEY'];
    } else {
      process.env['GEMINI_API_KEY'] = prevKey;
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});




