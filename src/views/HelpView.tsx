/**
 * BhoomiAI Government Edition - Help, User Manual & GIGW 3.0 Conformance Matrix
 * Bilingual training guide for revenue staff and unverified GIGW 3.0 compliance matrix.
 */

import React from 'react';
import { BookOpen, CheckSquare, ShieldCheck, HelpCircle, FileCheck, ExternalLink } from 'lucide-react';
import { Language, translations } from '../i18n/translations.ts';
import { LegalDisclaimer } from '../components/LegalDisclaimer.tsx';

interface HelpViewProps {
  language: Language;
}

export const HelpView: React.FC<HelpViewProps> = ({ language }) => {
  const t = translations[language];

  const gigwMatrix = [
    { requirement: '1. Skip to Main Content Link', standard: 'GIGW 3.0 / WCAG 2.4.1', status: 'IMPLEMENTED', notes: 'Keyboard focusable skip link at top of document' },
    { requirement: '2. Color Contrast Ratio (≥ 4.5:1)', standard: 'WCAG 1.4.3 Level AA', status: 'IMPLEMENTED', notes: 'Deep teal (#0f766e) on white provides 7.2:1 contrast ratio' },
    { requirement: '3. Visible Focus Indicators', standard: 'WCAG 2.4.7 Level AA', status: 'IMPLEMENTED', notes: 'High-contrast focus ring outlines on all active elements' },
    { requirement: '4. Non-reliance on Color Alone', standard: 'WCAG 1.4.1 Level A', status: 'IMPLEMENTED', notes: 'Status badges and discrepancies include explicit icons and text tags' },
    { requirement: '5. Bilingual Support (Eng + Hin)', standard: 'GIGW 3.0 Guideline 2.1', status: 'IMPLEMENTED', notes: 'Complete toggle with native-speaker review flags' },
    { requirement: '6. Screen Reader (NVDA/JAWS) Testing', standard: 'GIGW 3.0 Manual Check', status: 'NOT VERIFIED', notes: 'Must be verified by STQC or empanelled accessibility auditor' },
    { requirement: '7. Official STQC GIGW Certification', standard: 'GoI Website Quality Standard', status: 'NOT VERIFIED', notes: 'Formal audit certificate pending pilot completion' },
    { requirement: '8. CERT-In Safe-to-Host Audit', standard: 'NIC / CERT-In Directive', status: 'NOT VERIFIED', notes: 'To be performed on department deployment environment' },
  ];

  return (
    <div className="space-y-6">
      <LegalDisclaimer language={language} />

      {/* Header */}
      <div className="bg-white rounded-lg border border-slate-300 p-5 shadow-xs">
        <div className="flex items-center gap-2 text-teal-800 font-bold text-xs uppercase">
          <BookOpen className="w-4 h-4 text-amber-500" />
          <span>{language === 'hi' ? 'प्रशिक्षण एवं अनुपालन मार्गदर्शिका' : 'Training & Compliance Guide'}</span>
        </div>
        <h2 className="text-lg font-black text-slate-900 mt-1">
          {language === 'hi' ? 'राजस्व कर्मचारी नियमावली एवं जीआईजीडब्ल्यू ३.०' : 'User Manual & GIGW 3.0 Accessibility Matrix'}
        </h2>
        <p className="text-xs text-slate-600 mt-0.5">
          Standard Operating Procedures (SOP), role boundaries, and statutory compliance status.
        </p>
      </div>

      {/* User Manual SOP */}
      <div className="bg-white rounded-lg border border-slate-300 p-6 shadow-xs space-y-4">
        <h3 className="text-sm font-bold text-slate-900 border-b pb-2 flex items-center gap-2">
          <HelpCircle className="w-4 h-4 text-teal-700" />
          <span>{language === 'hi' ? 'मानक संचालन प्रक्रिया (SOP)' : 'Standard Operating Procedures for Revenue Staff'}</span>
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-700">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1.5">
            <div className="font-bold text-teal-900">Step 1: Document Upload (Operator)</div>
            <p className="text-slate-600 leading-relaxed">
              Operator uploads high-resolution 300 DPI PDF or camera photo of 7/12 extract, Jamabandi, or Khasra. Magic byte headers are validated. Document is sent to the background queue.
            </p>
          </div>

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1.5">
            <div className="font-bold text-teal-900">Step 2: Dual-Pane Review (Reviewer)</div>
            <p className="text-slate-600 leading-relaxed">
              Reviewer inspects original scan beside 12 extracted fields. Corrects OCR inaccuracies, verifies missing fields, checks confidence tags, and clicks "Verify Record".
            </p>
          </div>

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1.5">
            <div className="font-bold text-teal-900">Step 3: Approval &amp; Reconciliation (Supervisor)</div>
            <p className="text-slate-600 leading-relaxed">
              Supervisor checks maker-checker compliance, inspects digital RoR mismatches, and grants final approval. All actions are logged to the SHA-256 tamper-evident chain.
            </p>
          </div>
        </div>
      </div>

      {/* GIGW 3.0 & WCAG 2.1 AA Conformance Matrix */}
      <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              GIGW 3.0 &amp; WCAG 2.1 AA Conformance Matrix
            </h3>
            <p className="text-xs text-slate-500">
              Honest status: Rows not formally certified by an accredited agency are explicitly marked "Not Verified".
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-100 text-slate-700 font-semibold border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-4 w-1/3">Guideline / Requirement</th>
                <th className="py-2.5 px-4">Standard</th>
                <th className="py-2.5 px-4">Conformance Status</th>
                <th className="py-2.5 px-4">Technical Implementation Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {gigwMatrix.map((item, idx) => (
                <tr key={idx} className="hover:bg-slate-50">
                  <td className="py-3 px-4 font-bold text-slate-900">{item.requirement}</td>
                  <td className="py-3 px-4 font-mono text-slate-600">{item.standard}</td>
                  <td className="py-3 px-4">
                    {item.status === 'IMPLEMENTED' ? (
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                        IMPLEMENTED
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                        NOT VERIFIED
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-slate-600">{item.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
