/**
 * BhoomiAI Government Edition - State Record Reconciliation Hub
 * Compares verified physical record data against existing State Digital RoR.
 * Supports MockAdapter and FileImportAdapter.
 * HARD RULE: The system never decides ownership or legal validity. Mismatches are flagged for officer resolution.
 */

import React, { useState } from 'react';
import {
  GitCompare,
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  ShieldAlert,
  ArrowRight,
  Database,
  ExternalLink,
} from 'lucide-react';
import { FieldComparison, LandRecord, ReconciliationResult, User } from '../types/index.ts';
import { Language, translations } from '../i18n/translations.ts';
import { LegalDisclaimer } from '../components/LegalDisclaimer.tsx';

interface ReconciliationHubViewProps {
  records: LandRecord[];
  currentUser: User | null;
  language: Language;
}

export const ReconciliationHubView: React.FC<ReconciliationHubViewProps> = ({
  records,
  currentUser,
  language,
}) => {
  const t = translations[language];

  const [selectedRecordId, setSelectedRecordId] = useState<string>(records[0]?.id || '');
  const [activeAdapter, setActiveAdapter] = useState<'MOCK' | 'FILE_IMPORT'>('MOCK');
  const [reconciliationResult, setReconciliationResult] = useState<ReconciliationResult | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});

  const activeRecord = records.find((r) => r.id === selectedRecordId);

  const handleRunReconciliation = async () => {
    if (!selectedRecordId) return;
    setIsLoading(true);

    try {
      const res = await fetch(`/api/v1/reconciliation/${selectedRecordId}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      if (res.ok) {
        const data = await res.json();
        setReconciliationResult(data);
      }
    } catch (err) {
      console.error('Reconciliation error:', err);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <LegalDisclaimer language={language} />

      <div className="bg-white rounded-lg border border-slate-300 p-5 shadow-xs">
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div>
            <div className="flex items-center gap-2 text-teal-800 font-bold text-xs uppercase">
              <GitCompare className="w-4 h-4 text-amber-500" />
              <span>{language === 'hi' ? 'अभिलेख मिलान इंजन' : 'State RoR Reconciliation Hub'}</span>
            </div>
            <h2 className="text-lg font-black text-slate-900 mt-1">
              {language === 'hi' ? 'भौतिक बनाम डिजिटल भू-अभिलेख समाधान' : 'Physical Scanned vs Digital Registry Comparison'}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {language === 'hi'
                ? 'अधिकार अभिलेख (RoR/भूलेख) के साथ विसंगतियों की पहचान। प्रणाली विधिक निर्णय नहीं लेती।'
                : 'Identifies discrepancies with existing State RoR database. Officers resolve mismatches manually.'}
            </p>
          </div>

          {/* Adapter Mode Selector */}
          <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-md text-xs font-semibold">
            <button
              onClick={() => setActiveAdapter('MOCK')}
              className={`px-3 py-1.5 rounded transition-colors flex items-center gap-1.5 ${
                activeAdapter === 'MOCK'
                  ? 'bg-teal-800 text-white shadow-xs'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              <Database className="w-3.5 h-3.5" />
              <span>State RoR (Mock Adapter)</span>
            </button>
            <button
              onClick={() => setActiveAdapter('FILE_IMPORT')}
              className={`px-3 py-1.5 rounded transition-colors flex items-center gap-1.5 ${
                activeAdapter === 'FILE_IMPORT'
                  ? 'bg-teal-800 text-white shadow-xs'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Department File Import</span>
            </button>
          </div>
        </div>

        {/* Record Selector & Trigger */}
        <div className="mt-4 pt-4 border-t border-slate-200 flex items-center gap-3 flex-wrap">
          <div className="flex-1 min-w-[280px]">
            <label className="text-[11px] font-bold text-slate-700 block mb-1">
              Select Verified Land Record to Compare:
            </label>
            <select
              value={selectedRecordId}
              onChange={(e) => {
                setSelectedRecordId(e.target.value);
                setReconciliationResult(null);
              }}
              className="w-full bg-slate-50 border border-slate-300 rounded px-3 py-2 text-xs font-semibold focus:ring-2 focus:ring-teal-600 outline-none"
            >
              {records.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} • {r.fields.owner_name.value || 'Unknown'} (Khasra: {r.fields.khasra_number.value || '—'}, {r.fields.village.value || '—'})
                </option>
              ))}
            </select>
          </div>

          <div className="self-end">
            <button
              onClick={handleRunReconciliation}
              disabled={isLoading || !selectedRecordId}
              className="px-4 py-2 bg-[#0f766e] hover:bg-[#115e59] text-white text-xs font-bold rounded shadow-xs inline-flex items-center gap-2 transition-colors focus:ring-2 focus:ring-teal-600 disabled:opacity-50"
            >
              <GitCompare className="w-4 h-4 text-amber-300" />
              <span>{isLoading ? 'Comparing...' : t.buttons.runReconciliation}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Reconciliation Comparison Results */}
      {reconciliationResult && (
        <div className="space-y-4">
          {/* Summary Card */}
          <div
            className={`p-4 rounded-lg border shadow-xs ${
              reconciliationResult.hasMismatches
                ? 'bg-amber-50/80 border-amber-300 text-amber-950'
                : 'bg-emerald-50/80 border-emerald-300 text-emerald-950'
            }`}
          >
            <div className="flex items-start justify-between flex-wrap gap-3">
              <div className="flex items-start gap-3">
                {reconciliationResult.hasMismatches ? (
                  <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                )}
                <div>
                  <h4 className="text-sm font-bold">
                    {reconciliationResult.hasMismatches
                      ? `Reconciliation Discrepancies Identified (${reconciliationResult.matchPercentage}% match)`
                      : `100% Concordance with Digital RoR Record`}
                  </h4>
                  <p className="text-xs mt-0.5 text-slate-700">
                    Source System: <strong>{reconciliationResult.sourceSystemName}</strong> • Digital ID: <strong>{reconciliationResult.digitalRecordId || 'Not registered'}</strong>
                  </p>
                </div>
              </div>

              <div className="text-right text-xs">
                <span className="font-mono text-slate-500">
                  Reconciled At: {new Date(reconciliationResult.reconciledAt).toLocaleTimeString()}
                </span>
              </div>
            </div>
          </div>

          {/* Side-by-Side Comparison Table */}
          <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 bg-slate-50">
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wide">
                Field-by-Field Mismatch Comparison (Physical Verified vs Digital RoR)
              </h4>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 font-semibold border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-4 w-1/4">Field Name</th>
                    <th className="py-2.5 px-4 w-1/4">Verified Physical Document</th>
                    <th className="py-2.5 px-4 w-1/4">State Digital RoR Record</th>
                    <th className="py-2.5 px-4 text-center">Status / Severity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {reconciliationResult.fieldComparisons.map((c) => {
                    const isMismatch = c.status !== 'MATCH';

                    return (
                      <tr
                        key={c.fieldKey}
                        className={isMismatch ? 'bg-amber-50/50 hover:bg-amber-50' : 'hover:bg-slate-50/80'}
                      >
                        <td className="py-3 px-4 font-bold text-slate-800">{c.label}</td>
                        <td className="py-3 px-4 font-medium text-slate-900 font-mono">
                          {c.physicalValue !== null ? String(c.physicalValue) : <span className="text-slate-400 italic">Missing</span>}
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-900 font-mono">
                          {c.digitalValue !== null ? String(c.digitalValue) : <span className="text-slate-400 italic">Not in RoR</span>}
                        </td>
                        <td className="py-3 px-4 text-center">
                          {c.status === 'MATCH' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Match</span>
                            </span>
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold ${
                                c.severity === 'HIGH'
                                  ? 'bg-rose-100 text-rose-800 border border-rose-300'
                                  : 'bg-amber-100 text-amber-800 border border-amber-300'
                              }`}
                            >
                              <AlertTriangle className="w-3 h-3" />
                              <span>{c.severity} DISCREPANCY</span>
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Officer Notice */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 text-xs text-slate-600 flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>{reconciliationResult.systemWarning}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
