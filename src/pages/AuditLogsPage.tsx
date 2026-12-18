import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, RefreshCw, Search } from 'lucide-react';
import { formatActionLabel, formatDateTime } from '../components/StatusText.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import { bhoomiApi } from '../services/api.ts';
import type { AuditLogEntry } from '../types/bhoomi.ts';

export function AuditLogsPage() {
  const { t } = useI18n();
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [scope, setScope] = useState<string>('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('all');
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

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await bhoomiApi.getAuditLogs({
        action: actionFilter,
        search: debouncedSearch,
        sortBy,
        sortDir,
        page,
        pageSize: 20,
      });
      setLogs(res.logs);
      setScope(res.scope);
      setTotal(res.total);
      setTotalPages(res.totalPages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [actionFilter, debouncedSearch, sortBy, sortDir, page]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F1D2B]">{t('audit.title')}</h2>
          <p className="text-sm text-[#4B5B6B] mt-0.5">{t('audit.subtitle')}</p>
          {scope && (
            <p className="text-xs font-medium text-[#14533C] mt-1">
              {scope === 'system_wide' ? t('audit.scopeAdmin') : t('audit.scopeOps')}
            </p>
          )}
        </div>

        <div className="flex items-center gap-3 self-start sm:self-auto">
          <span className="font-mono tabular-nums text-xs text-[#4B5B6B]">
            {t('common.pageOfTotal', {
              page,
              totalPages,
              total,
              itemsLabel: t('common.itemsEvents'),
            })}
          </span>
          <button
            type="button"
            onClick={loadLogs}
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
          <label htmlFor="audit-search" className="sr-only">
            {t('audit.searchLabel')}
          </label>
          <Search
            className="w-4 h-4 text-[#4B5B6B] absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            id="audit-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('audit.searchPlaceholder')}
            className="w-full pl-9 pr-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          />
        </div>

        <div className="md:col-span-4">
          <label htmlFor="audit-action-filter" className="sr-only">
            {t('audit.actionLabel')}
          </label>
          <select
            id="audit-action-filter"
            value={actionFilter}
            onChange={(e) => {
              setActionFilter(e.target.value);
              setPage(1);
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="all">{t('audit.actionAll')}</option>
            <option value="document_uploaded">Document Uploaded</option>
            <option value="ocr_completed">OCR Completed</option>
            <option value="record_created_from_pipeline">Record Created</option>
            <option value="manual_correction_saved">Manual Correction Saved</option>
            <option value="record_verified">Record Verified</option>
            <option value="record_rejected">Record Rejected</option>
            <option value="processing_failed">Processing Failed</option>
          </select>
        </div>

        <div className="md:col-span-3">
          <label htmlFor="audit-sort" className="sr-only">
            {t('audit.sortLabel')}
          </label>
          <select
            id="audit-sort"
            value={`${sortBy}:${sortDir}`}
            onChange={(e) => {
              const [col, dir] = e.target.value.split(':');
              setSortBy(col);
              setSortDir(dir as 'asc' | 'desc');
              setPage(1);
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="createdAt:desc">{t('audit.sortNewest')}</option>
            <option value="createdAt:asc">{t('audit.sortOldest')}</option>
            <option value="action:asc">{t('audit.sortAction')}</option>
            <option value="actorLabel:asc">{t('audit.sortActor')}</option>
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
            {t('audit.loading')}
          </div>
        ) : logs.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#4B5B6B]">{t('audit.empty')}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E5EAE8] bg-[#FAFBFB] text-xs font-medium text-[#4B5B6B]">
                  <th className="py-3 px-4">{t('audit.colTimestamp')}</th>
                  <th className="py-3 px-4">{t('audit.colActor')}</th>
                  <th className="py-3 px-4">{t('audit.colAction')}</th>
                  <th className="py-3 px-4">{t('audit.colEntity')}</th>
                  <th className="py-3 px-4">{t('audit.colDetails')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAE8]">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#FAFBFB]">
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#4B5B6B] whitespace-nowrap">
                      {formatDateTime(log.createdAt)}
                    </td>
                    <td className="py-3 px-4 text-xs font-medium text-[#0F1D2B] whitespace-nowrap">
                      {log.actorLabel}
                    </td>
                    <td className="py-3 px-4 text-xs font-medium text-[#14533C] whitespace-nowrap">
                      {formatActionLabel(log.action)}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#334155] whitespace-nowrap">
                      {log.entityType === 'land_record' && log.entityId ? (
                        <Link
                          to={`/records/${log.entityId}`}
                          className="text-[#14533C] hover:underline"
                        >
                          land_record #{log.entityId}
                        </Link>
                      ) : (
                        <span>
                          {log.entityType}
                          {log.entityId ? ` #${log.entityId}` : ''}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#4B5B6B] max-w-md truncate">
                      {log.details ? JSON.stringify(log.details) : '—'}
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
              itemsLabel: t('common.itemsEvents'),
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
