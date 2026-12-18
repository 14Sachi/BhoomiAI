import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import { validateUploadedFile } from '../../pipeline/fileValidator.ts';
import { orchestrateDocumentProcessing } from '../../pipeline/orchestrator.ts';
import {
  originalStorageKey,
  processedStorageKey,
  StorageNotFoundError,
  type StorageProvider,
} from '../../storage/storageProvider.ts';
import { isRecordIncomplete } from '../../types/bhoomi.ts';
import {
  getDocumentById,
  getLandRecordById,
  getOcrResultByDocumentId,
  queryDocumentHistoryPage,
} from '../repositories/documentRepository.ts';
import { processSampleDocumentBatch } from '../sampleBatch.ts';

export async function processUploadedDocumentBatch(params: {
  files: Express.Multer.File[];
  languageHint: 'eng' | 'hin' | 'eng+hin';
  userId: number;
  actorLabel: string;
  storage: StorageProvider;
}) {
  const results = [];

  for (const file of params.files) {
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
    let storageKey: string;
    try {
      storageKey = originalStorageKey(storedFilename);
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

    const processed = await orchestrateDocumentProcessing({
      originalFilename: check.sanitizedOriginalName,
      storedFilename,
      mimeType: verifiedMime,
      fileSizeBytes: file.buffer.byteLength,
      documentType: check.documentType,
      languageHint: params.languageHint,
      uploadedByUserId: params.userId,
      actorLabel: params.actorLabel,
      storage: params.storage,
    });

    const docRow = await getDocumentById(processed.documentId);
    const ocrRow = await getOcrResultByDocumentId(processed.documentId);
    const recordRow = processed.landRecordId
      ? await getLandRecordById(processed.landRecordId)
      : null;

    results.push({
      accepted: true,
      documentId: processed.documentId,
      landRecordId: processed.landRecordId,
      originalFilename: docRow?.originalFilename ?? check.sanitizedOriginalName,
      documentType: check.documentType,
      mimeType: verifiedMime,
      fileSizeBytes: file.buffer.byteLength,
      uploadedAt: docRow?.createdAt.toISOString() ?? new Date().toISOString(),
      processingStatus: processed.processingStatus,
      ocrStatus: ocrRow?.processingStatus ?? 'failed',
      ocrEngine: ocrRow?.engine ?? 'none',
      ocrConfidence: ocrRow?.meanConfidence ?? 0,
      overallConfidence: recordRow?.overallConfidence ?? 0,
      confidenceTier: recordRow?.confidenceTier ?? 'low',
      isIncomplete: recordRow ? isRecordIncomplete(recordRow) : true,
      validationStatus: recordRow?.validationStatus ?? 'failed',
      verificationStatus: recordRow?.verificationStatus ?? 'pending_verification',
      errorMessage: processed.errorMessage ?? ocrRow?.errorInfo ?? null,
    });
  }

  const anyAccepted = results.some((r) => r.accepted);
  const firstError = results.find((r) => !r.accepted)?.error;
  return { anyAccepted, firstError, results };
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

  const { total, rows } = await queryDocumentHistoryPage({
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
    documents: rows.map((r) => ({
      id: r.document.id,
      originalFilename: r.document.originalFilename,
      mimeType: r.document.mimeType,
      fileSizeBytes: r.document.fileSizeBytes,
      documentType: r.document.documentType,
      languageHint: r.document.languageHint,
      processingStatus: r.document.processingStatus,
      currentStage: r.document.currentStage,
      hasProcessedImage: Boolean(r.document.processedFilename),
      pipelineStages: r.document.pipelineStages,
      errorMessage: r.document.errorMessage,
      uploadedByName: r.uploaderName ?? 'System',
      createdAt: r.document.createdAt.toISOString(),
      ocrStatus: r.ocr?.processingStatus ?? null,
      ocrEngine: r.ocr?.engine ?? null,
      ocrConfidence: r.ocr?.meanConfidence ?? null,
      ocrTimeMs: r.ocr?.processingTimeMs ?? null,
      landRecordId: r.record?.id ?? null,
      verificationStatus: r.record?.verificationStatus ?? null,
      validationStatus: r.record?.validationStatus ?? null,
      overallConfidence: r.record?.overallConfidence ?? null,
      confidenceTier: r.record?.confidenceTier ?? null,
      isIncomplete: r.record ? isRecordIncomplete(r.record) : false,
    })),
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
