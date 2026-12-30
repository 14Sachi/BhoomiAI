import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckSquare, ExternalLink, RefreshCw } from 'lucide-react';
import {
  ConfidenceText,
  SeverityText,
  ValidationStatusText,
  VerificationStatusText,
  formatActionLabel,
  formatBytes,
  formatDateTime,
} from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import type { TranslationKey } from '../i18n/en.ts';
import { getDisplayOcrFailureText } from '../pipeline/ocrFailure.ts';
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
  const { user } = useAuth();
  const canRerunOcr = user?.role === 'administrator' || user?.role === 'officer';

  const [record, setRecord] = useState<LandRecordDetail | null>(null);
  const [originalFile, setOriginalFile] = useState<{
    url: string;
    contentType: string;
    textContent?: string;
  } | null>(null);
  const [processedImageUrl, setProcessedImageUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [rerunning, setRerunning] = useState(false);
  const [rerunFeedback, setRerunFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadRecord = useCallback(async () => {
    if (!Number.isInteger(recordId) || recordId <= 0) {
      setError('Invalid record ID.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await bhoomiApi.getRecordDetail(recordId);
      setRecord(res.record);

      try {
        const orig = await fetchProtectedFileBlob(res.record.document.id, 'original');
        setOriginalFile(orig);
      } catch {
        // ignore file preview load failure
      }

      if (res.record.document.hasProcessedImage) {
        try {
          const proc = await fetchProtectedFileBlob(res.record.document.id, 'processed');
          setProcessedImageUrl(proc.url);
        } catch {
          // ignore
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load record details.');
    } finally {
      setLoading(false);
    }
  }, [recordId]);

  useEffect(() => {
    void loadRecord();
  }, [loadRecord]);

  const handleRerunOcr = async () => {
    if (!record) return;
    setRerunning(true);
    setRerunFeedback(null);
    try {
      const res = await bhoomiApi.rerunDocumentOcr(record.document.id);
      await loadRecord();
      setRerunFeedback({
        type: res.processingStatus === 'failed' ? 'error' : 'success',
        message:
          res.processingStatus === 'failed'
            ? res.errorMessage || 'OCR failed again.'
            : `Re-run OCR completed${res.meanConfidence != null ? ` (${res.meanConfidence.toFixed(1)}%)` : ''}.${res.warning ? ` ${res.warning}` : ''}`,
      });
    } catch (err) {
      setRerunFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to re-run OCR.',
      });
    } finally {
      setRerunning(false);
    }
  };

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
              isIncomplete={isRecordIncomplete(record, record.documentKindHint)}
              ocrConfidence={record.ocr?.meanConfidence ?? record.ocrConfidence}
              extractionConfidence={record.extractionConfidence}
              extractedFieldCount={record.extractedFieldCount}
              ocrStatus={record.ocr?.processingStatus ?? record.ocrStatus}
              processingStatus={record.document.processingStatus}
              failureReason={record.ocr?.failureReason ?? record.ocrFailureReason}
              errorInfo={record.ocr?.errorInfo ?? record.document.errorMessage}
            />
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {t('fields.surveyNumber')}: {record.surveyNumber || t('common.notFound')}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
          {canRerunOcr &&
            (record.document.processingStatus === 'failed' ||
              record.ocr?.processingStatus === 'failed') && (
              <button
                type="button"
                disabled={rerunning}
                onClick={handleRerunOcr}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#0F1D2B] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${rerunning ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{rerunning ? 'Re-running OCR…' : 'Re-run OCR'}</span>
              </button>
            )}
          <Link
            to={`/verification/${record.id}`}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors whitespace-nowrap"
          >
            <CheckSquare className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{t('detail.openWorkspace')}</span>
          </Link>
        </div>
      </div>

      {rerunFeedback && (
        <div
          role={rerunFeedback.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-md border text-sm ${
            rerunFeedback.type === 'success'
              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
              : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
          }`}
        >
          {rerunFeedback.message}
        </div>
      )}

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
          <div>
            <dt className="text-[#4B5B6B]">{t('upload.documentKindLabel')}</dt>
            <dd className="mt-1 font-medium text-[#0F1D2B]">
              {record.documentKindHint === 'sale_deed'
                ? t('upload.kindSaleDeed')
                : t('upload.kindExtract')}
            </dd>
          </div>
          <div>
            <dt className="text-[#4B5B6B]">OCR Confidence</dt>
            <dd className="mt-1 font-mono tabular-nums font-medium text-[#0F1D2B]">
              {record.ocr?.processingStatus === 'failed' ||
              record.document.processingStatus === 'failed'
                ? getDisplayOcrFailureText(
                    record.ocr?.failureReason ?? record.ocrFailureReason,
                    record.ocr?.errorInfo ?? record.document.errorMessage,
                    record.ocr?.processingStatus ?? 'failed',
                  )
                : (record.ocr?.meanConfidence ?? record.ocrConfidence) != null
                  ? `${(record.ocr?.meanConfidence ?? record.ocrConfidence ?? 0).toFixed(1)}%`
                  : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-[#4B5B6B]">Field Extraction Confidence</dt>
            <dd className="mt-1 font-mono tabular-nums font-medium text-[#0F1D2B]">
              {record.extractedFieldCount === 0
                ? '0.0% (0 fields extracted)'
                : `${(record.extractionConfidence ?? 0).toFixed(1)}% (${record.extractedFieldCount ?? 0} fields)`}
            </dd>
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
                      <span>{field.status.replace('_', ' ')}</span>
                      {field.source === 'llm' && (
                        <span className="ml-1.5 text-[10px] font-mono uppercase text-[#1E40AF] border border-[#BFDBFE] bg-[#EFF6FF] px-1 py-0.5 rounded">
                          LLM
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-[#0F1D2B] whitespace-nowrap">
                      {field.confidence.toFixed(0)}%
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-[#4B5B6B] max-w-md">
                      <div className="truncate" title={field.sourceSnippet ?? undefined}>
                        {field.sourceSnippet || '—'}
                      </div>
                      {field.evidenceStart != null && field.evidenceEnd != null && (
                        <div className="text-[10px] text-[#526271] tabular-nums">
                          chars {field.evidenceStart}–{field.evidenceEnd}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {(record.ownerRelation || record.documentKindHint === 'sale_deed') && (
                <tr className="hover:bg-[#FAFBFB] bg-[#F8FAF9]/60">
                  <td className="py-2.5 px-4 text-xs font-medium text-[#334155] whitespace-nowrap">
                    Owner / Seller Relation
                  </td>
                  <td className="py-2.5 px-4 text-sm text-[#0F1D2B]">
                    {record.ownerRelation || (
                      <span className="text-[#526271] italic">{t('common.notFound')}</span>
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-xs text-[#4B5B6B] capitalize whitespace-nowrap">
                    {record.ownerRelation ? 'extracted' : 'not found'}
                  </td>
                  <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-[#0F1D2B] whitespace-nowrap">
                    —
                  </td>
                  <td className="py-2.5 px-4 font-mono text-xs text-[#4B5B6B] max-w-md truncate">
                    —
                  </td>
                </tr>
              )}
              {(record.buyerName || record.buyerField || record.documentKindHint === 'sale_deed') && (
                <tr className="hover:bg-[#FAFBFB] bg-[#F8FAF9]/60">
                  <td className="py-2.5 px-4 text-xs font-medium text-[#334155] whitespace-nowrap">
                    Buyer / Purchaser
                  </td>
                  <td className="py-2.5 px-4 text-sm text-[#0F1D2B]">
                    {record.buyerName || (
                      <span className="text-[#526271] italic">{t('common.notFound')}</span>
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-xs text-[#4B5B6B] capitalize whitespace-nowrap">
                    <span>
                      {(record.buyerField?.status ?? (record.buyerName ? 'extracted' : 'not_found')).replace('_', ' ')}
                    </span>
                    {record.buyerField?.source === 'llm' && (
                      <span className="ml-1.5 text-[10px] font-mono uppercase text-[#1E40AF] border border-[#BFDBFE] bg-[#EFF6FF] px-1 py-0.5 rounded">
                        LLM
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-[#0F1D2B] whitespace-nowrap">
                    {(record.buyerField?.confidence ?? 0).toFixed(0)}%
                  </td>
                  <td className="py-2.5 px-4 font-mono text-xs text-[#4B5B6B] max-w-md">
                    <div className="truncate" title={record.buyerField?.sourceSnippet ?? undefined}>
                      {record.buyerField?.sourceSnippet || '—'}
                    </div>
                    {record.buyerField?.evidenceStart != null &&
                      record.buyerField?.evidenceEnd != null && (
                        <div className="text-[10px] text-[#526271] tabular-nums">
                          chars {record.buyerField.evidenceStart}–{record.buyerField.evidenceEnd}
                        </div>
                      )}
                  </td>
                </tr>
              )}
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
                {record.ocr.processingStatus === 'failed' ||
                record.document.processingStatus === 'failed' ? (
                  <span className="text-[#B91C1C] font-semibold">
                    {getDisplayOcrFailureText(
                      record.ocr.failureReason,
                      record.ocr.errorInfo ?? record.document.errorMessage,
                      record.ocr.processingStatus,
                    )}
                  </span>
                ) : (
                  <span>Confidence: {record.ocr.meanConfidence.toFixed(1)}%</span>
                )}
                <span>Time: {record.ocr.processingTimeMs}ms</span>
              </div>
              {record.ocr.errorInfo && (
                <p
                  className={`text-xs p-2.5 rounded border ${
                    record.ocr.processingStatus === 'failed'
                      ? 'text-[#991B1B] bg-[#FEF2F2] border-[#FECACA]'
                      : 'text-[#92400E] bg-[#FFFBEB] border-[#FDE68A]'
                  }`}
                >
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
