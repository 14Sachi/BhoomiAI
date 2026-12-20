import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { documents, landRecords } from '../../db/schema.ts';
import { validateUploadedFile } from '../../pipeline/fileValidator.ts';
import {
  attachDocumentKindHintToStages,
  DEFAULT_DOCUMENT_KIND_HINT,
  resolveDocumentKindHint,
} from '../../pipeline/documentKind.ts';
import type { TessdataDownloaderFn } from '../../pipeline/ocrEngine.ts';
import { parseOcrFailureReason, stripOcrFailureTag } from '../../pipeline/ocrFailure.ts';
import { recordAuditLog, rerunDocumentOcr } from '../../pipeline/orchestrator.ts';
import {
  originalStorageKey,
  processedStorageKey,
  StorageNotFoundError,
  type StorageProvider,
} from '../../storage/storageProvider.ts';
import {
  isRecordIncomplete,
  type DocumentKindHint,
  type PipelineStageRecord,
} from '../../types/bhoomi.ts';
import { getDocumentQueue, type DocumentQueueLike } from '../queue/index.ts';
import {
  getDocumentById,
  getExtractionMetricsForRecordIds,
  getOcrResultByDocumentId,
  queryDocumentHistoryPage,
} from '../repositories/documentRepository.ts';
import { processSampleDocumentBatch } from '../sampleBatch.ts';

