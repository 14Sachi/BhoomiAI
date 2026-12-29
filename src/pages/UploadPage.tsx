import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  FilePlus2,
  FileText,
  Image as ImageIcon,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  ConfidenceText,
  OcrNoticeText,
  PipelineStageProgress,
  ValidationStatusText,
  VerificationStatusText,
  formatBytes,
  formatDateTime,
} from '../components/StatusText.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import { bhoomiApi } from '../services/api.ts';
import type { DocumentKindHint, OcrRoutingMode } from '../types/bhoomi.ts';

const ALLOWED_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff', '.pdf', '.docx', '.txt'];
const MAX_SIZE_BYTES = 15 * 1024 * 1024;
const MAX_FILES = 5;

interface QueuedFile {
  id: string;
  file: File;
  previewUrl: string | null;
  validationError: string | null;
}

export function UploadPage() {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [queued, setQueued] = useState<QueuedFile[]>([]);
  const [languageHint, setLanguageHint] = useState<'eng' | 'hin' | 'eng+hin'>('eng+hin');
  const [documentKind, setDocumentKind] = useState<DocumentKindHint>('land_record_extract');
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [loadingSamples, setLoadingSamples] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Array<Record<string, any>>>([]);
  const [sampleNotice, setSampleNotice] = useState<string | null>(null);
  const [activeOcrMode, setActiveOcrMode] = useState<{
    mode: OcrRoutingMode;
    threshold: number;
  }>({ mode: 'hybrid_tiered', threshold: 78 });

  useEffect(() => {
    let active = true;
    bhoomiApi
      .getSettings()
      .then((res) => {
        if (!active) return;
        setActiveOcrMode({
          mode: res.settings.ocrMode,
          threshold: res.settings.localEscalationConfidenceThreshold,
        });
      })
      .catch(() => {
        // fallback to default label
      });
    return () => {
      active = false;
    };
  }, []);

  const pollTimerRef = useRef<number | null>(null);
  const pollDelayRef = useRef<number>(1000);
  const hasActiveJobs = results.some(
    (item) =>
      item.accepted &&
      typeof item.documentId === 'number' &&
      (item.processingStatus === 'queued' || item.processingStatus === 'processing'),
  );

  useEffect(() => {
    if (!hasActiveJobs) {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      pollDelayRef.current = 1000;
      return;
    }

    let cancelled = false;
    const scheduleNext = (delayMs: number) => {
      pollTimerRef.current = window.setTimeout(async () => {
        if (cancelled) return;
        const activeIds = results
          .filter(
            (item) =>
              item.accepted &&
              typeof item.documentId === 'number' &&
              (item.processingStatus === 'queued' || item.processingStatus === 'processing'),
          )
          .map((item) => item.documentId as number);

        if (activeIds.length === 0) return;

        try {
          const updates = await Promise.all(
            activeIds.map(async (id) => {
              try {
                return await bhoomiApi.getDocumentStatus(id);
              } catch {
                return null;
              }
            }),
          );
          if (cancelled) return;

          const byId = new Map(
            updates.filter((u): u is NonNullable<typeof u> => u !== null).map((u) => [u.documentId, u]),
          );

          if (byId.size > 0) {
            setResults((prev) =>
              prev.map((item) => {
                const status = typeof item.documentId === 'number' ? byId.get(item.documentId) : undefined;
                if (!status) return item;
                return {
                  ...item,
                  status: status.status,
                  processingStatus: status.processingStatus,
                  stage: status.stage,
                  currentStage: status.currentStage,
                  pipelineStages: status.pipelineStages,
                  landRecordId: status.landRecordId,
                  ocrStatus: status.ocrStatus,
                  ocrEngine: status.ocrEngine,
                  ocrConfidence: status.ocrConfidence,
                  extractionConfidence: status.extractionConfidence,
                  extractedFieldCount: status.extractedFieldCount,
                  documentKindHint: status.documentKindHint,
                  overallConfidence: status.overallConfidence,
                  confidenceTier: status.confidenceTier,
                  isIncomplete: status.isIncomplete,
                  validationStatus: status.validationStatus,
                  verificationStatus: status.verificationStatus,
                  ocrFailureReason: status.ocrFailureReason,
                  ocrErrorInfo: status.ocrErrorInfo,
                  errorMessage: status.errorMessage,
                };
              }),
            );
          }

          const stillActive = Array.from(byId.values()).some(
            (u) => u.processingStatus === 'queued' || u.processingStatus === 'processing',
          );
          if (stillActive && !cancelled) {
            const nextDelay = Math.min(8000, Math.round(delayMs * 1.5));
            pollDelayRef.current = nextDelay;
            scheduleNext(nextDelay);
          }
        } catch {
          if (!cancelled) {
            const nextDelay = Math.min(8000, Math.round(delayMs * 1.5));
            pollDelayRef.current = nextDelay;
            scheduleNext(nextDelay);
          }
        }
      }, delayMs);
    };

    scheduleNext(pollDelayRef.current);

    return () => {
      cancelled = true;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [hasActiveJobs, results]);

  const validateClientFile = (file: File): string | null => {
    const ext = file.name.includes('.') ? `.${file.name.split('.').pop()?.toLowerCase()}` : '';
    if (!ALLOWED_EXTS.includes(ext)) {
      return `Unsupported format "${ext || 'unknown'}". Allowed: JPG, JPEG, PNG, WEBP, BMP, TIFF, PDF, DOCX, TXT.`;
    }
    if (file.size === 0) return 'File is empty (0 bytes).';
    if (file.size > MAX_SIZE_BYTES) return 'File exceeds 15 MB limit.';
    return null;
  };

  const addFiles = (fileList: FileList | null) => {
    if (!fileList) return;
    setError(null);
    const incoming = Array.from(fileList);
    const next: QueuedFile[] = [];

    for (const file of incoming) {
      if (queued.length + next.length >= MAX_FILES) {
        setError(`Maximum ${MAX_FILES} documents can be processed per upload batch.`);
        break;
      }
      const validationError = validateClientFile(file);
      const isImage = file.type.startsWith('image/');
      next.push({
        id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`,
        file,
        previewUrl: isImage && !validationError ? URL.createObjectURL(file) : null,
        validationError,
      });
    }

    setQueued((prev) => [...prev, ...next]);
  };

  const removeQueued = (id: string) => {
    setQueued((prev) => {
      const target = prev.find((q) => q.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((q) => q.id !== id);
    });
  };

  const validFiles = queued.filter((q) => !q.validationError);

  const handleUpload = async () => {
    if (validFiles.length === 0) {
      setError('Select at least one valid supported document to process.');
      return;
    }
    setUploading(true);
    setProgress(10);
    setError(null);
    setSampleNotice(null);

    try {
      const res = await bhoomiApi.uploadDocuments(
        validFiles.map((q) => q.file),
        languageHint,
        (pct) => setProgress(Math.max(10, Math.min(95, pct))),
        documentKind,
      );
      setProgress(100);
      pollDelayRef.current = 1000;
      setResults(res.results);
      const acceptedCount = res.results.filter((r) => r.accepted).length;
      if (acceptedCount > 0) {
        setSampleNotice(t('upload.queuedNotice', { count: acceptedCount }));
      }
      for (const q of queued) {
        if (q.previewUrl) URL.revokeObjectURL(q.previewUrl);
      }
      setQueued([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload and processing failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleLoadSamples = async () => {
    setLoadingSamples(true);
    setError(null);
    setSampleNotice(null);
    try {
      const res = await bhoomiApi.loadSampleBatch();
      setSampleNotice(
        `Processed ${res.count} realistic sample documents (English Form 7/12, Hindi खतौनी, missing fields, malformed area, duplicate survey, and scanned PNG) through the live pipeline.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process sample documents.');
    } finally {
      setLoadingSamples(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F1D2B]">{t('upload.title')}</h2>
          <p className="text-sm text-[#4B5B6B] mt-0.5">{t('upload.subtitle')}</p>
        </div>
        <button
          type="button"
          disabled={loadingSamples || uploading}
          onClick={handleLoadSamples}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#14533C] bg-white border border-[#14533C] hover:bg-[#EBF3EF] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{loadingSamples ? t('upload.loadingSamples') : t('upload.loadSamples')}</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B] flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {sampleNotice && (
        <div
          role="status"
          className="p-3.5 rounded-md bg-[#F0FDF4] border border-[#BBF7D0] text-sm text-[#166534] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
        >
          <span className="flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{sampleNotice}</span>
          </span>
          <Link to="/verification" className="text-xs font-semibold underline whitespace-nowrap">
            {t('common.reviewQueueBtn')}
          </Link>
        </div>
      )}

      {/* Upload Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-[#DCE3E0] rounded-lg p-6 space-y-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              addFiles(e.dataTransfer.files);
            }}
            className={`border-2 border-dashed rounded-lg p-8 text-center transition-colors ${
              isDragging
                ? 'border-[#14533C] bg-[#EBF3EF]/60'
                : 'border-[#CBD5E1] bg-[#FAFBFB] hover:border-[#94A3B8]'
            }`}
          >
            <Upload className="w-8 h-8 text-[#14533C] mx-auto" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-[#0F1D2B]">
              {t('upload.dropzoneTitle')}
            </p>
            <p className="mt-1 text-xs text-[#4B5B6B]">{t('upload.dropzoneHelp')}</p>
            <div className="mt-4">
              <label htmlFor="document-file-input" className="sr-only">
                {t('upload.fileInputLabel')}
              </label>
              <input
                ref={inputRef}
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.webp,.bmp,.tif,.tiff,.pdf,.docx,.txt"
                onChange={(e) => {
                  addFiles(e.target.files);
                  e.target.value = '';
                }}
                className="sr-only"
                id="document-file-input"
              />
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="px-4 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors whitespace-nowrap"
              >
                {t('upload.dropzoneBrowse')}
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pt-2 border-t border-[#E5EAE8]">
            <div className="flex flex-wrap items-end gap-4">
              <div>
                <label
                  htmlFor="ocr-language-select"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  {t('upload.languageLabel')}
                </label>
                <select
                  id="ocr-language-select"
                  value={languageHint}
                  onChange={(e) => setLanguageHint(e.target.value as 'eng' | 'hin' | 'eng+hin')}
                  className="px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
                >
                  <option value="eng+hin">{t('upload.langBilingual')}</option>
                  <option value="eng">{t('upload.langEnglish')}</option>
                  <option value="hin">{t('upload.langHindi')}</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="document-kind-select"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  {t('upload.documentKindLabel')}
                </label>
                <select
                  id="document-kind-select"
                  value={documentKind}
                  onChange={(e) => setDocumentKind(e.target.value as DocumentKindHint)}
                  className="px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
                >
                  <option value="land_record_extract">{t('upload.kindExtract')}</option>
                  <option value="sale_deed">{t('upload.kindSaleDeed')}</option>
                </select>
              </div>
            </div>

            <button
              type="button"
              disabled={uploading || validFiles.length === 0}
              onClick={handleUpload}
              className="px-5 py-2.5 text-sm font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {uploading
                ? t('upload.uploading', { percent: progress })
                : `${t('upload.runPipeline')}${validFiles.length > 0 ? ` (${validFiles.length})` : ''}`}
            </button>
          </div>

          {uploading && (
            <div className="space-y-1.5" aria-live="polite">
              <div className="flex items-center justify-between text-xs text-[#4B5B6B]">
                <span>{t('upload.uploading', { percent: progress })}</span>
                <span className="font-mono tabular-nums">{progress}%</span>
              </div>
              <div
                role="progressbar"
                aria-label="Document upload and pipeline progress"
                aria-valuenow={progress}
                aria-valuemin={0}
                aria-valuemax={100}
                className="w-full h-2 bg-[#E5EAE8] rounded-full overflow-hidden"
              >
                <div
                  className="h-full bg-[#14533C] transition-all duration-200"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          {queued.length > 0 && (
            <div className="pt-2 border-t border-[#E5EAE8]">
              <h3 className="text-xs font-semibold text-[#334155] mb-2">
                {t('upload.queuedFiles', { count: queued.length })}
              </h3>
              <ul className="divide-y divide-[#E5EAE8]">
                {queued.map((item) => (
                  <li key={item.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={`Preview of ${item.file.name}`}
                          className="w-11 h-11 rounded object-cover border border-[#DCE3E0] shrink-0"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded bg-[#F1F5F3] border border-[#DCE3E0] flex items-center justify-center shrink-0">
                          {item.file.type.startsWith('image/') ? (
                            <ImageIcon className="w-5 h-5 text-[#4B5B6B]" aria-hidden="true" />
                          ) : (
                            <FileText className="w-5 h-5 text-[#4B5B6B]" aria-hidden="true" />
                          )}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#0F1D2B] truncate">
                          {item.file.name}
                        </p>
                        <p className="text-xs text-[#4B5B6B] font-mono tabular-nums">
                          {formatBytes(item.file.size)} · {item.file.type || 'document'}
                        </p>
                        {item.validationError && (
                          <p className="text-xs text-[#B91C1C] mt-0.5">{item.validationError}</p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeQueued(item.id)}
                      aria-label={t('upload.removeFile', { filename: item.file.name })}
                      className="p-2 text-[#4B5B6B] hover:text-[#B91C1C] rounded-md"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Right Pipeline Policy & Limitations Notice */}
        <aside className="bg-white border border-[#DCE3E0] rounded-lg p-5 space-y-4 text-xs text-[#4B5B6B] leading-relaxed">
          <h3 className="text-sm font-semibold text-[#0F1D2B]">Processing Guarantees</h3>
          <div className="p-3 rounded-md bg-[#FAFBFB] border border-[#E5EAE8]">
            <p className="text-[11px] font-medium uppercase tracking-wide text-[#4B5B6B]">
              Active OCR Routing Mode
            </p>
            <p className="mt-1 text-xs font-semibold text-[#14533C]">
              {activeOcrMode.mode === 'hybrid_tiered'
                ? `Hybrid Tiered (Local first · escalate < ${activeOcrMode.threshold}%)`
                : activeOcrMode.mode === 'local_only'
                  ? 'Local Offline Only (Zero external API calls)'
                  : 'Vision-First (Direct multimodal OCR)'}
            </p>
          </div>
          <div className="space-y-3">
            <div>
              <p className="font-semibold text-[#0F1D2B]">Clear &amp; Unclear Image Restoration</p>
              <p className="mt-0.5">
                Every uploaded file is archived untouched. Scans are assessed for blur, contrast,
                resolution, and skew, restored via adaptive upscaling and percentile ink recovery,
                and routed through local Tesseract WASM first or escalated to bilingual multimodal
                OCR.
              </p>
            </div>
            <div className="pt-3 border-t border-[#E5EAE8]">
              <p className="font-semibold text-[#0F1D2B]">Digital &amp; Scanned PDFs</p>
              <p className="mt-0.5">
                PDFs with embedded text are parsed directly via PDF.js. Scanned PDFs are rasterized
                at 300 DPI (up to 5 pages), restored, and processed through bilingual OCR.
              </p>
            </div>
            <div className="pt-3 border-t border-[#E5EAE8]">
              <p className="font-semibold text-[#0F1D2B]">Word DOCX &amp; Zero Fabrication</p>
              <p className="mt-0.5">
                DOCX uploads extract both typed text and embedded images. Fields absent from a page
                are marked Not Found and routed for officer verification rather than guessed.
              </p>
            </div>
          </div>
        </aside>
      </div>

      {/* Post-Upload Results Table */}
      {results.length > 0 && (
        <section className="bg-white border border-[#DCE3E0] rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E5EAE8]">
            <h3 className="text-sm font-semibold text-[#0F1D2B]">{t('upload.resultsTitle')}</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E5EAE8] bg-[#FAFBFB] text-xs font-medium text-[#4B5B6B]">
                  <th className="py-3 px-4">{t('detail.originalFilename')}</th>
                  <th className="py-3 px-4">{t('detail.fileTypeSize')}</th>
                  <th className="py-3 px-4">{t('history.colUploaded')}</th>
                  <th className="py-3 px-4">{t('history.colOcr')}</th>
                  <th className="py-3 px-4">{t('queue.colConfidence')}</th>
                  <th className="py-3 px-4">{t('queue.colValidation')}</th>
                  <th className="py-3 px-4">{t('queue.colStatus')}</th>
                  <th className="py-3 px-4 text-right">{t('queue.colAction')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAE8]">
                {results.map((item, idx) => (
                  <tr key={`${item.originalFilename}-${idx}`} className="hover:bg-[#FAFBFB]">
                    <td className="py-3 px-4 font-medium text-[#0F1D2B]">
                      {item.originalFilename}
                      {item.accepted &&
                      (item.ocrFailureReason || item.ocrStatus || item.ocrErrorInfo) ? (
                        <OcrNoticeText
                          failureReason={item.ocrFailureReason}
                          errorInfo={item.ocrErrorInfo ?? item.errorMessage}
                          ocrStatus={item.ocrStatus}
                          processingStatus={item.processingStatus}
                        />
                      ) : item.errorMessage ? (
                        <p className="text-xs text-[#B91C1C] font-normal mt-0.5">
                          {item.errorMessage}
                        </p>
                      ) : null}
                    </td>
                    <td className="py-3 px-4 text-xs text-[#4B5B6B] font-mono tabular-nums whitespace-nowrap">
                      {item.accepted
                        ? `${item.documentType} · ${formatBytes(item.fileSizeBytes)}`
                        : t('status.rejected')}
                    </td>
                    <td className="py-3 px-4 text-xs text-[#4B5B6B] font-mono tabular-nums whitespace-nowrap">
                      {item.uploadedAt ? formatDateTime(item.uploadedAt) : '—'}
                    </td>
                    <td className="py-3 px-4 text-xs text-[#334155] whitespace-nowrap">
                      {item.accepted ? (
                        item.processingStatus === 'queued' || item.processingStatus === 'processing' ? (
                          <PipelineStageProgress
                            status={item.processingStatus}
                            stage={item.currentStage || item.stage}
                          />
                        ) : item.ocrStatus ? (
                          <div className="space-y-1">
                            <div>{`${item.ocrStatus} (${item.ocrEngine || 'none'})`}</div>
                            <PipelineStageProgress
                              status={item.processingStatus}
                              stage={item.currentStage || item.stage}
                            />
                          </div>
                        ) : (
                          <PipelineStageProgress
                            status={item.processingStatus}
                            stage={item.currentStage || item.stage}
                          />
                        )
                      ) : (
                        item.error || 'Unsupported'
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {item.accepted &&
                      (item.processingStatus === 'failed' ||
                        item.ocrStatus === 'failed' ||
                        (item.overallConfidence !== null &&
                          item.overallConfidence !== undefined)) ? (
                        <ConfidenceText
                          score={item.overallConfidence ?? 0}
                          tier={item.confidenceTier ?? undefined}
                          isIncomplete={Boolean(item.isIncomplete)}
                          ocrConfidence={item.ocrConfidence}
                          extractionConfidence={item.extractionConfidence}
                          extractedFieldCount={item.extractedFieldCount}
                          ocrStatus={item.ocrStatus}
                          processingStatus={item.processingStatus}
                          failureReason={item.ocrFailureReason}
                          errorInfo={item.ocrErrorInfo ?? item.errorMessage}
                        />
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {item.accepted && item.validationStatus ? (
                        <ValidationStatusText status={item.validationStatus} />
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {item.accepted && item.verificationStatus ? (
                        <VerificationStatusText status={item.verificationStatus} />
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      {item.landRecordId ? (
                        <Link
                          to={`/verification/${item.landRecordId}`}
                          className="text-xs font-medium text-[#14533C] hover:underline"
                        >
                          {t('upload.openWorkspace')}
                        </Link>
                      ) : (
                        <span className="text-xs text-[#526271]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
