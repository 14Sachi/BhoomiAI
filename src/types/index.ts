/**
 * BhoomiAI Government Edition - Core Domain Types
 * Strict typed definitions for land records, OCR word boxes,
 * RBAC authorization, tamper-evident audit chaining, and reconciliation.
 */

export type UserRole = 'operator' | 'reviewer' | 'supervisor' | 'auditor' | 'admin';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  designation: string;
  department: string;
  mfaEnabled: boolean;
  mfaSecret?: string;
  isLocked: boolean;
  failedLoginAttempts: number;
  lastLoginAt?: string;
  createdAt: string;
}

export interface PermissionMatrix {
  canUpload: boolean;
  canEdit: boolean;
  canVerify: boolean;
  canApprove: boolean;
  canReassign: boolean;
  canReopen: boolean;
  canViewAudit: boolean;
  canManageUsers: boolean;
  canManageRules: boolean;
  canExportCSV: boolean;
}

export type DocumentStatus =
  | 'QUEUED'
  | 'PROCESSING'
  | 'PENDING_REVIEW'
  | 'VERIFIED'
  | 'APPROVED'
  | 'REJECTED';

export type SupportedLanguage =
  | 'eng'
  | 'hin'
  | 'bilingual'
  | 'mar'
  | 'guj'
  | 'kan'
  | 'ben'
  | 'tel'
  | 'tam'
  | 'pan';

export type PreprocessingProfile = 'minimal' | 'deskew' | 'contrast_boost' | 'binarize';

export type OCRPageMode = 'PSM_4' | 'PSM_3' | 'PSM_6';

export type ImageClarityStatus = 'PRISTINE' | 'ACCEPTABLE' | 'DEGRADED_QUALITY' | 'UNREADABLE_BLURRY';

export interface ImageQualityAssessment {
  clarityStatus: ImageClarityStatus;
  qualityScore: number; // 0-100 composite index
  sharpnessScore: number; // 0-100 (Laplacian gradient variance)
  contrastScore: number; // 0-100 (RMS contrast / dynamic range)
  skewDegrees: number;
  noiseScore: number; // 0-100
  isLowClarity: boolean;
  detectedScript?: string;
  detectedLanguage?: SupportedLanguage;
  suggestedAction: string;
  preprocessingApplied?: PreprocessingProfile;
  warnings: string[];
}

export interface OCRBoundingBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface OCRWordBox {
  text: string;
  confidence: number; // 0-100 scale from OCR word score
  box: OCRBoundingBox;
  lineNum: number;
  blockNum: number;
}

export interface FieldMetadata<T = string | number | null> {
  value: T | null;
  confidence: number | null; // null if unmeasured / missing; NEVER 0% if absent
  isMissing: boolean;
  matchedByPattern: boolean;
  patternNote?: string;
  ocrBoundingBox?: OCRBoundingBox;
  rawOcrText?: string;
  userEdited?: boolean;
}

// 12 Mandatory Canonical Fields + optional ULPIN
export interface LandRecordFields {
  owner_name: FieldMetadata<string>;
  survey_number: FieldMetadata<string>;
  khasra_number: FieldMetadata<string>;
  khata_number: FieldMetadata<string>;
  area: FieldMetadata<number>;
  area_unit: FieldMetadata<'Acre' | 'Hectare' | 'Bigha' | 'Guntha' | 'Sq. Meter' | 'Biswa'>;
  village: FieldMetadata<string>;
  tehsil: FieldMetadata<string>;
  district: FieldMetadata<string>;
  land_type: FieldMetadata<'Agricultural' | 'Non-Agricultural' | 'Residential' | 'Commercial' | 'Forest' | 'Government'>;
  ownership_type: FieldMetadata<'Single' | 'Joint' | 'Trust' | 'Government' | 'Ancestral'>;
  mutation_number: FieldMetadata<string>;
  registration_number: FieldMetadata<string>;
  ulpin?: FieldMetadata<string>; // 14-character alphanumeric. Optional; only if printed. Never generated.
}

