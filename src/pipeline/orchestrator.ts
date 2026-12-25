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
  REQUIRED_LAND_FIELDS,
  SALE_DEED_REQUIRED_FIELDS,
  type DocumentKindHint,
  type DocumentType,
  type PipelineStageRecord,
  type SystemValidationSettings,
} from '../types/bhoomi.ts';
import { assessConfidenceAndRoute } from './confidenceRouter.ts';
import {
  attachDocumentKindHintToStages,
  DEFAULT_DOCUMENT_KIND_HINT,
  resolveDocumentKindHint,
} from './documentKind.ts';
import {
  extractLandRecordFields,
  mergeWithLlmExtraction,
  mergeWithVisionExtraction,
} from './extractor.ts';
import {
  extractWithOllama,
  findVerbatimEvidenceOffsets,
  type LlmExtractionOptions,
  type LlmExtractionResult,
} from './llmExtractor.ts';
import {
  classifyLandDocument,
  getDefaultClassifierState,
  type SerializedMlClassifierState,
} from './localMlEngine.ts';
import {
  encodeOcrFailureInfo,
  formatOcrFailureLabel,
  parseOcrFailureReason,
} from './ocrFailure.ts';
import { runOcrEngine, type TessdataDownloaderFn } from './ocrEngine.ts';
import { maskSensitiveIds, sanitizeForLog, sanitizeLogMessage } from './piiRedaction.ts';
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
    console.error('Failed to read system settings, using defaults:', sanitizeLogMessage(error));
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
    console.error('Failed to load local ML model state, using seed classifier:', sanitizeLogMessage(error));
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
    const sanitizedDetails = params.details
      ? (sanitizeForLog(params.details) as Record<string, unknown>)
      : null;
    await db.insert(auditLogs).values({
      actorUserId: params.actorUserId,
      actorLabel: maskSensitiveIds(params.actorLabel),
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      details: sanitizedDetails,
    });
  } catch (error) {
    console.error('Audit log write failed:', sanitizeLogMessage(error));
  }
}

export interface ProcessDocumentInput {
  originalFilename: string;
  storedFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  documentType: DocumentType;
  documentKindHint?: DocumentKindHint;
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
  skipped?: boolean;
  ocrStatus?: 'completed' | 'partial' | 'failed' | null;
  failureReason?: string | null;
  meanConfidence?: number | null;
  warning?: string | null;
}

export interface ProcessQueuedDocumentOptions {
  storage?: StorageProvider;
  actorLabel?: string;
  actorUserId?: number | null;
  isFinalAttempt?: boolean;
  throwOnError?: boolean;
  forceRerun?: boolean;
  tessdataDownloader?: TessdataDownloaderFn;
  ocrModeOverride?: 'hybrid_tiered' | 'local_only' | 'vision_first';
  llmExtractor?: (ocrText: string, options?: LlmExtractionOptions) => Promise<LlmExtractionResult>;
}

type DocumentRow = typeof documents.$inferSelect;

async function persistStageProgress(
  documentId: number,
  currentStage: string,
  stages: PipelineStageRecord[],
  extra?: Partial<typeof documents.$inferInsert>,
): Promise<void> {
  await db
    .update(documents)
    .set({
      ...extra,
      currentStage,
      pipelineStages: stages,
      updatedAt: new Date(),
    })
    .where(eq(documents.id, documentId));
}

