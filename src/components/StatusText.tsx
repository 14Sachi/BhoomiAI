import React, { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileWarning,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext.tsx';
import { formatConfidenceDisplay } from '../pipeline/confidenceDisplay.ts';
import { getOcrNotice } from '../pipeline/ocrFailure.ts';
import type {
  ConfidenceTier,
  OcrFailureReason,
  UserRole,
  ValidationSeverity,
  ValidationStatus,
  VerificationStatus,
} from '../types/bhoomi.ts';

export function BhoomiLogo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5 select-none">
      <svg
        width="30"
        height="30"
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect width="32" height="32" rx="7" fill="#14533C" />
        <path
          d="M7 11.5L16 7L25 11.5V20.5L16 25L7 20.5V11.5Z"
          stroke="#FFFFFF"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path d="M16 7V25" stroke="#A7D7C2" strokeWidth="1.2" />
        <path d="M7 16H25" stroke="#A7D7C2" strokeWidth="1.2" />
        <circle cx="16" cy="16" r="2.2" fill="#FFFFFF" />
      </svg>
      {!compact && (
        <span className="font-display text-[17px] font-bold tracking-tight text-[#0F1D2B] whitespace-nowrap">
          BhoomiAI
        </span>
      )}
    </div>
  );
}

export function VerificationStatusText({ status }: { status: VerificationStatus | string | null }) {
  const { t } = useI18n();

  switch (status) {
    case 'verified':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-[#15803D]">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{t('status.verified')}</span>
        </span>
      );
    case 'auto_processed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-[#14533C]">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Auto-Processed</span>
        </span>
      );
    case 'in_review':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-[#0369A1]">
          <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{t('status.in_review')}</span>
        </span>
      );
    case 'rejected':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-[#B91C1C]">
          <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{t('status.rejected')}</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-[#9A3412]">
          <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{t('status.pending_verification')}</span>
        </span>
      );
  }
}

export function ValidationStatusText({
  status,
  hasDuplicateRisk,
}: {
  status: ValidationStatus | string | null;
  hasDuplicateRisk?: boolean;
}) {
  const { t } = useI18n();

  if (hasDuplicateRisk) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B91C1C] whitespace-nowrap">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{t('status.dupRisk')}</span>
      </span>
    );
  }
  if (status === 'passed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#15803D] whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{t('status.passed')}</span>
      </span>
    );
  }
  if (status === 'warnings') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9A3412] whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{t('status.needs_review')}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B91C1C] whitespace-nowrap">
      <FileWarning className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{t('status.failed')}</span>
    </span>
  );
}

export function ConfidenceText({
  score,
  tier,
  isIncomplete = false,
  ocrConfidence,
  extractionConfidence,
  extractedFieldCount,
  ocrStatus,
  processingStatus,
  failureReason,
  errorInfo,
}: {
  score: number;
  tier?: ConfidenceTier | string;
  isIncomplete?: boolean;
  ocrConfidence?: number | null;
  extractionConfidence?: number | null;
  extractedFieldCount?: number | null;
  ocrStatus?: string | null;
  processingStatus?: string | null;
  failureReason?: OcrFailureReason | null;
  errorInfo?: string | null;
}) {
  const { t } = useI18n();
  const display = formatConfidenceDisplay({
    overallConfidence: score,
    ocrConfidence,
    extractionConfidence,
    extractedFieldCount,
    ocrStatus,
    processingStatus,
    failureReason,
    errorInfo,
  });

  if (display.kind === 'ocr_failed') {
    return (
      <span className="font-mono tabular-nums text-xs font-semibold whitespace-nowrap text-[#B91C1C]">
        {display.text}
      </span>
    );
  }

  if (display.kind === 'no_fields_extracted') {
    return (
      <span className="font-mono tabular-nums text-xs font-semibold whitespace-nowrap text-[#9A3412]">
        {display.text}
      </span>
    );
  }

  const resolvedTier =
    tier || (score >= 85 ? 'high' : score >= 65 ? 'medium' : 'low');
  const color =
    resolvedTier === 'high'
      ? 'text-[#15803D]'
      : resolvedTier === 'medium'
        ? 'text-[#9A3412]'
        : 'text-[#B91C1C]';
  const label =
    resolvedTier === 'high'
      ? t('status.tierHigh')
      : resolvedTier === 'medium'
        ? t('status.tierMedium')
        : t('status.tierLow');

  if (display.kind === 'dual') {
    return (
      <span className={`font-mono tabular-nums text-xs font-medium whitespace-nowrap ${color}`}>
        {display.ocrLabel} · {display.fieldsLabel}
        {isIncomplete ? ` · ${t('status.incomplete')}` : ''}
      </span>
    );
  }

  return (
    <span className={`font-mono tabular-nums text-xs font-medium whitespace-nowrap ${color}`}>
      {score.toFixed(1)}% · {label}
      {isIncomplete ? ` · ${t('status.incomplete')}` : ''}
    </span>
  );
}

export function SeverityText({ severity }: { severity: ValidationSeverity }) {
  const { t } = useI18n();
  if (severity === 'error') {
    return <span className="text-xs font-semibold text-[#B91C1C]">{t('status.severityError')}</span>;
  }
  if (severity === 'warning') {
    return <span className="text-xs font-semibold text-[#9A3412]">{t('status.severityWarning')}</span>;
  }
  return <span className="text-xs font-semibold text-[#4B5B6B]">{t('status.severityInfo')}</span>;
}

