/**
 * BhoomiAI Government Edition - Dashboard View
 * Operational overview of land records digitization, pending verification queue,
 * SLA metrics, reconciliation status, and safe-to-host audit compliance.
 */

import React from 'react';
import {
  FileText,
  Clock,
  CheckCircle,
  ShieldCheck,
  UploadCloud,
  Layers,
  ArrowRight,
  TrendingUp,
  AlertTriangle,
  Lock,
} from 'lucide-react';
import { LandRecord, User } from '../types/index.ts';
import { Language, translations } from '../i18n/translations.ts';
import { LegalDisclaimer } from '../components/LegalDisclaimer.tsx';

interface DashboardViewProps {
  records: LandRecord[];
  currentUser: User | null;
  language: Language;
  onNavigate: (view: string) => void;
  onSelectRecord: (record: LandRecord) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  records,
  currentUser,
  language,
  onNavigate,
  onSelectRecord,
}) => {
  const t = translations[language];

  const totalRecords = records.length;
  const pendingReview = records.filter((r) => r.status === 'PENDING_REVIEW').length;
  const verifiedRecords = records.filter((r) => r.status === 'VERIFIED').length;
  const approvedRecords = records.filter((r) => r.status === 'APPROVED').length;
  const reconciliationMismatches = records.filter((r) => r.reconciliationStatus === 'MISMATCH').length;

  return (
    <div className="space-y-6">
      {/* Statutory Disclaimer */}
      <LegalDisclaimer language={language} />

      {/* Welcome & Pilot Audit Banner */}
      <div className="bg-white rounded-lg border border-slate-300 p-5 shadow-xs">
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-teal-50 text-teal-800 border border-teal-200">
              <ShieldCheck className="w-3.5 h-3.5 text-teal-700" />
              <span>{t.auditReadyBadge}</span>
            </span>
            <h2 className="text-lg sm:text-xl font-bold text-slate-900 mt-2">
              {language === 'hi' ? 'राजस्व कार्य संचालन डैशबोर्ड' : 'Revenue Operational Dashboard'}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {language === 'hi'
                ? `सक्रिय अधिकारी: ${currentUser?.name || 'अतिथि'} (${t.roles[currentUser?.role || 'operator']})`
                : `Active Official: ${currentUser?.name || 'Guest'} (${t.roles[currentUser?.role || 'operator']}) • ${currentUser?.department || 'Revenue Division'}`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => onNavigate('upload')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#0f766e] hover:bg-[#115e59] text-white text-xs font-bold shadow-xs transition-colors focus:ring-2 focus:ring-teal-600"
            >
              <UploadCloud className="w-4 h-4 text-amber-300" />
              <span>{t.nav.upload}</span>
            </button>
            <button
              onClick={() => onNavigate('queue')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold border border-slate-300 transition-colors focus:ring-2 focus:ring-teal-600"
            >
              <Layers className="w-4 h-4 text-teal-700" />
              <span>{t.nav.queue}</span>
            </button>
          </div>
        </div>
      </div>

      {/* KPI Stats Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {/* Total Records */}
        <div className="bg-white rounded-lg border border-slate-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">{language === 'hi' ? 'कुल अभिलेख' : 'Total Records'}</span>
            <FileText className="w-4 h-4 text-teal-600" />
          </div>
          <div className="text-2xl font-black text-slate-900 mt-1">{totalRecords}</div>
          <div className="text-[11px] text-slate-500 mt-1">Air-gapped store</div>
        </div>

        {/* Pending Verification */}
        <div className="bg-white rounded-lg border border-amber-200 bg-amber-50/30 p-4 shadow-xs">
          <div className="flex items-center justify-between text-amber-800">
            <span className="text-xs font-bold">{language === 'hi' ? 'सत्यापन लंबित' : 'Pending Verification'}</span>
            <Clock className="w-4 h-4 text-amber-600" />
          </div>
          <div className="text-2xl font-black text-amber-950 mt-1">{pendingReview}</div>
          <div className="text-[11px] text-amber-700 mt-1">Human-in-the-loop SLA</div>
        </div>

        {/* Verified by Reviewer */}
        <div className="bg-white rounded-lg border border-teal-200 bg-teal-50/30 p-4 shadow-xs">
          <div className="flex items-center justify-between text-teal-800">
            <span className="text-xs font-bold">{language === 'hi' ? 'समीक्षक सत्यापित' : 'Reviewer Verified'}</span>
            <CheckCircle className="w-4 h-4 text-teal-600" />
          </div>
          <div className="text-2xl font-black text-teal-950 mt-1">{verifiedRecords}</div>
          <div className="text-[11px] text-teal-700 mt-1">Maker-Checker passed</div>
        </div>

        {/* Approved by Supervisor */}
        <div className="bg-white rounded-lg border border-emerald-200 bg-emerald-50/30 p-4 shadow-xs">
          <div className="flex items-center justify-between text-emerald-800">
            <span className="text-xs font-bold">{language === 'hi' ? 'अंतिम स्वीकृत' : 'Supervisor Approved'}</span>
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-black text-emerald-950 mt-1">{approvedRecords}</div>
          <div className="text-[11px] text-emerald-700 mt-1">Ready for registry</div>
        </div>

        {/* RoR Mismatches */}
        <div className="bg-white rounded-lg border border-rose-200 bg-rose-50/30 p-4 shadow-xs">
          <div className="flex items-center justify-between text-rose-800">
            <span className="text-xs font-bold">{language === 'hi' ? 'अभिलेख विसंगतियां' : 'RoR Discrepancies'}</span>
            <AlertTriangle className="w-4 h-4 text-rose-600" />
          </div>
          <div className="text-2xl font-black text-rose-950 mt-1">{reconciliationMismatches}</div>
          <div className="text-[11px] text-rose-700 mt-1">Requires official decree</div>
        </div>
      </div>

      {/* Pending Verification Priority Queue Table */}
      <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {language === 'hi' ? 'प्राथमिकता सत्यापन कतार' : 'Priority Verification Queue'}
            </h3>
            <p className="text-xs text-slate-500">
              {language === 'hi'
                ? 'मूल स्कैन के विरुद्ध मानव सत्यापन आवश्यक है।'
                : 'Human-in-the-loop verification required. Dual-pane inspection.'}
            </p>
          </div>
          <button
            onClick={() => onNavigate('queue')}
            className="text-xs font-semibold text-teal-800 hover:text-teal-950 flex items-center gap-1"
          >
            <span>{language === 'hi' ? 'सभी देखें' : 'View All'}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 text-slate-700 border-b border-slate-200 font-semibold">
              <tr>
                <th className="py-2.5 px-4">Record ID</th>
                <th className="py-2.5 px-4">{t.fields.owner_name}</th>
                <th className="py-2.5 px-4">{t.fields.khasra_number}</th>
                <th className="py-2.5 px-4">{t.fields.village} / {t.fields.district}</th>
                <th className="py-2.5 px-4">OCR Mode</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {records.slice(0, 5).map((rec) => (
                <tr key={rec.id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-3 px-4 font-mono font-semibold text-teal-900">{rec.id}</td>
                  <td className="py-3 px-4 font-bold text-slate-900">
                    {rec.fields.owner_name.value || <span className="text-slate-400 italic">Not available</span>}
                  </td>
                  <td className="py-3 px-4 font-mono">{rec.fields.khasra_number.value || '—'}</td>
                  <td className="py-3 px-4 text-slate-700">
                    {rec.fields.village.value || '—'}, {rec.fields.district.value || '—'}
                  </td>
                  <td className="py-3 px-4">
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                      {rec.ocrModeUsed}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    <span
                      className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold ${
                        rec.status === 'VERIFIED'
                          ? 'bg-teal-50 text-teal-800 border border-teal-200'
                          : rec.status === 'APPROVED'
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border border-amber-200'
                      }`}
                    >
                      {t.status[rec.status]}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button
                      onClick={() => onSelectRecord(rec)}
                      className="px-2.5 py-1 text-xs font-semibold rounded bg-teal-50 text-teal-800 hover:bg-teal-100 border border-teal-200 transition-colors focus:ring-1 focus:ring-teal-600"
                    >
                      {language === 'hi' ? 'सत्यापित करें' : 'Verify'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Safe-to-Host Audit Readiness Overview Card */}
      <div className="bg-slate-900 text-white rounded-lg p-5 shadow-sm">
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-amber-400" />
              <h3 className="text-sm font-bold text-white tracking-tight">
                {language === 'hi'
                  ? 'सुरक्षित होस्टिंग (Safe-to-Host) ऑडिट स्थिति'
                  : 'Safe-to-Host Audit Readiness & Sovereign Air-Gap'}
              </h3>
            </div>
            <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
              {language === 'hi'
                ? 'प्रणाली पूरी तरह से ऑन-प्रिमाइसेस कार्य करती है। शून्य बाहरी नेटवर्क कॉल। मूल दस्तावेज़ एईएस-२५६ एन्क्रिप्शन के साथ संग्रहीत हैं। प्रत्येक कार्य एसएचए-२५६ हैश श्रृंखला में छेड़छाड़-साक्ष्य के रूप में दर्ज होता है।'
                : 'Fully air-gapped on-premises architecture. Zero external network calls. Original documents encrypted with AES-256-GCM. All administrative actions logged to tamper-evident SHA-256 hash chain.'}
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => onNavigate('audit')}
              className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold transition-colors"
            >
              {language === 'hi' ? 'ऑडिट श्रृंखला जांचें' : 'Inspect Audit Trail'}
            </button>
            <button
              onClick={() => onNavigate('help')}
              className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700"
            >
              {language === 'hi' ? 'ऑडिट पैक देखें' : 'View Audit Pack'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