async function executePipelineForDocument(
  docRow: DocumentRow,
  initialStages: PipelineStageRecord[],
  options: ProcessQueuedDocumentOptions,
): Promise<ProcessDocumentResult> {
  const storage = options.storage ?? getStorageProvider();
  const isFinalAttempt = options.isFinalAttempt ?? true;
  const throwOnError = options.throwOnError ?? false;
  const stages: PipelineStageRecord[] = [...initialStages];

  const forceRerun = options.forceRerun ?? false;
  const previousDocStatus = docRow.processingStatus;
  const documentKindHint = resolveDocumentKindHint(stages, docRow.preprocessingMeta);

  // Idempotency guard: if a land_records row already exists for this document,
  // never re-run OCR or create duplicate ocr_results / land_records rows unless explicitly re-running.
  const [existingRecord] = await db
    .select({ id: landRecords.id })
    .from(landRecords)
    .where(eq(landRecords.documentId, docRow.id))
    .limit(1);

  if (existingRecord && !forceRerun) {
    if (docRow.processingStatus === 'failed') {
      return {
        documentId: docRow.id,
        landRecordId: existingRecord.id,
        processingStatus: 'failed',
        errorMessage: docRow.errorMessage,
        skipped: true,
      };
    }
    if (docRow.processingStatus !== 'completed') {
      await db
        .update(documents)
        .set({
          processingStatus: 'completed',
          currentStage: 'storage',
          errorMessage: null,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, docRow.id));
    }
    return {
      documentId: docRow.id,
      landRecordId: existingRecord.id,
      processingStatus: 'completed',
      errorMessage: null,
      skipped: true,
    };
  }

  await db
    .update(documents)
    .set({
      processingStatus: 'processing',
      updatedAt: new Date(),
    })
    .where(eq(documents.id, docRow.id));

  try {
    const settings = await getSystemSettings();

    // Stage 2: Preprocessing
    const prepStart = Date.now();
    await persistStageProgress(docRow.id, 'preprocessing', stages);

    const outputBase = path.parse(docRow.storedFilename).name;
    const originalStream = await storage.getStream(originalStorageKey(docRow.storedFilename));
    const originalBuffer = await streamToBuffer(originalStream);

    let prepOut: Awaited<ReturnType<typeof preprocessDocumentBuffer>>;
    try {
      prepOut = await preprocessDocumentBuffer(
        originalBuffer,
        docRow.documentType as DocumentType,
        outputBase,
        null,
      );
    } catch (prepError) {
      const detail =
        prepError instanceof Error ? prepError.message : 'Image preprocessing failed.';
      const encodedError = encodeOcrFailureInfo('preprocess_error', detail);
      const failureLabel = formatOcrFailureLabel('preprocess_error');

      const prepStageIndex = stages.findIndex((s) => s.stage === 'preprocessing');
      const prepFailedEntry: PipelineStageRecord = {
        stage: 'preprocessing',
        label: 'Image Preprocessing',
        status: 'failed',
        durationMs: Math.max(1, Date.now() - prepStart),
        summary: failureLabel,
      };
      if (prepStageIndex >= 0) {
        stages[prepStageIndex] = prepFailedEntry;
      } else {
        stages.push(prepFailedEntry);
      }

      await db
        .insert(ocrResults)
        .values({
          documentId: docRow.id,
          engine: 'sharp-preprocessor',
          languageUsed: docRow.languageHint,
          rawText: '',
          meanConfidence: 0,
          wordCount: 0,
          lineCount: 0,
          wordConfidences: [],
          processingStatus: 'failed',
          processingTimeMs: Math.max(1, Date.now() - prepStart),
          errorInfo: encodedError,
        })
        .onConflictDoUpdate({
          target: ocrResults.documentId,
          set: {
            engine: 'sharp-preprocessor',
            languageUsed: docRow.languageHint,
            rawText: '',
            meanConfidence: 0,
            wordCount: 0,
            lineCount: 0,
            wordConfidences: [],
            processingStatus: 'failed',
            processingTimeMs: Math.max(1, Date.now() - prepStart),
            errorInfo: encodedError,
          },
        });

      await db
        .update(documents)
        .set({
          processingStatus: 'failed',
          currentStage: 'preprocessing',
          errorMessage: encodedError,
          pipelineStages: stages,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, docRow.id));

      await recordAuditLog({
        actorUserId: options.actorUserId ?? docRow.uploadedByUserId,
        actorLabel: options.actorLabel ?? 'System Pipeline',
        action: forceRerun ? 'ocr_rerun' : 'processing_failed',
        entityType: 'document',
        entityId: docRow.id,
        details: {
          previousStatus: previousDocStatus,
          newStatus: 'failed',
          failureReason: 'preprocess_error',
          error: detail,
        },
      });

      return {
        documentId: docRow.id,
        landRecordId: existingRecord?.id ?? null,
        processingStatus: 'failed',
        errorMessage: encodedError,
        ocrStatus: 'failed',
        failureReason: 'preprocess_error',
        meanConfidence: 0,
      };
    }

    if (prepOut.processedFilename && prepOut.processedBuffer) {
      await storage.put(processedStorageKey(prepOut.processedFilename), prepOut.processedBuffer, {
        contentType: 'image/png',
      });
    }

    const prepStageIndex = stages.findIndex((s) => s.stage === 'preprocessing');
    const prepStageEntry: PipelineStageRecord = {
      stage: 'preprocessing',
      label: 'Image Preprocessing',
      status: prepOut.metadata.applied ? 'completed' : 'skipped',
      durationMs: Math.max(1, Date.now() - prepStart),
      summary: prepOut.metadata.applied
        ? `Applied ${prepOut.metadata.operations.length} operations (${prepOut.metadata.operations.slice(0, 4).join(', ')}).`
        : prepOut.metadata.notes || 'Skipped for non-image format.',
    };
    if (prepStageIndex >= 0) {
      stages[prepStageIndex] = prepStageEntry;
    } else {
      stages.push(prepStageEntry);
    }

    await persistStageProgress(docRow.id, 'ocr', stages, {
      processedFilename: prepOut.processedFilename,
      preprocessingMeta: prepOut.metadata,
    });

    // Stage 3: Tiered Hybrid OCR / Text Extraction
    const ocrStart = Date.now();
    const ocrOut = await runOcrEngine(
      docRow.storedFilename,
      docRow.documentType as DocumentType,
      docRow.languageHint as 'eng' | 'hin' | 'eng+hin',
      {
        fileBuffer: originalBuffer,
        originalMimeType: docRow.mimeType,
        restoredBuffer: prepOut.processedBuffer ?? null,
        secondaryBinarizedBuffer: prepOut.secondaryBinarizedBuffer ?? null,
        qualityAssessment: prepOut.metadata.qualityAssessment,
        processedDir: null,
        outputBasename: outputBase,
        ocrMode: options.ocrModeOverride ?? settings.ocrMode,
        escalationThreshold: settings.localEscalationConfidenceThreshold,
        tessdataDownloader: options.tessdataDownloader,
      },
    );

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
      const prepStage = stages.find((s) => s.stage === 'preprocessing');
      if (prepStage && updatedMeta.applied) {
        prepStage.status = 'completed';
        prepStage.summary = `Quality: ${updatedMeta.qualityAssessment ?? 'analyzed'} · Applied ${updatedMeta.operations.length} restoration operations.`;
      }
      await persistStageProgress(docRow.id, 'ocr', stages, {
        processedFilename: ocrOut.generatedProcessedFilename ?? prepOut.processedFilename,
        preprocessingMeta: updatedMeta,
      });
    }

    await db
      .insert(ocrResults)
      .values({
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
      })
      .onConflictDoUpdate({
        target: ocrResults.documentId,
        set: {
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
        },
      });

    const ocrFailureReason =
      ocrOut.failureReason ??
      (ocrOut.processingStatus === 'failed'
        ? parseOcrFailureReason(ocrOut.errorInfo, ocrOut.processingStatus)
        : null);
    const ocrFailed = ocrOut.processingStatus === 'failed';
    const ocrFailureHeadline = ocrFailureReason
      ? formatOcrFailureLabel(ocrFailureReason)
      : 'OCR failed: engine error';

    const ocrStageIndex = stages.findIndex((s) => s.stage === 'ocr');
    const ocrStageEntry: PipelineStageRecord = {
      stage: 'ocr',
      label: 'OCR & Text Extraction',
      status: ocrFailed ? 'failed' : 'completed',
      durationMs: Math.max(1, Date.now() - ocrStart),
      summary: ocrFailed
        ? ocrFailureHeadline
        : `${ocrOut.engine} (${ocrOut.languageUsed}): ${ocrOut.wordCount} words, ${ocrOut.meanConfidence}% mean confidence.${ocrOut.warning ? ` Warning: ${ocrOut.warning}` : ''}`,
    };
    if (ocrStageIndex >= 0) {
      stages[ocrStageIndex] = ocrStageEntry;
    } else {
      stages.push(ocrStageEntry);
    }

    await recordAuditLog({
      actorUserId: options.actorUserId ?? null,
      actorLabel: options.actorLabel ?? 'System Pipeline',
      action: forceRerun ? 'ocr_rerun' : ocrFailed ? 'ocr_failed' : 'ocr_completed',
      entityType: 'document',
      entityId: docRow.id,
      details: {
        engine: ocrOut.engine,
        languageUsed: ocrOut.languageUsed,
        degradedFromLanguage: ocrOut.degradedFromLanguage ?? null,
        wordCount: ocrOut.wordCount,
        meanConfidence: ocrOut.meanConfidence,
        status: ocrOut.processingStatus,
        failureReason: ocrFailureReason,
        warning: ocrOut.warning ?? null,
        previousStatus: forceRerun ? previousDocStatus : undefined,
      },
    });

    // Stage 4: Structured Information Extraction
    const extStart = Date.now();
    await persistStageProgress(docRow.id, 'extraction', stages);

    const mlModel = await getLocalMlModelState();
    const mlClassification = classifyLandDocument(ocrOut.rawText, mlModel);
    const deterministicExt = extractLandRecordFields(ocrOut.rawText, ocrOut.meanConfidence, {
      documentKind: documentKindHint,
    });
    let extraction = mergeWithVisionExtraction(deterministicExt, ocrOut.aiExtractedFields);

    // Optional local-only Ollama LLM tier: invoke ONLY when rule-based extraction missed required fields
    const requiredFields =
      documentKindHint === 'sale_deed' ? SALE_DEED_REQUIRED_FIELDS : REQUIRED_LAND_FIELDS;
    const missingRequiredAfterRules = requiredFields.filter((name) => {
      const f = extraction.fields.find((item) => item.fieldName === name);
      return !f || f.status === 'not_found' || !f.extractedValue?.trim();
    });

    let llmNote = '';
    let llmDetails: Record<string, unknown> | undefined;
    const ollamaConfigured = Boolean(process.env['OLLAMA_URL']?.trim()) || Boolean(options.llmExtractor);

    if (
      missingRequiredAfterRules.length > 0 &&
      ollamaConfigured &&
      !ocrFailed &&
      ocrOut.rawText.trim().length > 0
    ) {
      const runLlm = options.llmExtractor ?? extractWithOllama;
      const llmRes = await runLlm(ocrOut.rawText, { documentKindHint });
      extraction = mergeWithLlmExtraction(extraction, llmRes);
      if (llmRes.ok) {
        llmNote = extraction.usedLlm
          ? ` Local LLM (${llmRes.model}) filled gaps (${llmRes.acceptedCount} grounded, ${llmRes.groundingRejectedCount} rejected).`
          : ` Local LLM (${llmRes.model}) ran (${llmRes.acceptedCount} grounded, ${llmRes.groundingRejectedCount} rejected; no gaps filled).`;
      } else {
        llmNote = ` Local LLM skipped: ${llmRes.failureReason ?? 'unavailable'}.`;
      }
      llmDetails = {
        usedLlm: Boolean(extraction.usedLlm),
        llmModel: llmRes.model,
        llmOk: llmRes.ok,
        llmAttempts: llmRes.attempts,
        llmProposed: llmRes.proposedCount,
        llmAccepted: llmRes.acceptedCount,
        llmGroundingRejected: llmRes.groundingRejectedCount,
        llmFallbackReason: llmRes.failureReason,
      };
    }

    // Attach source + verbatim character offsets for every extracted field that lacks them
    const enrichFieldEvidence = (field: typeof extraction.fields[number]) => {
      if (field.status === 'not_found' || !field.extractedValue) {
        return field;
      }
      const source =
        field.source ??
        (field.extractionMethod === 'ollama_llm'
          ? 'llm'
          : field.extractionMethod === 'gemini_vision_multimodal'
            ? 'vision'
            : 'rules');
      if (field.evidenceStart != null && field.evidenceEnd != null) {
        return { ...field, source };
      }
      const match = findVerbatimEvidenceOffsets(ocrOut.rawText, field.extractedValue);
      return {
        ...field,
        source,
        evidenceStart: match?.start ?? null,
        evidenceEnd: match?.end ?? null,
      };
    };

    extraction = {
      ...extraction,
      fields: extraction.fields.map(enrichFieldEvidence),
      buyerField: extraction.buyerField ? enrichFieldEvidence(extraction.buyerField) : null,
    };

    const extractedCount = extraction.fields.filter((f) => f.status !== 'not_found').length;

    const extStageEntry: PipelineStageRecord = {
      stage: 'extraction',
      label: 'ML Classification & Field Extraction',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - extStart),
      summary: `Local ML classified as ${mlClassification.label} (${mlClassification.confidence}%). Extracted ${extractedCount} of ${extraction.fields.length} structured fields.${llmNote}`,
    };
    const extStageIndex = stages.findIndex((s) => s.stage === 'extraction');
    if (extStageIndex >= 0) {
      stages[extStageIndex] = extStageEntry;
    } else {
      stages.push(extStageEntry);
    }

    // Stage 5: Validation & Duplicate Detection
    const valStart = Date.now();
    await persistStageProgress(docRow.id, 'validation', stages);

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
      { documentKind: documentKindHint },
    );

    const valStageEntry: PipelineStageRecord = {
      stage: 'validation',
      label: 'Validation & Duplicate Detection',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - valStart),
      summary: `Status: ${validation.validationStatus}. ${validation.issues.length} finding(s)${validation.hasDuplicateRisk ? ' (duplicate risk flagged)' : ''}.`,
    };
    const valStageIndex = stages.findIndex((s) => s.stage === 'validation');
    if (valStageIndex >= 0) {
      stages[valStageIndex] = valStageEntry;
    } else {
      stages.push(valStageEntry);
    }

    // Stage 6: Confidence Scoring & Verification Routing
    const routeStart = Date.now();
    await persistStageProgress(docRow.id, 'verification_routing', stages);

    const routing = assessConfidenceAndRoute(
      ocrOut.meanConfidence,
      extraction.fields,
      validation.validationStatus,
      validation.hasDuplicateRisk,
      settings,
      {
        forceLowTier: Boolean(ocrOut.degradedFromLanguage),
        usedLlm: Boolean(extraction.usedLlm),
        documentKind: documentKindHint,
      },
    );

    const routeStageEntry: PipelineStageRecord = {
      stage: 'verification_routing',
      label: 'Confidence & Review Routing',
      status: ocrFailed ? 'failed' : 'completed',
      durationMs: Math.max(1, Date.now() - routeStart),
      summary: ocrFailed
        ? ocrFailureHeadline
        : `${routing.overallConfidence}% (${routing.confidenceTier}) → ${routing.verificationStatus === 'auto_processed' ? 'Auto-Processed' : 'Human Verification Queue'}.`,
    };
    const routeStageIndex = stages.findIndex((s) => s.stage === 'verification_routing');
    if (routeStageIndex >= 0) {
      stages[routeStageIndex] = routeStageEntry;
    } else {
      stages.push(routeStageEntry);
    }

    // Stage 7: Persist structured Land Record, Extracted Fields, and Validation Results idempotently
    const storeStart = Date.now();
    await persistStageProgress(docRow.id, 'storage', stages);

    const recordPayload = {
      ownerName: extraction.structured.ownerName,
      ownerRelation: extraction.structured.ownerRelation,
      buyerName: extraction.structured.buyerName,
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
      overallConfidence: ocrFailed ? 0 : routing.overallConfidence,
      confidenceTier: ocrFailed ? 'low' : routing.confidenceTier,
      validationStatus: ocrFailed ? 'failed' : validation.validationStatus,
      verificationStatus: ocrFailed ? 'pending_verification' : routing.verificationStatus,
      hasDuplicateRisk: validation.hasDuplicateRisk,
      reviewNotes: ocrFailed
        ? (ocrOut.errorInfo ?? ocrFailureHeadline)
        : ocrOut.warning
          ? `${ocrOut.warning} ${routing.routingReason}`
          : routing.routingReason,
    };

    let recordRow: typeof landRecords.$inferSelect | undefined;
    let createdNewRecord = false;

    if (existingRecord && forceRerun) {
      const [updatedRow] = await db
        .update(landRecords)
        .set({
          ...recordPayload,
          updatedAt: new Date(),
        })
        .where(eq(landRecords.id, existingRecord.id))
        .returning();
      recordRow = updatedRow;
    } else {
      const insertedRecords = await db
        .insert(landRecords)
        .values({
          documentId: docRow.id,
          ...recordPayload,
        })
        .onConflictDoNothing({ target: landRecords.documentId })
        .returning();

      recordRow = insertedRecords[0];
      createdNewRecord = Boolean(recordRow);

      if (!recordRow) {
        const [concurrentRow] = await db
          .select()
          .from(landRecords)
          .where(eq(landRecords.documentId, docRow.id))
          .limit(1);
        recordRow = concurrentRow;
      }
    }

    if ((createdNewRecord || forceRerun) && recordRow) {
      if (forceRerun) {
        await db.delete(extractedFields).where(eq(extractedFields.landRecordId, recordRow.id));
        await db.delete(validationResults).where(eq(validationResults.landRecordId, recordRow.id));
      }

      const fieldsToPersist = extraction.buyerField
        ? [...extraction.fields, extraction.buyerField]
        : extraction.fields;
      if (fieldsToPersist.length > 0) {
        await db.insert(extractedFields).values(
          fieldsToPersist.map((f) => ({
            landRecordId: recordRow!.id,
            fieldName: f.fieldName,
            extractedValue: f.extractedValue,
            status: f.status,
            confidence: f.confidence,
            sourceSnippet: f.sourceSnippet,
            extractionMethod: f.extractionMethod,
            extractionSource: f.source ?? null,
            evidenceStart: f.evidenceStart ?? null,
            evidenceEnd: f.evidenceEnd ?? null,
          })),
        );
      }

      if (validation.issues.length > 0) {
        await db.insert(validationResults).values(
          validation.issues.map((issue) => ({
            landRecordId: recordRow!.id,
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
    }

    const storageStageEntry: PipelineStageRecord = {
      stage: 'storage',
      label: 'PostgreSQL Record Storage',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - storeStart),
      summary: `${forceRerun && existingRecord ? 'Updated' : 'Saved'} Land Record #${recordRow.id} with ${extraction.fields.length} field entries.`,
    };
    const storageStageIndex = stages.findIndex((s) => s.stage === 'storage');
    if (storageStageIndex >= 0) {
      stages[storageStageIndex] = storageStageEntry;
    } else {
      stages.push(storageStageEntry);
    }

    const finalDocStatus: 'completed' | 'failed' = ocrFailed ? 'failed' : 'completed';
    const finalDocError: string | null = ocrFailed
      ? (ocrOut.errorInfo ?? ocrFailureHeadline)
      : ocrOut.warning ?? null;

    await db
      .update(documents)
      .set({
        processingStatus: finalDocStatus,
        currentStage: ocrFailed ? 'ocr' : 'storage',
        errorMessage: finalDocError,
        pipelineStages: stages,
        updatedAt: new Date(),
      })
      .where(eq(documents.id, docRow.id));

    if (createdNewRecord) {
      await recordAuditLog({
        actorUserId: options.actorUserId ?? docRow.uploadedByUserId,
        actorLabel: options.actorLabel ?? 'System Pipeline',
        action: ocrFailed ? 'processing_failed' : 'record_created_from_pipeline',
        entityType: 'land_record',
        entityId: recordRow.id,
        details: {
          documentId: docRow.id,
          overallConfidence: recordPayload.overallConfidence,
          confidenceTier: recordPayload.confidenceTier,
          validationStatus: recordPayload.validationStatus,
          verificationStatus: recordPayload.verificationStatus,
          issueCount: validation.issues.length,
          hasDuplicateRisk: validation.hasDuplicateRisk,
          failureReason: ocrFailureReason,
          ...(llmDetails ? { llm: llmDetails } : {}),
        },
      });
    }

    return {
      documentId: docRow.id,
      landRecordId: recordRow.id,
      processingStatus: finalDocStatus,
      errorMessage: finalDocError,
      skipped: !createdNewRecord && !forceRerun,
      ocrStatus: ocrOut.processingStatus,
      failureReason: ocrFailureReason,
      meanConfidence: ocrOut.meanConfidence,
      warning: ocrOut.warning ?? null,
    };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : 'Unexpected processing error.';
    const message = maskSensitiveIds(rawMessage);
    await db
      .update(documents)
      .set({
        processingStatus: isFinalAttempt ? 'failed' : 'queued',
        errorMessage: message,
        pipelineStages: stages,
        updatedAt: new Date(),
      })
      .where(eq(documents.id, docRow.id));

    if (isFinalAttempt) {
      await recordAuditLog({
        actorUserId: docRow.uploadedByUserId,
        actorLabel: 'System Pipeline',
        action: 'processing_failed',
        entityType: 'document',
        entityId: docRow.id,
        details: { error: message },
      });
    }

    if (throwOnError) {
      throw error;
    }

    return {
      documentId: docRow.id,
      landRecordId: null,
      processingStatus: 'failed',
      errorMessage: message,
    };
  }
}

/**
 * Processes an already-uploaded queued document row (called by pg-boss workers).
 * Safe to invoke multiple times: completed documents with an existing land record are no-ops.
 */
export async function processQueuedDocument(
  documentId: number,
  options: ProcessQueuedDocumentOptions = {},
): Promise<ProcessDocumentResult> {
  const [docRow] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);

  if (!docRow) {
    throw new Error(`Queued document #${documentId} was not found.`);
  }

  const existingStages: PipelineStageRecord[] = Array.isArray(docRow.pipelineStages)
    ? (docRow.pipelineStages as PipelineStageRecord[])
    : [
        {
          stage: 'upload' as const,
          label: 'Document Upload & File Validation',
          status: 'completed' as const,
          durationMs: 1,
          summary: `Validated ${docRow.documentType} (${(docRow.fileSizeBytes / 1024).toFixed(1)} KB). Original archived untouched.`,
        },
      ];

  return executePipelineForDocument(docRow, existingStages, options);
}

/**
 * Idempotently re-runs OCR and downstream extraction/validation/routing for an existing
 * document, updating existing ocr_results and land_records rows in place without duplicates.
 */
export async function rerunDocumentOcr(
  documentId: number,
  options: ProcessQueuedDocumentOptions = {},
): Promise<ProcessDocumentResult> {
  const [docRow] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);

  if (!docRow) {
    throw new Error(`Document #${documentId} was not found.`);
  }

  const existingStages: PipelineStageRecord[] = Array.isArray(docRow.pipelineStages)
    ? (docRow.pipelineStages as PipelineStageRecord[])
    : [
        {
          stage: 'upload' as const,
          label: 'Document Upload & File Validation',
          status: 'completed' as const,
          durationMs: 1,
          summary: `Validated ${docRow.documentType} (${(docRow.fileSizeBytes / 1024).toFixed(1)} KB). Original archived untouched.`,
        },
      ];

  return executePipelineForDocument(docRow, existingStages, {
    ...options,
    forceRerun: true,
    isFinalAttempt: true,
    throwOnError: false,
  });
}

