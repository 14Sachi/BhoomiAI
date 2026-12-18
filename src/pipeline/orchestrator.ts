import path from 'node:path';
import { eq, ne } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  documents,
  extractedFields,
  landRecords,
  ocrResults,
  systemSettings,
  validationResults,
} from '../db/schema.ts';
import {
  getStorageProvider,
  originalStorageKey,
  processedStorageKey,
  streamToBuffer,
  type StorageProvider,
} from '../storage/storageProvider.ts';
import {
  DEFAULT_VALIDATION_SETTINGS,
  type DocumentType,
  type PipelineStageRecord,
  type SystemValidationSettings,
} from '../types/bhoomi.ts';
import { assessConfidenceAndRoute } from './confidenceRouter.ts';
import { extractLandRecordFields, mergeWithVisionExtraction } from './extractor.ts';
import {
  classifyLandDocument,
  getDefaultClassifierState,
  type SerializedMlClassifierState,
} from './localMlEngine.ts';
import { runOcrEngine } from './ocrEngine.ts';
import { preprocessDocumentBuffer } from './preprocessor.ts';
import { validateLandRecord, type ExistingRecordCandidate } from './validator.ts';

export async function getSystemSettings(): Promise<SystemValidationSettings> {
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.key, 'validation_config'))
      .limit(1);

    if (rows.length > 0 && rows[0].value && typeof rows[0].value === 'object') {
      return {
        ...DEFAULT_VALIDATION_SETTINGS,
        ...(rows[0].value as Partial<SystemValidationSettings>),
      };
    }
    return DEFAULT_VALIDATION_SETTINGS;
  } catch (error) {
    console.error('Failed to read system settings, using defaults:', error);
    return DEFAULT_VALIDATION_SETTINGS;
  }
}

export async function getLocalMlModelState(): Promise<SerializedMlClassifierState> {
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.key, 'local_ml_model_state'))
      .limit(1);
    if (rows.length > 0 && rows[0].value && typeof rows[0].value === 'object') {
      return rows[0].value as SerializedMlClassifierState;
    }
  } catch (error) {
    console.error('Failed to load local ML model state, using seed classifier:', error);
  }
  return getDefaultClassifierState();
}

export async function recordAuditLog(params: {
  actorUserId: number | null;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: number | null;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorUserId: params.actorUserId,
      actorLabel: params.actorLabel,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      details: params.details ?? null,
    });
  } catch (error) {
    console.error('Audit log write failed:', error);
  }
}

export interface ProcessDocumentInput {
  originalFilename: string;
  storedFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  documentType: DocumentType;
  languageHint: 'eng' | 'hin' | 'eng+hin';
  uploadedByUserId: number | null;
  actorLabel: string;
  storage?: StorageProvider;
}

export interface ProcessDocumentResult {
  documentId: number;
  landRecordId: number | null;
  processingStatus: 'completed' | 'failed';
  errorMessage: string | null;
}

/**
 * Coordinates the complete 7-stage BhoomiAI document processing pipeline:
 * Upload -> Preprocessing -> OCR -> Extraction -> Validation -> Verification Routing -> Storage
 */
