/**
 * BhoomiAI - Background OCR Worker Queue
 * Asynchronous job queue with concurrency limits, retry logic, timeout protection,
 * and status polling. OCR does not block the upload HTTP request.
 */

import { LandRecord, OCRPageMode, PreprocessingProfile, SupportedLanguage } from '../../types/index.ts';
import { imageSanitizer } from '../image/imageSanitizer.ts';
import { multiPsmProcessor } from '../ocr/ocrEngine.ts';
import { recordStore } from '../storage/recordStore.ts';

export type JobStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface OCRJob {
  jobId: string;
  documentId: string;
  recordId: string;
  documentName: string;
  fileBuffer: Buffer;
  mimeType: string;
  fileHashSha256: string;
  fileSizeBytes: number;
  uploadedBy: string;
  status: JobStatus;
  retryCount: number;
  maxRetries: number;
  languageHint?: SupportedLanguage;
  overridePsm?: OCRPageMode;
  forceProfile?: PreprocessingProfile;
  error?: string;
  startedAt?: string;
  completedAt?: string;
  createdAt: string;
}

export class OcrWorkerQueue {
  private queue: OCRJob[] = [];
  private activeJobsCount = 0;
  private maxConcurrency = 2; // Hard concurrency limit for predictable server resources
  private jobTimeoutMs = 30000; // 30s timeout
  private jobsById: Map<string, OCRJob> = new Map();

  /**
   * Enqueues an uploaded document for background OCR extraction.
   * Performs image sanitization (EXIF stripping, decompression bomb check) before queuing.
   */
  public enqueue(
    documentName: string,
    fileBuffer: Buffer,
    mimeType: string,
    uploadedBy: string,
    options: {
      languageHint?: SupportedLanguage;
      overridePsm?: OCRPageMode;
      forceProfile?: PreprocessingProfile;
    } = {}
  ): { jobId: string; documentId: string; recordId: string } {
    const timestamp = Date.now().toString(36);
    const jobId = `job-${timestamp}-${Math.random().toString(36).slice(2, 6)}`;
    const documentId = `doc-${timestamp}`;
    const recordId = `rec-${timestamp}`;

    // Security sanitization: strip EXIF/GPS metadata and check dimensions against decompression bombs
    const sanitization = imageSanitizer.sanitizeImage(fileBuffer, documentName, mimeType);
    const cleanBuffer = sanitization.sanitizedBuffer;
    const cleanFileName = sanitization.safeFileName;

    // Encrypt and store document file at rest
    recordStore.saveDocumentFile(documentId, cleanBuffer, mimeType);

    const job: OCRJob = {
      jobId,
      documentId,
      recordId,
      documentName: cleanFileName,
      fileBuffer: cleanBuffer,
      mimeType,
      fileHashSha256: '', // populated during save
      fileSizeBytes: cleanBuffer.length,
      uploadedBy,
      status: 'QUEUED',
      retryCount: 0,
      maxRetries: 2,
      languageHint: options.languageHint || 'bilingual',
      overridePsm: options.overridePsm,
      forceProfile: options.forceProfile,
      createdAt: new Date().toISOString(),
    };

    this.queue.push(job);
    this.jobsById.set(jobId, job);

    // If EXIF metadata was stripped, append audit record
    if (sanitization.exifStripped) {
      setTimeout(async () => {
        await recordStore.appendAuditEvent(
          'EXIF_METADATA_STRIPPED',
          uploadedBy,
          uploadedBy,
          'operator',
          {
            originalFileName: documentName,
            fieldsRemoved: sanitization.metadataFieldsRemoved,
            reason: 'DPDP Act Citizen Privacy & Location Protection Policy',
          },
          recordId
        );
      }, 5);
    }

    // Trigger queue processing tick
    setTimeout(() => this.processNext(), 10);

    return { jobId, documentId, recordId };
  }

  public getJob(jobId: string): OCRJob | undefined {
    return this.jobsById.get(jobId);
  }

