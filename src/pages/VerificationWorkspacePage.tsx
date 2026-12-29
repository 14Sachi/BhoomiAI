import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  Save,
  XCircle,
} from 'lucide-react';
import {
  ConfidenceText,
  ConfirmDialog,
  OcrNoticeText,
  SeverityText,
  ValidationStatusText,
  VerificationStatusText,
  formatActionLabel,
  formatDateTime,
} from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import { getDisplayOcrFailureText } from '../pipeline/ocrFailure.ts';
import { bhoomiApi, fetchProtectedFileBlob } from '../services/api.ts';
import {
  isRecordIncomplete,
  LAND_FIELD_ORDER,
  type LandFieldName,
  type LandRecordDetail,
} from '../types/bhoomi.ts';

type InspectorTab = 'original' | 'processed' | 'ocr';

const INSPECTOR_TABS: InspectorTab[] = ['original', 'processed', 'ocr'];

export function VerificationWorkspacePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { t } = useI18n();
  const { user } = useAuth();
  const canRerunOcr = user?.role === 'administrator' || user?.role === 'officer';
  const recordId = Number(id);

  const [record, setRecord] = useState<LandRecordDetail | null>(null);
  const [formValues, setFormValues] = useState<Record<LandFieldName, string>>(
    {} as Record<LandFieldName, string>,
  );
  const [ownerRelationValue, setOwnerRelationValue] = useState('');
  const [buyerNameValue, setBuyerNameValue] = useState('');
  const [notes, setNotes] = useState('');
  const [activeTab, setActiveTab] = useState<InspectorTab>('original');
  const [originalPreview, setOriginalPreview] = useState<{
    url: string;
    contentType: string;
    textContent?: string;
  } | null>(null);
  const [processedPreview, setProcessedPreview] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'verified' | 'rejected' | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null,
  );

  const loadRecord = useCallback(async () => {
    if (!Number.isInteger(recordId) || recordId <= 0) return;
    setLoading(true);
    try {
      const res = await bhoomiApi.getRecordDetail(recordId);
      const rec = res.record;
      setRecord(rec);
      setNotes(rec.reviewNotes || '');

      const nextValues = {} as Record<LandFieldName, string>;
      for (const name of LAND_FIELD_ORDER) {
        if (name === 'area') {
          nextValues[name] =
            rec.areaRaw ?? (rec.area !== null && rec.area !== undefined ? String(rec.area) : '');
        } else {
          nextValues[name] = ((rec as unknown as Record<string, unknown>)[name] as string) || '';
        }
      }
      setFormValues(nextValues);
      setOwnerRelationValue(rec.ownerRelation || '');
      setBuyerNameValue(rec.buyerName || '');

      try {
        const orig = await fetchProtectedFileBlob(rec.document.id, 'original');
        setOriginalPreview((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url);
          return orig;
        });
      } catch {
        setOriginalPreview(null);
      }

      if (rec.document.hasProcessedImage) {
        try {
          const proc = await fetchProtectedFileBlob(rec.document.id, 'processed');
          setProcessedPreview((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return proc.url;
          });
        } catch {
          setProcessedPreview(null);
        }
      } else {
        setProcessedPreview(null);
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to load record for verification.',
      });
    } finally {
      setLoading(false);
    }
  }, [recordId]);

  useEffect(() => {
    loadRecord();
  }, [loadRecord]);

  const handleSaveCorrections = async () => {
    if (!record) return;
    setSaving(true);
    setFeedback(null);
    try {
      const payload: Record<string, string | null> = {};
      for (const name of LAND_FIELD_ORDER) {
        const trimmed = (formValues[name] || '').trim();
        payload[name] = trimmed === '' ? null : trimmed;
      }
      const trimmedRelation = ownerRelationValue.trim();
      if ((trimmedRelation || null) !== (record.ownerRelation || null)) {
        payload.ownerRelation = trimmedRelation === '' ? null : trimmedRelation;
      }
      const trimmedBuyer = buyerNameValue.trim();
      if ((trimmedBuyer || null) !== (record.buyerName || null)) {
        payload.buyerName = trimmedBuyer === '' ? null : trimmedBuyer;
      }
      const res = await bhoomiApi.saveRecordCorrections(record.id, payload, notes);
      await loadRecord();
      setFeedback({
        type: 'success',
        message:
          res.modifiedFields.length > 0
            ? `Saved corrections to ${res.modifiedFields.length} field(s) and re-ran validation checks.`
            : 'Review notes saved and validation checks refreshed.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save corrections.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDecision = async (decision: 'verified' | 'rejected') => {
    if (!record) return;
    setSaving(true);
    setFeedback(null);
    try {
      const payload: Record<string, string | null> = {};
      for (const name of LAND_FIELD_ORDER) {
        const trimmed = (formValues[name] || '').trim();
        payload[name] = trimmed === '' ? null : trimmed;
      }
      const trimmedRelation = ownerRelationValue.trim();
      if ((trimmedRelation || null) !== (record.ownerRelation || null)) {
        payload.ownerRelation = trimmedRelation === '' ? null : trimmedRelation;
      }
      const trimmedBuyer = buyerNameValue.trim();
      if ((trimmedBuyer || null) !== (record.buyerName || null)) {
        payload.buyerName = trimmedBuyer === '' ? null : trimmedBuyer;
      }
      await bhoomiApi.saveRecordCorrections(record.id, payload, notes);
      await bhoomiApi.submitVerificationDecision(record.id, decision, notes);
      setConfirmAction(null);
      await loadRecord();
      setFeedback({
        type: 'success',
        message:
          decision === 'verified'
            ? 'Record has been officially verified and logged to audit history.'
            : 'Record has been marked rejected and logged to audit history.',
      });
    } catch (err) {
      setConfirmAction(null);
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update verification status.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRerunOcr = async () => {
    if (!record) return;
    setRerunning(true);
    setFeedback(null);
    try {
      const res = await bhoomiApi.rerunDocumentOcr(record.document.id);
      await loadRecord();
      setFeedback({
        type: res.processingStatus === 'failed' ? 'error' : 'success',
        message:
          res.processingStatus === 'failed'
            ? res.errorMessage || 'OCR failed again.'
            : `Re-run OCR completed${res.meanConfidence != null ? ` (${res.meanConfidence.toFixed(1)}%)` : ''}.${res.warning ? ` ${res.warning}` : ''}`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to re-run OCR.',
      });
    } finally {
      setRerunning(false);
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (idx + 1) % INSPECTOR_TABS.length;
    else if (e.key === 'ArrowLeft')
      nextIndex = (idx - 1 + INSPECTOR_TABS.length) % INSPECTOR_TABS.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = INSPECTOR_TABS.length - 1;

    if (nextIndex !== null) {
      e.preventDefault();
      const nextTab = INSPECTOR_TABS[nextIndex];
      setActiveTab(nextTab);
      document.getElementById(`inspector-tab-${nextTab}`)?.focus();
    }
  };

  if (loading && !record) {
    return (
      <div role="status" className="p-8 text-sm text-[#4B5B6B]">
        {t('workspace.loading')}
      </div>
    );
  }

  if (!record) {
    return (
      <div className="bg-white border border-[#DCE3E0] rounded-lg p-8 text-center">
        <p className="text-sm font-semibold text-[#0F1D2B]">{t('workspace.notFound')}</p>
        <button
          type="button"
          onClick={() => navigate('/verification')}
          className="mt-4 px-4 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md"
        >
          {t('workspace.backToQueue')}
        </button>
      </div>
    );
  }

  const fieldMap = new Map(record.extractedFields.map((f) => [f.fieldName, f]));
  const inspectorTabs: Array<{ key: InspectorTab; label: string }> = [
    { key: 'original', label: t('workspace.tabOriginal') },
    { key: 'processed', label: t('workspace.tabPreprocessed') },
    { key: 'ocr', label: t('workspace.tabOcr') },
  ];

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-3 text-xs text-[#4B5B6B]">
            <Link
              to="/verification"
              className="inline-flex items-center gap-1 text-[#14533C] font-medium hover:underline"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('workspace.backToQueue')}</span>
            </Link>
            <span aria-hidden="true">·</span>
            <Link
              to={`/records/${record.id}`}
              className="inline-flex items-center gap-1 text-[#4B5B6B] hover:text-[#0F1D2B]"
            >
              <span>{t('workspace.fullDetails')}</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-bold text-[#0F1D2B]">
              #{record.id} — {record.document.originalFilename}
            </h2>
          </div>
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
            <span className="font-medium text-[#334155]">
              {record.documentKindHint === 'sale_deed'
                ? t('upload.kindSaleDeed')
                : t('upload.kindExtract')}
            </span>
          </div>
          <OcrNoticeText
            show="warning"
            failureReason={record.ocr?.failureReason ?? record.ocrFailureReason}
            errorInfo={record.ocr?.errorInfo ?? record.document.errorMessage}
            ocrStatus={record.ocr?.processingStatus ?? record.ocrStatus}
            processingStatus={record.document.processingStatus}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canRerunOcr &&
            (record.document.processingStatus === 'failed' ||
              record.ocr?.processingStatus === 'failed') && (
              <button
                type="button"
                disabled={saving || rerunning}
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
          <button
            type="button"
            disabled={saving || rerunning}
            onClick={handleSaveCorrections}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#0F1D2B] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md transition-colors whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{t('workspace.saveCorrections')}</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => setConfirmAction('rejected')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#B91C1C] bg-white border border-[#FECACA] hover:bg-[#FEF2F2] rounded-md transition-colors whitespace-nowrap"
          >
            <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{t('workspace.reject')}</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => setConfirmAction('verified')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors whitespace-nowrap"
          >
            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{t('workspace.verifyRecord')}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-md border text-sm ${
            feedback.type === 'success'
              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
              : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* Main Side-by-Side Comparison Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left Pane: Document & OCR Inspector (5 cols) */}
        <section className="xl:col-span-5 bg-white border border-[#DCE3E0] rounded-lg overflow-hidden">
          <div className="p-3 border-b border-[#E5EAE8] flex items-center justify-between gap-2 bg-[#FAFBFB]">
            <div
              role="tablist"
              aria-label={t('workspace.tabOriginal')}
              className="flex items-center gap-1 p-0.5 bg-[#EAEFED] rounded-md"
            >
              {inspectorTabs.map((tab, idx) => (
                <button
                  key={tab.key}
                  id={`inspector-tab-${tab.key}`}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.key}
                  aria-controls="inspector-tabpanel"
                  tabIndex={activeTab === tab.key ? 0 : -1}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  onClick={() => setActiveTab(tab.key)}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    activeTab === tab.key
                      ? 'bg-white text-[#0F1D2B] shadow-xs'
                      : 'text-[#3B4C5C] hover:text-[#0F1D2B]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div
            id="inspector-tabpanel"
            role="tabpanel"
            aria-labelledby={`inspector-tab-${activeTab}`}
            className="p-4"
          >
            {activeTab === 'original' && (
              <div>
                {originalPreview?.contentType.startsWith('image/') ? (
                  <img
                    src={originalPreview.url}
                    alt={`Original uploaded scan ${record.document.originalFilename}`}
                    className="w-full h-auto rounded border border-[#DCE3E0] bg-[#F8FAF9]"
                  />
                ) : originalPreview?.textContent !== undefined ? (
                  <pre
                    tabIndex={0}
                    aria-label={t('workspace.tabOriginal')}
                    className="p-4 bg-[#F8FAF9] border border-[#E5EAE8] rounded text-xs font-mono text-[#0F1D2B] whitespace-pre-wrap leading-relaxed max-h-[540px] overflow-auto"
                  >
                    {originalPreview.textContent}
                  </pre>
                ) : originalPreview?.contentType === 'application/pdf' ? (
                  <div className="space-y-3">
                    <iframe
                      src={originalPreview.url}
                      title="Uploaded PDF Preview"
                      className="w-full h-[520px] border border-[#DCE3E0] rounded"
                    />
                  </div>
                ) : record.document.documentType === 'docx_document' ? (
                  <div className="py-6 px-4 text-center space-y-2.5 bg-[#FAFBFB] border border-[#E5EAE8] rounded">
                    <p className="text-xs font-medium text-[#0F1D2B]">
                      Word Document (.docx) archived untouched
                    </p>
                    <p className="text-xs text-[#4B5B6B] leading-relaxed">
                      Browsers do not render binary DOCX files inline. Inspect extracted &amp;
                      restored embedded scan images in the Preprocessed tab or combined text in the
                      Raw OCR Text tab.
                    </p>
                    <div className="flex items-center justify-center gap-2 pt-1">
                      {processedPreview && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('processed')}
                          className="px-3 py-1.5 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md"
                        >
                          View Extracted Scan
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setActiveTab('ocr')}
                        className="px-3 py-1.5 text-xs font-medium text-[#0F1D2B] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md"
                      >
                        View Extracted Text
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[#4B5B6B] py-6 text-center">
                    Original document preview is unavailable. Inspect Raw OCR Text tab.
                  </p>
                )}
              </div>
            )}

            {activeTab === 'processed' && (
              <div className="space-y-4">
                {processedPreview ? (
                  <img
                    src={processedPreview}
                    alt={`Preprocessed scan for ${record.document.originalFilename}`}
                    className="w-full h-auto rounded border border-[#DCE3E0] bg-[#F8FAF9]"
                  />
                ) : (
                  <p className="text-xs text-[#4B5B6B] py-4">
                    Raster image restoration applies to scanned image uploads, image-only PDFs, and
                    DOCX files containing embedded images. This document was ingested directly as
                    text ({record.document.documentType}).
                  </p>
                )}

                {record.document.preprocessingMeta && (
                  <div className="pt-3 border-t border-[#E5EAE8] text-xs space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-semibold text-[#0F1D2B]">Preprocessing Telemetry</p>
                      {record.document.preprocessingMeta.qualityAssessment && (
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
                    <p className="text-[#4B5B6B]">
                      Engine: {record.document.preprocessingMeta.engine}
                    </p>
                    {record.document.preprocessingMeta.originalWidth && (
                      <p className="font-mono tabular-nums text-[#334155]">
                        Dimensions: {record.document.preprocessingMeta.originalWidth}×
                        {record.document.preprocessingMeta.originalHeight} →{' '}
                        {record.document.preprocessingMeta.processedWidth}×
                        {record.document.preprocessingMeta.processedHeight} · Skew:{' '}
                        {record.document.preprocessingMeta.estimatedSkewDeg ?? 0}°
                        {record.document.preprocessingMeta.sharpnessScore !== undefined
                          ? ` · Sharpness: ${record.document.preprocessingMeta.sharpnessScore}`
                          : ''}
                      </p>
                    )}
                    {record.document.preprocessingMeta.qualityIssues &&
                      record.document.preprocessingMeta.qualityIssues.length > 0 && (
                        <p className="text-[#9A3412]">
                          Detected Issues:{' '}
                          {record.document.preprocessingMeta.qualityIssues
                            .map((q) => q.replace(/_/g, ' '))
                            .join(' · ')}
                        </p>
                      )}
                    {record.document.preprocessingMeta.operations.length > 0 && (
                      <p className="text-[#4B5B6B]">
                        Operations: {record.document.preprocessingMeta.operations.join(' · ')}
                      </p>
                    )}
                    {record.document.preprocessingMeta.notes && (
                      <p className="text-[#4B5B6B]">{record.document.preprocessingMeta.notes}</p>
                    )}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'ocr' && (
              <div className="space-y-3">
                {record.ocr ? (
                  <>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#4B5B6B] font-mono tabular-nums">
                      <span>Engine: {record.ocr.engine}</span>
                      <span aria-hidden="true">·</span>
                      <span>Lang: {record.ocr.languageUsed}</span>
                      <span aria-hidden="true">·</span>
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
                        <span>Mean Conf: {record.ocr.meanConfidence.toFixed(1)}%</span>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{record.ocr.wordCount} words</span>
                    </div>
                    <OcrNoticeText
                      variant="box"
                      failureReason={record.ocr.failureReason ?? record.ocrFailureReason}
                      errorInfo={record.ocr.errorInfo ?? record.document.errorMessage}
                      ocrStatus={record.ocr.processingStatus}
                      processingStatus={record.document.processingStatus}
                    />
                    <pre
                      tabIndex={0}
                      aria-label={t('workspace.tabOcr')}
                      className="p-4 bg-[#F8FAF9] border border-[#E5EAE8] rounded text-xs font-mono text-[#0F1D2B] whitespace-pre-wrap leading-relaxed max-h-[500px] overflow-auto"
                    >
                      {record.ocr.rawText || '(No text extracted)'}
                    </pre>
                  </>
                ) : (
                  <p className="text-xs text-[#4B5B6B]">{t('detail.noOcr')}</p>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Right Pane: Editable Structured Land Record Fields + Validation Findings (7 cols) */}
        <div className="xl:col-span-7 space-y-6">
          {/* Validation & Duplicate Findings */}
          {record.validationIssues.length > 0 && (
            <section className="bg-white border border-[#DCE3E0] rounded-lg p-5">
              <div className="flex items-center gap-2 pb-3 border-b border-[#E5EAE8]">
                <AlertTriangle className="w-4 h-4 text-[#9A3412]" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-[#0F1D2B]">
                  {t('workspace.findingsTitle', { count: record.validationIssues.length })}
                </h3>
              </div>
              <ul className="mt-3 divide-y divide-[#E5EAE8]">
                {record.validationIssues.map((issue, idx) => (
                  <li key={issue.id ?? idx} className="py-3 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0F1D2B]">
                        {t(`fields.${issue.fieldName as LandFieldName}`)}
                      </span>
                      <SeverityText severity={issue.severity} />
                    </div>
                    <p className="text-[#334155]">{issue.description}</p>
                    {issue.suggestedCorrection && (
                      <p className="text-[#4B5B6B]">Suggestion: {issue.suggestedCorrection}</p>
                    )}
                    {issue.duplicateRecordId && (
                      <Link
                        to={`/records/${issue.duplicateRecordId}`}
                        className="inline-flex items-center gap-1 text-[#14533C] font-medium hover:underline pt-0.5"
                      >
                        <span>Compare with Land Record #{issue.duplicateRecordId}</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Editable 13-Field Form */}
          <section className="bg-white border border-[#DCE3E0] rounded-lg p-5">
            <div className="pb-3 border-b border-[#E5EAE8]">
              <h3 className="text-sm font-semibold text-[#0F1D2B]">
                {t('workspace.fieldsHeading')}
              </h3>
              <p className="text-xs text-[#4B5B6B] mt-0.5">{t('workspace.fieldsSub')}</p>
            </div>

            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
              {LAND_FIELD_ORDER.map((fieldName) => {
                const meta = fieldMap.get(fieldName);
                const isMissing = !formValues[fieldName]?.trim();
                const isSaleDeed = record.documentKindHint === 'sale_deed';
                const isRequired = isSaleDeed
                  ? fieldName === 'ownerName' || fieldName === 'village'
                  : fieldName === 'ownerName' ||
                    fieldName === 'surveyNumber' ||
                    fieldName === 'area' ||
                    fieldName === 'village';

                return (
                  <div
                    key={fieldName}
                    className={
                      fieldName === 'ownershipDetails' ? 'sm:col-span-2 space-y-1' : 'space-y-1'
                    }
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={`field-${fieldName}`}
                        className="text-xs font-medium text-[#334155]"
                      >
                        {t(`fields.${fieldName}`)}
                        {isRequired && (
                          <span className="text-[#B91C1C] ml-0.5" aria-hidden="true">
                            *
                          </span>
                        )}
                      </label>
                      <span className="font-mono tabular-nums text-[11px] text-[#4B5B6B]">
                        {meta?.source === 'llm' && (
                          <span className="mr-1.5 text-[10px] uppercase text-[#1E40AF] border border-[#BFDBFE] bg-[#EFF6FF] px-1 py-0.5 rounded">
                            LLM
                          </span>
                        )}
                        {meta?.status === 'corrected'
                          ? 'Corrected · 100%'
                          : meta?.status === 'not_found'
                            ? t('common.notFound')
                            : meta?.status === 'uncertain'
                              ? `Uncertain · ${Math.round(meta.confidence)}%`
                              : `${Math.round(meta?.confidence ?? 0)}%`}
                      </span>
                    </div>
                    <input
                      id={`field-${fieldName}`}
                      type="text"
                      aria-required={isRequired}
                      value={formValues[fieldName] ?? ''}
                      onChange={(e) =>
                        setFormValues((prev) => ({ ...prev, [fieldName]: e.target.value }))
                      }
                      placeholder={isMissing ? t('workspace.missingPlaceholder') : undefined}
                      className={`w-full px-3 py-2 text-sm rounded-md border bg-white text-[#0F1D2B] ${
                        isRequired && isMissing
                          ? 'border-[#FCA5A5] bg-[#FEF2F2]/40'
                          : 'border-[#CBD5E1] focus:border-[#14533C]'
                      }`}
                    />
                    {(meta?.sourceSnippet ||
                      (meta?.evidenceStart != null && meta?.evidenceEnd != null)) && (
                      <p
                        className="text-[11px] text-[#4B5B6B] truncate font-mono"
                        title={meta?.sourceSnippet ?? undefined}
                      >
                        {meta?.sourceSnippet ? `Source: ${meta.sourceSnippet}` : 'Evidence'}
                        {meta?.evidenceStart != null && meta?.evidenceEnd != null && (
                          <span className="ml-1.5 text-[#526271] tabular-nums">
                            (chars {meta.evidenceStart}–{meta.evidenceEnd})
                          </span>
                        )}
                      </p>
                    )}
                  </div>
                );
              })}
              {(record.ownerRelation || record.documentKindHint === 'sale_deed') && (
                <div className="sm:col-span-2 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="field-ownerRelation"
                      className="text-xs font-medium text-[#334155]"
                    >
                      Owner / Seller Relation
                    </label>
                    <span className="font-mono tabular-nums text-[11px] text-[#4B5B6B]">
                      {record.ownerRelation ? 'Extracted' : t('common.notFound')}
                    </span>
                  </div>
                  <input
                    id="field-ownerRelation"
                    type="text"
                    value={ownerRelationValue}
                    onChange={(e) => setOwnerRelationValue(e.target.value)}
                    placeholder={
                      !ownerRelationValue.trim() ? t('workspace.missingPlaceholder') : undefined
                    }
                    className="w-full px-3 py-2 text-sm rounded-md border border-[#CBD5E1] focus:border-[#14533C] bg-white text-[#0F1D2B]"
                  />
                </div>
              )}
              {(record.buyerName || record.buyerField || record.documentKindHint === 'sale_deed') && (
                <div className="sm:col-span-2 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="field-buyerName"
                      className="text-xs font-medium text-[#334155]"
                    >
                      Buyer / Purchaser
                    </label>
                    <span className="font-mono tabular-nums text-[11px] text-[#4B5B6B]">
                      {record.buyerField?.source === 'llm' && (
                        <span className="mr-1.5 text-[10px] uppercase text-[#1E40AF] border border-[#BFDBFE] bg-[#EFF6FF] px-1 py-0.5 rounded">
                          LLM
                        </span>
                      )}
                      {record.buyerField?.status === 'corrected'
                        ? 'Corrected · 100%'
                        : record.buyerField?.status === 'not_found' || !record.buyerField
                          ? record.buyerName
                            ? 'Extracted'
                            : t('common.notFound')
                          : `${Math.round(record.buyerField.confidence)}%`}
                    </span>
                  </div>
                  <input
                    id="field-buyerName"
                    type="text"
                    value={buyerNameValue}
                    onChange={(e) => setBuyerNameValue(e.target.value)}
                    placeholder={!buyerNameValue.trim() ? t('workspace.missingPlaceholder') : undefined}
                    className="w-full px-3 py-2 text-sm rounded-md border border-[#CBD5E1] focus:border-[#14533C] bg-white text-[#0F1D2B]"
                  />
                  {(record.buyerField?.sourceSnippet ||
                    (record.buyerField?.evidenceStart != null &&
                      record.buyerField?.evidenceEnd != null)) && (
                    <p
                      className="text-[11px] text-[#4B5B6B] truncate font-mono"
                      title={record.buyerField?.sourceSnippet ?? undefined}
                    >
                      {record.buyerField?.sourceSnippet
                        ? `Source: ${record.buyerField.sourceSnippet}`
                        : 'Evidence'}
                      {record.buyerField?.evidenceStart != null &&
                        record.buyerField?.evidenceEnd != null && (
                          <span className="ml-1.5 text-[#526271] tabular-nums">
                            (chars {record.buyerField.evidenceStart}–{record.buyerField.evidenceEnd})
                          </span>
                        )}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="mt-5 pt-4 border-t border-[#E5EAE8]">
              <label
                htmlFor="verification-notes"
                className="block text-xs font-medium text-[#334155] mb-1"
              >
                {t('workspace.notesLabel')}
              </label>
              <textarea
                id="verification-notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t('workspace.notesPlaceholder')}
                className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
              />
            </div>
          </section>

          {/* Previous Verification Actions */}
          {record.verificationHistory.length > 0 && (
            <section className="bg-white border border-[#DCE3E0] rounded-lg p-5">
              <h3 className="text-sm font-semibold text-[#0F1D2B] pb-3 border-b border-[#E5EAE8]">
                {t('workspace.historyHeading')}
              </h3>
              <ul className="mt-3 divide-y divide-[#E5EAE8]">
                {record.verificationHistory.map((item) => (
                  <li key={item.id} className="py-2.5 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0F1D2B]">
                        {formatActionLabel(item.action)} — {item.actorName}
                      </span>
                      <span className="font-mono tabular-nums text-[#4B5B6B]">
                        {formatDateTime(item.createdAt)}
                      </span>
                    </div>
                    {item.notes && <p className="text-[#4B5B6B]">{item.notes}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction === 'verified'
            ? t('workspace.confirmVerifyTitle', { id: record.id })
            : t('workspace.confirmRejectTitle', { id: record.id })
        }
        message={
          confirmAction === 'verified'
            ? t('workspace.confirmVerifyMsg')
            : t('workspace.confirmRejectMsg')
        }
        confirmLabel={
          confirmAction === 'verified'
            ? t('workspace.confirmVerifyBtn')
            : t('workspace.confirmRejectBtn')
        }
        confirmVariant={confirmAction === 'rejected' ? 'danger' : 'primary'}
        busy={saving}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => confirmAction && handleDecision(confirmAction)}
      />
    </div>
  );
}