/**
 * Coordinates the complete 7-stage BhoomiAI document processing pipeline synchronously
 * (creates the documents row and runs stages 2-7 inline; used by sample batch seeding).
 */
export async function orchestrateDocumentProcessing(
  input: ProcessDocumentInput,
): Promise<ProcessDocumentResult> {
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

  const documentKindHint = input.documentKindHint ?? DEFAULT_DOCUMENT_KIND_HINT;
  const initialStages: PipelineStageRecord[] = attachDocumentKindHintToStages(
    [
      {
        stage: 'upload',
        label: 'Document Upload & File Validation',
        status: 'completed',
        durationMs: Math.max(1, Date.now() - uploadStart),
        summary: `Validated ${input.documentType} (${(input.fileSizeBytes / 1024).toFixed(1)} KB). Original archived untouched.`,
      },
    ],
    documentKindHint,
  );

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

  return executePipelineForDocument(docRow, initialStages, {
    storage: input.storage,
    actorLabel: input.actorLabel,
    isFinalAttempt: true,
    throwOnError: false,
  });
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

  const [docRow] = await db
    .select({
      pipelineStages: documents.pipelineStages,
      preprocessingMeta: documents.preprocessingMeta,
    })
    .from(documents)
    .where(eq(documents.id, record.documentId))
    .limit(1);
  const documentKindHint = resolveDocumentKindHint(
    docRow?.pipelineStages,
    docRow?.preprocessingMeta,
  );

  const mappedFields = fieldRows
    .filter((f) => f.fieldName !== 'buyerName')
    .map((f) => ({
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
    { documentKind: documentKindHint },
  );

  const [ocrRow] = await db
    .select({ meanConfidence: ocrResults.meanConfidence })
    .from(ocrResults)
    .where(eq(ocrResults.documentId, record.documentId))
    .limit(1);

  const usedLlm = fieldRows.some(
    (f) => f.extractionSource === 'llm' || f.extractionMethod === 'ollama_llm',
  );

  const routing = assessConfidenceAndRoute(
    ocrRow?.meanConfidence ?? record.overallConfidence,
    mappedFields,
    validation.validationStatus,
    validation.hasDuplicateRisk,
    settings,
    { usedLlm, documentKind: documentKindHint },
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
