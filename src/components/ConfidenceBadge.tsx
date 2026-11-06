/**
 * BhoomiAI - Field Confidence & Pattern Indicator Badge
 * Enforces Hard Rule #2: null shows "Not available", NEVER 0%.
 * Confidence is from word scores and is explicitly stated as NOT proof of correctness.
 */

import React from 'react';
import { Tag } from 'lucide-react';

interface ConfidenceBadgeProps {
  confidence: number | null;
  matchedByPattern?: boolean;
  patternNote?: string;
  isMissing?: boolean;
  language?: 'en' | 'hi';
}

export const ConfidenceBadge: React.FC<ConfidenceBadgeProps> = ({
  confidence,
  matchedByPattern = false,
  patternNote,
  isMissing = false,
  language = 'en',
}) => {
  if (isMissing || confidence === null || confidence === undefined) {
    return (
      <span
        title="Field was not detected or measured in OCR output. Never reported as 0%."
        className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200"
      >
        {language === 'hi' ? 'उपलब्ध नहीं' : 'Not available'}
      </span>
    );
  }

  // Color mapping based on measured confidence
  let colorClasses = 'bg-teal-50 text-teal-800 border-teal-200';
  if (confidence < 70) {
    colorClasses = 'bg-amber-50 text-amber-800 border-amber-200';
  } else if (confidence >= 85) {
    colorClasses = 'bg-emerald-50 text-emerald-800 border-emerald-200';
  }

  return (
    <div className="inline-flex items-center gap-1.5 flex-wrap">
      <span
        title="Derived strictly from Tesseract word confidence scores. Not proof of factual correctness."
        className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-semibold border ${colorClasses}`}
      >
        {confidence}% {language === 'hi' ? 'ओसीआर स्कोर' : 'OCR Score'}
      </span>

      {matchedByPattern && (
        <span
          title={patternNote || 'Identified by prefix or value shape fallback rather than clean label'}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium bg-blue-50 text-blue-700 border border-blue-200"
        >
          <Tag className="w-2.5 h-2.5" />
          <span>{language === 'hi' ? 'पैटर्न मिलान' : 'Matched by pattern'}</span>
        </span>
      )}
    </div>
  );
};
