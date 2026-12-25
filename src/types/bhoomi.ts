export type UserRole = 'administrator' | 'officer' | 'reviewer';

export type DocumentType = 'scanned_image' | 'pdf_document' | 'docx_document' | 'plain_text';
export type DocumentKindHint = 'land_record_extract' | 'sale_deed';
export type ProcessingStatus = 'queued' | 'processing' | 'completed' | 'failed';
export type OcrFailureReason =
  | 'language_data_unavailable'
  | 'local_vlm_unavailable'
  | 'engine_error'
  | 'preprocess_error'
  | 'no_text';
export type ConfidenceTier = 'high' | 'medium' | 'low';
export type ValidationStatus = 'passed' | 'warnings' | 'failed';
export type VerificationStatus =
  | 'pending_verification'
  | 'auto_processed'
  | 'in_review'
  | 'verified'
  | 'rejected';

export type FieldExtractionStatus = 'extracted' | 'uncertain' | 'not_found' | 'corrected';
export type ValidationSeverity = 'error' | 'warning' | 'info';
export type DuplicateType = 'possible' | 'confirmed_candidate';

export type LandFieldName =
  | 'ownerName'
  | 'surveyNumber'
  | 'khasraNumber'
  | 'khataNumber'
  | 'area'
  | 'areaUnit'
  | 'village'
  | 'tehsil'
  | 'district'
  | 'landType'
  | 'ownershipDetails'
  | 'mutationNumber'
  | 'registrationNumber';

export const LAND_FIELD_LABELS: Record<LandFieldName, string> = {
  ownerName: 'Owner Name',
  surveyNumber: 'Survey Number',
  khasraNumber: 'Khasra Number',
  khataNumber: 'Khata Number',
  area: 'Plot Area',
  areaUnit: 'Area Unit',
  village: 'Village / Mauza',
  tehsil: 'Tehsil / Taluka',
  district: 'District',
  landType: 'Land Classification',
  ownershipDetails: 'Ownership Details',
  mutationNumber: 'Mutation Number',
  registrationNumber: 'Registration Number',
};

export const LAND_FIELD_ORDER: LandFieldName[] = [
  'ownerName',
  'surveyNumber',
  'khasraNumber',
  'khataNumber',
  'area',
  'areaUnit',
  'village',
  'tehsil',
  'district',
  'landType',
  'ownershipDetails',
  'mutationNumber',
  'registrationNumber',
];

export const REQUIRED_LAND_FIELDS: LandFieldName[] = [
  'ownerName',
  'surveyNumber',
  'area',
  'village',
];

export const SALE_DEED_REQUIRED_FIELDS: LandFieldName[] = ['ownerName', 'village'];

export function isRecordIncomplete(
  record: {
    ownerName?: string | null;
    surveyNumber?: string | null;
    area?: number | null;
    village?: string | null;
  },
  documentKind: DocumentKindHint = 'land_record_extract',
): boolean {
  if (documentKind === 'sale_deed') {
    return !record.ownerName?.trim() || !record.village?.trim();
  }
  return (
    !record.ownerName?.trim() ||
    !record.surveyNumber?.trim() ||
    record.area === null ||
    record.area === undefined ||
    !Number.isFinite(record.area) ||
    !record.village?.trim()
  );
}

export interface AuthUser {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: UserRole;
  department: string;
  authProvider: 'local' | 'google';
  isActive: boolean;
  createdAt: string;
}

export interface PendingAccessRequest {
  id: number;
  fullName: string;
  email: string;
  department: string;
  createdAt: string;
}

export interface PipelineStageRecord {
  stage:
    | 'upload'
    | 'preprocessing'
    | 'ocr'
    | 'extraction'
    | 'validation'
    | 'verification_routing'
    | 'storage';
  label: string;
  status: 'completed' | 'skipped' | 'failed' | 'pending';
  durationMs: number;
  summary: string;
  documentKindHint?: DocumentKindHint;
}

export interface PreprocessingMetadata {
  applied: boolean;
  engine: string;
  originalWidth?: number;
  originalHeight?: number;
  processedWidth?: number;
  processedHeight?: number;
  meanLuminanceBefore?: number;
  contrastStdBefore?: number;
  sharpnessScore?: number;
  estimatedSkewDeg?: number;
  qualityAssessment?: 'clear' | 'unclear';
  qualityIssues?: string[];
  sourcePagesProcessed?: number;
  embeddedImagesFound?: number;
  selectedVariant?: string;
  operations: string[];
  notes?: string;
}

export interface ExtractedFieldDTO {
  id?: number;
  fieldName: LandFieldName | 'buyerName';
  extractedValue: string | null;
  correctedValue?: string | null;
  status: FieldExtractionStatus;
  confidence: number;
  sourceSnippet: string | null;
  extractionMethod: string;
  source?: 'rules' | 'llm' | 'vision' | null;
  evidenceStart?: number | null;
  evidenceEnd?: number | null;
}

export interface ValidationIssueDTO {
  id?: number;
  fieldName: string;
  ruleCode: string;
  severity: ValidationSeverity;
  description: string;
  suggestedCorrection: string | null;
  duplicateRecordId?: number | null;
  duplicateType?: DuplicateType | null;
  resolved?: boolean;
}