export async function orchestrateDocumentProcessing(
  input: ProcessDocumentInput,
): Promise<ProcessDocumentResult> {
  const storage = input.storage ?? getStorageProvider();
  const stages: PipelineStageRecord[] = [];
  const uploadStart = Date.now();

  const [docRow] = await db
    .insert(documents)
    .values({
      originalFilename: input.originalFilename,
      storedFilename: input.storedFilename,
      mimeType: input.mimeType,
      fileSizeBytes: input.fileSizeBytes,
      documentType: input.documentType,
      languageHint: input.languageHint,
      uploadedByUserId: input.uploadedByUserId,
      processingStatus: 'processing',
      currentStage: 'upload',
    })
    .returning();

  stages.push({
    stage: 'upload',
    label: 'Document Upload & File Validation',
    status: 'completed',
    durationMs: Math.max(1, Date.now() - uploadStart),
    summary: `Validated ${input.documentType} (${(input.fileSizeBytes / 1024).toFixed(1)} KB). Original archived untouched.`,
  });

  await recordAuditLog({
    actorUserId: input.uploadedByUserId,
    actorLabel: input.actorLabel,
    action: 'document_uploaded',
    entityType: 'document',
    entityId: docRow.id,
    details: {
      filename: input.originalFilename,
      documentType: input.documentType,
      fileSizeBytes: input.fileSizeBytes,
      languageHint: input.languageHint,
    },
  });

  try {
    const settings = await getSystemSettings();

    // Stage 2: Preprocessing
    const prepStart = Date.now();
    await db
      .update(documents)
      .set({ currentStage: 'preprocessing', updatedAt: new Date() })
      .where(eq(documents.id, docRow.id));

    const outputBase = path.parse(input.storedFilename).name;
    const originalStream = await storage.getStream(originalStorageKey(input.storedFilename));
    const originalBuffer = await streamToBuffer(originalStream);

    const prepOut = await preprocessDocumentBuffer(
      originalBuffer,
      input.documentType,
      outputBase,
      null,
    );

    if (prepOut.processedFilename && prepOut.processedBuffer) {
      await storage.put(processedStorageKey(prepOut.processedFilename), prepOut.processedBuffer, {
        contentType: 'image/png',
      });
    }

    stages.push({
      stage: 'preprocessing',
      label: 'Image Preprocessing',
      status: prepOut.metadata.applied ? 'completed' : 'skipped',
      durationMs: Math.max(1, Date.now() - prepStart),
      summary: prepOut.metadata.applied
        ? `Applied ${prepOut.metadata.operations.length} operations (${prepOut.metadata.operations.slice(0, 4).join(', ')}).`
        : prepOut.metadata.notes || 'Skipped for non-image format.',
    });

    await db
      .update(documents)
      .set({
        processedFilename: prepOut.processedFilename,
        preprocessingMeta: prepOut.metadata,
        currentStage: 'ocr',
        updatedAt: new Date(),
      })
      .where(eq(documents.id, docRow.id));

    // Stage 3: Tiered Hybrid OCR / Text Extraction
    const ocrStart = Date.now();
    const ocrOut = await runOcrEngine(input.storedFilename, input.documentType, input.languageHint, {
      fileBuffer: originalBuffer,
      originalMimeType: input.mimeType,
      restoredBuffer: prepOut.processedBuffer ?? null,
      secondaryBinarizedBuffer: prepOut.secondaryBinarizedBuffer ?? null,
      qualityAssessment: prepOut.metadata.qualityAssessment,
      processedDir: null,
      outputBasename: outputBase,
      ocrMode: settings.ocrMode,
      escalationThreshold: settings.localEscalationConfidenceThreshold,
    });

    // Persist generated/promoted processed image buffer to StorageProvider when available
    const finalProcessedFilename = ocrOut.generatedProcessedFilename ?? prepOut.processedFilename;
    if (finalProcessedFilename && ocrOut.generatedProcessedBuffer) {
      await storage.put(
        processedStorageKey(finalProcessedFilename),
        ocrOut.generatedProcessedBuffer,
        { contentType: 'image/png' },
      );
    }

    // If a scanned PDF or DOCX with embedded images generated a preprocessed image during OCR, save it on the document record
    if (ocrOut.generatedProcessedFilename || ocrOut.generatedPreprocessingMeta) {
      const updatedMeta = ocrOut.generatedPreprocessingMeta ?? prepOut.metadata;
      await db
        .update(documents)
        .set({
          processedFilename: ocrOut.generatedProcessedFilename ?? prepOut.processedFilename,
          preprocessingMeta: updatedMeta,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, docRow.id));

      // Update Stage 2 summary to reflect rasterized PDF/DOCX image restoration
      const prepStage = stages.find((s) => s.stage === 'preprocessing');
      if (prepStage && updatedMeta.applied) {
        prepStage.status = 'completed';
        prepStage.summary = `Quality: ${updatedMeta.qualityAssessment ?? 'analyzed'} · Applied ${updatedMeta.operations.length} restoration operations.`;
      }
    }

    await db.insert(ocrResults).values({
      documentId: docRow.id,
      engine: ocrOut.engine,
      languageUsed: ocrOut.languageUsed,
      rawText: ocrOut.rawText,
      meanConfidence: ocrOut.meanConfidence,
      wordCount: ocrOut.wordCount,
      lineCount: ocrOut.lineCount,
      wordConfidences: ocrOut.wordConfidences,
      processingStatus: ocrOut.processingStatus,
      processingTimeMs: ocrOut.processingTimeMs,
      errorInfo: ocrOut.errorInfo,
    });

    stages.push({
      stage: 'ocr',
      label: 'OCR & Text Extraction',
      status: ocrOut.processingStatus === 'failed' ? 'failed' : 'completed',
      durationMs: Math.max(1, Date.now() - ocrStart),
      summary: `${ocrOut.engine} (${ocrOut.languageUsed}): ${ocrOut.wordCount} words, ${ocrOut.meanConfidence}% mean confidence.`,
    });

    await recordAuditLog({
      actorUserId: null,
      actorLabel: 'System Pipeline',
      action: 'ocr_completed',
      entityType: 'document',
      entityId: docRow.id,
      details: {
        engine: ocrOut.engine,
        languageUsed: ocrOut.languageUsed,
        wordCount: ocrOut.wordCount,
        meanConfidence: ocrOut.meanConfidence,
        status: ocrOut.processingStatus,
      },
    });

    // Stage 4: Structured Information Extraction
    const extStart = Date.now();
    await db
      .update(documents)
      .set({ currentStage: 'extraction', updatedAt: new Date() })
      .where(eq(documents.id, docRow.id));

    const mlModel = await getLocalMlModelState();
    const mlClassification = classifyLandDocument(ocrOut.rawText, mlModel);
    const deterministicExt = extractLandRecordFields(ocrOut.rawText, ocrOut.meanConfidence);
    const extraction = mergeWithVisionExtraction(deterministicExt, ocrOut.aiExtractedFields);
    const extractedCount = extraction.fields.filter((f) => f.status !== 'not_found').length;

    stages.push({
      stage: 'extraction',
      label: 'ML Classification & Field Extraction',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - extStart),
      summary: `Local ML classified as ${mlClassification.label} (${mlClassification.confidence}%). Extracted ${extractedCount} of ${extraction.fields.length} structured fields.`,
    });

    // Stage 5: Validation & Duplicate Detection
    const valStart = Date.now();
    await db
      .update(documents)
      .set({ currentStage: 'validation', updatedAt: new Date() })
      .where(eq(documents.id, docRow.id));

    const existingRows = await db
      .select({
        id: landRecords.id,
        ownerName: landRecords.ownerName,
        surveyNumber: landRecords.surveyNumber,
        khasraNumber: landRecords.khasraNumber,
        area: landRecords.area,
        village: landRecords.village,
        tehsil: landRecords.tehsil,
        district: landRecords.district,
      })
      .from(landRecords);

    const validation = validateLandRecord(
      extraction.structured,
      extraction.fields,
      existingRows as ExistingRecordCandidate[],
      settings,
    );

    stages.push({
      stage: 'validation',
      label: 'Validation & Duplicate Detection',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - valStart),
      summary: `Status: ${validation.validationStatus}. ${validation.issues.length} finding(s)${validation.hasDuplicateRisk ? ' (duplicate risk flagged)' : ''}.`,
    });

    // Stage 6: Confidence Scoring & Verification Routing
    const routeStart = Date.now();
    const routing = assessConfidenceAndRoute(
      ocrOut.meanConfidence,
      extraction.fields,
      validation.validationStatus,
      validation.hasDuplicateRisk,
      settings,
    );

    stages.push({
      stage: 'verification_routing',
      label: 'Confidence & Review Routing',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - routeStart),
      summary: `${routing.overallConfidence}% (${routing.confidenceTier}) → ${routing.verificationStatus === 'auto_processed' ? 'Auto-Processed' : 'Human Verification Queue'}.`,
    });

    // Stage 7: Persist structured Land Record, Extracted Fields, and Validation Results
    const storeStart = Date.now();
    const [recordRow] = await db
      .insert(landRecords)
      .values({
        documentId: docRow.id,
        ownerName: extraction.structured.ownerName,
        surveyNumber: extraction.structured.surveyNumber,
        khasraNumber: extraction.structured.khasraNumber,
        khataNumber: extraction.structured.khataNumber,
        area: extraction.structured.area,
        areaRaw: extraction.structured.areaRaw,
        areaUnit: extraction.structured.areaUnit,
        village: extraction.structured.village,
        tehsil: extraction.structured.tehsil,
        district: extraction.structured.district,
        landType: extraction.structured.landType,
        ownershipDetails: extraction.structured.ownershipDetails,
        mutationNumber: extraction.structured.mutationNumber,
        registrationNumber: extraction.structured.registrationNumber,
        overallConfidence: routing.overallConfidence,
        confidenceTier: routing.confidenceTier,
        validationStatus: validation.validationStatus,
        verificationStatus: routing.verificationStatus,
        hasDuplicateRisk: validation.hasDuplicateRisk,
        reviewNotes: routing.routingReason,
      })
      .returning();

    if (extraction.fields.length > 0) {
      await db.insert(extractedFields).values(
        extraction.fields.map((f) => ({
          landRecordId: recordRow.id,
          fieldName: f.fieldName,
          extractedValue: f.extractedValue,
          status: f.status,
          confidence: f.confidence,
          sourceSnippet: f.sourceSnippet,
          extractionMethod: f.extractionMethod,
        })),
      );
    }

    if (validation.issues.length > 0) {
      await db.insert(validationResults).values(
        validation.issues.map((issue) => ({
          landRecordId: recordRow.id,
          fieldName: issue.fieldName,
          ruleCode: issue.ruleCode,
          severity: issue.severity,
          description: issue.description,
          suggestedCorrection: issue.suggestedCorrection,
          duplicateRecordId: issue.duplicateRecordId ?? null,
          duplicateType: issue.duplicateType ?? null,
        })),
      );
    }

    stages.push({
      stage: 'storage',
      label: 'PostgreSQL Record Storage',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - storeStart),
      summary: `Saved Land Record #${recordRow.id} with ${extraction.fields.length} field entries.`,
    });

    await db
      .update(documents)
      .set({
        processingStatus: 'completed',
        currentStage: 'storage',
        pipelineStages: stages,
        updatedAt: new Date(),
      })
      .where(eq(documents.id, docRow.id));

    await recordAuditLog({
      actorUserId: input.uploadedByUserId,
      actorLabel: 'System Pipeline',
      action: 'record_created_from_pipeline',
      entityType: 'land_record',
      entityId: recordRow.id,
      details: {
        documentId: docRow.id,
        overallConfidence: routing.overallConfidence,
        confidenceTier: routing.confidenceTier,
        validationStatus: validation.validationStatus,
        verificationStatus: routing.verificationStatus,
        issueCount: validation.issues.length,
        hasDuplicateRisk: validation.hasDuplicateRisk,
      },
    });

    return {
      documentId: docRow.id,
      landRecordId: recordRow.id,
      processingStatus: 'completed',
      errorMessage: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected processing error.';
    await db
      .update(documents)
      .set({
        processingStatus: 'failed',
        errorMessage: message,
        pipelineStages: stages,
        updatedAt: new Date(),
      })
      .where(eq(documents.id, docRow.id));

    await recordAuditLog({
      actorUserId: input.uploadedByUserId,
      actorLabel: 'System Pipeline',
      action: 'processing_failed',
      entityType: 'document',
      entityId: docRow.id,
      details: { error: message },
    });

    return {
      documentId: docRow.id,
      landRecordId: null,
      processingStatus: 'failed',
      errorMessage: message,
    };
  }
}

