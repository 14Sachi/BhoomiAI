import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  fullName: text('full_name').notNull(),
  role: text('role').notNull().default('officer'), // 'administrator' | 'officer' | 'reviewer'
  department: text('department').notNull().default('Revenue & Land Records'),
  passwordHash: text('password_hash'),
  authProvider: text('auth_provider').notNull().default('local'), // 'local' | 'google'
  tokenVersion: integer('token_version').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const documents = pgTable(
  'documents',
  {
    id: serial('id').primaryKey(),
    originalFilename: text('original_filename').notNull(),
    storedFilename: text('stored_filename').notNull(),
    processedFilename: text('processed_filename'),
    mimeType: text('mime_type').notNull(),
    fileSizeBytes: integer('file_size_bytes').notNull(),
    documentType: text('document_type').notNull(), // 'scanned_image' | 'pdf_document' | 'plain_text'
    languageHint: text('language_hint').notNull().default('eng+hin'),
    uploadedByUserId: integer('uploaded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    processingStatus: text('processing_status').notNull().default('queued'),
    currentStage: text('current_stage').notNull().default('upload'),
    preprocessingMeta: jsonb('preprocessing_meta'),
    pipelineStages: jsonb('pipeline_stages'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_documents_status').on(table.processingStatus),
    index('idx_documents_created_at').on(table.createdAt),
  ],
);

export const ocrResults = pgTable('ocr_results', {
  id: serial('id').primaryKey(),
  documentId: integer('document_id')
    .references(() => documents.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  engine: text('engine').notNull(),
  languageUsed: text('language_used').notNull(),
  rawText: text('raw_text').notNull().default(''),
  meanConfidence: doublePrecision('mean_confidence').notNull().default(0),
  wordCount: integer('word_count').notNull().default(0),
  lineCount: integer('line_count').notNull().default(0),
  wordConfidences: jsonb('word_confidences'),
  processingStatus: text('processing_status').notNull(), // 'completed' | 'partial' | 'failed'
  processingTimeMs: integer('processing_time_ms').notNull().default(0),
  errorInfo: text('error_info'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const landRecords = pgTable(
  'land_records',
  {
    id: serial('id').primaryKey(),
    documentId: integer('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    ownerName: text('owner_name'),
    ownerRelation: text('owner_relation'),
    buyerName: text('buyer_name'),
    surveyNumber: text('survey_number'),
    khasraNumber: text('khasra_number'),
    khataNumber: text('khata_number'),
    area: doublePrecision('area'),
    areaRaw: text('area_raw'),
    areaUnit: text('area_unit'),
    village: text('village'),
    tehsil: text('tehsil'),
    district: text('district'),
    landType: text('land_type'),
    ownershipDetails: text('ownership_details'),
    mutationNumber: text('mutation_number'),
    registrationNumber: text('registration_number'),
    overallConfidence: doublePrecision('overall_confidence').notNull().default(0),
    confidenceTier: text('confidence_tier').notNull().default('low'),
    validationStatus: text('validation_status').notNull().default('failed'),
    verificationStatus: text('verification_status').notNull().default('pending_verification'),
    hasDuplicateRisk: boolean('has_duplicate_risk').notNull().default(false),
    verifiedByUserId: integer('verified_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    verifiedAt: timestamp('verified_at'),
    reviewNotes: text('review_notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_land_records_survey').on(table.surveyNumber),
    index('idx_land_records_village').on(table.village),
    index('idx_land_records_district').on(table.district),
    index('idx_land_records_verification').on(table.verificationStatus),
    index('idx_land_records_validation').on(table.validationStatus),
  ],
);

export const extractedFields = pgTable(
  'extracted_fields',
  {
    id: serial('id').primaryKey(),
    landRecordId: integer('land_record_id')
      .references(() => landRecords.id, { onDelete: 'cascade' })
      .notNull(),
    fieldName: text('field_name').notNull(),
    extractedValue: text('extracted_value'),
    correctedValue: text('corrected_value'),
    status: text('status').notNull().default('not_found'),
    confidence: doublePrecision('confidence').notNull().default(0),
    sourceSnippet: text('source_snippet'),
    extractionMethod: text('extraction_method').notNull().default('rule_pattern'),
    extractionSource: text('extraction_source'), // 'rules' | 'llm' | 'vision'
    evidenceStart: integer('evidence_start'),
    evidenceEnd: integer('evidence_end'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_extracted_fields_record').on(table.landRecordId)],
);

export const validationResults = pgTable(
  'validation_results',
  {
    id: serial('id').primaryKey(),
    landRecordId: integer('land_record_id')
      .references(() => landRecords.id, { onDelete: 'cascade' })
      .notNull(),
    fieldName: text('field_name').notNull(),
    ruleCode: text('rule_code').notNull(),
    severity: text('severity').notNull(), // 'error' | 'warning' | 'info'
    description: text('description').notNull(),
    suggestedCorrection: text('suggested_correction'),
    duplicateRecordId: integer('duplicate_record_id'),
    duplicateType: text('duplicate_type'),
    resolved: boolean('resolved').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_validation_results_record').on(table.landRecordId)],
);

export const verificationHistory = pgTable(
  'verification_history',
  {
    id: serial('id').primaryKey(),
    landRecordId: integer('land_record_id')
      .references(() => landRecords.id, { onDelete: 'cascade' })
      .notNull(),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorName: text('actor_name').notNull(),
    action: text('action').notNull(),
    previousStatus: text('previous_status'),
    newStatus: text('new_status'),
    changes: jsonb('changes'),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_verification_history_record').on(table.landRecordId)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorLabel: text('actor_label').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: integer('entity_id'),
    details: jsonb('details'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_audit_logs_created').on(table.createdAt),
    index('idx_audit_logs_entity').on(table.entityType, table.entityId),
  ],
);

export const systemSettings = pgTable('system_settings', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  value: jsonb('value').notNull(),
  updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const rateLimits = pgTable(
  'rate_limits',
  {
    key: text('key').primaryKey(),
    hits: integer('hits').notNull().default(1),
    resetAt: timestamp('reset_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('idx_rate_limits_reset_at').on(table.resetAt)],
);

export const documentJobs = pgTable(
  'document_jobs',
  {
    id: serial('id').primaryKey(),
    documentId: integer('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    actorLabel: text('actor_label').notNull(),
    uploadedByUserId: integer('uploaded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    status: text('status').notNull().default('queued'), // 'queued' | 'processing' | 'completed' | 'failed'
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(4), // 1 initial + 3 retries
    availableAt: timestamp('available_at', { withTimezone: true }).defaultNow().notNull(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_document_jobs_claim').on(table.status, table.availableAt)],
);

export const documentsRelations = relations(documents, ({ one }) => ({
  uploadedBy: one(users, {
    fields: [documents.uploadedByUserId],
    references: [users.id],
  }),
  ocrResult: one(ocrResults, {
    fields: [documents.id],
    references: [ocrResults.documentId],
  }),
  landRecord: one(landRecords, {
    fields: [documents.id],
    references: [landRecords.documentId],
  }),
}));

export const landRecordsRelations = relations(landRecords, ({ one, many }) => ({
  document: one(documents, {
    fields: [landRecords.documentId],
    references: [documents.id],
  }),
  verifiedBy: one(users, {
    fields: [landRecords.verifiedByUserId],
    references: [users.id],
  }),
  extractedFields: many(extractedFields),
  validationResults: many(validationResults),
  verificationHistory: many(verificationHistory),
}));
