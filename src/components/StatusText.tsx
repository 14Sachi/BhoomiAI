import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileWarning,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type {
  ConfidenceTier,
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

export function formatVerificationStatus(status: VerificationStatus | string | null): {
  label: string;
  colorClass: string;
  icon: React.ReactNode;
} {
  switch (status) {
    case 'verified':
      return {
        label: 'Verified',
        colorClass: 'text-[#15803D]',
        icon: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'auto_processed':
      return {
        label: 'Auto-Processed',
        colorClass: 'text-[#14533C]',
        icon: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'in_review':
      return {
        label: 'In Review',
        colorClass: 'text-[#0369A1]',
        icon: <Clock className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'rejected':
      return {
        label: 'Rejected',
        colorClass: 'text-[#B91C1C]',
        icon: <XCircle className="w-3.5 h-3.5 shrink-0" />,
      };
    default:
      return {
        label: 'Pending Verification',
        colorClass: 'text-[#B45309]',
        icon: <Clock className="w-3.5 h-3.5 shrink-0" />,
      };
  }
}

export function VerificationStatusText({ status }: { status: VerificationStatus | string | null }) {
  const info = formatVerificationStatus(status);
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${info.colorClass}`}>
      {info.icon}
      <span>{info.label}</span>
    </span>
  );
}

export function ValidationStatusText({
  status,
  hasDuplicateRisk,
}: {
  status: ValidationStatus | string | null;
  hasDuplicateRisk?: boolean;
}) {
  if (hasDuplicateRisk) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B91C1C] whitespace-nowrap">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
        <span>Duplicate Risk</span>
      </span>
    );
  }
  if (status === 'passed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#15803D] whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>Passed</span>
      </span>
    );
  }
  if (status === 'warnings') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B45309] whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>Warnings</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B91C1C] whitespace-nowrap">
      <FileWarning className="w-3.5 h-3.5 shrink-0" />
      <span>Issues Found</span>
    </span>
  );
}

export function ConfidenceText({
  score,
  tier,
}: {
  score: number;
  tier?: ConfidenceTier | string;
}) {
  const resolvedTier =
    tier || (score >= 85 ? 'high' : score >= 65 ? 'medium' : 'low');
  const color =
    resolvedTier === 'high'
      ? 'text-[#15803D]'
      : resolvedTier === 'medium'
        ? 'text-[#B45309]'
        : 'text-[#B91C1C]';
  const label =
    resolvedTier === 'high' ? 'High' : resolvedTier === 'medium' ? 'Medium' : 'Low';
  return (
    <span className={`font-mono tabular-nums text-xs font-medium whitespace-nowrap ${color}`}>
      {score.toFixed(1)}% · {label}
    </span>
  );
}

export function SeverityText({ severity }: { severity: ValidationSeverity }) {
  if (severity === 'error') {
    return <span className="text-xs font-semibold text-[#B91C1C]">Error</span>;
  }
  if (severity === 'warning') {
    return <span className="text-xs font-semibold text-[#B45309]">Warning</span>;
  }
  return <span className="text-xs font-semibold text-[#4B5B6B]">Notice</span>;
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
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1D2B]/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="w-full max-w-md bg-white border border-[#DCE3E0] rounded-lg p-6 shadow-lg">
        <h3 id="confirm-dialog-title" className="text-base font-semibold text-[#0F1D2B]">
          {title}
        </h3>
        <p className="mt-2 text-sm text-[#4B5B6B] leading-relaxed">{message}</p>
        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap"
          >
            Cancel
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
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
