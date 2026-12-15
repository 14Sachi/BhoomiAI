import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, RefreshCw } from 'lucide-react';
import {
  ConfidenceText,
  ValidationStatusText,
  VerificationStatusText,
  formatDateTime,
} from '../components/StatusText.tsx';
import { bhoomiApi } from '../services/api.ts';
import type { LandRecordSummary } from '../types/bhoomi.ts';

type QueueFilter = 'all' | 'pending' | 'duplicates' | 'auto_processed';

export function VerificationQueuePage() {
  const [records, setRecords] = useState<LandRecordSummary[]>([]);
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await bhoomiApi.getVerificationQueue();
      setRecords(res.records);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load verification queue.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const filtered = records.filter((r) => {
    if (filter === 'pending') {
      return r.verificationStatus === 'pending_verification' || r.verificationStatus === 'in_review';
    }
    if (filter === 'duplicates') return r.hasDuplicateRisk;
    if (filter === 'auto_processed') return r.verificationStatus === 'auto_processed';
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F1D2B]">Human Verification Queue</h2>
          <p className="text-sm text-[#5A6A79] mt-0.5">
            Records are ordered by duplicate risk and lowest extraction confidence. Confidence scores
            reflect system uncertainty, not legal validity of ownership.
          </p>
        </div>
        <button
          type="button"
          onClick={loadQueue}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh Queue</span>
        </button>
      </div>

      {/* Segmented Filter Control */}
      <div className="inline-flex items-center gap-1 p-1 bg-[#EAEFED] rounded-md">
        {[
          { key: 'all', label: `All Open (${records.length})` },
          {
            key: 'pending',
            label: `Needs Review (${records.filter((r) => r.verificationStatus === 'pending_verification' || r.verificationStatus === 'in_review').length})`,
          },
          {
            key: 'duplicates',
            label: `Duplicate Risk (${records.filter((r) => r.hasDuplicateRisk).length})`,
          },
          {
            key: 'auto_processed',
            label: `Auto-Processed (${records.filter((r) => r.verificationStatus === 'auto_processed').length})`,
          },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setFilter(tab.key as QueueFilter)}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              filter === tab.key
                ? 'bg-white text-[#0F1D2B] shadow-xs'
                : 'text-[#4B5B6B] hover:text-[#0F1D2B]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]">
          {error}
        </div>
      )}

      <div className="bg-white border border-[#DCE3E0] rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-[#5A6A79]">Loading verification queue...</div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-[#0F1D2B]">No records match this queue filter.</p>
            <p className="text-xs text-[#5A6A79] mt-1">
              All records in this view have been verified or no documents have been uploaded yet.
            </p>
            <Link
              to="/records"
              className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#14533C] hover:underline"
            >
              <span>Browse All Land Records</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E5EAE8] bg-[#FAFBFB] text-xs font-medium text-[#5A6A79]">
                  <th className="py-3 px-4">Record / Source</th>
                  <th className="py-3 px-4">Owner Name</th>
                  <th className="py-3 px-4">Survey / Village</th>
                  <th className="py-3 px-4">Area</th>
                  <th className="py-3 px-4">Confidence</th>
                  <th className="py-3 px-4">Validation</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Review</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAE8]">
                {filtered.map((rec) => (
                  <tr key={rec.id} className="hover:bg-[#FAFBFB]">
                    <td className="py-3 px-4">
                      <p className="font-mono tabular-nums text-xs font-semibold text-[#0F1D2B]">
                        #{rec.id}
                      </p>
                      <p className="text-xs text-[#5A6A79] max-w-[200px] truncate">
                        {rec.originalFilename}
                      </p>
                    </td>
                    <td className="py-3 px-4">
                      <span className={rec.ownerName ? 'text-[#0F1D2B] font-medium' : 'text-[#B91C1C] italic'}>
                        {rec.ownerName || 'Not Found'}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-mono tabular-nums text-xs text-[#0F1D2B]">
                        {rec.surveyNumber || 'Not Found'}
                      </p>
                      <p className="text-xs text-[#5A6A79]">
                        {[rec.village, rec.district].filter(Boolean).join(', ') || 'Location missing'}
                      </p>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#0F1D2B] whitespace-nowrap">
                      {rec.area !== null
                        ? `${rec.area} ${rec.areaUnit || ''}`
                        : rec.areaRaw
                          ? `${rec.areaRaw} (invalid)`
                          : 'Not Found'}
                    </td>
                    <td className="py-3 px-4">
                      <ConfidenceText score={rec.overallConfidence} tier={rec.confidenceTier} />
                    </td>
                    <td className="py-3 px-4">
                      <ValidationStatusText
                        status={rec.validationStatus}
                        hasDuplicateRisk={rec.hasDuplicateRisk}
                      />
                      {rec.issueCount > 0 && (
                        <p className="text-[11px] text-[#64748B] font-mono tabular-nums mt-0.5">
                          {rec.issueCount} finding{rec.issueCount === 1 ? '' : 's'}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <VerificationStatusText status={rec.verificationStatus} />
                      <p className="text-[11px] text-[#64748B] font-mono tabular-nums mt-0.5">
                        {formatDateTime(rec.createdAt)}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <Link
                        to={`/verification/${rec.id}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors whitespace-nowrap"
                      >
                        <span>Review</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
