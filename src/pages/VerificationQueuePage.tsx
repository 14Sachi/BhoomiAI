import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, RefreshCw } from 'lucide-react';
import {
  ConfidenceText,
  ValidationStatusText,
  VerificationStatusText,
  formatDateTime,
} from '../components/StatusText.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import { bhoomiApi } from '../services/api.ts';
import { isRecordIncomplete, type LandRecordSummary } from '../types/bhoomi.ts';

type QueueFilter = 'all' | 'pending' | 'in_review' | 'duplicates' | 'rejected';

const TAB_KEYS: QueueFilter[] = ['all', 'pending', 'in_review', 'duplicates', 'rejected'];

export function VerificationQueuePage() {
  const { t } = useI18n();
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
    if (filter === 'pending') return r.verificationStatus === 'pending_verification';
    if (filter === 'in_review') return r.verificationStatus === 'in_review';
    if (filter === 'duplicates') return r.hasDuplicateRisk;
    if (filter === 'rejected') return r.verificationStatus === 'rejected';
    return true;
  });

  const tabDefinitions: Array<{ key: QueueFilter; label: string }> = [
    { key: 'all', label: t('queue.tabAll', { count: records.length }) },
    {
      key: 'pending',
      label: t('queue.tabPending', {
        count: records.filter((r) => r.verificationStatus === 'pending_verification').length,
      }),
    },
    {
      key: 'in_review',
      label: t('queue.tabInReview', {
        count: records.filter((r) => r.verificationStatus === 'in_review').length,
      }),
    },
    {
      key: 'duplicates',
      label: t('queue.tabDuplicates', {
        count: records.filter((r) => r.hasDuplicateRisk).length,
      }),
    },
    {
      key: 'rejected',
      label: t('queue.tabRejected', {
        count: records.filter((r) => r.verificationStatus === 'rejected').length,
      }),
    },
  ];

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (idx + 1) % TAB_KEYS.length;
    else if (e.key === 'ArrowLeft') nextIndex = (idx - 1 + TAB_KEYS.length) % TAB_KEYS.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = TAB_KEYS.length - 1;

    if (nextIndex !== null) {
      e.preventDefault();
      const nextKey = TAB_KEYS[nextIndex];
      setFilter(nextKey);
      document.getElementById(`queue-tab-${nextKey}`)?.focus();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F1D2B]">{t('queue.title')}</h2>
          <p className="text-sm text-[#4B5B6B] mt-0.5">{t('queue.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={loadQueue}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Keyboard-Accessible Queue Filter Tabs */}
      <div
        role="tablist"
        aria-label={t('queue.title')}
        className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#EAEFED] rounded-md"
      >
        {tabDefinitions.map((tab, idx) => (
          <button
            key={tab.key}
            id={`queue-tab-${tab.key}`}
            type="button"
            role="tab"
            aria-selected={filter === tab.key}
            aria-controls="queue-tabpanel"
            tabIndex={filter === tab.key ? 0 : -1}
            onKeyDown={(e) => handleTabKeyDown(e, idx)}
            onClick={() => setFilter(tab.key)}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              filter === tab.key
                ? 'bg-white text-[#0F1D2B] shadow-xs'
                : 'text-[#3B4C5C] hover:text-[#0F1D2B]'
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

      <div
        id="queue-tabpanel"
        role="tabpanel"
        aria-labelledby={`queue-tab-${filter}`}
        className="bg-white border border-[#DCE3E0] rounded-lg overflow-hidden"
      >
        {loading ? (
          <div role="status" className="p-8 text-center text-sm text-[#4B5B6B]">
            {t('queue.loading')}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-[#0F1D2B]">{t('queue.empty')}</p>
            <Link
              to="/records"
              className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#14533C] hover:underline"
            >
              <span>{t('nav.records')}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E5EAE8] bg-[#FAFBFB] text-xs font-medium text-[#4B5B6B]">
                  <th className="py-3 px-4">{t('queue.colRecord')}</th>
                  <th className="py-3 px-4">{t('fields.ownerName')}</th>
                  <th className="py-3 px-4">{t('records.colSurveyVillage')}</th>
                  <th className="py-3 px-4">{t('fields.area')}</th>
                  <th className="py-3 px-4">{t('queue.colConfidence')}</th>
                  <th className="py-3 px-4">{t('queue.colValidation')}</th>
                  <th className="py-3 px-4">{t('queue.colStatus')}</th>
                  <th className="py-3 px-4 text-right">{t('queue.colAction')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAE8]">
                {filtered.map((rec) => (
                  <tr key={rec.id} className="hover:bg-[#FAFBFB]">
                    <td className="py-3 px-4">
                      <p className="font-mono tabular-nums text-xs font-semibold text-[#0F1D2B]">
                        #{rec.id}
                      </p>
                      <p className="text-xs text-[#4B5B6B] max-w-[200px] truncate">
                        {rec.originalFilename}
                      </p>
                    </td>
                    <td className="py-3 px-4">
                      <span className={rec.ownerName ? 'text-[#0F1D2B] font-medium' : 'text-[#B91C1C] italic'}>
                        {rec.ownerName || t('common.notFound')}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-mono tabular-nums text-xs text-[#0F1D2B]">
                        {rec.surveyNumber || t('common.notFound')}
                      </p>
                      <p className="text-xs text-[#4B5B6B]">
                        {[rec.village, rec.district].filter(Boolean).join(', ') || '—'}
                      </p>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#0F1D2B] whitespace-nowrap">
                      {rec.area !== null
                        ? `${rec.area} ${rec.areaUnit || ''}`
                        : rec.areaRaw
                          ? `${rec.areaRaw}`
                          : t('common.notFound')}
                    </td>
                    <td className="py-3 px-4">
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
                    <td className="py-3 px-4">
                      <ValidationStatusText
                        status={rec.validationStatus}
                        hasDuplicateRisk={rec.hasDuplicateRisk}
                      />
                      {rec.issueCount > 0 && (
                        <p className="text-[11px] text-[#4B5B6B] font-mono tabular-nums mt-0.5">
                          {rec.issueCount}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <VerificationStatusText status={rec.verificationStatus} />
                      <p className="text-[11px] text-[#4B5B6B] font-mono tabular-nums mt-0.5">
                        {formatDateTime(rec.createdAt)}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <Link
                        to={`/verification/${rec.id}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors whitespace-nowrap"
                      >
                        <span>{t('queue.reviewBtn')}</span>
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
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
