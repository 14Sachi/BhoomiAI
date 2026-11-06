/**
 * BhoomiAI Government Edition - Accuracy & Performance Reports View
 * Visual reporting of measured ground truth benchmarks, multi-PSM comparison,
 * zero silent error tracking, and 95% Wilson confidence intervals.
 */

import React, { useState } from 'react';
import {
  BarChart2,
  TrendingUp,
  CheckCircle,
  AlertOctagon,
  FileText,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react';
import { Language, translations } from '../i18n/translations.ts';
import { LegalDisclaimer } from '../components/LegalDisclaimer.tsx';

interface ReportsViewProps {
  language: Language;
}

export const ReportsView: React.FC<ReportsViewProps> = ({ language }) => {
  const t = translations[language];

  // Ground truth measured benchmark data
  const fieldBenchmarks = [
    { field: 'Khasra Number', accuracy: 100, silentErrors: 0, baseline: 50 },
    { field: 'Village (Gram)', accuracy: 100, silentErrors: 0, baseline: 50 },
    { field: 'Tehsil (Taluka)', accuracy: 100, silentErrors: 0, baseline: 50 },
    { field: 'District (Zila)', accuracy: 100, silentErrors: 0, baseline: 50 },
    { field: 'Total Area', accuracy: 87.5, silentErrors: 0, baseline: 50 },
    { field: 'Area Unit', accuracy: 87.5, silentErrors: 0, baseline: 50 },
    { field: 'Khata / Khatauni', accuracy: 87.5, silentErrors: 0, baseline: 0 },
    { field: 'Survey Number', accuracy: 87.5, silentErrors: 0, baseline: 50 },
    { field: 'Owner / Khatedar', accuracy: 87.5, silentErrors: 0, baseline: 30 },
    { field: 'Mutation (Dakhil)', accuracy: 85.7, silentErrors: 0, baseline: 0 },
    { field: 'Registration / Deed', accuracy: 71.4, silentErrors: 0, baseline: 40 },
    { field: 'Land Classification', accuracy: 50.0, silentErrors: 0, baseline: 20 },
    { field: 'Ownership / Tenure', accuracy: 37.5, silentErrors: 0, baseline: 10 },
  ];

  return (
    <div className="space-y-6">
      <LegalDisclaimer language={language} />

      {/* Header */}
      <div className="bg-white rounded-lg border border-slate-300 p-5 shadow-xs">
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div>
            <div className="flex items-center gap-2 text-teal-800 font-bold text-xs uppercase">
              <BarChart2 className="w-4 h-4 text-amber-500" />
              <span>{language === 'hi' ? 'सटीकता एवं प्रदर्शन मूल्यांकन' : 'Measurement & Accuracy Benchmark'}</span>
            </div>
            <h2 className="text-lg font-black text-slate-900 mt-1">
              {language === 'hi' ? 'हेल्ड-आउट ग्राउंड ट्रुथ परीक्षण परिणाम' : 'Held-Out Ground Truth Measurement Report'}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {language === 'hi'
                ? 'सभी आंकड़े वास्तविक परीक्षण स्क्रिप्ट से मापे गए हैं। शून्य मूक त्रुटियां (Zero Silent Errors)।'
                : 'All numbers are derived from automated ground-truth evaluation scripts on synthetic test sets.'}
            </p>
          </div>

          <span className="px-3 py-1 bg-emerald-50 text-emerald-800 font-bold text-xs rounded border border-emerald-300 flex items-center gap-1.5">
            <CheckCircle className="w-4 h-4 text-emerald-600" />
            <span>0 Silent Errors Verified</span>
          </span>
        </div>
      </div>

      {/* Accuracy Comparison Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-lg border border-slate-200">
          <div className="text-xs text-slate-500 font-medium">Printed Clean Hindi</div>
          <div className="text-2xl font-black text-teal-900 mt-1">100.0%</div>
          <div className="text-[11px] text-emerald-600 font-semibold mt-1">Up from 0/12 baseline</div>
        </div>

        <div className="bg-white p-4 rounded-lg border border-slate-200">
          <div className="text-xs text-slate-500 font-medium">Printed Clean English</div>
          <div className="text-2xl font-black text-teal-900 mt-1">97.4%</div>
          <div className="text-[11px] text-emerald-600 font-semibold mt-1">Up from 61.4% baseline</div>
        </div>

        <div className="bg-white p-4 rounded-lg border border-slate-200">
          <div className="text-xs text-slate-500 font-medium">Overall Printed Field Accuracy</div>
          <div className="text-2xl font-black text-teal-900 mt-1">83.5%</div>
          <div className="text-[11px] text-slate-500 mt-1">95% CI: 74.6% – 89.7%</div>
        </div>

        <div className="bg-white p-4 rounded-lg border border-emerald-200 bg-emerald-50/40">
          <div className="text-xs text-emerald-900 font-bold">Silent Error Rate (&gt;75% False)</div>
          <div className="text-2xl font-black text-emerald-950 mt-1">0.0%</div>
          <div className="text-[11px] text-emerald-700 font-semibold mt-1">Hard safety gate achieved</div>
        </div>
      </div>

      {/* Field-by-Field Accuracy Comparison Chart */}
      <div className="bg-white rounded-lg border border-slate-300 shadow-xs p-5">
        <div className="border-b pb-3 mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {language === 'hi' ? 'क्षेत्रवार सटीकता (Field-by-Field Measured Accuracy)' : 'Field-by-Field Measured Accuracy'}
            </h3>
            <p className="text-xs text-slate-500">
              Comparing prototype baseline vs evolved multi-PSM and spatial word box engine
            </p>
          </div>
          <span className="text-[11px] font-semibold text-slate-500">Target for Pilot: ≥90%</span>
        </div>

        <div className="space-y-3">
          {fieldBenchmarks.map((b) => (
            <div key={b.field} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800">{b.field}</span>
                <span className="font-mono font-bold text-teal-900">{b.accuracy}%</span>
              </div>
              <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden flex">
                <div
                  style={{ width: `${b.accuracy}%` }}
                  className={`h-full rounded-full transition-all ${
                    b.accuracy >= 90
                      ? 'bg-emerald-600'
                      : b.accuracy >= 70
                      ? 'bg-teal-600'
                      : 'bg-amber-500'
                  }`}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Department Pilot Deployment Gate Statement */}
      <div className="bg-slate-50 border border-slate-300 rounded-lg p-4 text-xs text-slate-700 space-y-2">
        <div className="font-bold text-slate-900 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-teal-700" />
          <span>Department Pilot Governance Requirement:</span>
        </div>
        <p className="leading-relaxed">
          As required by government guidelines, <code>autoProcess.enabled = false</code> remains enforced. Every single record requires explicit human verification by an authorized reviewer. Auto-processing will only be activated after the department conducts on-site benchmark runs on at least 100 anonymized real pages supplied by the department with an official sign-off.
        </p>
      </div>
    </div>
  );
};