export interface LandRecord {
  id: string;
  documentId: string;
  documentName: string;
  fileHashSha256: string;
  mimeType: string;
  fileSizeBytes: number;
  language: SupportedLanguage;
  ocrModeUsed: OCRPageMode;
  preprocessingProfile: PreprocessingProfile;
  skewAngleDetected?: number;
  qualityAssessment?: ImageQualityAssessment;
  status: DocumentStatus;
  fields: LandRecordFields;
  rawOcrText: string;
  ocrWordBoxes: OCRWordBox[];
  uploadedBy: string;
  uploadedAt: string;
  lastEditedBy?: string;
  lastEditedAt?: string;
  verifiedBy?: string;
  verifiedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  rejectionReason?: string;
  containsHandwritingFlag?: boolean;
  handwritingNote?: string;
  reconciliationStatus?: 'NOT_RUN' | 'MATCH' | 'MISMATCH' | 'DISCREPANCY_RESOLVED';
  reconciliationDifferenceCount?: number;
}

// Append-only tamper-evident audit event
export interface AuditEvent {
  id: string;
  eventNumber: number;
  timestamp: string;
  eventType:
    | 'DOCUMENT_UPLOADED'
    | 'OCR_PROCESSING_COMPLETED'
    | 'RECORD_VIEWED'
    | 'RECORD_FIELD_EDITED'
    | 'RECORD_VERIFIED'
    | 'RECORD_APPROVED'
    | 'RECORD_REOPENED'
    | 'RECORD_REJECTED'
    | 'RECONCILIATION_RUN'
    | 'USER_LOGIN'
    | 'USER_LOGOUT'
    | 'USER_LOCKED'
    | 'SECURITY_ALERT'
    | 'RULES_MODIFIED'
    | 'LOW_CLARITY_DOCUMENT_FLAGGED'
    | 'EXIF_METADATA_STRIPPED';
  recordId?: string;
  actorId: string;
  actorEmail: string;
  actorRole: UserRole;
  actorIp?: string;
  actionDetails: Record<string, unknown>;
  previousHash: string;
  hash: string; // SHA-256 hash of (previousHash + timestamp + eventType + actorId + payload)
}

export interface DigitalRecord {
  khasra_number: string;
  khata_number: string;
  owner_name: string;
  area: number;
  area_unit: string;
  village: string;
  tehsil: string;
  district: string;
  land_type: string;
  ownership_type: string;
  mutation_number: string;
  registration_number: string;
  ulpin?: string;
  digitalRecordId: string;
  lastUpdatedInRoR: string;
}

export type DiscrepancySeverity = 'HIGH' | 'MEDIUM' | 'LOW';

export interface FieldComparison {
  fieldKey: keyof LandRecordFields;
  label: string;
  physicalValue: string | number | null;
  digitalValue: string | number | null;
  status: 'MATCH' | 'MISMATCH' | 'MISSING_IN_DIGITAL' | 'MISSING_IN_PHYSICAL';
  severity?: DiscrepancySeverity;
  resolutionDecision?: 'ACCEPT_PHYSICAL' | 'KEEP_DIGITAL' | 'DEFER_TO_SUPERVISOR';
  resolutionNotes?: string;
}

export interface ReconciliationResult {
  recordId: string;
  digitalRecordId?: string;
  sourceSystemName: string;
  reconciledAt: string;
  reconciledBy: string;
  hasMismatches: boolean;
  matchPercentage: number;
  fieldComparisons: FieldComparison[];
  systemWarning: string;
}

export interface SystemRulesConfig {
  version: number;
  updatedAt: string;
  updatedBy: string;
  autoProcessEnabled: boolean; // Must remain false for supervised pilot as per hard rules
  makerCheckerEnforced: boolean; // Reviewer cannot verify if they made the latest edit
  minConfidenceThreshold: number; // e.g. 75
  totpRequiredForRoles: UserRole[];
  sessionTimeoutMinutes: number;
  documentRetentionDays: number;
  allowedMimeTypes: string[];
  maxUploadSizeBytes: number;
}
