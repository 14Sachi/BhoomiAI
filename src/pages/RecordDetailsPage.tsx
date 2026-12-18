import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckSquare, ExternalLink } from 'lucide-react';
import {
  ConfidenceText,
  SeverityText,
  ValidationStatusText,
  VerificationStatusText,
  formatActionLabel,
  formatBytes,
  formatDateTime,
} from '../components/StatusText.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import type { TranslationKey } from '../i18n/en.ts';
import { bhoomiApi, fetchProtectedFileBlob } from '../services/api.ts';
import {
  isRecordIncomplete,
  LAND_FIELD_LABELS,
  type LandFieldName,
  type LandRecordDetail,
} from '../types/bhoomi.ts';

export function RecordDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const recordId = Number(id);
  const { t } = useI18n();

  const [record, setRecord] = useState<LandRecordDetail | null>(null);
  const [originalFile, setOriginalFile] = useState<{
    url: string;
    contentType: string;
    textContent?: string;
  } | null>(null);
  const [processedImageUrl, setProcessedImageUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (!Number.isInteger(recordId) || recordId <= 0) {
        setError('Invalid record ID.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await bhoomiApi.getRecordDetail(recordId);
        if (!active) return;
        setRecord(res.record);

        try {
          const orig = await fetchProtectedFileBlob(res.record.document.id, 'original');
          if (active) setOriginalFile(orig);
        } catch {
          // ignore file preview load failure
        }

        if (res.record.document.hasProcessedImage) {
          try {
            const proc = await fetchProtectedFileBlob(res.record.document.id, 'processed');
            if (active) setProcessedImageUrl(proc.url);
          } catch {
            // ignore
          }
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load record details.');
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => {
      active = false;
    };
  }, [recordId]);

  if (loading) {
    return (
      <div role="status" className="p-8 text-sm text-[#4B5B6B]">
        {t('detail.loading')}
      </div>
    );
  }

  if (error || !record) {
    return (
      <div className="bg-white border border-[#DCE3E0] rounded-lg p-8 text-center">
        <p className="text-sm font-semibold text-[#B91C1C]">{error || t('detail.notFound')}</p>
        <Link
          to="/records"
          className="mt-4 inline-block px-4 py-2 text-xs font-medium text-white bg-[#14533C] rounded-md"
        >
          {t('detail.backToRepo')}
        </Link>
      </div>
    );
  }

  const getFieldLabel = (fieldName: string) => {
    const key = `fields.${fieldName}` as TranslationKey;
    return LAND_FIELD_LABELS[fieldName as LandFieldName] ? t(key) : fieldName;
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <Link
            to="/records"
            className="inline-flex items-center gap-1 text-xs font-medium text-[#14533C] hover:underline"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{t('detail.backToRepo')}</span>
          </Link>
          <h2 className="text-xl font-bold text-[#0F1D2B]">
            #{record.id} — {record.ownerName || t('common.notFound')}
          </h2>
          <div className="flex flex-wrap items-center gap-3 text-xs text-[#4B5B6B]">
            <VerificationStatusText status={record.verificationStatus} />
            <span aria-hidden="true">·</span>
            <ValidationStatusText
              status={record.validationStatus}
              hasDuplicateRisk={record.hasDuplicateRisk}
            />
            <span aria-hidden="true">·</span>
            <ConfidenceText
              score={record.overallConfidence}
              tier={record.confidenceTier}
              isIncomplete={isRecordIncomplete(record)}
            />
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {t('fields.surveyNumber')}: {record.surveyNumber || t('common.notFound')}
            </span>
          </div>
        </div>

        <Link
          to={`/verification/${record.id}`}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors whitespace-nowrap self-start sm:self-auto"
        >
          <CheckSquare className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{t('detail.openWorkspace')}</span>
        </Link>
      </div>

      {/* Section 1: Document Information & Protected Previews */}
      <section className="bg-white border border-[#DCE3E0] rounded-lg p-5 space-y-4">
        <h3 className="text-sm font-semibold text-[#0F1D2B] pb-3 border-b border-[#E5EAE8]">
          {t('detail.sourceDocTitle')}
        </h3>
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <dt className="text-[#4B5B6B]">{t('detail.originalFilename')}</dt>
            <dd className="mt-1 font-medium text-[#0F1D2B] break-all">
              {record.document.originalFilename}
            </dd>
          </div>
          <div>
            <dt className="text-[#4B5B6B]">{t('detail.fileTypeSize')}</dt>
            <dd className="mt-1 font-mono tabular-nums text-[#0F1D2B]">
              {record.document.documentType} · {formatBytes(record.document.fileSizeBytes)}
            </dd>
          </div>
          <div>
            <dt className="text-[#4B5B6B]">{t('detail.uploadedByDate')}</dt>
            <dd className="mt-1 text-[#0F1D2B]">
              {record.document.uploadedByName || 'System'} ·{' '}
              <span className="font-mono tabular-nums">
                {formatDateTime(record.document.createdAt)}
              </span>
            </dd>
          </div>
          <div>
            <dt className="text-[#4B5B6B]">{t('detail.languageHint')}</dt>
            <dd className="mt-1 font-mono text-[#0F1D2B]">{record.document.languageHint}</dd>
          </div>
        </dl>

        {originalFile && (
          <div className="pt-4 border-t border-[#E5EAE8] grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div>
              <p className="text-xs font-medium text-[#334155] mb-2">
                {t('detail.scanPreview')}
              </p>
              {originalFile.contentType.startsWith('image/') ? (
                <img
                  src={originalFile.url}
                  alt={`Original document ${record.document.originalFilename}`}
                  className="w-full max-h-[380px] object-contain border border-[#DCE3E0] rounded bg-[#FAFBFB]"
                />
              ) : originalFile.textContent !== undefined ? (
                <pre
                  tabIndex={0}
                  aria-label={t('detail.scanPreview')}
                  className="p-3 bg-[#F8FAF9] border border-[#E5EAE8] rounded text-xs font-mono text-[#0F1D2B] whitespace-pre-wrap max-h-64 overflow-auto"
                >
                  {originalFile.textContent}
                </pre>
              ) : (
                <p className="text-xs text-[#4B5B6B]">({originalFile.contentType})</p>
              )}
            </div>
            {processedImageUrl && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-[#334155]">
                    {t('detail.preprocessedTitle')}
                  </p>
                  {record.document.preprocessingMeta?.qualityAssessment && (
                    <span
                      className={`font-mono text-xs font-semibold ${
                        record.document.preprocessingMeta.qualityAssessment === 'clear'
                          ? 'text-[#15803D]'
                          : 'text-[#9A3412]'
                      }`}
                    >
                      Scan Quality:{' '}
                      {record.document.preprocessingMeta.qualityAssessment === 'clear'
                        ? 'Clear'
                        : 'Unclear (Restored)'}
                    </span>
                  )}
                </div>
                <img
                  src={processedImageUrl}
                  alt={`Preprocessed scan for ${record.document.originalFilename}`}
                  className="w-full max-h-[380px] object-contain border border-[#DCE3E0] rounded bg-[#FAFBFB]"
                />
                {record.document.preprocessingMeta && (
                  <div className="text-[11px] text-[#4B5B6B] space-y-0.5 font-mono tabular-nums">
                    {record.document.preprocessingMeta.sharpnessScore !== undefined && (
                      <p>
                        Sharpness: {record.document.preprocessingMeta.sharpnessScore} · Skew:{' '}
                        {record.document.preprocessingMeta.estimatedSkewDeg ?? 0}°
                        {record.document.preprocessingMeta.selectedVariant
                          ? ` · OCR Pass: ${record.document.preprocessingMeta.selectedVariant}`
                          : ''}
                      </p>
                    )}
                    {record.document.preprocessingMeta.qualityIssues &&
                      record.document.preprocessingMeta.qualityIssues.length > 0 && (
                        <p className="text-[#9A3412] font-sans">
                          Detected Issues:{' '}
                          {record.document.preprocessingMeta.qualityIssues
                            .map((q) => q.replace(/_/g, ' '))
                            .join(' · ')}
                        </p>
                      )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {record.document.pipelineStages && record.document.pipelineStages.length > 0 && (
          <div className="pt-4 border-t border-[#E5EAE8]">
            <p className="text-xs font-medium text-[#334155] mb-2">{t('detail.pipelineTitle')}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
              {record.document.pipelineStages.map((s) => (
                <div key={s.stage} className="p-2.5 bg-[#FAFBFB] border border-[#E5EAE8] rounded">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0F1D2B]">{s.label}</span>
                    <span className="font-mono tabular-nums text-[11px] text-[#4B5B6B]">
                      {s.durationMs}ms
                    </span>
                  </div>
                  <p className="mt-1 text-[#4B5B6B] leading-snug">{s.summary}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Section 2: Extracted Structured Fields */}
      <section className="bg-white border border-[#DCE3E0] rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E5EAE8]">
          <h3 className="text-sm font-semibold text-[#0F1D2B]">{t('detail.fieldsTitle')}</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#E5EAE8] bg-[#FAFBFB] text-xs font-medium text-[#4B5B6B]">
                <th className="py-2.5 px-4">{t('detail.colField')}</th>
                <th className="py-2.5 px-4">{t('detail.colValue')}</th>
                <th className="py-2.5 px-4">{t('queue.colStatus')}</th>
                <th className="py-2.5 px-4">{t('detail.colConfidence')}</th>
                <th className="py-2.5 px-4">{t('detail.colSource')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5EAE8]">
              {record.extractedFields.map((field) => {
                const displayVal = field.correctedValue ?? field.extractedValue;
                return (
                  <tr key={field.fieldName} className="hover:bg-[#FAFBFB]">
                    <td className="py-2.5 px-4 text-xs font-medium text-[#334155] whitespace-nowrap">
                      {getFieldLabel(field.fieldName)}
                    </td>
                    <td className="py-2.5 px-4 text-sm text-[#0F1D2B]">
                      {displayVal || <span className="text-[#526271] italic">{t('common.notFound')}</span>}
                      {field.correctedValue &&
                        field.extractedValue &&
                        field.correctedValue !== field.extractedValue && (
                          <span className="block text-[11px] text-[#4B5B6B]">
                            Original OCR value: {field.extractedValue}
                          </span>
                        )}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-[#4B5B6B] capitalize whitespace-nowrap">
                      {field.status.replace('_', ' ')}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-[#0F1D2B] whitespace-nowrap">
                      {field.confidence.toFixed(0)}%
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-[#4B5B6B] max-w-md truncate">
                      {field.sourceSnippet || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Sections 3 & 4: OCR Information + Validation Information */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-[#DCE3E0] rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#0F1D2B] pb-3 border-b border-[#E5EAE8]">
            {t('detail.ocrTitle')}
          </h3>
          {record.ocr ? (
            <>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#4B5B6B] font-mono tabular-nums">
                <span>Engine: {record.ocr.engine}</span>
                <span>Language: {record.ocr.languageUsed}</span>
                <span>Status: {record.ocr.processingStatus}</span>
                <span>Confidence: {record.ocr.meanConfidence.toFixed(1)}%</span>
                <span>Time: {record.ocr.processingTimeMs}ms</span>
              </div>
              {record.ocr.errorInfo && (
                <p className="text-xs text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] p-2.5 rounded">
                  {record.ocr.errorInfo}
                </p>
              )}
              <pre
                tabIndex={0}
                aria-label={t('detail.ocrTitle')}
                className="p-3.5 bg-[#F8FAF9] border border-[#E5EAE8] rounded text-xs font-mono text-[#0F1D2B] whitespace-pre-wrap max-h-72 overflow-auto leading-relaxed"
              >
                {record.ocr.rawText || '(No text extracted)'}
              </pre>
            </>
          ) : (
            <p className="text-xs text-[#4B5B6B]">{t('detail.noOcr')}</p>
          )}
        </section>

        <section className="bg-white border border-[#DCE3E0] rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between pb-3 border-b border-[#E5EAE8]">
            <h3 className="text-sm font-semibold text-[#0F1D2B]">
              {t('detail.validationTitle', { count: record.validationIssues.length })}
            </h3>
            <ValidationStatusText
              status={record.validationStatus}
              hasDuplicateRisk={record.hasDuplicateRisk}
            />
          </div>
          {record.validationIssues.length === 0 ? (
            <p className="text-xs text-[#15803D]">{t('detail.noValidation')}</p>
          ) : (
            <ul className="divide-y divide-[#E5EAE8]">
              {record.validationIssues.map((issue, idx) => (
                <li key={issue.id ?? idx} className="py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0F1D2B]">
                      {getFieldLabel(issue.fieldName)}
                    </span>
                    <SeverityText severity={issue.severity} />
                  </div>
                  <p className="text-[#334155]">{issue.description}</p>
                  {issue.suggestedCorrection && (
                    <p className="text-[#4B5B6B]">{issue.suggestedCorrection}</p>
                  )}
                  {issue.duplicateRecordId && (
                    <Link
                      to={`/records/${issue.duplicateRecordId}`}
                      className="inline-flex items-center gap-1 text-[#14533C] font-medium hover:underline"
                    >
                      <span>#{issue.duplicateRecordId}</span>
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Sections 5 & 6: Verification Info + Chronological Audit History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-[#DCE3E0] rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#0F1D2B] pb-3 border-b border-[#E5EAE8]">
            {t('detail.verificationTitle')}
          </h3>
          <dl className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <dt className="text-[#4B5B6B]">{t('detail.currentStatus')}</dt>
              <dd className="mt-1">
                <VerificationStatusText status={record.verificationStatus} />
              </dd>
            </div>
            <div>
              <dt className="text-[#4B5B6B]">{t('detail.verifiedBy')}</dt>
              <dd className="mt-1 text-[#0F1D2B] font-medium">
                {record.verifiedByName || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#4B5B6B]">{t('detail.verifiedTimestamp')}</dt>
              <dd className="mt-1 font-mono tabular-nums text-[#0F1D2B]">
                {formatDateTime(record.verifiedAt)}
              </dd>
            </div>
            <div>
              <dt className="text-[#4B5B6B]">{t('detail.notes')}</dt>
              <dd className="mt-1 text-[#334155]">{record.reviewNotes || '—'}</dd>
            </div>
          </dl>

          {record.verificationHistory.length > 0 && (
            <ul className="pt-3 border-t border-[#E5EAE8] divide-y divide-[#E5EAE8]">
              {record.verificationHistory.map((h) => (
                <li key={h.id} className="py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0F1D2B]">
                      {formatActionLabel(h.action)} · {h.actorName}
                    </span>
                    <span className="font-mono tabular-nums text-[#4B5B6B]">
                      {formatDateTime(h.createdAt)}
                    </span>
                  </div>
                  {h.notes && <p className="mt-0.5 text-[#4B5B6B]">{h.notes}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="bg-white border border-[#DCE3E0] rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#0F1D2B] pb-3 border-b border-[#E5EAE8]">
            {t('detail.auditTitle')}
          </h3>
          {record.auditHistory.length === 0 ? (
            <p className="text-xs text-[#4B5B6B]">{t('detail.noAudit')}</p>
          ) : (
            <ul className="divide-y divide-[#E5EAE8]">
              {record.auditHistory.map((log) => (
                <li key={log.id} className="py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0F1D2B]">
                      {formatActionLabel(log.action)}
                    </span>
                    <span className="font-mono tabular-nums text-[#4B5B6B]">
                      {formatDateTime(log.createdAt)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[#4B5B6B]">{log.actorLabel}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
