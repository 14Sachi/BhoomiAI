import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, RefreshCw, Search } from 'lucide-react';
import {
  ConfidenceText,
  ValidationStatusText,
  VerificationStatusText,
  formatBytes,
  formatDateTime,
} from '../components/StatusText.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import { bhoomiApi } from '../services/api.ts';
import type { ConfidenceTier } from '../types/bhoomi.ts';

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
  const [docs, setDocs] = useState<HistoryDocItem[]>([]);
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
            <option value="completed">completed</option>
            <option value="processing">processing</option>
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
                      {doc.errorMessage && (
                        <p className="text-xs text-[#B91C1C] mt-0.5">{doc.errorMessage}</p>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#334155] whitespace-nowrap">
                      <div>{doc.documentType}</div>
                      <div className="text-[#4B5B6B]">
                        {formatBytes(doc.fileSizeBytes)} · {doc.languageHint}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#334155] whitespace-nowrap">
                      <div>{doc.ocrEngine || '—'}</div>
                      <div className="text-[#4B5B6B]">
                        {doc.ocrStatus || doc.processingStatus}
                        {doc.ocrTimeMs !== null ? ` · ${doc.ocrTimeMs}ms` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      {doc.overallConfidence !== null ? (
                        <ConfidenceText
                          score={doc.overallConfidence}
                          tier={doc.confidenceTier ?? undefined}
                          isIncomplete={doc.isIncomplete}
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
                    <td className="py-3 px-4 text-right whitespace-nowrap text-xs">
                      {doc.landRecordId ? (
                        <Link
                          to={`/records/${doc.landRecordId}`}
                          className="font-medium text-[#14533C] hover:underline"
                        >
                          {t('history.openRecord', { id: doc.landRecordId })}
                        </Link>
                      ) : (
                        <span className="text-[#4B5B6B]">—</span>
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
