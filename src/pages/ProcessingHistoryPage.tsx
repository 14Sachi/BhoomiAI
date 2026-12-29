import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, RefreshCw, Search } from 'lucide-react';
import {
  ConfidenceText,
  OcrNoticeText,
  PipelineStageProgress,
  ValidationStatusText,
  VerificationStatusText,
  formatBytes,
  formatDateTime,
} from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import { bhoomiApi } from '../services/api.ts';
import type { ConfidenceTier, OcrFailureReason } from '../types/bhoomi.ts';

type HistoryDocItem = {
  id: number;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  documentType: string;
  languageHint: string;
  processingStatus: string;
  currentStage: string;
  hasProcessedImage: boolean;
  errorMessage: string | null;
  uploadedByName: string;
  createdAt: string;
  ocrStatus: string | null;
  ocrEngine: string | null;
  ocrConfidence: number | null;
  extractionConfidence?: number | null;
  extractedFieldCount?: number | null;
  ocrFailureReason?: OcrFailureReason | null;
  ocrErrorInfo?: string | null;
  ocrTimeMs: number | null;
  landRecordId: number | null;
  verificationStatus: string | null;
  validationStatus: string | null;
  overallConfidence: number | null;
  confidenceTier: ConfidenceTier | null;
  isIncomplete: boolean;
};

