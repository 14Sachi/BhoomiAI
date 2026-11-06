/**
 * BhoomiAI - Mandatory Sovereign Legal Disclaimer Banner
 * Must be present on verification, record detail, and audit screens as per Hard Rule #8.
 */

import React from 'react';
import { AlertTriangle, ShieldCheck } from 'lucide-react';

interface LegalDisclaimerProps {
  language?: 'en' | 'hi';
  compact?: boolean;
}

export const LegalDisclaimer: React.FC<LegalDisclaimerProps> = ({ language = 'en', compact = false }) => {
  if (compact) {
    return (
      <div
        role="note"
        aria-label="Statutory assistive disclaimer"
        className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-50 border border-amber-300 text-amber-950 text-xs font-medium"
      >
        <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
        <span>
          {language === 'hi'
            ? 'सहायक उपकरण। आधिकारिक सत्यापन अनिवार्य है। प्रारूप की वैधता स्वामित्व का प्रमाण नहीं है।'
            : 'Assistive tool. Official verification required. Format validity is not proof of ownership.'}
        </span>
      </div>
    );
  }

  return (
    <aside
      role="note"
      aria-label="Statutory assistive disclaimer"
      className="bg-amber-50/90 border-l-4 border-amber-600 p-3 rounded-r-md text-slate-800 text-xs shadow-xs"
    >
      <div className="flex items-start gap-2.5">
        <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p className="font-bold text-amber-950 tracking-tight">
            {language === 'hi'
              ? 'सांविधिक सूचना (Statutory Notice) — नियम-आधारित सहायक प्रणाली'
              : 'Statutory Notice — Rule-Based Assistive Tool (Safe-to-Host Audit Edition)'}
          </p>
          <p className="leading-relaxed text-slate-700">
            {language === 'hi'
              ? 'यह प्रणाली केवल राजस्व कर्मचारियों की सहायता हेतु नियम-आधारित निष्कर्षण प्रदान करती है। आधिकारिक मानव सत्यापन अनिवार्य है। प्रारूप की वैधता स्वामित्व अथवा विधिक अधिकार का प्रमाण नहीं है। प्रणाली कभी भी स्वामित्व या विधिक वैधता तय नहीं करती है।'
              : 'This system provides rule-based extraction and human verification solely to assist revenue staff. Official verification is required. Format validity is not proof of ownership or legal validity. The system never decides ownership or legal validity.'}
          </p>
        </div>
      </div>
    </aside>
  );
};
