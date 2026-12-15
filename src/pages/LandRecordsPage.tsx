import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import {
  ConfidenceText,
  ValidationStatusText,
  VerificationStatusText,
  formatDateTime,
} from '../components/StatusText.tsx';
import { bhoomiApi } from '../services/api.ts';
import type { LandRecordSummary } from '../types/bhoomi.ts';

export function LandRecordsPage() {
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
    const t = window.setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 250);
    return () => window.clearTimeout(t);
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
          <h2 className="text-xl font-bold text-[#0F1D2B]">Digital Land Records Repository</h2>
          <p className="text-sm text-[#5A6A79] mt-0.5">
            Search, filter, sort, and audit digitized land records stored in PostgreSQL.
          </p>
        </div>
        <span className="font-mono tabular-nums text-xs text-[#5A6A79]">
          {total} total record{total === 1 ? '' : 's'}
        </span>
      </div>

      {/* Filter & Search Bar */}
      <div className="bg-white border border-[#DCE3E0] rounded-lg p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
        <div className="md:col-span-4 relative">
          <Search
            className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search land records"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search owner, survey, khasra, village, district..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          />
        </div>

        <div className="md:col-span-2">
          <select
            aria-label="Filter by verification status"
            value={verificationStatus}
            onChange={(e) => {
              setVerificationStatus(e.target.value);
              setPage(1);
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="all">All Statuses</option>
            <option value="verified">Verified</option>
            <option value="auto_processed">Auto-Processed</option>
            <option value="pending_verification">Pending Verification</option>
            <option value="in_review">In Review</option>
            <option value="rejected">Rejected</option>
          </select>
        </div>

        <div className="md:col-span-2">
          <select
            aria-label="Filter by validation status"
            value={validationStatus}
            onChange={(e) => {
              setValidationStatus(e.target.value);
              setPage(1);
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="all">All Validation</option>
            <option value="passed">Passed</option>
            <option value="warnings">Warnings</option>
            <option value="failed">Issues Found</option>
          </select>
        </div>

        <div className="md:col-span-2">
          <select
            aria-label="Sort records"
            value={`${sortBy}:${sortDir}`}
            onChange={(e) => {
              const [col, dir] = e.target.value.split(':');
              setSortBy(col);
              setSortDir(dir as 'asc' | 'desc');
            }}
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="createdAt:desc">Newest First</option>
            <option value="createdAt:asc">Oldest First</option>
            <option value="overallConfidence:desc">Highest Confidence</option>
            <option value="overallConfidence:asc">Lowest Confidence</option>
            <option value="ownerName:asc">Owner A–Z</option>
            <option value="village:asc">Village A–Z</option>
          </select>
        </div>

        <div className="md:col-span-2 flex items-center">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-[#334155] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={duplicateOnly}
              onChange={(e) => {
                setDuplicateOnly(e.target.checked);
                setPage(1);
              }}
              className="rounded border-[#CBD5E1] accent-[#14533C]"
            />
            <span>Duplicate Risk Only</span>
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
          <div className="p-8 text-center text-sm text-[#5A6A79]">Loading land records...</div>
        ) : records.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-[#0F1D2B]">No matching land records found.</p>
            <p className="text-xs text-[#5A6A79] mt-1">
              Try adjusting your search query or upload new land-record documents.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E5EAE8] bg-[#FAFBFB] text-xs font-medium text-[#5A6A79]">
                  <th className="py-3 px-3 whitespace-nowrap">ID</th>
                  <th className="py-3 px-3 min-w-[175px]">Owner Name</th>
                  <th className="py-3 px-3 min-w-[165px]">Survey / Khasra / Khata</th>
                  <th className="py-3 px-3 whitespace-nowrap">Area</th>
                  <th className="py-3 px-3 min-w-[155px]">Location & Class</th>
                  <th className="py-3 px-3 whitespace-nowrap">Confidence</th>
                  <th className="py-3 px-3 whitespace-nowrap">Validation</th>
                  <th className="py-3 px-3 whitespace-nowrap">Status</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAE8]">
                {records.map((rec) => (
                  <tr key={rec.id} className="hover:bg-[#FAFBFB]">
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-[#5A6A79] whitespace-nowrap">
                      #{rec.id}
                    </td>
                    <td className="py-3 px-3">
                      <Link
                        to={`/records/${rec.id}`}
                        className="font-medium text-[#0F1D2B] hover:text-[#14533C] hover:underline block"
                      >
                        {rec.ownerName || 'Not Found'}
                      </Link>
                      <p className="text-[11px] text-[#64748B] font-mono tabular-nums whitespace-nowrap">
                        {formatDateTime(rec.createdAt)}
                      </p>
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-[#0F1D2B]">
                      <div className="whitespace-nowrap">Survey: {rec.surveyNumber || '—'}</div>
                      <div className="text-[11px] text-[#5A6A79] whitespace-nowrap">
                        Khasra: {rec.khasraNumber || '—'} · Khata: {rec.khataNumber || '—'}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-[#0F1D2B] whitespace-nowrap">
                      {rec.area !== null
                        ? `${rec.area} ${rec.areaUnit || ''}`
                        : rec.areaRaw || 'Not Found'}
                    </td>
                    <td className="py-3 px-3 text-xs text-[#334155]">
                      <div className="font-medium text-[#0F1D2B]">
                        {rec.village || 'Not Found'}
                        {rec.district ? `, ${rec.district}` : ''}
                      </div>
                      <div className="text-[11px] text-[#5A6A79]">
                        {[rec.tehsil, rec.landType].filter(Boolean).join(' · ') || '—'}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <ConfidenceText score={rec.overallConfidence} tier={rec.confidenceTier} />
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
                        Details
                      </Link>
                      <Link
                        to={`/verification/${rec.id}`}
                        className="font-medium text-[#334155] hover:text-[#0F1D2B] hover:underline"
                      >
                        Verify
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Backend Pagination Bar */}
        <div className="px-4 py-3 border-t border-[#E5EAE8] flex items-center justify-between text-xs text-[#5A6A79]">
          <span className="font-mono tabular-nums">
            Page {page} of {totalPages} · {total} records
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#CBD5E1] rounded bg-white text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#CBD5E1] rounded bg-white text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