export function formatRoleLabel(role: UserRole | string): string {
  if (role === 'administrator') return 'Administrator';
  if (role === 'reviewer') return 'Reviewer';
  return 'Land Record Officer';
}

export function formatActionLabel(action: string): string {
  return action
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const PIPELINE_STAGE_ORDER = [
  { key: 'upload', label: 'Upload' },
  { key: 'preprocessing', label: 'Preprocess' },
  { key: 'ocr', label: 'OCR' },
  { key: 'extraction', label: 'Extract' },
  { key: 'validation', label: 'Validate' },
  { key: 'verification_routing', label: 'Route' },
  { key: 'storage', label: 'Store' },
] as const;

export function PipelineStageProgress({
  status,
  stage,
}: {
  status: string;
  stage?: string | null;
}) {
  const { t } = useI18n();
  const stageIdx = Math.max(
    0,
    PIPELINE_STAGE_ORDER.findIndex((s) => s.key === stage),
  );
  const currentStep = status === 'completed' ? PIPELINE_STAGE_ORDER.length : stageIdx + 1;
  const stageLabel = PIPELINE_STAGE_ORDER[stageIdx]?.label ?? stage ?? 'Upload';
  const percent =
    status === 'completed'
      ? 100
      : Math.max(14, Math.round((currentStep / PIPELINE_STAGE_ORDER.length) * 100));

  const statusLabel =
    status === 'queued'
      ? t('upload.statusQueued')
      : status === 'processing'
        ? t('upload.statusProcessing')
        : status === 'completed'
          ? t('upload.statusCompleted')
          : t('upload.statusFailed');

  const textColor =
    status === 'failed'
      ? 'text-[#B91C1C]'
      : status === 'completed'
        ? 'text-[#15803D]'
        : status === 'processing'
          ? 'text-[#0369A1]'
          : 'text-[#9A3412]';

  const barColor =
    status === 'failed'
      ? 'bg-[#B91C1C]'
      : status === 'completed'
        ? 'bg-[#15803D]'
        : 'bg-[#14533C]';

  return (
    <div className="min-w-[140px] space-y-1">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className={`font-medium whitespace-nowrap ${textColor}`}>{statusLabel}</span>
        <span className="font-mono tabular-nums text-[11px] text-[#4B5B6B] whitespace-nowrap">
          {t('upload.stageProgress', {
            current: currentStep,
            total: PIPELINE_STAGE_ORDER.length,
            stage: stageLabel,
          })}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`Pipeline progress: ${statusLabel} (${stageLabel})`}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="w-full h-1.5 bg-[#E5EAE8] rounded-full overflow-hidden"
      >
        <div
          className={`h-full transition-all duration-300 ${barColor}`}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  confirmVariant = 'primary',
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  confirmVariant?: 'primary' | 'danger';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    cancelBtnRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [open, busy, onCancel]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1D2B]/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-desc"
    >
      <div className="w-full max-w-md bg-white border border-[#DCE3E0] rounded-lg p-6 shadow-lg">
        <h3 id="confirm-dialog-title" className="text-base font-semibold text-[#0F1D2B]">
          {title}
        </h3>
        <p id="confirm-dialog-desc" className="mt-2 text-sm text-[#4B5B6B] leading-relaxed">
          {message}
        </p>
        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            ref={cancelBtnRef}
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`px-4 py-2 text-sm font-medium text-white rounded-md transition-colors whitespace-nowrap ${
              confirmVariant === 'danger'
                ? 'bg-[#B91C1C] hover:bg-[#991B1B]'
                : 'bg-[#14533C] hover:bg-[#0F3F2D]'
            } disabled:opacity-50`}
          >
            {busy ? '...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Single renderer for OCR conditions, used on every screen so the wording never differs.
 * - error: OCR produced nothing usable ("OCR failed: ..."), shown in red with the technical detail.
 * - warning: OCR succeeded but degraded (for example a fallback to Tesseract); neutral amber text,
 *   with the technical reason available as a tooltip.
 */
export function OcrNoticeText({
  failureReason,
  errorInfo,
  ocrStatus,
  processingStatus,
  variant = 'inline',
  show = 'all',
}: {
  failureReason?: OcrFailureReason | null;
  errorInfo?: string | null;
  ocrStatus?: string | null;
  processingStatus?: string | null;
  variant?: 'inline' | 'box';
  show?: 'all' | 'warning';
}) {
  const notice = getOcrNotice({ failureReason, errorInfo, ocrStatus, processingStatus });
  if (!notice) return null;
  if (show === 'warning' && notice.severity !== 'warning') return null;

  const isError = notice.severity === 'error';
  const tone = isError
    ? variant === 'box'
      ? 'text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded p-2.5'
      : 'text-[#B91C1C]'
    : variant === 'box'
      ? 'text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded p-2.5'
      : 'text-[#92400E]';

  return (
    <p
      className={`text-xs font-normal mt-0.5 ${tone}`}
      title={notice.detail ?? undefined}
      data-ocr-notice={notice.severity}
    >
      {notice.text}
      {isError && notice.detail ? (
        <span className="text-[#7F1D1D]"> {'\u2014'} {notice.detail}</span>
      ) : null}
    </p>
  );
}