/**
 * Re-runs deterministic validation and duplicate checks after an officer edits fields.
 */
export async function revalidateStoredLandRecord(landRecordId: number): Promise<void> {
  const [record] = await db
    .select()
    .from(landRecords)
    .where(eq(landRecords.id, landRecordId))
    .limit(1);
  if (!record) return;

  const settings = await getSystemSettings();
  const fieldRows = await db
    .select()
    .from(extractedFields)
    .where(eq(extractedFields.landRecordId, landRecordId));

  const otherRecords = await db
    .select({
      id: landRecords.id,
      ownerName: landRecords.ownerName,
      surveyNumber: landRecords.surveyNumber,
      khasraNumber: landRecords.khasraNumber,
      area: landRecords.area,
      village: landRecords.village,
      tehsil: landRecords.tehsil,
      district: landRecords.district,
    })
    .from(landRecords)
    .where(ne(landRecords.id, landRecordId));

  const mappedFields = fieldRows.map((f) => ({
    fieldName: f.fieldName as any,
    extractedValue: f.correctedValue ?? f.extractedValue,
    correctedValue: f.correctedValue,
    status: f.status as any,
    confidence: f.confidence,
    sourceSnippet: f.sourceSnippet,
    extractionMethod: f.extractionMethod,
  }));

  const validation = validateLandRecord(
    {
      recordId: record.id,
      ownerName: record.ownerName,
      surveyNumber: record.surveyNumber,
      khasraNumber: record.khasraNumber,
      khataNumber: record.khataNumber,
      area: record.area,
      areaRaw: record.areaRaw,
      areaUnit: record.areaUnit,
      village: record.village,
      tehsil: record.tehsil,
      district: record.district,
      landType: record.landType,
      ownershipDetails: record.ownershipDetails,
      mutationNumber: record.mutationNumber,
      registrationNumber: record.registrationNumber,
    },
    mappedFields,
    otherRecords as ExistingRecordCandidate[],
    settings,
  );

  const [ocrRow] = await db
    .select({ meanConfidence: ocrResults.meanConfidence })
    .from(ocrResults)
    .where(eq(ocrResults.documentId, record.documentId))
    .limit(1);

  const routing = assessConfidenceAndRoute(
    ocrRow?.meanConfidence ?? record.overallConfidence,
    mappedFields,
    validation.validationStatus,
    validation.hasDuplicateRisk,
    settings,
  );

  await db.delete(validationResults).where(eq(validationResults.landRecordId, landRecordId));

  if (validation.issues.length > 0) {
    await db.insert(validationResults).values(
      validation.issues.map((issue) => ({
        landRecordId,
        fieldName: issue.fieldName,
        ruleCode: issue.ruleCode,
        severity: issue.severity,
        description: issue.description,
        suggestedCorrection: issue.suggestedCorrection,
        duplicateRecordId: issue.duplicateRecordId ?? null,
        duplicateType: issue.duplicateType ?? null,
      })),
    );
  }

  await db
    .update(landRecords)
    .set({
      validationStatus: validation.validationStatus,
      hasDuplicateRisk: validation.hasDuplicateRisk,
      overallConfidence: routing.overallConfidence,
      confidenceTier: routing.confidenceTier,
      updatedAt: new Date(),
    })
    .where(eq(landRecords.id, landRecordId));
}
