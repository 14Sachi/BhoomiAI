import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import {
  ConfidenceText,
  ValidationStatusText,
  VerificationStatusText,
  formatDateTime,
} from '../components/StatusText.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import { bhoomiApi } from '../services/api.ts';
import { isRecordIncomplete, type LandRecordSummary } from '../types/bhoomi.ts';

export function LandRecordsPage() {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [verificationStatus, setVerificationStatus] = useState('all');
  const [validationStatus, setValidationStatus] = useState('all');
  const [duplicateOnly, setDuplicateOnly] = useState(false);
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);

  const [records, setRecords] = useState<LandRecordSummary[]>([]);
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

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await bhoomiApi.getRecords({
        search: debouncedSearch,
        verificationStatus,
        validationStatus,
        duplicateOnly,
        sortBy,
        sortDir,
        page,
        pageSize: 12,
      });
      setRecords(res.records);
      setTotal(res.total);
      setTotalPages(res.totalPages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load land records.');
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, verificationStatus, validationStatus, duplicateOnly, sortBy, sortDir, page]);

  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F1D2B]">{t('records.title')}</h2>
          <p className="text-sm text-[#4B5B6B] mt-0.5">
            {t('records.subtitle', { count: total })}
          </p>
        </div>
        <span className="font-mono tabular-nums text-xs text-[#4B5B6B]">
          {t('common.pageOfTotal', {
            page,
            totalPages,
            total,
            itemsLabel: t('common.itemsRecords'),
          })}
        </span>
      </div>

      {/* Filter & Search Bar with Explicit Label Associations */}
      <div className="bg-white border border-[#DCE3E0] rounded-lg p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
        <div className="md:col-span-4 relative">
          <label htmlFor="records-search" className="sr-only">
            {t('records.searchLabel')}
          </label>
          <Search
            className="w-4 h-4 text-[#4B5B6B] absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            id="records-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('records.searchPlaceholder')}
            className="w-full pl-9 pr-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          />
        </div>

        <div className="md:col-span-2">
          <label htmlFor="records-status-filter" className="sr-only">
            {t('records.statusLabel')}
          </label>
          <select
            id="records-status-filter"
            value={verificationStatus}
            onChange={(e) => {
              setVerificationStatus(e.target.value);
              setPage(1);
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="all">{t('records.statusAll')}</option>
            <option value="verified">{t('status.verified')}</option>
            <option value="auto_processed">Auto-Processed</option>
            <option value="pending_verification">{t('status.pending_verification')}</option>
            <option value="in_review">{t('status.in_review')}</option>
            <option value="rejected">{t('status.rejected')}</option>
          </select>
        </div>

        <div className="md:col-span-2">
          <label htmlFor="records-validation-filter" className="sr-only">
            {t('records.tierLabel')}
          </label>
          <select
            id="records-validation-filter"
            value={validationStatus}
            onChange={(e) => {
              setValidationStatus(e.target.value);
              setPage(1);
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="all">{t('records.tierAll')}</option>
            <option value="passed">{t('status.passed')}</option>
            <option value="warnings">{t('status.needs_review')}</option>
            <option value="failed">{t('status.failed')}</option>
          </select>
        </div>

        <div className="md:col-span-2">
          <label htmlFor="records-sort" className="sr-only">
            {t('records.sortLabel')}
          </label>
          <select
            id="records-sort"
            value={`${sortBy}:${sortDir}`}
            onChange={(e) => {
              const [col, dir] = e.target.value.split(':');
              setSortBy(col);
              setSortDir(dir as 'asc' | 'desc');
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="createdAt:desc">{t('records.sortNewest')}</option>
            <option value="createdAt:asc">{t('audit.sortOldest')}</option>
            <option value="overallConfidence:desc">{t('records.sortConfidence')}</option>
            <option value="ownerName:asc">{t('records.sortOwner')}</option>
            <option value="area:desc">{t('records.sortArea')}</option>
          </select>
        </div>

        <div className="md:col-span-2 flex items-center">
          <input
            id="records-dup-only"
            type="checkbox"
            checked={duplicateOnly}
            onChange={(e) => {
              setDuplicateOnly(e.target.checked);
              setPage(1);
            }}
            className="rounded border-[#CBD5E1] accent-[#14533C] mr-2"
          />
          <label
            htmlFor="records-dup-only"
            className="text-xs font-medium text-[#334155] cursor-pointer select-none"
          >
            {t('records.dupOnlyLabel')}
          </label>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]">
          {error}
        </div>
      )}

      {/* Repository Data Table */}
      <div className="bg-white border border-[#DCE3E0] rounded-lg overflow-hidden">
        {loading ? (
          <div role="status" className="p-8 text-center text-sm text-[#4B5B6B]">
            {t('records.loading')}
          </div>
        ) : records.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-[#0F1D2B]">{t('records.empty')}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E5EAE8] bg-[#FAFBFB] text-xs font-medium text-[#4B5B6B]">
                  <th className="py-3 px-3 whitespace-nowrap">{t('records.colId')}</th>
                  <th className="py-3 px-3 min-w-[175px]">{t('records.colOwner')}</th>
                  <th className="py-3 px-3 min-w-[165px]">{t('records.colSurveyVillage')}</th>
                  <th className="py-3 px-3 whitespace-nowrap">{t('records.colArea')}</th>
                  <th className="py-3 px-3 min-w-[155px]">{t('fields.village')}</th>
                  <th className="py-3 px-3 whitespace-nowrap">{t('records.colConfidence')}</th>
                  <th className="py-3 px-3 whitespace-nowrap">{t('records.colValidation')}</th>
                  <th className="py-3 px-3 whitespace-nowrap">{t('records.colStatus')}</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">{t('records.colAction')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAE8]">
                {records.map((rec) => (
                  <tr key={rec.id} className="hover:bg-[#FAFBFB]">
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-[#4B5B6B] whitespace-nowrap">
                      #{rec.id}
                    </td>
                    <td className="py-3 px-3">
                      <Link
                        to={`/records/${rec.id}`}
                        className="font-medium text-[#0F1D2B] hover:text-[#14533C] hover:underline block"
                      >
                        {rec.ownerName || t('common.notFound')}
                      </Link>
                      <p className="text-[11px] text-[#4B5B6B] font-mono tabular-nums whitespace-nowrap">
                        {formatDateTime(rec.createdAt)}
                      </p>
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-[#0F1D2B]">
                      <div className="whitespace-nowrap">{rec.surveyNumber || '—'}</div>
                      <div className="text-[11px] text-[#4B5B6B] whitespace-nowrap">
                        {[rec.khasraNumber, rec.khataNumber].filter(Boolean).join(' · ') || '—'}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-[#0F1D2B] whitespace-nowrap">
                      {rec.area !== null
                        ? `${rec.area} ${rec.areaUnit || ''}`
                        : rec.areaRaw || t('common.notFound')}
                    </td>
                    <td className="py-3 px-3 text-xs text-[#334155]">
                      <div className="font-medium text-[#0F1D2B]">
                        {rec.village || t('common.notFound')}
                        {rec.district ? `, ${rec.district}` : ''}
                      </div>
                      <div className="text-[11px] text-[#4B5B6B]">
                        {[rec.tehsil, rec.landType].filter(Boolean).join(' · ') || '—'}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <ConfidenceText
                        score={rec.overallConfidence}
                        tier={rec.confidenceTier}
                        isIncomplete={isRecordIncomplete(rec, rec.documentKindHint)}
                        ocrConfidence={rec.ocrConfidence}
                        extractionConfidence={rec.extractionConfidence}
                        extractedFieldCount={rec.extractedFieldCount}
                        ocrStatus={rec.ocrStatus}
                        processingStatus={rec.documentProcessingStatus}
                        failureReason={rec.ocrFailureReason}
                        errorInfo={rec.ocrErrorInfo}
                      />
                    </td>
                    <td className="py-3 px-3">
                      <ValidationStatusText
                        status={rec.validationStatus}
                        hasDuplicateRisk={rec.hasDuplicateRisk}
                      />
                    </td>
                    <td className="py-3 px-3">
                      <VerificationStatusText status={rec.verificationStatus} />
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap space-x-3 text-xs">
                      <Link
                        to={`/records/${rec.id}`}
                        className="font-medium text-[#14533C] hover:underline"
                      >
                        {t('records.inspect')}
                      </Link>
                      <Link
                        to={`/verification/${rec.id}`}
                        className="font-medium text-[#334155] hover:text-[#0F1D2B] hover:underline"
                      >
                        {t('records.verify')}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Backend Pagination Bar */}
        <div className="px-4 py-3 border-t border-[#E5EAE8] flex items-center justify-between text-xs text-[#4B5B6B]">
          <span className="font-mono tabular-nums">
            {t('common.pageOfTotal', {
              page,
              totalPages,
              total,
              itemsLabel: t('common.itemsRecords'),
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
