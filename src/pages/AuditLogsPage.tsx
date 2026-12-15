import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { formatActionLabel, formatDateTime } from '../components/StatusText.tsx';
import { bhoomiApi } from '../services/api.ts';
import type { AuditLogEntry } from '../types/bhoomi.ts';

export function AuditLogsPage() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [scope, setScope] = useState<string>('');
  const [actionFilter, setActionFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await bhoomiApi.getAuditLogs(actionFilter);
      setLogs(res.logs);
      setScope(res.scope);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [actionFilter]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F1D2B]">Audit Trail & Governance Logs</h2>
          <p className="text-sm text-[#5A6A79] mt-0.5">
            {scope === 'system_wide'
              ? 'Administrator view: full system-wide audit trail including user access, uploads, corrections, verifications, and settings.'
              : 'Officer / Reviewer view: operational audit history for documents, extractions, corrections, and verifications.'}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <select
            aria-label="Filter audit logs by action"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="px-3 py-2 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
          >
            <option value="all">All Actions</option>
            <option value="document_uploaded">Document Uploaded</option>
            <option value="ocr_completed">OCR Completed</option>
            <option value="record_created_from_pipeline">Record Created</option>
            <option value="manual_correction_saved">Manual Correction Saved</option>
            <option value="record_verified">Record Verified</option>
            <option value="record_rejected">Record Rejected</option>
            <option value="processing_failed">Processing Failed</option>
          </select>
          <button
            type="button"
            onClick={loadLogs}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]">
          {error}
        </div>
      )}

      <div className="bg-white border border-[#DCE3E0] rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-[#5A6A79]">Loading audit logs...</div>
        ) : logs.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#5A6A79]">
            No audit events match the selected filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E5EAE8] bg-[#FAFBFB] text-xs font-medium text-[#5A6A79]">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Actor</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Entity</th>
                  <th className="py-3 px-4">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAE8]">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#FAFBFB]">
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#5A6A79] whitespace-nowrap">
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
                    <td className="py-3 px-4 font-mono text-xs text-[#5A6A79] max-w-md truncate">
                      {log.details ? JSON.stringify(log.details) : '—'}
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