  private async processNext(): Promise<void> {
    if (this.activeJobsCount >= this.maxConcurrency) {
      return;
    }

    const nextJob = this.queue.find((j) => j.status === 'QUEUED');
    if (!nextJob) {
      return;
    }

    nextJob.status = 'PROCESSING';
    nextJob.startedAt = new Date().toISOString();
    this.activeJobsCount++;

    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('OCR processing timed out (30s limit exceeded)')), this.jobTimeoutMs)
    );

    try {
      const executionPromise = (async () => {
        // Run multi-PSM processor with local quality analysis
        const result = await multiPsmProcessor.processDocument(nextJob.fileBuffer, {
          overridePsm: nextJob.overridePsm,
          languageHint: nextJob.languageHint,
          forceProfile: nextJob.forceProfile,
        });

        // Construct initial LandRecord
        const record: LandRecord = {
          id: nextJob.recordId,
          documentId: nextJob.documentId,
          documentName: nextJob.documentName,
          fileHashSha256: nextJob.fileHashSha256 || 'hash_pending',
          mimeType: nextJob.mimeType,
          fileSizeBytes: nextJob.fileSizeBytes,
          language: nextJob.languageHint || result.qualityAssessment.detectedLanguage || 'bilingual',
          ocrModeUsed: result.bestPsm,
          preprocessingProfile: result.profileUsed,
          skewAngleDetected: result.skewAngle,
          qualityAssessment: result.qualityAssessment,
          status: 'PENDING_REVIEW', // Every record requires human verification in pilot!
          fields: result.fields,
          rawOcrText: result.rawText,
          ocrWordBoxes: result.wordBoxes,
          uploadedBy: nextJob.uploadedBy,
          uploadedAt: nextJob.createdAt,
          containsHandwritingFlag: result.handwritingDetected,
          handwritingNote: result.handwritingDetected
            ? 'Handwriting detected or unmeasured; per safety policy: handwriting not supported; routed to manual verification.'
            : undefined,
          reconciliationStatus: 'NOT_RUN',
        };

        await recordStore.saveRecord(record);

        // Append audit events
        await recordStore.appendAuditEvent(
          'DOCUMENT_UPLOADED',
          nextJob.uploadedBy,
          nextJob.uploadedBy,
          'operator',
          { documentName: nextJob.documentName, fileSizeBytes: nextJob.fileSizeBytes },
          record.id
        );

        // If image clarity is low/degraded, record specific security audit alert
        if (result.qualityAssessment.isLowClarity) {
          await recordStore.appendAuditEvent(
            'LOW_CLARITY_DOCUMENT_FLAGGED',
            'background-worker',
            'system@bhoomi.gov.in',
            'operator',
            {
              clarityStatus: result.qualityAssessment.clarityStatus,
              qualityScore: result.qualityAssessment.qualityScore,
              sharpnessScore: result.qualityAssessment.sharpnessScore,
              contrastScore: result.qualityAssessment.contrastScore,
              skewDegrees: result.qualityAssessment.skewDegrees,
              suggestedAction: result.qualityAssessment.suggestedAction,
              warnings: result.qualityAssessment.warnings,
            },
            record.id
          );
        }

        await recordStore.appendAuditEvent(
          'OCR_PROCESSING_COMPLETED',
          'background-worker',
          'system@bhoomi.gov.in',
          'operator',
          {
            bestPsm: result.bestPsm,
            profileUsed: result.profileUsed,
            extractedCount: result.extractedFieldCount,
            confidence: result.averageConfidence,
            clarityStatus: result.qualityAssessment.clarityStatus,
            trials: result.psmTrials,
          },
          record.id
        );

        nextJob.status = 'COMPLETED';
        nextJob.completedAt = new Date().toISOString();
      })();

      await Promise.race([executionPromise, timeoutPromise]);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (nextJob.retryCount < nextJob.maxRetries) {
        nextJob.retryCount++;
        nextJob.status = 'QUEUED';
        console.warn(`[OCR Queue] Job ${nextJob.jobId} failed (${errMsg}), retry #${nextJob.retryCount}`);
      } else {
        nextJob.status = 'FAILED';
        nextJob.error = errMsg;
        nextJob.completedAt = new Date().toISOString();
        console.error(`[OCR Queue] Job ${nextJob.jobId} permanently failed: ${errMsg}`);
      }
    } finally {
      this.activeJobsCount--;
      // Process next available item
      setTimeout(() => this.processNext(), 10);
    }
  }
}

export const ocrWorkerQueue = new OcrWorkerQueue();