export interface OcrResultDTO {
  id?: number;
  engine: string;
  languageUsed: string;
  rawText: string;
  meanConfidence: number;
  wordCount: number;
  lineCount: number;
  processingStatus: 'completed' | 'partial' | 'failed';
  processingTimeMs: number;
  errorInfo: string | null;
  failureReason?: OcrFailureReason | null;
  warning?: string | null;
}

export interface LandRecordSummary {
  id: number;
  documentId: number;
  originalFilename: string;
  documentType: DocumentType;
  mimeType: string;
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
  overallConfidence: number;
  ocrConfidence?: number | null;
  extractionConfidence?: number | null;
  extractedFieldCount?: number | null;
  documentKindHint?: DocumentKindHint;
  ownerRelation?: string | null;
  buyerName?: string | null;
  confidenceTier: ConfidenceTier;
  validationStatus: ValidationStatus;
  verificationStatus: VerificationStatus;
  hasDuplicateRisk: boolean;
  issueCount: number;
  errorCount: number;
  verifiedByName?: string | null;
  verifiedAt?: string | null;
  reviewNotes?: string | null;
  documentProcessingStatus?: ProcessingStatus;
  ocrStatus?: 'completed' | 'partial' | 'failed' | null;
  ocrFailureReason?: OcrFailureReason | null;
  ocrErrorInfo?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VerificationHistoryEntry {
  id: number;
  landRecordId: number;
  actorUserId: number | null;
  actorName: string;
  action: string;
  previousStatus: string | null;
  newStatus: string | null;
  changes: Record<string, { before: string | null; after: string | null }> | null;
  notes: string | null;
  createdAt: string;
}

export interface AuditLogEntry {
  id: number;
  actorUserId: number | null;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: number | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface LandRecordDetail extends LandRecordSummary {
  document: {
    id: number;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
    documentType: DocumentType;
    documentKindHint?: DocumentKindHint;
    languageHint: string;
    processingStatus: ProcessingStatus;
    currentStage: string;
    hasProcessedImage: boolean;
    preprocessingMeta: PreprocessingMetadata | null;
    pipelineStages: PipelineStageRecord[] | null;
    errorMessage: string | null;
    uploadedByName: string | null;
    createdAt: string;
  };
  ocr: OcrResultDTO | null;
  buyerField?: ExtractedFieldDTO | null;
  extractedFields: ExtractedFieldDTO[];
  validationIssues: ValidationIssueDTO[];
  verificationHistory: VerificationHistoryEntry[];
  auditHistory: AuditLogEntry[];
}

export type OcrRoutingMode = 'hybrid_tiered' | 'local_only' | 'vision_first';
export type OcrEngineTier = 'local' | 'local_vlm' | 'vision';

export type LandDocumentCategory =
  | 'sale_deed'
  | 'khatauni'
  | 'form_7_12'
  | 'jamabandi'
  | 'mutation_register'
  | 'general_land_record';

export interface LocalMlClassificationResult {
  category: LandDocumentCategory;
  label: string;
  confidence: number;
  topFeatures: string[];
  modelVersion: string;
}

export interface HybridMlStatus {
  ocrMode: OcrRoutingMode;
  localEscalationConfidenceThreshold: number;
  visionApiConfigured: boolean;
  routingMetrics: {
    totalProcessedOcr: number;
    localFastPathCount: number;
    escalatedToVisionCount: number;
    visionDirectCount: number;
    localHandledPercent: number;
  };
  localClassifier: {
    version: string;
    trainedAt: string;
    seedSampleCount: number;
    verifiedSampleCount: number;
    totalSamples: number;
    vocabularySize: number;
  };
  verifiedRecordsAvailableForTraining: number;
}

export interface SystemValidationSettings {
  highConfidenceThreshold: number;
  mediumConfidenceThreshold: number;
  surveyNumberPattern: string;
  maxAreaHectares: number;
  defaultOcrLanguage: 'eng' | 'hin' | 'eng+hin';
  enableAutoProcessing: boolean;
  ocrMode: OcrRoutingMode;
  localEscalationConfidenceThreshold: number;
}

export const DEFAULT_VALIDATION_SETTINGS: SystemValidationSettings = {
  highConfidenceThreshold: 85,
  mediumConfidenceThreshold: 65,
  surveyNumberPattern: '^[A-Za-z0-9\\u0900-\\u097F][A-Za-z0-9\\u0900-\\u097F/\\-\\. ]{0,28}$',
  maxAreaHectares: 500,
  defaultOcrLanguage: 'eng+hin',
  enableAutoProcessing: true,
  ocrMode: 'hybrid_tiered',
  localEscalationConfidenceThreshold: 78,
};

export interface DashboardMetrics {
  totals: {
    totalDocuments: number;
    totalLandRecords: number;
    pendingVerification: number;
    verifiedRecords: number;
    autoProcessedRecords: number;
    recordsWithValidationIssues: number;
    duplicateRiskRecords: number;
    failedDocuments: number;
    averageConfidence: number;
  };
  recordsOverTime: Array<{ date: string; processed: number; verified: number }>;
  verificationDistribution: Array<{ status: string; label: string; count: number }>;
  documentTypeDistribution: Array<{ type: string; label: string; count: number }>;
  ocrStatusDistribution: Array<{ status: string; label: string; count: number }>;
  validationIssueBreakdown: Array<{ category: string; count: number; severity: ValidationSeverity }>;
  pipelineOverview: Array<{ stage: string; label: string; completedCount: number }>;
  recentActivity: AuditLogEntry[];
}
