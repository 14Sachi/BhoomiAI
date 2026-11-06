/**
 * BhoomiAI Government Edition - Dual-Pane Human Verification Component
 * Side-by-side view: Document viewer (pan, zoom, contrast, OCR boxes) alongside
 * 12 canonical fields + ULPIN, Maker-Checker validation, and Save/Verify actions.
 */

import React, { useState, useRef } from 'react';
import {
  ZoomIn,
  ZoomOut,
  RotateCw,
  Sun,
  Save,
  CheckCircle,
  AlertCircle,
  FileText,
  UserCheck,
  Tag,
  Maximize2,
} from 'lucide-react';
import { LandRecord, LandRecordFields, OCRBoundingBox, User } from '../types/index.ts';
import { Language, translations } from '../i18n/translations.ts';
import { ConfidenceBadge } from './ConfidenceBadge.tsx';
import { LegalDisclaimer } from './LegalDisclaimer.tsx';

interface DualPaneVerificationProps {
  record: LandRecord;
  currentUser: User | null;
  language: Language;
  onSaveDraft: (updatedFields: Partial<Record<keyof LandRecordFields, any>>) => Promise<void>;
  onVerify: () => Promise<void>;
  onApprove?: () => Promise<void>;
}

export const DualPaneVerification: React.FC<DualPaneVerificationProps> = ({
  record,
  currentUser,
  language,
  onSaveDraft,
  onVerify,
  onApprove,
}) => {
  const t = translations[language];

  // Editable local state for the 12 fields + ULPIN
  const [formFields, setFormFields] = useState<LandRecordFields>(record.fields);
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [rotation, setRotation] = useState<number>(0);
  const [highContrast, setHighContrast] = useState<boolean>(false);
  const [invertColors, setInvertColors] = useState<boolean>(false);
  const [binarizeFilter, setBinarizeFilter] = useState<boolean>(false);
  const [activeHighlightBox, setActiveHighlightBox] = useState<OCRBoundingBox | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [feedbackMessage, setFeedbackMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Maker-checker violation check:
  // Cannot verify if reviewer made the latest edit!
  const isMakerCheckerViolated =
    currentUser?.role === 'reviewer' &&
    record.lastEditedBy &&
    record.lastEditedBy === currentUser?.id;

  const handleFieldChange = (key: keyof LandRecordFields, newValue: any) => {
    setFormFields((prev) => ({
      ...prev,
      [key]: {
        ...(prev as any)[key],
        value: newValue === '' ? null : newValue,
        isMissing: newValue === '' || newValue === null,
        userEdited: true,
      },
    }));
  };

  const handleFocusField = (box?: OCRBoundingBox) => {
    if (box) {
      setActiveHighlightBox(box);
    } else {
      setActiveHighlightBox(null);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    setFeedbackMessage(null);
    try {
      await onSaveDraft(formFields);
      setFeedbackMessage({
        type: 'success',
        text: language === 'hi' ? 'परिवर्तन सफलतापूर्वक सहेजे गए।' : 'Draft changes saved successfully.',
      });
    } catch (err: any) {
      setFeedbackMessage({ type: 'error', text: err?.message || 'Save failed' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleVerify = async () => {
    setIsVerifying(true);
    setFeedbackMessage(null);
    try {
      await onVerify();
      setFeedbackMessage({
        type: 'success',
        text:
          language === 'hi'
            ? 'अभिलेख आधिकारिक रूप से सत्यापित किया गया।'
            : 'Record successfully verified by authorized reviewer.',
      });
    } catch (err: any) {
      setFeedbackMessage({ type: 'error', text: err?.message || 'Verification failed' });
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Mandatory Statutory Disclaimer Banner */}
      <LegalDisclaimer language={language} />

      {/* Maker-Checker Warning Banner if active */}
      {isMakerCheckerViolated && (
        <div
          role="alert"
          className="p-3 bg-red-50 border-l-4 border-red-600 rounded-r-md text-xs text-red-900 flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">
              {language === 'hi'
                ? 'निर्माता-समीक्षक अलगाव नियम (Maker-Checker Rule Enforcement)'
                : 'Maker-Checker Segregation of Duties Enforced'}
            </p>
            <p className="mt-0.5 text-slate-700">
              {language === 'hi'
                ? 'आप इस अभिलेख को सत्यापित नहीं कर सकते क्योंकि अंतिम संपादन आपके द्वारा किया गया था। प्रशासनिक संहिता के अनुसार किसी अन्य अधिकृत समीक्षक या पर्यवेक्षक द्वारा सत्यापन अनिवार्य है।'
                : 'You cannot verify this record because the latest edit was made by you. Under government revenue governance, another authorized reviewer or supervisor must verify.'}
            </p>
          </div>
        </div>
      )}

      {/* Handwriting Notice if detected */}
      {record.containsHandwritingFlag && (
        <div
          role="note"
          className="p-3 bg-amber-50 border border-amber-300 rounded-md text-xs text-amber-950 flex items-start gap-2"
        >
          <FileText className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">
              {language === 'hi' ? 'हस्तलिखित प्रविष्टि सूचना' : 'Handwriting Safety Policy Notice'}
            </p>
            <p className="text-slate-700">
              {record.handwritingNote ||
                (language === 'hi'
                  ? 'हस्तलिखित टिप्पणी पाई गई। सुरक्षा नीति अनुसार हस्तलिखित अभिलेख स्वतः प्रसंस्कृत नहीं होते; मानवीय समीक्षा आवश्यक है।'
                  : 'Contains legacy cursive annotations. Per safety policy: handwriting not supported; routed to manual verification.')}
            </p>
          </div>
        </div>
      )}

      {/* Feedback Alert */}
      {feedbackMessage && (
        <div
          role="status"
          className={`p-3 rounded-md text-xs font-semibold flex items-center gap-2 ${
            feedbackMessage.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border border-emerald-300'
              : 'bg-red-50 text-red-900 border border-red-300'
          }`}
        >
          <CheckCircle className="w-4 h-4 shrink-0" />
          <span>{feedbackMessage.text}</span>
        </div>
      )}

      {/* Dual-Pane Grid Layout (360px mobile responsive to desktop 2-column) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Pane: Document Visual Inspection Viewer (7 cols) */}
        <div className="lg:col-span-7 bg-white rounded-lg border border-slate-300 shadow-sm overflow-hidden flex flex-col">
          {/* Quality Assessment Diagnostic Header */}
          {record.qualityAssessment && (
            <div className={`px-4 py-2 text-xs border-b flex items-center justify-between flex-wrap gap-2 ${
              record.qualityAssessment.isLowClarity
                ? 'bg-amber-50 border-amber-200 text-amber-950'
                : 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
            }`}>
              <div className="flex items-center gap-2">
                <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider ${
                  record.qualityAssessment.clarityStatus === 'PRISTINE'
                    ? 'bg-emerald-200 text-emerald-900'
                    : record.qualityAssessment.clarityStatus === 'ACCEPTABLE'
                    ? 'bg-teal-200 text-teal-900'
                    : record.qualityAssessment.clarityStatus === 'DEGRADED_QUALITY'
                    ? 'bg-amber-200 text-amber-900'
                    : 'bg-red-200 text-red-900'
                }`}>
                  {record.qualityAssessment.clarityStatus.replace('_', ' ')}
                </span>
                <span className="font-bold">Clarity Score: {record.qualityAssessment.qualityScore}/100</span>
                <span className="text-slate-500">•</span>
                <span className="text-[11px] font-mono text-slate-700">
                  Sharpness {record.qualityAssessment.sharpnessScore}% | Contrast {record.qualityAssessment.contrastScore}%
                </span>
              </div>
              <div className="text-[11px] text-slate-600 font-medium">
                Script: <strong className="text-slate-900">{record.qualityAssessment.detectedScript || 'Auto'}</strong> ({record.language})
              </div>
            </div>
          )}

          {/* Viewer Toolbar */}
          <div className="bg-slate-100 px-4 py-2.5 border-b border-slate-300 flex items-center justify-between flex-wrap gap-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-800">
              <FileText className="w-4 h-4 text-teal-700" />
              <span className="truncate max-w-[200px]" title={record.documentName}>
                {record.documentName}
              </span>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-200 text-slate-700">
                {record.ocrModeUsed}
              </span>
            </div>

            {/* Viewer Controls & Forensic Filters */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                onClick={() => setZoomLevel((z) => Math.max(50, z - 25))}
                title="Zoom Out"
                className="p-1.5 rounded hover:bg-slate-200 text-slate-700 focus:outline-none focus:ring-1 focus:ring-teal-600"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-[11px] font-mono font-semibold text-slate-700 w-10 text-center">
                {zoomLevel}%
              </span>
              <button
                onClick={() => setZoomLevel((z) => Math.min(250, z + 25))}
                title="Zoom In"
                className="p-1.5 rounded hover:bg-slate-200 text-slate-700 focus:outline-none focus:ring-1 focus:ring-teal-600"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <div className="h-4 w-px bg-slate-300 mx-1" />
              <button
                onClick={() => setRotation((r) => (r + 90) % 360)}
                title="Rotate Document 90°"
                className="p-1.5 rounded hover:bg-slate-200 text-slate-700 focus:outline-none focus:ring-1 focus:ring-teal-600"
              >
                <RotateCw className="w-4 h-4" />
              </button>
              <button
                onClick={() => {
                  setHighContrast((c) => !c);
                  setBinarizeFilter(false);
                  setInvertColors(false);
                }}
                title="Toggle High Contrast (for faded ink carbon copies)"
                className={`px-2 py-1 rounded text-[11px] font-semibold transition-colors focus:outline-none focus:ring-1 focus:ring-teal-600 ${
                  highContrast ? 'bg-amber-400 text-slate-950 font-bold' : 'hover:bg-slate-200 text-slate-700'
                }`}
              >
                <Sun className="w-3.5 h-3.5 inline mr-1" />
                Contrast
              </button>
              <button
                onClick={() => {
                  setBinarizeFilter((b) => !b);
                  setHighContrast(false);
                  setInvertColors(false);
                }}
                title="Binarize threshold (for dark stamps or yellowed legacy paper)"
                className={`px-2 py-1 rounded text-[11px] font-semibold transition-colors focus:outline-none focus:ring-1 focus:ring-teal-600 ${
                  binarizeFilter ? 'bg-teal-700 text-white font-bold' : 'hover:bg-slate-200 text-slate-700'
                }`}
              >
                Binarize
              </button>
              <button
                onClick={() => {
                  setInvertColors((i) => !i);
                  setHighContrast(false);
                  setBinarizeFilter(false);
                }}
                title="Invert colors (dark mode for white text on dark stamps / blue ink)"
                className={`px-2 py-1 rounded text-[11px] font-semibold transition-colors focus:outline-none focus:ring-1 focus:ring-teal-600 ${
                  invertColors ? 'bg-slate-900 text-amber-300 font-bold' : 'hover:bg-slate-200 text-slate-700'
                }`}
              >
                Invert
              </button>
              <button
                onClick={() => {
                  setZoomLevel(100);
                  setRotation(0);
                  setHighContrast(false);
                  setBinarizeFilter(false);
                  setInvertColors(false);
                }}
                title="Reset View"
                className="p-1.5 rounded hover:bg-slate-200 text-slate-700 focus:outline-none focus:ring-1 focus:ring-teal-600"
              >
                <Maximize2 className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Interactive Document Display Area */}
          <div className="relative flex-1 min-h-[460px] max-h-[640px] bg-slate-200/80 overflow-auto p-4 flex items-center justify-center">
            <div
              style={{
                transform: `scale(${zoomLevel / 100}) rotate(${rotation}deg)`,
                transformOrigin: 'center center',
                transition: 'transform 0.15s ease-out',
                filter: invertColors
                  ? 'invert(100%)'
                  : binarizeFilter
                  ? 'contrast(350%) grayscale(100%) brightness(90%)'
                  : highContrast
                  ? 'contrast(200%) grayscale(100%)'
                  : 'none',
              }}
              className="relative bg-white shadow-md border border-slate-300 w-full max-w-[560px] min-h-[500px] p-6 text-slate-900 font-serif"
            >
              {/* Sovereign Watermark Header */}
              <div className="text-center border-b-2 border-slate-800 pb-3 mb-4">
                <div className="text-xs uppercase tracking-widest font-bold text-slate-700">
                  {record.language === 'hin' ? 'अधिकार अभिलेख पत्रक (राजस्व विभाग)' : 'DEPARTMENT OF REVENUE & LAND RECORDS'}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  Archival Scanned Copy • Air-gapped Sovereign Storage • SHA-256: {record.fileHashSha256.slice(0, 16)}...
                </div>
              </div>

              {/* Document Text Rendering with Highlightable Word Boxes */}
              <div className="text-xs leading-relaxed font-mono whitespace-pre-wrap text-slate-800 relative">
                {record.rawOcrText || 'No text extracted.'}

                {/* Simulated Visual Bounding Box Indicator */}
                {activeHighlightBox && (
                  <div
                    style={{
                      position: 'absolute',
                      left: `${Math.min(activeHighlightBox.left, 200)}px`,
                      top: `${Math.min(activeHighlightBox.top, 350)}px`,
                      width: `${Math.max(activeHighlightBox.width, 100)}px`,
                      height: '24px',
                    }}
                    className="border-2 border-amber-500 bg-amber-400/25 pointer-events-none rounded transition-all animate-pulse shadow-sm"
                  >
                    <span className="absolute -top-4 left-0 bg-amber-600 text-white font-sans text-[9px] font-bold px-1 rounded">
                      OCR Box
                    </span>
                  </div>
                )}
              </div>

              {/* Bottom Official Seal Simulation */}
              <div className="mt-8 pt-4 border-t border-slate-300 flex justify-between items-end text-[10px] text-slate-500">
                <div>Official Revenue Seal / राजस्व मुद्रा</div>
                <div>ID: {record.id}</div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Pane: 12 Mandatory Canonical Fields + ULPIN Form (5 cols) */}
        <div className="lg:col-span-5 bg-white rounded-lg border border-slate-300 shadow-sm p-4 sm:p-5 flex flex-col justify-between">
          <div className="space-y-4 max-h-[580px] overflow-y-auto pr-1">
            <div className="flex items-center justify-between border-b pb-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 tracking-tight">
                  {language === 'hi' ? '१२ विहित राजस्व प्रविष्टियां' : '12 Canonical Land Record Fields'}
                </h3>
                <p className="text-[11px] text-slate-500">
                  {language === 'hi'
                    ? 'प्रत्येक मान का सत्यापन करें। अधूरा होने पर रिक्त छोड़ें।'
                    : 'Verify each field value against scanned source. Missing = null.'}
                </p>
              </div>
              <span className="px-2 py-0.5 bg-teal-50 text-teal-800 text-xs font-bold rounded border border-teal-200">
                {record.status}
              </span>
            </div>

            {/* 1. Owner Name */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-800">
                  1. {t.fields.owner_name} <span className="text-red-600">*</span>
                </label>
                <ConfidenceBadge
                  confidence={formFields.owner_name.confidence}
                  matchedByPattern={formFields.owner_name.matchedByPattern}
                  patternNote={formFields.owner_name.patternNote}
                  isMissing={formFields.owner_name.isMissing}
                  language={language}
                />
              </div>
              <input
                type="text"
                value={formFields.owner_name.value || ''}
                onChange={(e) => handleFieldChange('owner_name', e.target.value)}
                onFocus={() => handleFocusField(formFields.owner_name.ocrBoundingBox)}
                placeholder={t.messages.notAvailable}
                className="w-full text-xs font-medium px-2.5 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 focus:border-teal-600 outline-none"
              />
            </div>

            {/* 2 & 3. Survey Number & Khasra Number (Side by Side) */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-800">2. {t.fields.survey_number}</label>
                </div>
                <input
                  type="text"
                  value={formFields.survey_number.value || ''}
                  onChange={(e) => handleFieldChange('survey_number', e.target.value)}
                  onFocus={() => handleFocusField(formFields.survey_number.ocrBoundingBox)}
                  placeholder={t.messages.notAvailable}
                  className="w-full text-xs font-medium px-2.5 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
                />
                <ConfidenceBadge
                  confidence={formFields.survey_number.confidence}
                  matchedByPattern={formFields.survey_number.matchedByPattern}
                  isMissing={formFields.survey_number.isMissing}
                  language={language}
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-800">3. {t.fields.khasra_number}</label>
                </div>
                <input
                  type="text"
                  value={formFields.khasra_number.value || ''}
                  onChange={(e) => handleFieldChange('khasra_number', e.target.value)}
                  onFocus={() => handleFocusField(formFields.khasra_number.ocrBoundingBox)}
                  placeholder={t.messages.notAvailable}
                  className="w-full text-xs font-medium px-2.5 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
                />
                <ConfidenceBadge
                  confidence={formFields.khasra_number.confidence}
                  matchedByPattern={formFields.khasra_number.matchedByPattern}
                  isMissing={formFields.khasra_number.isMissing}
                  language={language}
                />
              </div>
            </div>

            {/* 4. Khata Number */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-800">4. {t.fields.khata_number}</label>
                <ConfidenceBadge
                  confidence={formFields.khata_number.confidence}
                  matchedByPattern={formFields.khata_number.matchedByPattern}
                  patternNote={formFields.khata_number.patternNote}
                  isMissing={formFields.khata_number.isMissing}
                  language={language}
                />
              </div>
              <input
                type="text"
                value={formFields.khata_number.value || ''}
                onChange={(e) => handleFieldChange('khata_number', e.target.value)}
                onFocus={() => handleFocusField(formFields.khata_number.ocrBoundingBox)}
                placeholder={t.messages.notAvailable}
                className="w-full text-xs font-medium px-2.5 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
              />
            </div>

            {/* 5 & 6. Total Area & Unit (Side by Side) */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-800">5. {t.fields.area}</label>
                <input
                  type="number"
                  step="0.01"
                  value={formFields.area.value ?? ''}
                  onChange={(e) => handleFieldChange('area', e.target.value ? parseFloat(e.target.value) : null)}
                  placeholder={t.messages.notAvailable}
                  className="w-full text-xs font-medium px-2.5 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
                />
                <ConfidenceBadge
                  confidence={formFields.area.confidence}
                  matchedByPattern={formFields.area.matchedByPattern}
                  isMissing={formFields.area.isMissing}
                  language={language}
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-800">6. {t.fields.area_unit}</label>
                <select
                  value={formFields.area_unit.value || ''}
                  onChange={(e) => handleFieldChange('area_unit', e.target.value || null)}
                  className="w-full text-xs font-medium px-2 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none bg-white"
                >
                  <option value="">{t.messages.notAvailable}</option>
                  <option value="Hectare">Hectare (हेक्टेयर)</option>
                  <option value="Acre">Acre (एकड़)</option>
                  <option value="Bigha">Bigha (बीघा)</option>
                  <option value="Guntha">Guntha (गुंठा)</option>
                  <option value="Sq. Meter">Sq. Meter (वर्ग मीटर)</option>
                  <option value="Biswa">Biswa (बिस्वा)</option>
                </select>
                <ConfidenceBadge
                  confidence={formFields.area_unit.confidence}
                  isMissing={formFields.area_unit.isMissing}
                  language={language}
                />
              </div>
            </div>

            {/* 7, 8, 9. Village, Tehsil, District (Triad) */}
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-800 truncate block">7. {t.fields.village}</label>
                <input
                  type="text"
                  value={formFields.village.value || ''}
                  onChange={(e) => handleFieldChange('village', e.target.value)}
                  placeholder={t.messages.notAvailable}
                  className="w-full text-xs font-medium px-2 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-800 truncate block">8. {t.fields.tehsil}</label>
                <input
                  type="text"
                  value={formFields.tehsil.value || ''}
                  onChange={(e) => handleFieldChange('tehsil', e.target.value)}
                  placeholder={t.messages.notAvailable}
                  className="w-full text-xs font-medium px-2 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-800 truncate block">9. {t.fields.district}</label>
                <input
                  type="text"
                  value={formFields.district.value || ''}
                  onChange={(e) => handleFieldChange('district', e.target.value)}
                  placeholder={t.messages.notAvailable}
                  className="w-full text-xs font-medium px-2 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
                />
              </div>
            </div>

            {/* 10 & 11. Land Type & Ownership Type */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-800">10. {t.fields.land_type}</label>
                <select
                  value={formFields.land_type.value || ''}
                  onChange={(e) => handleFieldChange('land_type', e.target.value || null)}
                  className="w-full text-xs font-medium px-2 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none bg-white"
                >
                  <option value="">{t.messages.notAvailable}</option>
                  <option value="Agricultural">Agricultural (कृषि)</option>
                  <option value="Non-Agricultural">Non-Agricultural (गैर-कृषि)</option>
                  <option value="Residential">Residential (आवासीय)</option>
                  <option value="Commercial">Commercial (व्यावसायिक)</option>
                  <option value="Forest">Forest (जंगल)</option>
                  <option value="Government">Government (सरकारी)</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-800">11. {t.fields.ownership_type}</label>
                <select
                  value={formFields.ownership_type.value || ''}
                  onChange={(e) => handleFieldChange('ownership_type', e.target.value || null)}
                  className="w-full text-xs font-medium px-2 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none bg-white"
                >
                  <option value="">{t.messages.notAvailable}</option>
                  <option value="Single">Single (एकल)</option>
                  <option value="Joint">Joint (संयुक्त)</option>
                  <option value="Trust">Trust (न्यास)</option>
                  <option value="Government">Government (सरकारी)</option>
                  <option value="Ancestral">Ancestral (पैतृक)</option>
                </select>
              </div>
            </div>

            {/* 12. Mutation Number & Registration Number */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-800">12. {t.fields.mutation_number}</label>
                <input
                  type="text"
                  value={formFields.mutation_number.value || ''}
                  onChange={(e) => handleFieldChange('mutation_number', e.target.value)}
                  placeholder={t.messages.notAvailable}
                  className="w-full text-xs font-medium px-2.5 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
                />
                <ConfidenceBadge
                  confidence={formFields.mutation_number.confidence}
                  matchedByPattern={formFields.mutation_number.matchedByPattern}
                  isMissing={formFields.mutation_number.isMissing}
                  language={language}
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-800">13. {t.fields.registration_number}</label>
                <input
                  type="text"
                  value={formFields.registration_number.value || ''}
                  onChange={(e) => handleFieldChange('registration_number', e.target.value)}
                  placeholder={t.messages.notAvailable}
                  className="w-full text-xs font-medium px-2.5 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
                />
                <ConfidenceBadge
                  confidence={formFields.registration_number.confidence}
                  matchedByPattern={formFields.registration_number.matchedByPattern}
                  isMissing={formFields.registration_number.isMissing}
                  language={language}
                />
              </div>
            </div>

            {/* Optional ULPIN (14-character alphanumeric) */}
            <div className="space-y-1 pt-2 border-t border-slate-200">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <span>14. {t.fields.ulpin}</span>
                  <span className="text-[10px] text-slate-500 font-normal">(Optional; only if printed)</span>
                </label>
                {formFields.ulpin && (
                  <ConfidenceBadge
                    confidence={formFields.ulpin.confidence}
                    matchedByPattern={formFields.ulpin.matchedByPattern}
                    patternNote={formFields.ulpin.patternNote}
                    isMissing={formFields.ulpin.isMissing}
                    language={language}
                  />
                )}
              </div>
              <input
                type="text"
                maxLength={14}
                value={formFields.ulpin?.value || ''}
                onChange={(e) =>
                  setFormFields((prev) => ({
                    ...prev,
                    ulpin: {
                      value: e.target.value ? e.target.value.toUpperCase() : null,
                      confidence: e.target.value ? 90 : null,
                      isMissing: !e.target.value,
                      matchedByPattern: true,
                    },
                  }))
                }
                placeholder="e.g. 27042001080002"
                className="w-full text-xs font-mono font-medium px-2.5 py-1.5 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none"
              />
            </div>
          </div>

          {/* Action Buttons: Save Draft & Verify */}
          <div className="pt-4 border-t border-slate-200 mt-4 flex items-center justify-between gap-3">
            <button
              onClick={handleSave}
              disabled={isSaving}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded text-xs font-semibold bg-slate-100 text-slate-800 hover:bg-slate-200 border border-slate-300 transition-colors focus:ring-2 focus:ring-teal-600 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isSaving ? 'Saving...' : t.buttons.saveDraft}</span>
            </button>

            <div className="flex items-center gap-2">
              {currentUser?.role === 'supervisor' && record.status === 'VERIFIED' && onApprove && (
                <button
                  onClick={onApprove}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-sm transition-colors focus:ring-2 focus:ring-amber-400"
                >
                  <CheckCircle className="w-3.5 h-3.5" />
                  <span>{t.buttons.approveRecord}</span>
                </button>
              )}

              <button
                onClick={handleVerify}
                disabled={isVerifying || isMakerCheckerViolated || record.status === 'APPROVED'}
                title={
                  isMakerCheckerViolated
                    ? t.messages.makerCheckerViolation
                    : 'Verify accuracy against legacy paper record'
                }
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded text-xs font-bold shadow-sm transition-colors focus:ring-2 focus:ring-teal-600 ${
                  isMakerCheckerViolated
                    ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                    : 'bg-[#0f766e] hover:bg-[#115e59] text-white'
                }`}
              >
                <UserCheck className="w-4 h-4 text-amber-300" />
                <span>{isVerifying ? 'Verifying...' : t.buttons.verifyRecord}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