export function ProcessingHistoryPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const canRerunOcr = user?.role === 'administrator' || user?.role === 'officer';
  const [docs, setDocs] = useState<HistoryDocItem[]>([]);
  const [rerunningId, setRerunningId] = useState<number | null>(null);
  const [rerunMessage, setRerunMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [documentTypeFilter, setDocumentTypeFilter] = useState('all');
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await bhoomiApi.getDocuments({
        search: debouncedSearch,
        status: statusFilter,
        documentType: documentTypeFilter,
        sortBy,
        sortDir,
        page,
        pageSize: 12,
      });
      setDocs(res.documents);
      setTotal(res.total);
      setTotalPages(res.totalPages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load processing history.');
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, statusFilter, documentTypeFilter, sortBy, sortDir, page]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const pollTimerRef = useRef<number | null>(null);
  const pollDelayRef = useRef<number>(1500);
  const activeDocIds = docs
    .filter((d) => d.processingStatus === 'queued' || d.processingStatus === 'processing')
    .map((d) => d.id);
  const activeIdsKey = activeDocIds.join(',');

  useEffect(() => {
    if (!activeIdsKey) {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      pollDelayRef.current = 1500;
      return;
    }

    let cancelled = false;
    const idsToPoll = activeIdsKey.split(',').map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0);

    const schedulePoll = (delayMs: number) => {
      pollTimerRef.current = window.setTimeout(async () => {
        if (cancelled) return;
        const updates = await Promise.all(
          idsToPoll.map(async (id) => {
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
          setDocs((prev) =>
            prev.map((doc) => {
              const status = byId.get(doc.id);
              if (!status) return doc;
              return {
                ...doc,
                processingStatus: status.processingStatus,
                currentStage: status.currentStage,
                errorMessage: status.errorMessage,
                ocrStatus: status.ocrStatus,
                ocrEngine: status.ocrEngine,
                ocrConfidence: status.ocrConfidence,
                ocrFailureReason: status.ocrFailureReason,
                ocrErrorInfo: status.ocrErrorInfo,
                landRecordId: status.landRecordId,
                verificationStatus: status.verificationStatus,
                validationStatus: status.validationStatus,
                overallConfidence: status.overallConfidence,
                confidenceTier: status.confidenceTier,
                isIncomplete: status.isIncomplete,
              };
            }),
          );
        }

        const stillActive = Array.from(byId.values()).some(
          (u) => u.processingStatus === 'queued' || u.processingStatus === 'processing',
        );
        if (stillActive && !cancelled) {
          const nextDelay = Math.min(10000, Math.round(delayMs * 1.5));
          pollDelayRef.current = nextDelay;
          schedulePoll(nextDelay);
        }
      }, delayMs);
    };

    schedulePoll(pollDelayRef.current);

    return () => {
      cancelled = true;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [activeIdsKey]);

  const handleRerunOcr = async (docId: number) => {
    setRerunningId(docId);
    setRerunMessage(null);
    try {
      const res = await bhoomiApi.rerunDocumentOcr(docId);
      await loadHistory();
      setRerunMessage({
        type: res.processingStatus === 'failed' ? 'error' : 'success',
        text:
          res.processingStatus === 'failed'
            ? res.errorMessage || `OCR failed again for DOC-${docId}.`
            : `Re-run OCR completed for DOC-${docId}${res.meanConfidence != null ? ` (${res.meanConfidence.toFixed(1)}%)` : ''}.${res.warning ? ` ${res.warning}` : ''}`,
      });
    } catch (err) {
      setRerunMessage({
        type: 'error',
        text: err instanceof Error ? err.message : `Failed to re-run OCR for DOC-${docId}.`,
      });
    } finally {
      setRerunningId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F1D2B]">{t('history.title')}</h2>
          <p className="text-sm text-[#4B5B6B] mt-0.5">
            {t('history.subtitle', { count: total })}
          </p>
        </div>
        <div className="flex items-center gap-3 self-start sm:self-auto">
          <span className="font-mono tabular-nums text-xs text-[#4B5B6B]">
            {t('common.pageOfTotal', {
              page,
              totalPages,
              total,
              itemsLabel: t('common.itemsDocuments'),
            })}
          </span>
          <button
            type="button"
            onClick={loadHistory}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Filter & Sort Controls with Explicit Labels */}
      <div className="bg-white border border-[#DCE3E0] rounded-lg p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
        <div className="md:col-span-5 relative">
          <label htmlFor="history-search" className="sr-only">
            {t('history.searchLabel')}
          </label>
          <Search
            className="w-4 h-4 text-[#4B5B6B] absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            id="history-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('history.searchPlaceholder')}
            className="w-full pl-9 pr-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          />
        </div>

        <div className="md:col-span-2">
          <label htmlFor="history-status-filter" className="sr-only">
            {t('history.statusLabel')}
          </label>
          <select
            id="history-status-filter"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="all">{t('history.statusAll')}</option>
            <option value="queued">queued</option>
            <option value="processing">processing</option>
            <option value="completed">completed</option>
            <option value="failed">failed</option>
          </select>
        </div>

        <div className="md:col-span-3">
          <label htmlFor="history-type-filter" className="sr-only">
            {t('history.typeLabel')}
          </label>
          <select
            id="history-type-filter"
            value={documentTypeFilter}
            onChange={(e) => {
              setDocumentTypeFilter(e.target.value);
              setPage(1);
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="all">{t('history.typeAll')}</option>
            <option value="image_scan">image_scan</option>
            <option value="scanned_pdf">scanned_pdf</option>
            <option value="digital_pdf">digital_pdf</option>
            <option value="docx_document">docx_document</option>
            <option value="plain_text">plain_text</option>
          </select>
        </div>

        <div className="md:col-span-2">
          <label htmlFor="history-sort" className="sr-only">
            {t('history.sortLabel')}
          </label>
          <select
            id="history-sort"
            value={`${sortBy}:${sortDir}`}
            onChange={(e) => {
              const [col, dir] = e.target.value.split(':');
              setSortBy(col);
              setSortDir(dir as 'asc' | 'desc');
              setPage(1);
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="createdAt:desc">{t('history.sortNewest')}</option>
            <option value="createdAt:asc">{t('history.sortOldest')}</option>
            <option value="originalFilename:asc">{t('history.sortFilename')}</option>
            <option value="fileSizeBytes:desc">{t('history.sortSize')}</option>
          </select>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]">
          {error}
        </div>
      )}

      {rerunMessage && (
        <div
          role={rerunMessage.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-md border text-sm ${
            rerunMessage.type === 'success'
              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
              : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
          }`}
        >
          {rerunMessage.text}
        </div>
      )}

      <div className="bg-white border border-[#DCE3E0] rounded-lg overflow-hidden">
        {loading ? (
          <div role="status" className="p-8 text-center text-sm text-[#4B5B6B]">
            {t('history.loading')}
          </div>
        ) : docs.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-[#0F1D2B]">{t('history.empty')}</p>
            <Link
              to="/upload"
              className="mt-3 inline-block text-xs font-medium text-[#14533C] hover:underline"
            >
              {t('history.uploadMore')} →
            </Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E5EAE8] bg-[#FAFBFB] text-xs font-medium text-[#4B5B6B]">
                  <th className="py-3 px-4">{t('history.colDoc')}</th>
                  <th className="py-3 px-4">{t('history.colFilename')}</th>
                  <th className="py-3 px-4">{t('history.colStatus')}</th>
                  <th className="py-3 px-4">{t('history.colOcr')}</th>
                  <th className="py-3 px-4">{t('records.colConfidence')}</th>
                  <th className="py-3 px-4">{t('records.colValidation')}</th>
                  <th className="py-3 px-4">{t('records.colStatus')}</th>
                  <th className="py-3 px-4 text-right">{t('history.colRecord')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAE8]">
                {docs.map((doc) => (
                  <tr key={doc.id} className="hover:bg-[#FAFBFB]">
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#4B5B6B]">
                      DOC-{doc.id}
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-medium text-[#0F1D2B]">{doc.originalFilename}</p>
                      <p className="text-xs text-[#4B5B6B]">
                        {doc.uploadedByName} ·{' '}
                        <span className="font-mono tabular-nums">
                          {formatDateTime(doc.createdAt)}
                        </span>
                      </p>
                      {doc.ocrFailureReason || doc.ocrStatus || doc.ocrErrorInfo ? (
                        <OcrNoticeText
                          failureReason={doc.ocrFailureReason}
                          errorInfo={doc.ocrErrorInfo ?? doc.errorMessage}
                          ocrStatus={doc.ocrStatus}
                          processingStatus={doc.processingStatus}
                        />
                      ) : doc.errorMessage ? (
                        <p className="text-xs text-[#B91C1C] mt-0.5">{doc.errorMessage}</p>
                      ) : null}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#334155] whitespace-nowrap">
                      <div>{doc.documentType}</div>
                      <div className="text-[#4B5B6B] mb-1">
                        {formatBytes(doc.fileSizeBytes)} · {doc.languageHint}
                      </div>
                      <PipelineStageProgress
                        status={doc.processingStatus}
                        stage={doc.currentStage}
                      />
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#334155] whitespace-nowrap">
                      <div>{doc.ocrEngine || '—'}</div>
                      <div className="text-[#4B5B6B]">
                        {doc.ocrStatus || doc.processingStatus}
                        {doc.ocrTimeMs !== null ? ` · ${doc.ocrTimeMs}ms` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      {doc.processingStatus === 'failed' ||
                      doc.ocrStatus === 'failed' ||
                      doc.overallConfidence !== null ? (
                        <ConfidenceText
                          score={doc.overallConfidence ?? 0}
                          tier={doc.confidenceTier ?? undefined}
                          isIncomplete={doc.isIncomplete}
                          ocrConfidence={doc.ocrConfidence}
                          extractionConfidence={doc.extractionConfidence}
                          extractedFieldCount={doc.extractedFieldCount}
                          ocrStatus={doc.ocrStatus}
                          processingStatus={doc.processingStatus}
                          failureReason={doc.ocrFailureReason}
                          errorInfo={doc.ocrErrorInfo ?? doc.errorMessage}
                        />
                      ) : (
                        <span className="text-xs text-[#4B5B6B]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {doc.validationStatus ? (
                        <ValidationStatusText status={doc.validationStatus} />
                      ) : (
                        <span className="text-xs text-[#4B5B6B]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {doc.verificationStatus ? (
                        <VerificationStatusText status={doc.verificationStatus} />
                      ) : (
                        <span className="text-xs text-[#4B5B6B]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap text-xs space-x-3">
                      {canRerunOcr &&
                        (doc.processingStatus === 'failed' || doc.ocrStatus === 'failed') && (
                          <button
                            type="button"
                            disabled={rerunningId === doc.id}
                            onClick={() => handleRerunOcr(doc.id)}
                            className="inline-flex items-center gap-1 font-medium text-[#0F1D2B] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] px-2.5 py-1 rounded disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`w-3 h-3 ${rerunningId === doc.id ? 'animate-spin' : ''}`}
                              aria-hidden="true"
                            />
                            <span>{rerunningId === doc.id ? 'Re-running…' : 'Re-run OCR'}</span>
                          </button>
                        )}
                      {doc.landRecordId ? (
                        <Link
                          to={`/records/${doc.landRecordId}`}
                          className="font-medium text-[#14533C] hover:underline"
                        >
                          {t('history.openRecord', { id: doc.landRecordId })}
                        </Link>
                      ) : (
                        !canRerunOcr && <span className="text-[#4B5B6B]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        <div className="px-4 py-3 border-t border-[#E5EAE8] flex items-center justify-between text-xs text-[#4B5B6B]">
          <span className="font-mono tabular-nums">
            {t('common.pageOfTotal', {
              page,
              totalPages,
              total,
              itemsLabel: t('common.itemsDocuments'),
            })}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#CBD5E1] rounded bg-white text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('common.previous')}</span>
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#CBD5E1] rounded bg-white text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-40"
            >
              <span>{t('common.next')}</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
