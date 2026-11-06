/**
 * BhoomiAI Government Edition - Records Directory View
 * Searchable land records registry with filters, CSV export, and record selection.
 */

import React, { useState } from 'react';
import { Database, Search, Download, Filter, Eye } from 'lucide-react';
import { LandRecord, User } from '../types/index.ts';
import { Language, translations } from '../i18n/translations.ts';
import { LegalDisclaimer } from '../components/LegalDisclaimer.tsx';

interface RecordsViewProps {
  records: LandRecord[];
  currentUser: User | null;
  language: Language;
  onSelectRecord: (record: LandRecord) => void;
}

export const RecordsView: React.FC<RecordsViewProps> = ({
  records,
  currentUser,
  language,
  onSelectRecord,
}) => {
  const t = translations[language];

  const [search, setSearch] = useState<string>('');
  const [districtFilter, setDistrictFilter] = useState<string>('ALL');

  // Extract unique districts
  const districts = Array.from(
    new Set(records.map((r) => r.fields.district.value).filter(Boolean))
  ) as string[];

  const filtered = records.filter((r) => {
    if (districtFilter !== 'ALL' && r.fields.district.value !== districtFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      const owner = r.fields.owner_name.value?.toLowerCase() || '';
      const khasra = r.fields.khasra_number.value?.toLowerCase() || '';
      const village = r.fields.village.value?.toLowerCase() || '';
      return owner.includes(q) || khasra.includes(q) || village.includes(q) || r.id.toLowerCase().includes(q);
    }
    return true;
  });

  const handleExportCsv = () => {
    const headers = [
      'RecordID',
      'OwnerName',
      'SurveyNumber',
      'KhasraNumber',
      'KhataNumber',
      'Area',
      'AreaUnit',
      'Village',
      'Tehsil',
      'District',
      'LandType',
      'OwnershipType',
      'MutationNumber',
      'RegistrationNumber',
      'ULPIN',
      'Status',
    ];

    const rows = filtered.map((r) => [
      `"${r.id}"`,
      `"${r.fields.owner_name.value || ''}"`,
      `"${r.fields.survey_number.value || ''}"`,
      `"${r.fields.khasra_number.value || ''}"`,
      `"${r.fields.khata_number.value || ''}"`,
      `"${r.fields.area.value ?? ''}"`,
      `"${r.fields.area_unit.value || ''}"`,
      `"${r.fields.village.value || ''}"`,
      `"${r.fields.tehsil.value || ''}"`,
      `"${r.fields.district.value || ''}"`,
      `"${r.fields.land_type.value || ''}"`,
      `"${r.fields.ownership_type.value || ''}"`,
      `"${r.fields.mutation_number.value || ''}"`,
      `"${r.fields.registration_number.value || ''}"`,
      `"${r.fields.ulpin?.value || ''}"`,
      `"${r.status}"`,
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `bhoomi_records_export_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-6">
      <LegalDisclaimer language={language} />

      <div className="bg-white rounded-lg border border-slate-300 p-5 shadow-xs">
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div>
            <div className="flex items-center gap-2 text-teal-800 font-bold text-xs uppercase">
              <Database className="w-4 h-4 text-amber-500" />
              <span>{language === 'hi' ? 'भू-अभिलेख डेटाबेस' : 'Land Records Directory'}</span>
            </div>
            <h2 className="text-lg font-black text-slate-900 mt-1">
              {language === 'hi' ? 'समस्त डिजिटलीकृत भू-अभिलेख' : 'Digitized Land Records Registry'}
            </h2>
          </div>

          <button
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold border border-slate-300 transition-colors focus:ring-2 focus:ring-teal-600"
          >
            <Download className="w-3.5 h-3.5 text-teal-700" />
            <span>{t.buttons.exportCsv}</span>
          </button>
        </div>

        {/* Filters */}
        <div className="mt-4 pt-4 border-t border-slate-200 flex items-center gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search across khatedar, khasra, village..."
              className="w-full text-xs pl-9 pr-3 py-2 rounded-md border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
            />
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="font-semibold text-slate-700">District:</span>
            <select
              value={districtFilter}
              onChange={(e) => setDistrictFilter(e.target.value)}
              className="bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs font-medium focus:ring-2 focus:ring-teal-600 outline-none"
            >
              <option value="ALL">All Districts</option>
              {districts.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Directory Table */}
      <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 text-slate-700 border-b border-slate-200 font-semibold">
              <tr>
                <th className="py-2.5 px-4">Record ID</th>
                <th className="py-2.5 px-4">{t.fields.owner_name}</th>
                <th className="py-2.5 px-4">{t.fields.khasra_number}</th>
                <th className="py-2.5 px-4">{t.fields.khata_number}</th>
                <th className="py-2.5 px-4">{t.fields.area}</th>
                <th className="py-2.5 px-4">{t.fields.village} / {t.fields.district}</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">View / Edit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-3 px-4 font-mono font-bold text-teal-900">{r.id}</td>
                  <td className="py-3 px-4 font-bold text-slate-900">
                    {r.fields.owner_name.value || <span className="text-slate-400 italic">Not available</span>}
                  </td>
                  <td className="py-3 px-4 font-mono">{r.fields.khasra_number.value || '—'}</td>
                  <td className="py-3 px-4 font-mono">{r.fields.khata_number.value || '—'}</td>
                  <td className="py-3 px-4 font-semibold">
                    {r.fields.area.value !== null ? `${r.fields.area.value} ${r.fields.area_unit.value || ''}` : '—'}
                  </td>
                  <td className="py-3 px-4 text-slate-700">
                    {r.fields.village.value || '—'}, {r.fields.district.value || '—'}
                  </td>
                  <td className="py-3 px-4">
                    <span
                      className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold ${
                        r.status === 'VERIFIED'
                          ? 'bg-teal-50 text-teal-800 border border-teal-200'
                          : r.status === 'APPROVED'
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border border-amber-200'
                      }`}
                    >
                      {t.status[r.status]}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button
                      onClick={() => onSelectRecord(r)}
                      className="px-2.5 py-1 text-xs font-semibold rounded bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 inline-flex items-center gap-1 transition-colors"
                    >
                      <Eye className="w-3.5 h-3.5 text-teal-700" />
                      <span>{language === 'hi' ? 'विवरण' : 'Details'}</span>
                    </button>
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
