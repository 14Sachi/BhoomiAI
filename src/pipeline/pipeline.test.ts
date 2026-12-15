import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import sharp from 'sharp';
import { validateUploadedFile } from './fileValidator.ts';
import { extractLandRecordFields, normalizeDevanagariNumerals } from './extractor.ts';
import { validateLandRecord } from './validator.ts';
import { assessConfidenceAndRoute } from './confidenceRouter.ts';
import {
  computeLaplacianSharpness,
  computeOtsuThreshold,
  preprocessImageBuffer,
} from './preprocessor.ts';
import { runOcrEngine } from './ocrEngine.ts';
import {
  classifyLandDocument,
  computeMlDuplicateProbability,
  trainDocumentClassifier,
} from './localMlEngine.ts';
import { DEFAULT_VALIDATION_SETTINGS } from '../types/bhoomi.ts';

const execFileAsync = promisify(execFile);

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

test('fileValidator accepts supported land-record formats (including DOCX, BMP, TIFF) and rejects unsupported types', () => {
  const validPng = validateUploadedFile('khatauni_scan.png', 'image/png', 102400);
  assert.equal(validPng.valid, true);
  assert.equal(validPng.documentType, 'scanned_image');

  const validTiff = validateUploadedFile('register_scan.tiff', 'image/tiff', 204800);
  assert.equal(validTiff.valid, true);
  assert.equal(validTiff.documentType, 'scanned_image');

  const validBmp = validateUploadedFile('khasra_page.bmp', 'image/bmp', 150000);
  assert.equal(validBmp.valid, true);
  assert.equal(validBmp.documentType, 'scanned_image');

  const validPdf = validateUploadedFile('7_12_extract.pdf', 'application/pdf', 204800);
  assert.equal(validPdf.valid, true);
  assert.equal(validPdf.documentType, 'pdf_document');

  const validDocx = validateUploadedFile(
    'mutation_bundle.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    180000,
  );
  assert.equal(validDocx.valid, true);
  assert.equal(validDocx.documentType, 'docx_document');

  const validTxt = validateUploadedFile('record.txt', 'text/plain', 512);
  assert.equal(validTxt.valid, true);
  assert.equal(validTxt.documentType, 'plain_text');

  const unsupported = validateUploadedFile('archive.zip', 'application/zip', 4096);
  assert.equal(unsupported.valid, false);
  assert.match(unsupported.error ?? '', /Unsupported file format/);

  const tooLarge = validateUploadedFile('scan.jpg', 'image/jpeg', 25 * 1024 * 1024);
  assert.equal(tooLarge.valid, false);
  assert.match(tooLarge.error ?? '', /maximum allowed size/);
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
});

test('pipeline processes clear PNG, unclear blurred/faded PNG, scanned image-only PDF, and DOCX with embedded unclear image', async () => {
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
    assert.ok(unclearOcr.wordCount >= 10, `Expected restored OCR words >= 10, got ${unclearOcr.wordCount}`);
    const unclearExt = extractLandRecordFields(unclearOcr.rawText, unclearOcr.meanConfidence);
    assert.match(unclearExt.structured.ownerName ?? '', /Prakash/i);
    assert.match(unclearExt.structured.village ?? '', /Baramati/i);

    // 3. Scanned Image-Only PDF (zero embedded text -> Ghostscript 300 DPI + adaptive OCR)
    const scannedPdfPath = path.join(tmpDir, 'scanned-unclear.pdf');
    await createImageOnlyPdfFromImage(unclearPng, scannedPdfPath);
    const pdfOcr = await runOcrEngine(scannedPdfPath, 'pdf_document', 'eng', {
      processedDir,
      outputBasename: 'pdf-scan',
      preferLocalOcrOnly: true,
    });
    assert.match(pdfOcr.engine, /ghostscript/i);
    assert.ok(pdfOcr.generatedProcessedFilename, 'Scanned PDF must persist restored preview image');
    assert.ok(pdfOcr.generatedPreprocessingMeta?.applied);
    const pdfExt = extractLandRecordFields(pdfOcr.rawText, pdfOcr.meanConfidence);
    assert.match(pdfExt.structured.ownerName ?? '', /Prakash/i);
    assert.match(pdfExt.structured.village ?? '', /Baramati/i);

    // 4. DOCX containing typed metadata + embedded unclear PNG scan
    const docxPath = path.join(tmpDir, 'land-record-with-scan.docx');
    await createDocxWithEmbeddedImage('District: Pune', unclearPng, docxPath);
    const docxOcr = await runOcrEngine(docxPath, 'docx_document', 'eng', {
      processedDir,
      outputBasename: 'docx-scan',
      preferLocalOcrOnly: true,
    });
    assert.match(docxOcr.engine, /docx/i);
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

test('Hindi Sale Deed (दस्तावेज बैयनामा) narrative prose extracts accurately with high confidence while routing missing Page-2 fields to verification', () => {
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
  const routing = assessConfidenceAndRoute(
    93,
    ext.fields,
    val.validationStatus,
    val.hasDuplicateRisk,
    DEFAULT_VALIDATION_SETTINGS,
  );
  assert.equal(routing.confidenceTier, 'high');
  assert.ok(routing.overallConfidence >= 88, `Expected high extraction confidence, got ${routing.overallConfidence}`);
  // Missing Page-2 Survey Number & Area must still route to Human Verification Queue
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
    assert.match(hybridFast.engine, /hybrid local fast-path/i);

    const unclearPng = await renderLandRecordPng(clearLines, { unclear: true });
    const unclearPrep = await preprocessImageBuffer(unclearPng, processedDir, 'local-only-unclear');
    assert.ok(unclearPrep.processedFilePath);

    const localOnly = await runOcrEngine(unclearPrep.processedFilePath, 'scanned_image', 'eng', {
      secondaryBinarizedPath: unclearPrep.secondaryBinarizedPath,
      qualityAssessment: unclearPrep.metadata.qualityAssessment,
      ocrMode: 'local_only',
    });
    assert.equal(localOnly.routingTier, 'local_only_mode');
    assert.match(localOnly.engine, /local-only/i);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});