export async function processUploadedDocumentBatch(params: {
  files: Express.Multer.File[];
  languageHint: 'eng' | 'hin' | 'eng+hin';
  documentKindHint?: DocumentKindHint;
  userId: number;
  actorLabel: string;
  storage: StorageProvider;
  queue?: DocumentQueueLike;
}) {
  const documentKindHint = params.documentKindHint ?? DEFAULT_DOCUMENT_KIND_HINT;
  const queue = params.queue ?? getDocumentQueue({ storage: params.storage });
  const results = [];
  const documentIds: number[] = [];

  for (const file of params.files) {
    const uploadStart = Date.now();
    const check = await validateUploadedFile(
      file.originalname,
      file.mimetype,
      file.buffer ?? Buffer.alloc(0),
    );
    if (!check.valid || !check.documentType || !check.extension || !check.sanitizedOriginalName) {
      results.push({
        originalFilename: file.originalname,
        accepted: false,
        error: check.error || 'Unsupported file.',
      });
      continue;
    }

    const verifiedMime = check.detectedMimeType || 'application/octet-stream';
    const storedFilename = `${crypto.randomUUID()}${check.extension}`;
    try {
      const storageKey = originalStorageKey(storedFilename);
      await params.storage.put(storageKey, file.buffer, {
        contentType: verifiedMime,
      });
    } catch {
      results.push({
        originalFilename: file.originalname,
        accepted: false,
        error: 'Invalid storage path or upload failure.',
      });
      continue;
    }

    const uploadStage: PipelineStageRecord = attachDocumentKindHintToStages(
      [
        {
          stage: 'upload',
          label: 'Document Upload & File Validation',
          status: 'completed',
          durationMs: Math.max(1, Date.now() - uploadStart),
          summary: `Validated ${check.documentType} (${(file.buffer.byteLength / 1024).toFixed(1)} KB). Queued for background processing.`,
        },
      ],
      documentKindHint,
    )[0];

    const [docRow] = await db
      .insert(documents)
      .values({
        originalFilename: check.sanitizedOriginalName,
        storedFilename,
        mimeType: verifiedMime,
        fileSizeBytes: file.buffer.byteLength,
        documentType: check.documentType,
        languageHint: params.languageHint,
        uploadedByUserId: params.userId,
        processingStatus: 'queued',
        currentStage: 'upload',
        pipelineStages: [uploadStage],
      })
      .returning();

    await recordAuditLog({
      actorUserId: params.userId,
      actorLabel: params.actorLabel,
      action: 'document_uploaded',
      entityType: 'document',
      entityId: docRow.id,
      details: {
        filename: check.sanitizedOriginalName,
        documentType: check.documentType,
        documentKindHint,
        fileSizeBytes: file.buffer.byteLength,
        languageHint: params.languageHint,
      },
    });

    try {
      await queue.enqueueDocument({
        documentId: docRow.id,
        actorLabel: params.actorLabel,
        uploadedByUserId: params.userId,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to enqueue document for processing.';
      await db
        .update(documents)
        .set({
          processingStatus: 'failed',
          errorMessage: message,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, docRow.id));

      results.push({
        accepted: false,
        documentId: docRow.id,
        originalFilename: docRow.originalFilename,
        error: 'Failed to enqueue document for processing.',
        errorMessage: message,
      });
      continue;
    }

    documentIds.push(docRow.id);
    results.push({
      accepted: true,
      documentId: docRow.id,
      landRecordId: null,
      originalFilename: docRow.originalFilename,
      documentType: check.documentType,
      documentKindHint,
      mimeType: verifiedMime,
      fileSizeBytes: file.buffer.byteLength,
      uploadedAt: docRow.createdAt.toISOString(),
      status: 'queued',
      processingStatus: 'queued',
      stage: 'upload',
      currentStage: 'upload',
      pipelineStages: [uploadStage],
      ocrStatus: null,
      ocrEngine: null,
      ocrConfidence: null,
      extractionConfidence: null,
      extractedFieldCount: 0,
      overallConfidence: null,
      confidenceTier: null,
      isIncomplete: false,
      validationStatus: null,
      verificationStatus: null,
      errorMessage: null,
    });
  }

  const anyAccepted = results.some((r) => r.accepted);
  const firstError = results.find((r) => !r.accepted)?.error;
  return { anyAccepted, firstError, documentIds, results };
}

export async function getDocumentStatus(docId: number) {
  const doc = await getDocumentById(docId);
  if (!doc) {
    return null;
  }

  const ocrRow = await getOcrResultByDocumentId(docId);
  const [recordRow] = await db
    .select()
    .from(landRecords)
    .where(eq(landRecords.documentId, docId))
    .limit(1);

  const documentKindHint = resolveDocumentKindHint(doc.pipelineStages, doc.preprocessingMeta);
  const metricsMap = recordRow
    ? await getExtractionMetricsForRecordIds([recordRow.id])
    : new Map<number, { extractedFieldCount: number; extractionConfidence: number }>();
  const metrics = recordRow ? metricsMap.get(recordRow.id) : undefined;

  return {
    id: doc.id,
    documentId: doc.id,
    status: doc.processingStatus,
    processingStatus: doc.processingStatus,
    stage: doc.currentStage,
    currentStage: doc.currentStage,
    documentKindHint,
    errorMessage: stripOcrFailureTag(doc.errorMessage ?? ocrRow?.errorInfo),
    pipelineStages: Array.isArray(doc.pipelineStages) ? doc.pipelineStages : [],
    landRecordId: recordRow?.id ?? null,
    ocrStatus: ocrRow?.processingStatus ?? null,
    ocrEngine: ocrRow?.engine ?? null,
    ocrConfidence: ocrRow?.meanConfidence ?? null,
    extractionConfidence: recordRow ? (metrics?.extractionConfidence ?? 0) : null,
    extractedFieldCount: recordRow ? (metrics?.extractedFieldCount ?? 0) : 0,
    ocrFailureReason: parseOcrFailureReason(ocrRow?.errorInfo ?? doc.errorMessage, ocrRow?.processingStatus),
    ocrErrorInfo: stripOcrFailureTag(ocrRow?.errorInfo ?? doc.errorMessage),
    overallConfidence: recordRow?.overallConfidence ?? null,
    confidenceTier: recordRow?.confidenceTier ?? null,
    isIncomplete: recordRow ? isRecordIncomplete(recordRow, documentKindHint) : false,
    validationStatus: recordRow?.validationStatus ?? null,
    verificationStatus: recordRow?.verificationStatus ?? null,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export async function rerunFailedDocumentOcr(params: {
  docId: number;
  userId: number;
  actorLabel: string;
  storage: StorageProvider;
  tessdataDownloader?: TessdataDownloaderFn;
  ocrModeOverride?: 'hybrid_tiered' | 'local_only' | 'vision_first';
}): Promise<
  | {
      ok: true;
      result: Awaited<ReturnType<typeof rerunDocumentOcr>>;
    }
  | { ok: false; status: 404 | 409; error: string }
> {
  const doc = await getDocumentById(params.docId);
  if (!doc) {
    return { ok: false, status: 404, error: 'Document not found.' };
  }
  if (doc.processingStatus === 'processing') {
    return { ok: false, status: 409, error: 'Document is currently processing.' };
  }
  const ocrRow = await getOcrResultByDocumentId(params.docId);
  const canRerun =
    doc.processingStatus === 'failed' || ocrRow?.processingStatus === 'failed';
  if (!canRerun) {
    return {
      ok: false,
      status: 409,
      error: 'Re-run OCR is only available for documents whose processing or OCR failed.',
    };
  }

  const rawResult = await rerunDocumentOcr(params.docId, {
    storage: params.storage,
    actorUserId: params.userId,
    actorLabel: params.actorLabel,
    tessdataDownloader: params.tessdataDownloader,
    ocrModeOverride: params.ocrModeOverride,
  });

  return {
    ok: true,
    result: {
      ...rawResult,
      errorMessage: stripOcrFailureTag(rawResult.errorMessage),
    },
  };
}

export async function runSampleDocumentIntake(params: {
  userId: number;
  actorLabel: string;
  storage: StorageProvider;
}) {
  return processSampleDocumentBatch(params);
}

export async function getFormattedDocumentHistory(params?: {
  search?: string;
  status?: string;
  documentType?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}) {
  const page = Math.max(1, Math.trunc(params?.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.trunc(params?.pageSize || 20)));
  const search = params?.search?.trim() ?? '';
  const status = params?.status?.trim() ?? 'all';
  const documentType = params?.documentType?.trim() ?? 'all';
  const sortBy = params?.sortBy ?? 'createdAt';
  const sortDir = params?.sortDir === 'asc' ? 'asc' : 'desc';

  const { total, rows, extractionMetricsMap } = await queryDocumentHistoryPage({
    search,
    status,
    documentType,
    sortBy,
    sortDir,
    page,
    pageSize,
  });

  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    documents: rows.map((r) => {
      const documentKindHint = resolveDocumentKindHint(
        r.document.pipelineStages,
        r.document.preprocessingMeta,
      );
      const metrics = r.record ? extractionMetricsMap.get(r.record.id) : undefined;
      return {
        id: r.document.id,
        originalFilename: r.document.originalFilename,
        mimeType: r.document.mimeType,
        fileSizeBytes: r.document.fileSizeBytes,
        documentType: r.document.documentType,
        documentKindHint,
        languageHint: r.document.languageHint,
        processingStatus: r.document.processingStatus,
        currentStage: r.document.currentStage,
        hasProcessedImage: Boolean(r.document.processedFilename),
        pipelineStages: r.document.pipelineStages,
        errorMessage: stripOcrFailureTag(r.document.errorMessage ?? r.ocr?.errorInfo),
        uploadedByName: r.uploaderName ?? 'System',
        createdAt: r.document.createdAt.toISOString(),
        ocrStatus: r.ocr?.processingStatus ?? null,
        ocrEngine: r.ocr?.engine ?? null,
        ocrConfidence: r.ocr?.meanConfidence ?? null,
        extractionConfidence: r.record ? (metrics?.extractionConfidence ?? 0) : null,
        extractedFieldCount: r.record ? (metrics?.extractedFieldCount ?? 0) : 0,
        ocrFailureReason: parseOcrFailureReason(r.ocr?.errorInfo ?? r.document.errorMessage, r.ocr?.processingStatus),
        ocrErrorInfo: stripOcrFailureTag(r.ocr?.errorInfo ?? r.document.errorMessage),
        ocrTimeMs: r.ocr?.processingTimeMs ?? null,
        landRecordId: r.record?.id ?? null,
        verificationStatus: r.record?.verificationStatus ?? null,
        validationStatus: r.record?.validationStatus ?? null,
        overallConfidence: r.record?.overallConfidence ?? null,
        confidenceTier: r.record?.confidenceTier ?? null,
        isIncomplete: r.record ? isRecordIncomplete(r.record, documentKindHint) : false,
      };
    }),
  };
}

export async function openProtectedDocumentStream(params: {
  docId: number;
  variant: 'original' | 'processed';
  storage: StorageProvider;
}): Promise<
  | {
      ok: true;
      stream: Readable;
      contentType: string;
      originalFilename: string;
    }
  | { ok: false; status: 400 | 404; error: string }
> {
  const doc = await getDocumentById(params.docId);
  if (!doc) {
    return { ok: false, status: 404, error: 'Document not found.' };
  }

  const targetFilename =
    params.variant === 'processed' ? doc.processedFilename : doc.storedFilename;
  if (!targetFilename) {
    return {
      ok: false,
      status: 404,
      error: 'Processed image variant is not available for this document.',
    };
  }

  let storageKey: string;
  try {
    storageKey =
      params.variant === 'processed'
        ? processedStorageKey(targetFilename)
        : originalStorageKey(targetFilename);
  } catch {
    return { ok: false, status: 400, error: 'Invalid document file path.' };
  }

  try {
    const stream = await params.storage.getStream(storageKey);
    return {
      ok: true,
      stream,
      contentType:
        params.variant === 'processed'
          ? 'image/png'
          : doc.mimeType || 'application/octet-stream',
      originalFilename: doc.originalFilename,
    };
  } catch (error) {
    if (error instanceof StorageNotFoundError) {
      return { ok: false, status: 404, error: 'Stored document file could not be read.' };
    }
    throw error;
  }
}
