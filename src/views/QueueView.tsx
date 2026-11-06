/**
 * BhoomiAI Government Edition - Verification Queue View
 * Staff verification list with district/tehsil filters, maker-checker warnings,
 * SLA status, and dual-pane review selection.
 */

import React, { useState } from 'react';
import { Layers, Search, Filter, AlertCircle, CheckCircle, Clock } from 'lucide-react';
import { LandRecord, User } from '../types/index.ts';
import { Language, translations } from '../i18n/translations.ts';
import { LegalDisclaimer } from '../components/LegalDisclaimer.tsx';

interface QueueViewProps {
  records: LandRecord[];
  currentUser: User | null;
  language: Language;
  onSelectRecord: (record: LandRecord) => void;
}

export const QueueView: React.FC<QueueViewProps> = ({
  records,
  currentUser,
  language,
  onSelectRecord,
}) => {
  const t = translations[language];

  const [statusFilter, setStatusFilter] = useState<string>('PENDING_REVIEW');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const filtered = records.filter((r) => {
    if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const owner = r.fields.owner_name.value?.toLowerCase() || '';
      const khasra = r.fields.khasra_number.value?.toLowerCase() || '';
      const village = r.fields.village.value?.toLowerCase() || '';
      return owner.includes(q) || khasra.includes(q) || village.includes(q) || r.id.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Statutory Disclaimer */}
      <LegalDisclaimer language={language} />

      {/* Header and Filter Controls */}
      <div className="bg-white rounded-lg border border-slate-300 p-5 shadow-xs">
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div>
            <div className="flex items-center gap-2 text-teal-800 font-bold text-xs uppercase">
              <Layers className="w-4 h-4 text-amber-500" />
              <span>{language === 'hi' ? 'सत्यापन कार्य कतार' : 'Human Verification Queue'}</span>
            </div>
            <h2 className="text-lg font-black text-slate-900 mt-1">
              {language === 'hi' ? 'समीक्षा हेतु लंबित अभिलेख' : 'Revenue Records Pending Human Review'}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {language === 'hi'
                ? 'नियम-आधारित निष्कर्षण के पश्चात प्रत्येक अभिलेख का अधिकृत समीक्षक द्वारा सत्यापन अनिवार्य है।'
                : 'All rule-based extracted records require human verification by an authorized revenue reviewer.'}
            </p>
          </div>

          {/* Filter Pills */}
          <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-md text-xs font-semibold">
            {['PENDING_REVIEW', 'VERIFIED', 'APPROVED', 'ALL'].map((s) => (
              <button
                key={s}
                onClick={() => setStatusFilter(s)}
                className={`px-3 py-1 rounded transition-colors ${
                  statusFilter === s
                    ? 'bg-teal-800 text-white shadow-xs'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                {s === 'ALL' ? (language === 'hi' ? 'सभी' : 'All') : t.status[s as keyof typeof t.status]}
              </button>
            ))}
          </div>
        </div>

        {/* Search Bar */}
        <div className="mt-4 pt-4 border-t border-slate-200 flex items-center gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={language === 'hi' ? 'खातेदार, खसरा, ग्राम अथवा आईडी द्वारा खोजें...' : 'Search by Khatedar, Khasra, Village, or ID...'}
              className="w-full text-xs pl-9 pr-3 py-2 rounded-md border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
            />
          </div>
          <span className="text-xs font-semibold text-slate-500 whitespace-nowrap">
            {filtered.length} {language === 'hi' ? 'अभिलेख मिले' : 'records found'}
          </span>
        </div>
      </div>

      {/* Queue Records List */}
      <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 text-slate-700 border-b border-slate-200 font-semibold">
              <tr>
                <th className="py-2.5 px-4">Record Identifier</th>
                <th className="py-2.5 px-4">{t.fields.owner_name}</th>
                <th className="py-2.5 px-4">{t.fields.khasra_number} / {t.fields.khata_number}</th>
                <th className="py-2.5 px-4">{t.fields.area}</th>
                <th className="py-2.5 px-4">{t.fields.village} / {t.fields.district}</th>
                <th className="py-2.5 px-4">Maker-Checker Notice</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Verification</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.map((rec) => {
                const isMakerSelf =
                  currentUser?.role === 'reviewer' &&
                  rec.lastEditedBy &&
                  rec.lastEditedBy === currentUser?.id;

                return (
                  <tr key={rec.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-4 font-mono font-bold text-teal-900">
                      <div>{rec.id}</div>
                      <div className="text-[10px] text-slate-400 font-sans">{rec.documentName}</div>
                    </td>
                    <td className="py-3 px-4 font-bold text-slate-900">
                      {rec.fields.owner_name.value || <span className="text-slate-400 italic">Not available</span>}
                    </td>
                    <td className="py-3 px-4 font-mono">
                      Kh: {rec.fields.khasra_number.value || '—'} • Khat: {rec.fields.khata_number.value || '—'}
                    </td>
                    <td className="py-3 px-4">
                      {rec.fields.area.value !== null ? `${rec.fields.area.value} ${rec.fields.area_unit.value || ''}` : '—'}
                    </td>
                    <td className="py-3 px-4 text-slate-700">
                      {rec.fields.village.value || '—'}, {rec.fields.district.value || '—'}
                    </td>
                    <td className="py-3 px-4">
                      {isMakerSelf ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-red-700 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded">
                          <AlertCircle className="w-3 h-3" />
                          <span>Last edited by you</span>
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-500">Ready for review</span>
                      )}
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
                        className="px-3 py-1.5 text-xs font-bold rounded bg-teal-800 hover:bg-teal-900 text-white shadow-xs transition-colors focus:ring-2 focus:ring-amber-400"
                      >
                        {language === 'hi' ? 'समीक्षा खोलें' : 'Open Review'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
