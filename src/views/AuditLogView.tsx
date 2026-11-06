/**
 * BhoomiAI Government Edition - Tamper-Evident Audit Viewer
 * Append-only immutable log with cryptographic SHA-256 hash chaining.
 * Honest statement: Tamper-evident, not tamper-proof.
 */

import React, { useState, useEffect } from 'react';
import {
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Download,
  Key,
  Search,
  Hash,
  Clock,
  UserCheck,
} from 'lucide-react';
import { AuditEvent, User } from '../types/index.ts';
import { Language, translations } from '../i18n/translations.ts';
import { ChainVerificationResult } from '../services/audit/auditChain.ts';
import { LegalDisclaimer } from '../components/LegalDisclaimer.tsx';

interface AuditLogViewProps {
  currentUser: User | null;
  language: Language;
}

export const AuditLogView: React.FC<AuditLogViewProps> = ({ currentUser, language }) => {
  const t = translations[language];

  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [verificationResult, setVerificationResult] = useState<ChainVerificationResult | null>(null);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');

  const fetchEvents = async () => {
    try {
      const res = await fetch('/api/v1/audit');
      if (res.ok) {
        const data = await res.json();
        setEvents(data.events || []);
      }
    } catch (err) {
      console.error('Failed to load audit events:', err);
    }
  };

  useEffect(() => {
    fetchEvents();
  }, []);

  const handleVerifyChain = async () => {
    setIsVerifying(true);
    try {
      const res = await fetch('/api/v1/audit/verify-chain');
      if (res.ok) {
        const data = await res.json();
        setVerificationResult(data);
      }
    } catch (err) {
      console.error('Audit verification error:', err);
    } finally {
      setIsVerifying(false);
    }
  };

  const handleExport = (format: 'csv' | 'json') => {
    window.open(`/api/v1/audit/export?format=${format}`, '_blank');
  };

  const filteredEvents = events.filter((e) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      e.eventType.toLowerCase().includes(q) ||
      e.actorEmail.toLowerCase().includes(q) ||
      (e.recordId && e.recordId.toLowerCase().includes(q)) ||
      e.hash.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <LegalDisclaimer language={language} />

      {/* Header Card */}
      <div className="bg-white rounded-lg border border-slate-300 p-5 shadow-xs">
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div>
            <div className="flex items-center gap-2 text-teal-800 font-bold text-xs uppercase">
              <Key className="w-4 h-4 text-amber-500" />
              <span>{language === 'hi' ? 'अपरिवर्तनीय ऑडिट ट्रेल' : 'Cryptographic Audit Trail'}</span>
            </div>
            <h2 className="text-lg font-black text-slate-900 mt-1">
              {language === 'hi' ? 'एसएचए-२५६ हैश शृंखला युक्त साक्ष्य लॉग' : 'Tamper-Evident SHA-256 Hash Chain'}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {language === 'hi'
                ? 'ईमानदार घोषणा: यह प्रणाली छेड़छाड़-साक्ष्य (Tamper-Evident) है, छेड़छाड़-अभेद्य (Tamper-Proof) नहीं।'
                : 'Honest declaration: The hash chain is tamper-evident, not tamper-proof. Unauthorized alterations are detected deterministically.'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleVerifyChain}
              disabled={isVerifying}
              className="px-3.5 py-2 bg-[#0f766e] hover:bg-[#115e59] text-white text-xs font-bold rounded shadow-xs inline-flex items-center gap-1.5 transition-colors focus:ring-2 focus:ring-teal-600 disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4 text-amber-300" />
              <span>{isVerifying ? 'Computing SHA-256...' : t.buttons.verifyAuditChain}</span>
            </button>

            <button
              onClick={() => handleExport('csv')}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded border border-slate-300 inline-flex items-center gap-1.5 transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-teal-700" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {/* Verification Result Banner */}
        {verificationResult && (
          <div
            className={`mt-4 p-4 rounded-md border text-xs ${
              verificationResult.isValid
                ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                : 'bg-red-50 border-red-300 text-red-950'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {verificationResult.isValid ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              )}
              <div>
                <p className="font-bold">
                  {verificationResult.isValid
                    ? 'Cryptographic Verification Passed: All Block Hashes & Link Continuity Verified'
                    : 'Cryptographic Chain Breach Detected!'}
                </p>
                <p className="text-slate-700 mt-0.5">
                  Verified {verificationResult.totalEventsVerified} chained events from Genesis Hash (
                  <code>00000000...</code>) to current tip. Verified at {new Date(verificationResult.verifiedAt).toLocaleTimeString()}.
                </p>
                {verificationResult.errorMessage && (
                  <p className="font-mono text-red-800 font-bold mt-1">
                    Breach Detail: {verificationResult.errorMessage}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Search */}
        <div className="mt-4 pt-4 border-t border-slate-200">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search audit trail by actor, event type, hash, or record ID..."
              className="w-full text-xs pl-9 pr-3 py-2 rounded-md border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
            />
          </div>
        </div>
      </div>

      {/* Events Table */}
      <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 text-slate-700 border-b border-slate-200 font-semibold">
              <tr>
                <th className="py-2.5 px-4 w-16">#</th>
                <th className="py-2.5 px-4">Timestamp</th>
                <th className="py-2.5 px-4">Event Type</th>
                <th className="py-2.5 px-4">Actor (Official)</th>
                <th className="py-2.5 px-4">Record ID</th>
                <th className="py-2.5 px-4">Cryptographic SHA-256 Hash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-mono text-[11px]">
              {filteredEvents.map((evt) => (
                <tr key={evt.id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-2.5 px-4 font-bold text-slate-500">#{evt.eventNumber}</td>
                  <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">
                    {new Date(evt.timestamp).toLocaleString()}
                  </td>
                  <td className="py-2.5 px-4 font-sans font-bold text-teal-900">
                    <span className="px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 text-[10px]">
                      {evt.eventType}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-slate-800 font-sans">
                    <div className="font-semibold">{evt.actorEmail}</div>
                    <div className="text-[10px] text-slate-500 uppercase">{evt.actorRole}</div>
                  </td>
                  <td className="py-2.5 px-4 text-slate-600">{evt.recordId || '—'}</td>
                  <td className="py-2.5 px-4 text-slate-600">
                    <div className="truncate max-w-[220px]" title={evt.hash}>
                      {evt.hash}
                    </div>
                    <div className="text-[9px] text-slate-400 truncate max-w-[220px]" title={`Prev: ${evt.previousHash}`}>
                      Prev: {evt.previousHash.slice(0, 16)}...
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
