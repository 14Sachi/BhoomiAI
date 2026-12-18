import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BarChart3,
  FilePlus2,
  RefreshCw,
  Upload,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  SeverityText,
  formatActionLabel,
  formatDateTime,
} from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import { bhoomiApi } from '../services/api.ts';
import type { DashboardMetrics } from '../types/bhoomi.ts';

const STATUS_BAR_COLORS: Record<string, string> = {
  verified: '#15803D',
  auto_processed: '#14533C',
  pending_verification: '#B45309',
  in_review: '#0369A1',
  rejected: '#B91C1C',
};

export function DashboardPage() {
  const { user } = useAuth();
  const { t } = useI18n();
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await bhoomiApi.getDashboard();
      setMetrics(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard analytics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleLoadSamples = async () => {
    setSeeding(true);
    setError(null);
    try {
      await bhoomiApi.loadSampleBatch();
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process sample batch.');
    } finally {
      setSeeding(false);
    }
  };

  const canUpload = user?.role === 'administrator' || user?.role === 'officer';

  if (loading && !metrics) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label={t('dashboard.loading')}>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-[#DCE3E0] rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="h-44 bg-white border border-[#DCE3E0] rounded-lg animate-pulse" />
      </div>
    );
  }

  const totals = metrics?.totals ?? {
    totalDocuments: 0,
    totalLandRecords: 0,
    pendingVerification: 0,
    verifiedRecords: 0,
    autoProcessedRecords: 0,
    recordsWithValidationIssues: 0,
    duplicateRiskRecords: 0,
    failedDocuments: 0,
    averageConfidence: 0,
  };

  return (
    <div className="space-y-6">
      {/* Header Row with Single Clear Primary CTA */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F1D2B]">{t('dashboard.title')}</h2>
          <p className="text-sm text-[#4B5B6B] mt-0.5">{t('dashboard.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={loadDashboard}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
          {canUpload && (
            <Link
              to="/upload"
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('dashboard.uploadCta')}</span>
            </Link>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]"
        >
          {error}
        </div>
      )}

      {/* Empty State CTA if 0 documents exist */}
      {metrics && totals.totalDocuments === 0 && (
        <div className="bg-white border border-[#DCE3E0] rounded-lg p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-[#0F1D2B]">No Documents Processed Yet</h3>
            <p className="text-sm text-[#4B5B6B] mt-1 max-w-2xl">
              Upload scanned Khatauni, Jamabandi, or Form 7/12 files, or run the built-in 6-document
              bilingual sample batch through the live OCR and validation pipeline.
            </p>
          </div>
          {canUpload && (
            <button
              type="button"
              disabled={seeding}
              onClick={handleLoadSamples}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <FilePlus2 className="w-4 h-4" aria-hidden="true" />
              <span>{seeding ? t('upload.loadingSamples') : t('upload.loadSamples')}</span>
            </button>
          )}
        </div>
      )}

      {/* Primary KPI Grid */}
      <section aria-label="Key Statistics" className="bg-white border border-[#DCE3E0] rounded-lg">
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 divide-y sm:divide-y-0 sm:divide-x divide-[#E5EAE8]">
          <div className="p-4 flex flex-col justify-between">
            <p className="text-xs text-[#4B5B6B] whitespace-nowrap">{t('dashboard.documentsLabel')}</p>
            <p className="mt-2 font-mono tabular-nums text-2xl font-semibold text-[#0F1D2B]">
              {totals.totalDocuments}
            </p>
          </div>
          <div className="p-4 flex flex-col justify-between">
            <p className="text-xs text-[#4B5B6B] whitespace-nowrap">{t('dashboard.kpiTotalRecords')}</p>
            <p className="mt-2 font-mono tabular-nums text-2xl font-semibold text-[#0F1D2B]">
              {totals.totalLandRecords}
            </p>
          </div>
          <div className="p-4 flex flex-col justify-between">
            <p className="text-xs text-[#4B5B6B] whitespace-nowrap">{t('dashboard.kpiPending')}</p>
            <p className="mt-2 font-mono tabular-nums text-2xl font-semibold text-[#9A3412]">
              {totals.pendingVerification}
            </p>
          </div>
          <div className="p-4 flex flex-col justify-between">
            <p className="text-xs text-[#4B5B6B] whitespace-nowrap">{t('dashboard.kpiVerified')}</p>
            <p className="mt-2 font-mono tabular-nums text-2xl font-semibold text-[#15803D]">
              {totals.verifiedRecords}
            </p>
          </div>
          <div className="p-4 flex flex-col justify-between">
            <p className="text-xs text-[#4B5B6B] whitespace-nowrap">Auto-Processed</p>
            <p className="mt-2 font-mono tabular-nums text-2xl font-semibold text-[#14533C]">
              {totals.autoProcessedRecords}
            </p>
          </div>
          <div className="p-4 flex flex-col justify-between">
            <p className="text-xs text-[#4B5B6B] whitespace-nowrap">{t('dashboard.kpiValidationErrors')}</p>
            <p className="mt-2 font-mono tabular-nums text-2xl font-semibold text-[#B91C1C]">
              {totals.recordsWithValidationIssues}
            </p>
          </div>
          <div className="p-4 flex flex-col justify-between">
            <p className="text-xs text-[#4B5B6B] whitespace-nowrap">{t('dashboard.kpiAvgConfidence')}</p>
            <p className="mt-2 font-mono tabular-nums text-2xl font-semibold text-[#0F1D2B]">
              {totals.averageConfidence.toFixed(1)}%
            </p>
          </div>
        </div>
      </section>

      {/* 7-Stage Processing Pipeline Architecture Strip */}
      <section className="bg-white border border-[#DCE3E0] rounded-lg p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-[#E5EAE8]">
          <div>
            <h3 className="text-sm font-semibold text-[#0F1D2B]">
              {t('dashboard.pipelineStagesTitle')}
            </h3>
            <p className="text-xs text-[#4B5B6B] mt-0.5">
              {t('dashboard.pipelineStagesSub')}
            </p>
          </div>
          <Link
            to="/history"
            className="text-xs font-medium text-[#14533C] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
          >
            <span>{t('nav.history')}</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        </div>

        <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {(metrics?.pipelineOverview ?? []).map((step, index) => (
            <div key={step.stage} className="relative flex flex-col justify-between p-3 bg-[#F8FAF9] border border-[#E5EAE8] rounded-md">
              <div className="flex items-center justify-between text-xs text-[#4B5B6B]">
                <span className="font-mono tabular-nums">0{index + 1}</span>
                {index < 6 && <ArrowRight className="w-3 h-3 text-[#526271] hidden lg:block" aria-hidden="true" />}
              </div>
              <p className="mt-2 text-xs font-semibold text-[#0F1D2B]">{step.label}</p>
              <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-[#14533C]">
                {step.completedCount}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Analytics Row: Verification Distribution & Records Over Time */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-[#DCE3E0] rounded-lg p-5">
          <div className="flex items-center justify-between pb-3 border-b border-[#E5EAE8]">
            <div>
              <h3 className="text-sm font-semibold text-[#0F1D2B]">
                {t('dashboard.statusChartTitle')}
              </h3>
              <p className="text-xs text-[#4B5B6B] mt-0.5">
                {t('dashboard.statusChartSub')}
              </p>
            </div>
            <BarChart3 className="w-4 h-4 text-[#4B5B6B]" aria-hidden="true" />
          </div>
          <div className="mt-4 h-56 w-full">
            {totals.totalLandRecords === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-[#4B5B6B]">
                {t('dashboard.noChartRecords')}
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={(metrics?.verificationDistribution ?? []).map((item) => ({
                    ...item,
                    shortLabel:
                      item.status === 'pending_verification'
                        ? 'Pending'
                        : item.status === 'auto_processed'
                          ? 'Auto'
                          : item.label,
                  }))}
                  margin={{ top: 8, right: 12, left: -16, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E5EAE8" vertical={false} />
                  <XAxis
                    dataKey="shortLabel"
                    interval={0}
                    tick={{ fontSize: 11, fill: '#4B5B6B' }}
                    axisLine={{ stroke: '#DCE3E0' }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: '#4B5B6B' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: '#EBF3EF', opacity: 0.6 }}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#DCE3E0',
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="count" name={t('dashboard.recordsLabel')} radius={[4, 4, 0, 0]} maxBarSize={44}>
                    {(metrics?.verificationDistribution ?? []).map((entry) => (
                      <Cell
                        key={entry.status}
                        fill={STATUS_BAR_COLORS[entry.status] || '#14533C'}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>

        <section className="bg-white border border-[#DCE3E0] rounded-lg p-5">
          <div className="pb-3 border-b border-[#E5EAE8]">
            <h3 className="text-sm font-semibold text-[#0F1D2B]">Records Processed Over Time</h3>
            <p className="text-xs text-[#4B5B6B] mt-0.5">
              Daily intake compared with officer-verified completions
            </p>
          </div>
          <div className="mt-4 h-56 w-full">
            {(metrics?.recordsOverTime.length ?? 0) === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-[#4B5B6B]">
                Processing timeline will populate after document intake.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={metrics?.recordsOverTime ?? []}
                  margin={{ top: 8, right: 12, left: -16, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E5EAE8" vertical={false} />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 11, fill: '#4B5B6B' }}
                    axisLine={{ stroke: '#DCE3E0' }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: '#4B5B6B' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: '#EBF3EF', opacity: 0.6 }}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#DCE3E0',
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="processed" name="Processed" fill="#14533C" radius={[4, 4, 0, 0]} maxBarSize={32} />
                  <Bar dataKey="verified" name={t('status.verified')} fill="#15803D" radius={[4, 4, 0, 0]} maxBarSize={32} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>
      </div>

      {/* Bottom Row: Document/OCR Summary + Validation Issues + Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="bg-white border border-[#DCE3E0] rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0F1D2B] pb-3 border-b border-[#E5EAE8]">
            Document Types &amp; OCR Results
          </h3>
          <div className="mt-4 space-y-5">
            <div>
              <p className="text-xs font-medium text-[#4B5B6B] mb-2">By Format</p>
              <dl className="space-y-2 text-sm">
                {(metrics?.documentTypeDistribution ?? []).map((item) => (
                  <div key={item.type} className="flex items-center justify-between">
                    <dt className="text-[#334155]">{item.label}</dt>
                    <dd className="font-mono tabular-nums font-semibold text-[#0F1D2B]">
                      {item.count}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
            <div className="pt-4 border-t border-[#E5EAE8]">
              <p className="text-xs font-medium text-[#4B5B6B] mb-2">OCR Engine Outcomes</p>
              <dl className="space-y-2 text-sm">
                {(metrics?.ocrStatusDistribution ?? []).map((item) => (
                  <div key={item.status} className="flex items-center justify-between">
                    <dt className="text-[#334155]">{item.label}</dt>
                    <dd className="font-mono tabular-nums font-semibold text-[#0F1D2B]">
                      {item.count}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        <section className="bg-white border border-[#DCE3E0] rounded-lg p-5">
          <div className="flex items-center justify-between pb-3 border-b border-[#E5EAE8]">
            <h3 className="text-sm font-semibold text-[#0F1D2B]">Open Validation Findings</h3>
            <Link to="/verification" className="text-xs font-medium text-[#14533C] hover:underline">
              {t('nav.verification')}
            </Link>
          </div>
          {(metrics?.validationIssueBreakdown.length ?? 0) === 0 ? (
            <p className="mt-4 text-xs text-[#4B5B6B]">
              No unresolved validation findings recorded.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-[#E5EAE8]">
              {metrics?.validationIssueBreakdown.map((item) => (
                <li key={item.category} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                  <div className="min-w-0">
                    <p className="text-[#0F1D2B] truncate">{item.category}</p>
                    <SeverityText severity={item.severity} />
                  </div>
                  <span className="font-mono tabular-nums font-semibold text-[#0F1D2B] shrink-0">
                    {item.count}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="bg-white border border-[#DCE3E0] rounded-lg p-5">
          <div className="flex items-center justify-between pb-3 border-b border-[#E5EAE8]">
            <h3 className="text-sm font-semibold text-[#0F1D2B]">{t('dashboard.recentActivityTitle')}</h3>
            <Link to="/audit" className="text-xs font-medium text-[#14533C] hover:underline">
              {t('dashboard.viewAllLogs')}
            </Link>
          </div>
          {(metrics?.recentActivity.length ?? 0) === 0 ? (
            <p className="mt-4 text-xs text-[#4B5B6B]">{t('dashboard.noActivity')}</p>
          ) : (
            <ul className="mt-3 divide-y divide-[#E5EAE8]">
              {metrics?.recentActivity.slice(0, 6).map((log) => (
                <li key={log.id} className="py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[#0F1D2B] truncate">
                      {formatActionLabel(log.action)}
                    </span>
                    <span className="font-mono tabular-nums text-[#4B5B6B] shrink-0">
                      {formatDateTime(log.createdAt)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[#4B5B6B] truncate">
                    {log.actorLabel}
                    {log.entityId ? ` · ${log.entityType} #${log.entityId}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
