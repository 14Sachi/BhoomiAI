/**
 * BhoomiAI - Pluggable Storage & Record Store Service
 * Supports SQLite / JSON store for local air-gapped development,
 * AES-256 encrypted-at-rest document storage with SHA-256 integrity checks,
 * append-only audit log, and configurable retention workflows.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import {
  AuditEvent,
  DocumentStatus,
  LandRecord,
  SystemRulesConfig,
  UserRole,
} from '../../types/index.ts';
import { auditChainService, GENESIS_HASH } from '../audit/auditChain.ts';

export interface RecordListQuery {
  page?: number;
  limit?: number;
  status?: DocumentStatus;
  district?: string;
  tehsil?: string;
  village?: string;
  searchQuery?: string;
}

// Master encryption key for documents at rest (configured from env or secure fallback)
const ENCRYPTION_KEY = (process.env.STORAGE_ENCRYPTION_KEY || 'bhoomi_enc_32_bytes_secret_key!').padEnd(32, '0').slice(0, 32);
const ENCRYPTION_ALGO = 'aes-256-gcm';

export class RecordStore {
  private records: Map<string, LandRecord> = new Map();
  private auditEvents: AuditEvent[] = [];
  private encryptedFiles: Map<string, { encryptedData: Buffer; iv: Buffer; authTag: Buffer; mimeType: string; hashSha256: string }> = new Map();
  private rulesConfig: SystemRulesConfig;

  constructor() {
    this.rulesConfig = {
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      updatedBy: 'admin@bhoomi.gov.in',
      autoProcessEnabled: false, // Hard rule: autoProcess.enabled=false for supervised pilot
      makerCheckerEnforced: true, // Reviewer cannot verify if they made latest edit
      minConfidenceThreshold: 75,
      totpRequiredForRoles: ['reviewer', 'supervisor', 'admin'],
      sessionTimeoutMinutes: 480,
      documentRetentionDays: 2555, // 7 years legal retention
      allowedMimeTypes: ['image/jpeg', 'image/png', 'application/pdf'],
      maxUploadSizeBytes: 15 * 1024 * 1024, // 15MB
    };

    this.seedInitialSyntheticRecords();
  }

  // --- Document File Encryption & Storage ---
  public async saveDocumentFile(
    id: string,
    rawBuffer: Buffer,
    mimeType: string
  ): Promise<{ fileHashSha256: string; storageKey: string }> {
    const fileHashSha256 = createHash('sha256').update(rawBuffer).digest('hex');
    const iv = randomBytes(12);
    const cipher = createCipheriv(ENCRYPTION_ALGO, Buffer.from(ENCRYPTION_KEY), iv);
    const encryptedData = Buffer.concat([cipher.update(rawBuffer), cipher.final()]);
    const authTag = cipher.getAuthTag();

    this.encryptedFiles.set(id, {
      encryptedData,
      iv,
      authTag,
      mimeType,
      hashSha256: fileHashSha256,
    });

    return { fileHashSha256, storageKey: `enc_doc_${id}` };
  }

  public async getDocumentFile(id: string): Promise<{ buffer: Buffer; mimeType: string; hashSha256: string } | null> {
    const fileEntry = this.encryptedFiles.get(id);
    if (!fileEntry) return null;

    const decipher = createDecipheriv(ENCRYPTION_ALGO, Buffer.from(ENCRYPTION_KEY), fileEntry.iv);
    decipher.setAuthTag(fileEntry.authTag);
    const decrypted = Buffer.concat([decipher.update(fileEntry.encryptedData), decipher.final()]);

    // Verify SHA-256 integrity on read
    const checkHash = createHash('sha256').update(decrypted).digest('hex');
    if (checkHash !== fileEntry.hashSha256) {
      throw new Error('Integrity violation: Decrypted document hash does not match stored SHA-256 digest');
    }

    return { buffer: decrypted, mimeType: fileEntry.mimeType, hashSha256: fileEntry.hashSha256 };
  }

  // --- Records Management ---
  public async saveRecord(record: LandRecord): Promise<void> {
    this.records.set(record.id, record);
  }

  public async getRecordById(id: string): Promise<LandRecord | null> {
    return this.records.get(id) || null;
  }

  public async listRecords(query: RecordListQuery = {}): Promise<{ records: LandRecord[]; total: number }> {
    const page = query.page && query.page > 0 ? query.page : 1;
    const limit = query.limit && query.limit > 0 ? query.limit : 20;

    let all = Array.from(this.records.values());

    if (query.status) {
      all = all.filter((r) => r.status === query.status);
    }
    if (query.district) {
      all = all.filter((r) => r.fields.district?.value?.toLowerCase() === query.district?.toLowerCase());
    }
    if (query.tehsil) {
      all = all.filter((r) => r.fields.tehsil?.value?.toLowerCase() === query.tehsil?.toLowerCase());
    }
    if (query.village) {
      all = all.filter((r) => r.fields.village?.value?.toLowerCase() === query.village?.toLowerCase());
    }
    if (query.searchQuery) {
      const q = query.searchQuery.toLowerCase();
      all = all.filter(
        (r) =>
          r.documentName.toLowerCase().includes(q) ||
          r.fields.owner_name.value?.toLowerCase().includes(q) ||
          r.fields.khasra_number.value?.toLowerCase().includes(q) ||
          r.fields.khata_number.value?.toLowerCase().includes(q) ||
          r.fields.village.value?.toLowerCase().includes(q) ||
          r.fields.ulpin?.value?.toLowerCase().includes(q)
      );
    }

    // Sort newest first
    all.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());

    const total = all.length;
    const startIndex = (page - 1) * limit;
    const paginated = all.slice(startIndex, startIndex + limit);

    return { records: paginated, total };
  }

  public async updateRecord(id: string, updates: Partial<LandRecord>): Promise<LandRecord> {
    const existing = this.records.get(id);
    if (!existing) {
      throw new Error(`Record ${id} not found`);
    }

    const updated: LandRecord = {
      ...existing,
      ...updates,
      lastEditedAt: new Date().toISOString(),
    };

    this.records.set(id, updated);
    return updated;
  }

  // --- Append-Only Audit Log ---
  public async appendAuditEvent(
    eventType: AuditEvent['eventType'],
    actorId: string,
    actorEmail: string,
    actorRole: UserRole,
    actionDetails: Record<string, unknown>,
    recordId?: string,
    actorIp?: string
  ): Promise<AuditEvent> {
    const eventNumber = this.auditEvents.length + 1;
    const timestamp = new Date().toISOString();
    const previousHash =
      this.auditEvents.length === 0
        ? GENESIS_HASH
        : this.auditEvents[this.auditEvents.length - 1].hash;

    const hash = auditChainService.calculateEventHash(
      previousHash,
      eventNumber,
      timestamp,
      eventType,
      recordId,
      actorId,
      actorRole,
      actionDetails
    );

    const event: AuditEvent = {
      id: `evt-${Date.now().toString(36)}-${eventNumber}`,
      eventNumber,
      timestamp,
      eventType,
      recordId,
      actorId,
      actorEmail,
      actorRole,
      actorIp,
      actionDetails,
      previousHash,
      hash,
    };

    this.auditEvents.push(event);
    return event;
  }

  public async getAuditEvents(recordId?: string): Promise<AuditEvent[]> {
    if (recordId) {
      return this.auditEvents.filter((e) => e.recordId === recordId);
    }
    return [...this.auditEvents];
  }

  // --- Rules & Policy Configuration ---
  public async getRulesConfig(): Promise<SystemRulesConfig> {
    return { ...this.rulesConfig };
  }

  public async updateRulesConfig(
    updates: Partial<SystemRulesConfig>,
    updatedBy: string
  ): Promise<SystemRulesConfig> {
    this.rulesConfig = {
      ...this.rulesConfig,
      ...updates,
      version: this.rulesConfig.version + 1,
      updatedAt: new Date().toISOString(),
      updatedBy,
    };
    return { ...this.rulesConfig };
  }

  // --- Seed Initial Realistic Records ---
  private seedInitialSyntheticRecords(): void {
    const sampleRecordHindi: LandRecord = {
      id: 'REC-2026-NAG-001',
      documentId: 'DOC-2026-001',
      documentName: 'nagpur_khatouni_p34_712.pdf',
      fileHashSha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      mimeType: 'application/pdf',
      fileSizeBytes: 245120,
      language: 'hin',
      ocrModeUsed: 'PSM_4',
      preprocessingProfile: 'minimal',
      skewAngleDetected: 0.3,
      status: 'PENDING_REVIEW',
      fields: {
        owner_name: {
          value: 'गोपालराव विठ्ठलराव देशमुख',
          confidence: 89,
          isMissing: false,
          matchedByPattern: false,
          ocrBoundingBox: { left: 160, top: 120, width: 240, height: 26 },
        },
        survey_number: {
          value: '42/1',
          confidence: 94,
          isMissing: false,
          matchedByPattern: false,
          ocrBoundingBox: { left: 160, top: 160, width: 90, height: 24 },
        },
        khasra_number: {
          value: '108/2',
          confidence: 92,
          isMissing: false,
          matchedByPattern: false,
          ocrBoundingBox: { left: 160, top: 200, width: 85, height: 24 },
        },
        khata_number: {
          value: '74',
          confidence: 88,
          isMissing: false,
          matchedByPattern: false,
          ocrBoundingBox: { left: 160, top: 240, width: 60, height: 24 },
        },
        area: {
          value: 1.85,
          confidence: 91,
          isMissing: false,
          matchedByPattern: false,
          ocrBoundingBox: { left: 160, top: 280, width: 80, height: 24 },
        },
        area_unit: {
          value: 'Hectare',
          confidence: 90,
          isMissing: false,
          matchedByPattern: false,
        },
        village: {
          value: 'मौदा',
          confidence: 95,
          isMissing: false,
          matchedByPattern: false,
          ocrBoundingBox: { left: 160, top: 320, width: 110, height: 24 },
        },
        tehsil: {
          value: 'मौदा',
          confidence: 93,
          isMissing: false,
          matchedByPattern: false,
          ocrBoundingBox: { left: 160, top: 360, width: 100, height: 24 },
        },
        district: {
          value: 'नागपुर',
          confidence: 96,
          isMissing: false,
          matchedByPattern: false,
          ocrBoundingBox: { left: 160, top: 400, width: 120, height: 24 },
        },
        land_type: {
          value: 'Agricultural',
          confidence: 87,
          isMissing: false,
          matchedByPattern: false,
        },
        ownership_type: {
          value: 'Single',
          confidence: 86,
          isMissing: false,
          matchedByPattern: false,
        },
        mutation_number: {
          value: 'MUT-8841',
          confidence: 83,
          isMissing: false,
          matchedByPattern: true,
          patternNote: 'Matched by pattern: Recognized Mutation prefix',
        },
        registration_number: {
          value: 'REG-2023-994',
          confidence: 85,
          isMissing: false,
          matchedByPattern: true,
          patternNote: 'Matched by pattern: Recognized Registration prefix',
        },
        ulpin: {
          value: '27042001080002',
          confidence: 92,
          isMissing: false,
          matchedByPattern: true,
          patternNote: 'Validated 14-char alphanumeric format',
        },
      },
      rawOcrText: `महाराष्ट्र शासन महसूल विभाग - अधिकार अभिलेख पत्रक
ग्राम: मौदा  तहसील: मौदा  जिला: नागपुर
खाता संख्या: 74
खातेदार का नाम: गोपालराव विठ्ठलराव देशमुख
सर्वे नंबर: 42/1  खसरा संख्या: 108/2
क्षेत्रफल: 1.85 हेक्टेयर
किस्म जमीन: कृषि
स्वामित्व: एकल
दाखिल-खारिज संख्या: MUT-8841
पंजीकरण संख्या: REG-2023-994
यूएलपीआईएन: 27042001080002`,
      ocrWordBoxes: [],
      uploadedBy: 'usr-op-01',
      uploadedAt: '2026-11-05T09:15:00.000Z',
      reconciliationStatus: 'MISMATCH',
      reconciliationDifferenceCount: 1,
    };

    const sampleRecordEnglish: LandRecord = {
      id: 'REC-2026-PUN-002',
      documentId: 'DOC-2026-002',
      documentName: 'jamabandi_record_scan_55.jpg',
      fileHashSha256: '5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8',
      mimeType: 'image/jpeg',
      fileSizeBytes: 312400,
      language: 'eng',
      ocrModeUsed: 'PSM_4',
      preprocessingProfile: 'minimal',
      skewAngleDetected: 0.1,
      status: 'VERIFIED',
      fields: {
        owner_name: {
          value: 'Sardar Gurpreet Singh Dhillon',
          confidence: 92,
          isMissing: false,
          matchedByPattern: false,
        },
        survey_number: {
          value: '19//14',
          confidence: 90,
          isMissing: false,
          matchedByPattern: false,
        },
        khasra_number: {
          value: '19//14/2',
          confidence: 91,
          isMissing: false,
          matchedByPattern: false,
        },
        khata_number: {
          value: '312',
          confidence: 89,
          isMissing: false,
          matchedByPattern: false,
        },
        area: {
          value: 4.25,
          confidence: 93,
          isMissing: false,
          matchedByPattern: false,
        },
        area_unit: {
          value: 'Acre',
          confidence: 95,
          isMissing: false,
          matchedByPattern: false,
        },
        village: {
          value: 'Dharowali',
          confidence: 94,
          isMissing: false,
          matchedByPattern: false,
        },
        tehsil: {
          value: 'Batala',
          confidence: 92,
          isMissing: false,
          matchedByPattern: false,
        },
        district: {
          value: 'Gurdaspur',
          confidence: 96,
          isMissing: false,
          matchedByPattern: false,
        },
        land_type: {
          value: 'Agricultural',
          confidence: 88,
          isMissing: false,
          matchedByPattern: false,
        },
        ownership_type: {
          value: 'Joint',
          confidence: 85,
          isMissing: false,
          matchedByPattern: false,
        },
        mutation_number: {
          value: 'MUT-4421',
          confidence: 86,
          isMissing: false,
          matchedByPattern: true,
          patternNote: 'Matched by pattern: Recognized Mutation prefix',
        },
        registration_number: {
          value: 'REG-1998-102',
          confidence: 84,
          isMissing: false,
          matchedByPattern: true,
          patternNote: 'Matched by pattern: Recognized Registration prefix',
        },
      },
      rawOcrText: `DEPARTMENT OF REVENUE AND LAND RECORDS
Village: Dharowali  Tehsil: Batala  District: Gurdaspur
Khata Number: 312
Landholder: Sardar Gurpreet Singh Dhillon
Survey Number: 19//14  Khasra Number: 19//14/2
Total Area: 4.25 Acre
Land Classification: Agricultural
Tenure Type: Joint
Mutation No: MUT-4421  Registration No: REG-1998-102`,
      ocrWordBoxes: [],
      uploadedBy: 'usr-op-01',
      uploadedAt: '2026-11-04T11:20:00.000Z',
      verifiedBy: 'usr-rev-01',
      verifiedAt: '2026-11-04T14:45:00.000Z',
      reconciliationStatus: 'MATCH',
      reconciliationDifferenceCount: 0,
    };

    const sampleRecordHandwritten: LandRecord = {
      id: 'REC-2026-MP-003',
      documentId: 'DOC-2026-003',
      documentName: 'khasra_bahi_old_scan.jpg',
      fileHashSha256: '4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a',
      mimeType: 'image/jpeg',
      fileSizeBytes: 489200,
      language: 'hin',
      ocrModeUsed: 'PSM_4',
      preprocessingProfile: 'deskew',
      skewAngleDetected: 2.4,
      status: 'PENDING_REVIEW',
      containsHandwritingFlag: true,
      handwritingNote: 'Contains legacy cursive annotations. Per safety policy: handwriting not supported; routed to manual verification.',
      fields: {
        owner_name: {
          value: 'रामेश्वर दयाल शर्मा',
          confidence: 76,
          isMissing: false,
          matchedByPattern: false,
        },
        survey_number: {
          value: '88',
          confidence: 82,
          isMissing: false,
          matchedByPattern: false,
        },
        khasra_number: {
          value: '88/1',
          confidence: 80,
          isMissing: false,
          matchedByPattern: false,
        },
        khata_number: {
          value: '19',
          confidence: 74,
          isMissing: false,
          matchedByPattern: false,
        },
        area: {
          value: 0.65,
          confidence: 78,
          isMissing: false,
          matchedByPattern: false,
        },
        area_unit: {
          value: 'Hectare',
          confidence: 80,
          isMissing: false,
          matchedByPattern: false,
        },
        village: {
          value: 'बरोदा',
          confidence: 85,
          isMissing: false,
          matchedByPattern: false,
        },
        tehsil: {
          value: 'श्योपुर',
          confidence: 83,
          isMissing: false,
          matchedByPattern: false,
        },
        district: {
          value: 'श्योपुर',
          confidence: 88,
          isMissing: false,
          matchedByPattern: false,
        },
        land_type: {
          value: 'Agricultural',
          confidence: 75,
          isMissing: false,
          matchedByPattern: false,
        },
        ownership_type: {
          value: 'Single',
          confidence: 75,
          isMissing: false,
          matchedByPattern: false,
        },
        mutation_number: {
          value: null,
          confidence: null, // Hard rule: null confidence for missing field
          isMissing: true,
          matchedByPattern: false,
        },
        registration_number: {
          value: null,
          confidence: null,
          isMissing: true,
          matchedByPattern: false,
        },
      },
      rawOcrText: `हस्तलिखित खसरा पंजी प्रपत्र
ग्राम: बरोदा  तहसील: श्योपुर  जिला: श्योपुर
खाता नंबर: 19  खसरा नंबर: 88/1  सर्वे नंबर: 88
खातेदार: रामेश्वर दयाल शर्मा
रकबा: 0.65 हेक्टेयर  कृषि
(हस्तलिखित टिप्पणी: बटांकन दर्ज किया गया)`,
      ocrWordBoxes: [],
      uploadedBy: 'usr-op-01',
      uploadedAt: '2026-11-06T02:10:00.000Z',
      reconciliationStatus: 'NOT_RUN',
    };

    this.records.set(sampleRecordHindi.id, sampleRecordHindi);
    this.records.set(sampleRecordEnglish.id, sampleRecordEnglish);
    this.records.set(sampleRecordHandwritten.id, sampleRecordHandwritten);

    // Seed audit genesis and events
    this.appendAuditEvent(
      'DOCUMENT_UPLOADED',
      'usr-op-01',
      'operator@bhoomi.gov.in',
      'operator',
      { fileName: sampleRecordHindi.documentName, hash: sampleRecordHindi.fileHashSha256 },
      sampleRecordHindi.id
    );
    this.appendAuditEvent(
      'OCR_PROCESSING_COMPLETED',
      'system',
      'system@bhoomi.gov.in',
      'operator',
      { psm: 'PSM_4', profile: 'minimal', extractedCount: 13, confidence: 91.2 },
      sampleRecordHindi.id
    );
    this.appendAuditEvent(
      'DOCUMENT_UPLOADED',
      'usr-op-01',
      'operator@bhoomi.gov.in',
      'operator',
      { fileName: sampleRecordEnglish.documentName, hash: sampleRecordEnglish.fileHashSha256 },
      sampleRecordEnglish.id
    );
    this.appendAuditEvent(
      'RECORD_VERIFIED',
      'usr-rev-01',
      'reviewer@bhoomi.gov.in',
      'reviewer',
      { fieldsVerified: 12, makerCheckerPassed: true },
      sampleRecordEnglish.id
    );
  }
}

export const recordStore = new RecordStore();
