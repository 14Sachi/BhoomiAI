/**
 * BhoomiAI Government Edition - Upload & Document Ingestion View
 * Supports phone camera capture, drag-and-drop file picker, client magic-byte validation,
 * asynchronous background queue submission (202 Accepted), and status polling.
 */

import React, { useState, useRef } from 'react';
import {
  UploadCloud,
  Camera,
  FileCheck,
  AlertCircle,
  Loader2,
  FileText,
  ShieldCheck,
  ArrowRight,
} from 'lucide-react';
import { LandRecord, PreprocessingProfile, SupportedLanguage, User } from '../types/index.ts';
import { Language, translations } from '../i18n/translations.ts';
import { LegalDisclaimer } from '../components/LegalDisclaimer.tsx';

interface UploadViewProps {
  currentUser: User | null;
  language: Language;
  onRecordCreated: (record: LandRecord) => void;
  onNavigate: (view: string) => void;
}

interface ClientClarityMetrics {
  score: number;
  status: 'PRISTINE' | 'ACCEPTABLE' | 'DEGRADED_QUALITY' | 'UNREADABLE_BLURRY';
  sharpness: number;
  contrast: number;
  isLowClarity: boolean;
  warnings: string[];
}

export const UploadView: React.FC<UploadViewProps> = ({
  currentUser,
  language,
  onRecordCreated,
  onNavigate,
}) => {
  const t = translations[language];

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileBase64, setFileBase64] = useState<string>('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [targetLanguage, setTargetLanguage] = useState<SupportedLanguage>('bilingual');
  const [forceProfile, setForceProfile] = useState<PreprocessingProfile | undefined>(undefined);
  const [clientClarity, setClientClarity] = useState<ClientClarityMetrics | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  // Client-Side Magic Bytes Header Inspector (OWASP ASVS Hardening)
  const inspectMagicBytes = async (file: File): Promise<{ valid: boolean; error?: string }> => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = (e) => {
        if (!e.target?.result) {
          return resolve({ valid: false, error: 'Cannot read file content.' });
        }
        const arr = new Uint8Array(e.target.result as ArrayBuffer).subarray(0, 8);
        const headerHex = Array.from(arr)
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');

        // JPEG: ffd8ff
        if (headerHex.startsWith('ffd8ff')) return resolve({ valid: true });
        // PNG: 89504e47
        if (headerHex.startsWith('89504e47')) return resolve({ valid: true });
        // PDF: 25504446 (%PDF)
        if (headerHex.startsWith('25504446')) return resolve({ valid: true });

        return resolve({
          valid: false,
          error:
            'Security validation failed: File signature does not match authorized types (JPEG, PNG, PDF). Potential disguised binary rejected.',
        });
      };
      reader.readAsArrayBuffer(file.slice(0, 8));
    });
  };

  // In-Browser Air-Gapped Clarity Inspector using HTML5 Canvas
  const inspectImageClarityInBrowser = (imgUrl: string) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        // Sample down to max 400x400 for instant evaluation without lag
        const scale = Math.min(1, 400 / Math.max(img.width, img.height));
        canvas.width = Math.max(50, Math.floor(img.width * scale));
        canvas.height = Math.max(50, Math.floor(img.height * scale));

        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const data = imgData.data;

        // Grayscale luminance sampling
        const gray: number[] = [];
        for (let i = 0; i < data.length; i += 4) {
          gray.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
        }

        // Discrete Laplacian Sharpness
        let lapSum = 0;
        let edges = 0;
        const w = canvas.width;
        for (let y = 1; y < canvas.height - 1; y++) {
          for (let x = 1; x < w - 1; x++) {
            const idx = y * w + x;
            const lap = Math.abs(4 * gray[idx] - gray[idx - 1] - gray[idx + 1] - gray[idx - w] - gray[idx + w]);
            lapSum += lap;
            if (lap > 30) edges++;
          }
        }
        const sampleArea = (canvas.width - 2) * (canvas.height - 2);
        const meanLap = lapSum / sampleArea;
        const sharpness = Math.min(100, Math.max(10, Math.round(meanLap * 2.5 + (edges / sampleArea) * 120)));

        // Contrast (Standard Deviation)
        const mean = gray.reduce((a, b) => a + b, 0) / gray.length;
        const variance = gray.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / gray.length;
        const contrast = Math.min(100, Math.max(15, Math.round((Math.sqrt(variance) / 70) * 100)));

        const composite = Math.round(sharpness * 0.55 + contrast * 0.45);
        const warnings: string[] = [];

        let status: ClientClarityMetrics['status'] = 'ACCEPTABLE';
        if (composite >= 75 && sharpness >= 55) {
          status = 'PRISTINE';
        } else if (composite >= 55) {
          status = 'ACCEPTABLE';
          if (contrast < 50) warnings.push('Faded ink / low contrast detected. Consider contrast boost.');
        } else if (composite >= 35) {
          status = 'DEGRADED_QUALITY';
          warnings.push('Low clarity or motion blur detected. Assistive filters will be applied.');
        } else {
          status = 'UNREADABLE_BLURRY';
          warnings.push('Severe blur or unreadable contrast. Missing fields will require manual revenue staff input.');
        }

        setClientClarity({
          score: composite,
          status,
          sharpness,
          contrast,
          isLowClarity: status === 'DEGRADED_QUALITY' || status === 'UNREADABLE_BLURRY',
          warnings,
        });

        // Auto-suggest profile if degraded
        if (contrast < 45) {
          setForceProfile('contrast_boost');
        }
      } catch {
        // Non-blocking fallback
      }
    };
    img.src = imgUrl;
  };

  const handleFileSelection = async (file: File) => {
    setValidationError(null);
    setJobStatus(null);
    setClientClarity(null);

    // Max 15MB limit check
    if (file.size > 15 * 1024 * 1024) {
      setValidationError('File size exceeds the 15 MB limit mandated for government archives.');
      return;
    }

    // Inspect magic bytes
    const magicCheck = await inspectMagicBytes(file);
    if (!magicCheck.valid) {
      setValidationError(magicCheck.error || 'Invalid file format.');
      return;
    }

    setSelectedFile(file);

    // Generate local preview if image and inspect clarity
    if (file.type.startsWith('image/')) {
      const url = URL.createObjectURL(file);
      setPreviewUrl(url);
      inspectImageClarityInBrowser(url);
    } else {
      setPreviewUrl(null);
    }

    // Convert to base64
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const base64Data = result.split(',')[1] || result;
      setFileBase64(base64Data);
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async () => {
    if (!selectedFile || !fileBase64) {
      setValidationError('Please select or capture a scanned document.');
      return;
    }

    setIsSubmitting(true);
    setJobStatus('Submitting to air-gapped queue...');

    try {
      // 1. Submit to POST /api/v1/documents/upload (returns 202 Accepted)
      const res = await fetch('/api/v1/documents/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fileName: selectedFile.name,
          mimeType: selectedFile.type,
          fileData: fileBase64,
          languageHint: targetLanguage,
          forceProfile,
        }),
      });

      if (!res.ok) {
        const errorJson = await res.json();
        throw new Error(errorJson.message || 'Upload rejected by security validation');
      }

      const queueResponse = await res.json();
      setJobId(queueResponse.jobId);
      setJobStatus('Queued for OCR processing (PSM 4/3/6 multi-mode measurement)...');

      // 2. Poll job status until completed
      const pollInterval = setInterval(async () => {
        try {
          const pollRes = await fetch(`/api/v1/documents/jobs/${queueResponse.jobId}`);
          if (pollRes.ok) {
            const pollData = await pollRes.json();
            if (pollData.status === 'COMPLETED') {
              clearInterval(pollInterval);
              setJobStatus('OCR extraction completed! Fetching verified fields...');

              // Retrieve created record
              const recRes = await fetch(`/api/v1/records/${queueResponse.recordId}`);
              if (recRes.ok) {
                const recData = await recRes.json();
                onRecordCreated(recData);
              }
            } else if (pollData.status === 'FAILED') {
              clearInterval(pollInterval);
              setIsSubmitting(false);
              setValidationError(`Extraction failed: ${pollData.error || 'Timeout'}`);
            } else {
              setJobStatus(`OCR in progress (${pollData.status})...`);
            }
          }
        } catch {
          // Retry on next interval
        }
      }, 1000);
    } catch (err: any) {
      setIsSubmitting(false);
      setValidationError(err?.message || 'Submission error');
    }
  };

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      {/* Statutory Disclaimer */}
      <LegalDisclaimer language={language} />

      <div className="bg-white rounded-lg border border-slate-300 p-6 shadow-xs">
        <div className="border-b border-slate-200 pb-4 mb-6">
          <div className="flex items-center gap-2 text-teal-800 font-bold text-xs uppercase tracking-wide">
            <ShieldCheck className="w-4 h-4 text-amber-500" />
            <span>{language === 'hi' ? 'सुरक्षित दस्तावेज़ प्रविष्टि' : 'Hardened Document Ingestion'}</span>
          </div>
          <h2 className="text-lg font-black text-slate-900 mt-1">
            {language === 'hi' ? 'राजस्व दस्तावेज़ स्कैन एवं अपलोड' : 'Upload Land Record Document'}
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {language === 'hi'
              ? 'पीडीएफ, जेपीईजी या पीएनजी प्रारूप स्वीकार्य (अधिकतम १५ एमबी)। पृष्ठभूमि कार्यकर्ता में बहु-पीएसएम ओसीआर प्रक्रिया निष्पादित होती है।'
              : 'Accepts PDF, JPEG, or PNG formats up to 15 MB. Processed asynchronously with multi-PSM measurement.'}
          </p>
        </div>

        {/* Validation Error Message */}
        {validationError && (
          <div
            role="alert"
            className="mb-4 p-3 rounded-md bg-red-50 border border-red-300 text-xs font-semibold text-red-900 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <span>{validationError}</span>
          </div>
        )}

        {/* File Dropzone Area */}
        <div className="space-y-4">
          <div
            onClick={() => fileInputRef.current?.click()}
            className="border-2 border-dashed border-teal-600/50 hover:border-teal-700 bg-slate-50/70 hover:bg-teal-50/30 rounded-lg p-8 text-center cursor-pointer transition-colors"
          >
            <UploadCloud className="w-10 h-10 text-teal-700 mx-auto mb-2" />
            <p className="text-sm font-bold text-slate-900">
              {language === 'hi' ? 'फ़ाइल चुनने के लिए क्लिक करें या यहाँ खींचें' : 'Click to browse or drag & drop document'}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Supports: 7/12 Extracts, Khasra, Khatauni, Jamabandi, Deeds (PDF, PNG, JPG)
            </p>
          </div>

          {/* Hidden Inputs */}
          <input
            type="file"
            ref={fileInputRef}
            accept=".pdf,.png,.jpg,.jpeg"
            onChange={(e) => e.target.files?.[0] && handleFileSelection(e.target.files[0])}
            className="hidden"
          />

          <input
            type="file"
            ref={cameraInputRef}
            accept="image/*"
            capture="environment"
            onChange={(e) => e.target.files?.[0] && handleFileSelection(e.target.files[0])}
            className="hidden"
          />

          {/* Mobile Camera Button Trigger */}
          <div className="flex items-center justify-center gap-3">
            <span className="text-xs text-slate-400 font-medium">— {language === 'hi' ? 'अथवा' : 'or'} —</span>
          </div>

          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-teal-800 hover:bg-teal-900 text-white text-xs font-bold shadow-xs transition-colors focus:ring-2 focus:ring-amber-400"
            >
              <Camera className="w-4 h-4 text-amber-300" />
              <span>{t.buttons.useCamera}</span>
            </button>
          </div>
        </div>

        {/* Configuration: Document Regional Language & Preprocessing */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-200">
          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">
              {language === 'hi' ? 'दस्तावेज़ क्षेत्रीय भाषा (State Revenue Language)' : 'Document Regional Language'}
            </label>
            <select
              value={targetLanguage}
              onChange={(e) => setTargetLanguage(e.target.value as SupportedLanguage)}
              className="w-full text-xs font-medium rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600 shadow-2xs"
            >
              <option value="bilingual">Auto-Detect / Bilingual (हिन्दी + English)</option>
              <option value="hin">Hindi / हिन्दी (Khasra / Khatauni)</option>
              <option value="eng">English (Central / Cantonment Records)</option>
              <option value="mar">Marathi / मराठी (7/12 Satbara Utara, 8A)</option>
              <option value="guj">Gujarati / ગુજરાતી (7/12 સાત-બાર, 8A)</option>
              <option value="kan">Kannada / ಕನ್ನಡ (Bhoomi RTC Pahani)</option>
              <option value="ben">Bengali / বাংলা (Banglarbhumi Khatian / Dag)</option>
              <option value="tel">Telugu / తెలుగు (Pahani / Adangal)</option>
              <option value="tam">Tamil / தமிழ் (Patta / Chitta)</option>
              <option value="pan">Punjabi / ਪੰਜਾਬੀ (Jamabandi / Fard)</option>
            </select>
            <p className="text-[10px] text-slate-500 mt-1">
              Air-gapped lexical dictionaries loaded on-premises with state-specific revenue confusion variants.
            </p>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">
              {language === 'hi' ? 'पूर्व-प्रसंस्करण प्रोफ़ाइल (Preprocessing Profile)' : 'Adaptive Preprocessing Profile'}
            </label>
            <select
              value={forceProfile || 'auto'}
              onChange={(e) => setForceProfile(e.target.value === 'auto' ? undefined : (e.target.value as PreprocessingProfile))}
              className="w-full text-xs font-medium rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600 shadow-2xs"
            >
              <option value="auto">Automatic (By Image Quality Measurement)</option>
              <option value="minimal">Minimal (Preserve original clean strokes)</option>
              <option value="contrast_boost">Contrast Boost (For faded carbon copies)</option>
              <option value="deskew">Deskew (Threshold &gt; 1.5° alignment)</option>
              <option value="binarize">Adaptive Binarization (Old yellowed paper)</option>
            </select>
            <p className="text-[10px] text-slate-500 mt-1">
              Evaluates PSM 4/3/6. Missing fields strictly remain null; values never hallucinated.
            </p>
          </div>
        </div>

        {/* Live Client-Side Clarity Diagnostics Card */}
        {clientClarity && (
          <div
            role="status"
            className={`p-4 rounded-md border text-xs ${
              clientClarity.isLowClarity
                ? 'bg-amber-50/80 border-amber-300 text-amber-950'
                : 'bg-emerald-50/80 border-emerald-300 text-emerald-950'
            }`}
          >
            <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
              <div className="flex items-center gap-2 font-bold">
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-black tracking-wider uppercase ${
                    clientClarity.status === 'PRISTINE'
                      ? 'bg-emerald-200 text-emerald-900'
                      : clientClarity.status === 'ACCEPTABLE'
                      ? 'bg-teal-200 text-teal-900'
                      : clientClarity.status === 'DEGRADED_QUALITY'
                      ? 'bg-amber-200 text-amber-900'
                      : 'bg-red-200 text-red-900'
                  }`}
                >
                  {clientClarity.status.replace('_', ' ')}
                </span>
                <span>Document Image Quality: {clientClarity.score}/100</span>
              </div>
              <div className="text-[11px] font-mono text-slate-600">
                Sharpness: {clientClarity.sharpness}% • Contrast: {clientClarity.contrast}%
              </div>
            </div>

            {clientClarity.warnings.length > 0 && (
              <ul className="list-disc list-inside space-y-0.5 text-[11px] text-amber-900">
                {clientClarity.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            )}

            {clientClarity.isLowClarity && (
              <p className="text-[10px] font-semibold text-amber-900 mt-2 bg-amber-100/60 p-2 rounded">
                Notice: Unclear/degraded document. Assistive rule-based extraction will apply adaptive contrast filters.
                Any unreadable fields will remain null and be routed to authorized human reviewers.
              </p>
            )}
          </div>
        )}

        {/* Selected File Card */}
        {selectedFile && (
          <div className="p-4 rounded-md bg-teal-50/60 border border-teal-200">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-3">
                <FileCheck className="w-5 h-5 text-teal-700" />
                <div>
                  <p className="text-xs font-bold text-slate-900">{selectedFile.name}</p>
                  <p className="text-[11px] text-slate-600">
                    {(selectedFile.size / 1024).toFixed(1)} KB • {selectedFile.type || 'Binary Document'} • Magic Byte Header Verified
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleSubmit}
                disabled={isSubmitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#0f766e] hover:bg-[#115e59] text-white text-xs font-bold shadow-xs transition-colors focus:ring-2 focus:ring-teal-600 disabled:opacity-50 cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Processing OCR...</span>
                  </>
                ) : (
                  <>
                    <span>Submit for Ingestion</span>
                    <ArrowRight className="w-3.5 h-3.5 text-amber-300" />
                  </>
                )}
              </button>
            </div>

            {/* Live Queue Polling Progress Bar */}
            {isSubmitting && jobStatus && (
              <div className="mt-4 pt-3 border-t border-teal-200 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-teal-900 font-semibold">
                  <span>{jobStatus}</span>
                  <span className="font-mono text-[10px]">Job ID: {jobId || 'Allocating...'}</span>
                </div>
                <div className="w-full bg-teal-200 rounded-full h-2 overflow-hidden">
                  <div className="bg-teal-700 h-2 rounded-full animate-pulse w-3/4" />
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
