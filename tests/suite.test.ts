/**
 * BhoomiAI Government Edition - Comprehensive Security & Verification Test Suite
 * Tests RBAC across 5 roles, Maker-Checker segregation, Tamper-evident hash chain,
 * Magic byte validation, Document encryption at rest, and Reconciliation.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { authService, ROLE_PERMISSIONS } from '../src/services/auth/authService.ts';
import { auditChainService, GENESIS_HASH } from '../src/services/audit/auditChain.ts';
import { recordStore } from '../src/services/storage/recordStore.ts';
import { validateMagicBytes } from '../src/services/security/securityService.ts';
import { wordBoxMatcher } from '../src/services/ocr/wordBoxMatcher.ts';
import { normalizeULPIN, normalizeDevanagariNumerals, normalizeIndicNumerals, detectDocumentScriptAndLanguage } from '../src/services/ocr/normalizer.ts';
import { imageQualityAnalyzer } from '../src/services/image/imageQualityAnalyzer.ts';
import { imageSanitizer } from '../src/services/image/imageSanitizer.ts';
import { reconciliationEngine } from '../src/services/reconciliation/reconciliationService.ts';
import { AuditEvent, LandRecord, UserRole } from '../src/types/index.ts';

describe('1. Identity & RBAC Matrix Across 5 Roles', () => {
  const roles: UserRole[] = ['operator', 'reviewer', 'supervisor', 'auditor', 'admin'];

  it('verifies all 5 canonical government roles exist and have defined permissions', () => {
    for (const role of roles) {
      assert.ok(ROLE_PERMISSIONS[role], `Permissions missing for role ${role}`);
    }
  });

  it('Operator role: allowed to upload, forbidden from edit, verify, approve, audit', () => {
    const p = ROLE_PERMISSIONS['operator'];
    assert.strictEqual(p.canUpload, true);
    assert.strictEqual(p.canEdit, false);
    assert.strictEqual(p.canVerify, false);
    assert.strictEqual(p.canApprove, false);
    assert.strictEqual(p.canViewAudit, false);
  });

  it('Reviewer role: allowed to upload, edit, verify; forbidden from approve and admin', () => {
    const p = ROLE_PERMISSIONS['reviewer'];
    assert.strictEqual(p.canUpload, true);
    assert.strictEqual(p.canEdit, true);
    assert.strictEqual(p.canVerify, true);
    assert.strictEqual(p.canApprove, false);
    assert.strictEqual(p.canManageUsers, false);
  });

  it('Supervisor role: allowed to edit, verify, approve, reassign, reopen, view audit', () => {
    const p = ROLE_PERMISSIONS['supervisor'];
    assert.strictEqual(p.canApprove, true);
    assert.strictEqual(p.canReassign, true);
    assert.strictEqual(p.canReopen, true);
    assert.strictEqual(p.canViewAudit, true);
    assert.strictEqual(p.canManageUsers, false);
  });

  it('Auditor role: strictly read-only including audit trail; forbidden from mutations', () => {
    const p = ROLE_PERMISSIONS['auditor'];
    assert.strictEqual(p.canViewAudit, true);
    assert.strictEqual(p.canUpload, false);
    assert.strictEqual(p.canEdit, false);
    assert.strictEqual(p.canVerify, false);
    assert.strictEqual(p.canApprove, false);
    assert.strictEqual(p.canManageUsers, false);
  });

  it('Admin role: full system configuration, user provisioning, and audit oversight', () => {
    const p = ROLE_PERMISSIONS['admin'];
    assert.strictEqual(p.canManageUsers, true);
    assert.strictEqual(p.canManageRules, true);
    assert.strictEqual(p.canViewAudit, true);
  });

  it('Admin-only account provisioning: rejects non-admin creation', () => {
    const reviewer = authService.getUserByEmail('reviewer@bhoomi.gov.in')!;
    const res = authService.createUser(reviewer, {
      name: 'Unauthorized User',
      email: 'test@bhoomi.gov.in',
      role: 'operator',
      designation: 'Staff',
      department: 'Revenue',
      tempPassword: 'Pass',
    });
    assert.ok(res.error?.includes('Forbidden'));
  });

  it('Account Lockout: locks account after 5 consecutive failed authentication attempts', () => {
    const targetEmail = 'operator@bhoomi.gov.in';
    // Simulate 5 bad attempts
    for (let i = 0; i < 5; i++) {
      authService.authenticate(targetEmail, 'WrongPassword!');
    }
    const lockedRes = authService.authenticate(targetEmail, 'GovBhoomi@2026');
    assert.strictEqual(lockedRes.success, false);
    assert.strictEqual(lockedRes.isLocked, true);

    // Unlock via admin
    const admin = authService.getUserByEmail('admin@bhoomi.gov.in')!;
    const op = authService.getUserByEmail(targetEmail)!;
    authService.toggleAccountLock(admin, op.id, false);
    assert.strictEqual(op.isLocked, false);
  });
});

describe('2. Maker-Checker Segregation of Duties Enforcement', () => {
  it('blocks verification if the reviewer is the same person who made the latest edit', () => {
    const reviewerId = 'usr-rev-01';
    const lastEditedById = 'usr-rev-01';
    const check = authService.checkMakerChecker(reviewerId, lastEditedById, true);
    assert.strictEqual(check.allowed, false);
    assert.ok(check.reason?.includes('Maker-Checker Violation'));
  });

  it('allows verification if the reviewer did not make the latest edit', () => {
    const reviewerId = 'usr-rev-02';
    const lastEditedById = 'usr-rev-01';
    const check = authService.checkMakerChecker(reviewerId, lastEditedById, true);
    assert.strictEqual(check.allowed, true);
  });

  it('bypasses check when makerCheckerEnforced rule is toggled to false by admin', () => {
    const check = authService.checkMakerChecker('usr-rev-01', 'usr-rev-01', false);
    assert.strictEqual(check.allowed, true);
  });
});

describe('3. Cryptographic Tamper-Evident SHA-256 Audit Chain', () => {
  it('verifies that an uncorrupted audit chain passes integrity verification', () => {
    const e1Timestamp = '2026-01-01T00:00:00.000Z';
    const e1Hash = auditChainService.calculateEventHash(
      GENESIS_HASH,
      1,
      e1Timestamp,
      'USER_LOGIN',
      undefined,
      'usr-01',
      'operator',
      { ip: '127.0.0.1' }
    );

    const event1: AuditEvent = {
      id: 'evt-1',
      eventNumber: 1,
      timestamp: e1Timestamp,
      eventType: 'USER_LOGIN',
      actorId: 'usr-01',
      actorEmail: 'usr@bhoomi.gov.in',
      actorRole: 'operator',
      actionDetails: { ip: '127.0.0.1' },
      previousHash: GENESIS_HASH,
      hash: e1Hash,
    };

    const e2Timestamp = '2026-01-01T00:01:00.000Z';
    const e2Hash = auditChainService.calculateEventHash(
      e1Hash,
      2,
      e2Timestamp,
      'DOCUMENT_UPLOADED',
      'REC-01',
      'usr-01',
      'operator',
      { file: 'scan.pdf' }
    );

    const event2: AuditEvent = {
      id: 'evt-2',
      eventNumber: 2,
      timestamp: e2Timestamp,
      eventType: 'DOCUMENT_UPLOADED',
      recordId: 'REC-01',
      actorId: 'usr-01',
      actorEmail: 'usr@bhoomi.gov.in',
      actorRole: 'operator',
      actionDetails: { file: 'scan.pdf' },
      previousHash: e1Hash,
      hash: e2Hash,
    };

    const verification = auditChainService.verifyChain([event1, event2]);
    assert.strictEqual(verification.isValid, true);
    assert.strictEqual(verification.totalEventsVerified, 2);
  });

  it('detects tampering when an adversary modifies an action detail or record ID', () => {
    const e1Timestamp = '2026-01-01T00:00:00.000Z';
    const e1Hash = auditChainService.calculateEventHash(
      GENESIS_HASH,
      1,
      e1Timestamp,
      'RECORD_VERIFIED',
      'REC-01',
      'usr-01',
      'reviewer',
      { note: 'Original note' }
    );

    const event1: AuditEvent = {
      id: 'evt-1',
      eventNumber: 1,
      timestamp: e1Timestamp,
      eventType: 'RECORD_VERIFIED',
      recordId: 'REC-01',
      actorId: 'usr-01',
      actorEmail: 'usr@bhoomi.gov.in',
      actorRole: 'reviewer',
      // Attacker changes the action details:
      actionDetails: { note: 'Tampered note inserted by database intruder' },
      previousHash: GENESIS_HASH,
      hash: e1Hash,
    };

    const verification = auditChainService.verifyChain([event1]);
    assert.strictEqual(verification.isValid, false);
    assert.strictEqual(verification.brokenEventNumber, 1);
    assert.ok(verification.errorMessage?.includes('tampering detected'));
  });
});

describe('4. File Upload Hardening & Magic Bytes Validation', () => {
  it('accepts valid PDF header (%PDF)', () => {
    const pdfBuf = Buffer.from('%PDF-1.5 test document content');
    const res = validateMagicBytes(pdfBuf);
    assert.strictEqual(res.valid, true);
    assert.strictEqual(res.detectedMime, 'application/pdf');
  });

  it('accepts valid JPEG magic bytes (FF D8 FF)', () => {
    const jpegBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const res = validateMagicBytes(jpegBuf);
    assert.strictEqual(res.valid, true);
    assert.strictEqual(res.detectedMime, 'image/jpeg');
  });

  it('accepts valid PNG magic bytes (89 50 4E 47)', () => {
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const res = validateMagicBytes(pngBuf);
    assert.strictEqual(res.valid, true);
    assert.strictEqual(res.detectedMime, 'image/png');
  });

  it('rejects disguised executables, scripts, or non-whitelisted files', () => {
    const exeBuf = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]); // MZ executable
    const res = validateMagicBytes(exeBuf);
    assert.strictEqual(res.valid, false);
    assert.ok(res.error?.includes('Security verification failed'));
  });
});

describe('5. Rule-Based Extraction & Missing Value Invariants', () => {
  it('hard rule: missing field returns value null and isMissing true; confidence is null (never 0%)', () => {
    const textWithoutArea = 'District: Nagpur Tehsil: Mouda Village: Mouda';
    const result = wordBoxMatcher.extractFields(textWithoutArea);
    assert.strictEqual(result.fields.area.value, null);
    assert.strictEqual(result.fields.area.isMissing, true);
    assert.strictEqual(result.fields.area.confidence, null); // NEVER 0%
  });

  it('normalizes Devanagari digits to ASCII digits', () => {
    const devanagari = 'खसरा ४२/१ क्षेत्रफल १.८५';
    const norm = normalizeDevanagariNumerals(devanagari);
    assert.strictEqual(norm, 'खसरा 42/1 क्षेत्रफल 1.85');
  });

  it('validates 14-character alphanumeric ULPIN strictly (never guess, only if printed)', () => {
    assert.strictEqual(normalizeULPIN('27042001080002'), '27042001080002');
    assert.strictEqual(normalizeULPIN('INVALID_SHORT'), null);
    assert.strictEqual(normalizeULPIN('12345'), null);
  });
});

describe('6. Document Encryption At Rest (AES-256-GCM)', () => {
  it('encrypts document with AES-256-GCM and verifies SHA-256 digest on decryption', async () => {
    const docId = 'doc-test-encrypt-01';
    const content = Buffer.from('Official Sovereign Land Record Encrypted At Rest');
    const saveRes = await recordStore.saveDocumentFile(docId, content, 'application/pdf');

    assert.ok(saveRes.fileHashSha256);
    assert.strictEqual(saveRes.fileHashSha256.length, 64);

    const decrypted = await recordStore.getDocumentFile(docId);
    assert.ok(decrypted);
    assert.strictEqual(decrypted.buffer.toString('utf-8'), content.toString('utf-8'));
    assert.strictEqual(decrypted.hashSha256, saveRes.fileHashSha256);
  });
});

describe('7. State Record Reconciliation Engine', () => {
  it('identifies exact matches and flags discrepancies with severity levels', async () => {
    const record: LandRecord = {
      id: 'REC-RECON-01',
      documentId: 'DOC-01',
      documentName: 'doc.pdf',
      fileHashSha256: 'abc',
      mimeType: 'application/pdf',
      fileSizeBytes: 1000,
      language: 'hin',
      ocrModeUsed: 'PSM_4',
      preprocessingProfile: 'minimal',
      status: 'VERIFIED',
      fields: {
        owner_name: { value: 'गोपाल विठ्ठल देशमुख', confidence: 90, isMissing: false, matchedByPattern: false },
        survey_number: { value: '42/1', confidence: 90, isMissing: false, matchedByPattern: false },
        khasra_number: { value: '108/2', confidence: 90, isMissing: false, matchedByPattern: false },
        khata_number: { value: '74', confidence: 90, isMissing: false, matchedByPattern: false },
        area: { value: 1.85, confidence: 90, isMissing: false, matchedByPattern: false }, // Discrepancy with mock ROR (1.65)
        area_unit: { value: 'Hectare', confidence: 90, isMissing: false, matchedByPattern: false },
        village: { value: 'मौदा', confidence: 90, isMissing: false, matchedByPattern: false },
        tehsil: { value: 'मौदा', confidence: 90, isMissing: false, matchedByPattern: false },
        district: { value: 'नागपुर', confidence: 90, isMissing: false, matchedByPattern: false },
        land_type: { value: 'Agricultural', confidence: 90, isMissing: false, matchedByPattern: false },
        ownership_type: { value: 'Single', confidence: 90, isMissing: false, matchedByPattern: false },
        mutation_number: { value: 'MUT-8841', confidence: 90, isMissing: false, matchedByPattern: false },
        registration_number: { value: 'REG-2023-994', confidence: 90, isMissing: false, matchedByPattern: false },
      },
      rawOcrText: '',
      ocrWordBoxes: [],
      uploadedBy: 'usr-01',
      uploadedAt: '2026-01-01',
    };

    const recon = await reconciliationEngine.reconcile(record, 'usr-rev-01');
    assert.strictEqual(recon.hasMismatches, true);
    const areaComp = recon.fieldComparisons.find((c) => c.fieldKey === 'area');
    assert.ok(areaComp);
    assert.strictEqual(areaComp.status, 'MISMATCH');
    assert.strictEqual(areaComp.severity, 'HIGH');
    assert.strictEqual(areaComp.physicalValue, 1.85);
    assert.strictEqual(areaComp.digitalValue, 1.65);
  });
});

describe('8. Multi-Script Indic Numerals & Regional Lexicon Tests', () => {
  it('normalizes numerals across Devanagari, Gujarati, Bengali, Gurmukhi, Kannada, Telugu', () => {
    // Gujarati: ૧૨૩/૪ -> 123/4
    assert.strictEqual(normalizeIndicNumerals('૧૨૩/૪'), '123/4');
    // Bengali: ৭৪/২ -> 74/2
    assert.strictEqual(normalizeIndicNumerals('৭৪/২'), '74/2');
    // Gurmukhi: ੧੦੮/੫ -> 108/5
    assert.strictEqual(normalizeIndicNumerals('੧੦੮/੫'), '108/5');
    // Kannada: ೪೨/೧ -> 42/1
    assert.strictEqual(normalizeIndicNumerals('೪೨/೧'), '42/1');
    // Telugu: ౩౮/౨ -> 38/2
    assert.strictEqual(normalizeIndicNumerals('౩౮/౨'), '38/2');
  });

  it('detects language and script correctly without external cloud calls', () => {
    const hindiSample = 'खाता संख्या: 42 खसरा: 108/1 खातेदार: राम चरण';
    const hinDet = detectDocumentScriptAndLanguage(hindiSample);
    assert.strictEqual(hinDet.script, 'Devanagari');

    const marathiSample = 'महाराष्ट्र शासन गाव नमुना सात (७/१२) खातेदाराचे नाव: सुरेश वाघ गट क्र.: १२४ क्षेत्र: २.४० हे.आर';
    const marDet = detectDocumentScriptAndLanguage(marathiSample);
    assert.ok(marDet.script.includes('Devanagari'));
    assert.strictEqual(marDet.language, 'mar');

    const gujSample = 'ગામ નમૂનો નં. ૭/૧૨ ખાતેદારનું નામ: રમેશભાઈ પટેલ સર્વે નંબર: ૪૫ ક્ષેત્રફળ: ૧.૨૫ હેક્ટર';
    const gujDet = detectDocumentScriptAndLanguage(gujSample);
    assert.strictEqual(gujDet.script, 'Gujarati');
    assert.strictEqual(gujDet.language, 'guj');

    const kanSample = 'ಭೂಮಿ ಪಹಣಿ ಸರ್ವೆ ನಂಬರ್: ೫೬/೨ ವಿಸ್ತೀರ್ಣ: ೨ ಎಕರೆ ಹಿಡುವಳಿದಾರರ ಹೆಸರು: ಮಂಜುನಾಥ';
    const kanDet = detectDocumentScriptAndLanguage(kanSample);
    assert.strictEqual(kanDet.script, 'Kannada');
    assert.strictEqual(kanDet.language, 'kan');
  });

  it('extracts fields accurately from Marathi 7/12 Satbara record', () => {
    const marText = `
महाराष्ट्र शासन
गाव नमुना सात (७/१२)
गाव: हिंगणा    तालुका: हिंगणा    जिल्हा: नागपूर
खाते क्रमांक: ७४
गट क्रमांक: १२८/२
क्षेत्र: २.५० हे.आर
खातेदाराचे नाव: विलास भास्कर जोशी
भोगवटादार वर्ग: वर्ग-१
फेरफार क्रमांक: MUT-4412
    `;
    const res = wordBoxMatcher.extractFields(marText, [], 'mar');
    assert.strictEqual(res.fields.village.value, 'हिंगणा');
    assert.strictEqual(res.fields.tehsil.value, 'हिंगणा');
    assert.strictEqual(res.fields.district.value, 'नागपूर');
    assert.strictEqual(res.fields.khata_number.value, '74');
    assert.strictEqual(res.fields.khasra_number.value, '128/2');
    assert.strictEqual(res.fields.area.value, 2.5);
    assert.strictEqual(res.fields.area_unit.value, 'Hectare');
    assert.strictEqual(res.fields.owner_name.value, 'विलास भास्कर जोशी');
    assert.strictEqual(res.fields.ownership_type.value, 'Single');
    assert.strictEqual(res.fields.mutation_number.value, 'MUT-4412');
  });
});

describe('9. Independent Air-Gapped Image Quality Analyzer', () => {
  it('measures clarity, sharpness and assigns correct quality status', () => {
    // Generate synthetic sharp printed pattern buffer (simulating ink strokes on paper)
    const sharpBuffer = Buffer.alloc(4096);
    for (let i = 0; i < sharpBuffer.length; i++) {
      // High contrast alternating step function (resembling printed character strokes)
      sharpBuffer[i] = (i % 8 < 4) ? 20 : 235;
    }

    const assessment = imageQualityAnalyzer.analyzeQuality(sharpBuffer, 'Clean Land Record');
    assert.ok(assessment.qualityScore > 60);
    assert.ok(assessment.sharpnessScore > 50);
    assert.ok(assessment.contrastScore > 50);
    assert.strictEqual(assessment.isLowClarity, false);
  });

  it('flags blurry or degraded low-contrast image and routes safely to review', () => {
    // Low-contrast flat buffer (faded carbon copy / blurry scan)
    const degradedBuffer = Buffer.alloc(4096);
    for (let i = 0; i < degradedBuffer.length; i++) {
      degradedBuffer[i] = 120 + (i % 5); // very small variance (flat gradient)
    }

    const assessment = imageQualityAnalyzer.analyzeQuality(degradedBuffer, 'Faded Carbon Copy');
    assert.strictEqual(assessment.isLowClarity, true);
    assert.ok(assessment.clarityStatus === 'DEGRADED_QUALITY' || assessment.clarityStatus === 'UNREADABLE_BLURRY');
    assert.ok(assessment.warnings.length > 0);
  });
});

describe('10. Security Sanitization & Privacy Protection', () => {
  it('strips JPEG EXIF and GPS markers to protect citizen privacy', () => {
    // Create a mock JPEG with an APP1 Exif marker (0xFFE1) containing mock GPS data
    const mockExif = Buffer.from('Exif\0\0GPS_LAT_21.1458_LON_79.0882_DEVICE_XYZ');
    const exifSegment = Buffer.alloc(4 + mockExif.length);
    exifSegment[0] = 0xff;
    exifSegment[1] = 0xe1; // APP1 marker
    exifSegment.writeUInt16BE(2 + mockExif.length, 2);
    mockExif.copy(exifSegment, 4);

    const jpegBuffer = Buffer.concat([
      Buffer.from([0xff, 0xd8]), // SOI
      exifSegment,
      Buffer.from([0xff, 0xdb, 0x00, 0x04, 0x00, 0x00]), // DQT
      Buffer.from([0xff, 0xd9]), // EOI
    ]);

    const sanitized = imageSanitizer.sanitizeImage(jpegBuffer, 'survey_photo.jpg', 'image/jpeg');
    assert.strictEqual(sanitized.exifStripped, true);
    assert.ok(sanitized.metadataFieldsRemoved.includes('GPS_COORDINATES'));
    assert.strictEqual(sanitized.sanitizedBuffer.includes(Buffer.from('GPS_LAT')), false);
  });

  it('rejects decompression bomb images exceeding 10,000px safe dimensions', () => {
    // Synthetic PNG header with 25,000 x 25,000 dimensions in IHDR
    const bombPng = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bombPng, 0); // PNG sig
    bombPng.writeUInt32BE(13, 8); // IHDR length
    Buffer.from('IHDR').copy(bombPng, 12);
    bombPng.writeUInt32BE(25000, 16); // Width 25,000 px!
    bombPng.writeUInt32BE(25000, 20); // Height 25,000 px!

    assert.throws(
      () => imageSanitizer.sanitizeImage(bombPng, 'huge_bomb.png', 'image/png'),
      /exceed safe limit/
    );
  });
});

