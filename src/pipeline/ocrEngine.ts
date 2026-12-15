import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import type {
  DocumentType,
  ExtractedFieldDTO,
  OcrRoutingMode,
  PreprocessingMetadata,
} from '../types/bhoomi.ts';
import { extractLandRecordFields } from './extractor.ts';
import { isGeminiVisionAvailable, runGeminiVisionOcr } from './geminiVisionOcr.ts';
import { preprocessImageBuffer } from './preprocessor.ts';

const execFileAsync = promisify(execFile);

export interface OcrExecutionResult {
  engine: string;
  languageUsed: string;
  rawText: string;
  meanConfidence: number;
  wordCount: number;
  lineCount: number;
  wordConfidences: Array<{ text: string; confidence: number }>;
  processingStatus: 'completed' | 'partial' | 'failed';
  processingTimeMs: number;
  errorInfo: string | null;
  // Updated preprocessing artifacts when OCR rasterizes a scanned PDF or extracts embedded DOCX images
  generatedProcessedFilename?: string | null;
  generatedPreprocessingMeta?: PreprocessingMetadata | null;
  // Structured fields extracted directly by multimodal vision OCR (merged with deterministic parser)
  aiExtractedFields?: ExtractedFieldDTO[] | null;
  documentCategory?: string | null;
  routingTier?: 'local_fast_path' | 'escalated_to_vision' | 'vision_direct' | 'local_only_mode';
  escalationReason?: string | null;
}

const TESSDATA_CACHE_DIR = path.resolve(process.cwd(), 'uploads', 'tessdata');
const MAX_PDF_OCR_PAGES = 5;
const MAX_DOCX_EMBEDDED_IMAGES = 8;
const MAX_DOCX_MEDIA_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MB ZIP-bomb safety cap
const EMBEDDED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);

interface SingleImageOcrPass {
  rawText: string;
  confidence: number;
  wordCount: number;
  lineCount: number;
  wordConfidences: Array<{ text: string; confidence: number }>;
}

async function recognizeSingleImageFile(
  imagePath: string,
  langCode: string,
): Promise<SingleImageOcrPass> {
  await fs.mkdir(TESSDATA_CACHE_DIR, { recursive: true });
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker(langCode, 1, {
    cachePath: TESSDATA_CACHE_DIR,
    logger: () => {},
  });

  try {
    const { data } = await worker.recognize(imagePath);
    const rawText = (data.text || '').replace(/\r\n/g, '\n').trim();
    const confidence = Number.isFinite(data.confidence)
      ? Math.max(0, Math.min(100, Number(data.confidence.toFixed(1))))
      : 0;
    const words = rawText ? rawText.split(/\s+/).filter(Boolean) : [];
    const lines = rawText ? rawText.split('\n').filter((l) => l.trim().length > 0) : [];

    const wordConfidences: Array<{ text: string; confidence: number }> = [];
    if (Array.isArray(data.blocks)) {
      for (const block of data.blocks) {
        for (const para of block.paragraphs ?? []) {
          for (const line of para.lines ?? []) {
            for (const word of line.words ?? []) {
              if (word.text?.trim() && wordConfidences.length < 150) {
                wordConfidences.push({
                  text: word.text.trim(),
                  confidence: Number((word.confidence ?? confidence).toFixed(1)),
                });
              }
            }
          }
        }
      }
    }
    if (wordConfidences.length === 0 && words.length > 0) {
      for (const w of words.slice(0, 120)) {
        wordConfidences.push({ text: w, confidence });
      }
    }

    return {
      rawText,
      confidence,
      wordCount: words.length,
      lineCount: lines.length,
      wordConfidences,
    };
  } finally {
    await worker.terminate();
  }
}

function scoreOcrCandidate(pass: SingleImageOcrPass): number {
  if (pass.wordCount === 0) return 0;
  // Combine confidence and extracted textual yield while preventing empty high-conf noise from winning
  return pass.confidence * Math.log2(pass.wordCount + 2);
}

/**
 * Runs adaptive dual-pass OCR on a preprocessed image (primary enhanced grayscale vs Otsu binarized).
 * Automatically picks the superior pass for unclear, blurry, dark, or faded scans.
 */
async function runAdaptiveImageOcr(
  primaryImagePath: string,
  secondaryBinarizedPath: string | null | undefined,
  langCode: string,
  qualityAssessment: 'clear' | 'unclear' = 'clear',
): Promise<{
  best: SingleImageOcrPass;
  passesAttempted: number;
  selectedVariant: 'enhanced_grayscale' | 'otsu_binarized';
}> {
  const pass1 = await recognizeSingleImageFile(primaryImagePath, langCode);

  const shouldTrySecondPass =
    Boolean(secondaryBinarizedPath) &&
    (qualityAssessment === 'unclear' || pass1.confidence < 78 || pass1.wordCount < 10);

  if (!shouldTrySecondPass || !secondaryBinarizedPath) {
    return { best: pass1, passesAttempted: 1, selectedVariant: 'enhanced_grayscale' };
  }

  try {
    const pass2 = await recognizeSingleImageFile(secondaryBinarizedPath, langCode);
    if (scoreOcrCandidate(pass2) > scoreOcrCandidate(pass1) * 1.03) {
      // Promote winning binarized variant over primary processed path so officer sees the exact OCR input
      await fs.copyFile(secondaryBinarizedPath, primaryImagePath).catch(() => {});
      return { best: pass2, passesAttempted: 2, selectedVariant: 'otsu_binarized' };
    }
    return { best: pass1, passesAttempted: 2, selectedVariant: 'enhanced_grayscale' };
  } finally {
    await fs.unlink(secondaryBinarizedPath).catch(() => {});
  }
}

async function extractEmbeddedPdfText(filePath: string): Promise<{ text: string; pageCount: number }> {
  const data = new Uint8Array(await fs.readFile(filePath));
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data,
    useSystemFonts: true,
    disableFontFace: true,
  });
  const doc = await loadingTask.promise;
  const pages: string[] = [];

  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const lines: string[] = [];
    let currentLine = '';
    let lastY: number | null = null;

    for (const item of content.items) {
      if (!('str' in item)) continue;
      const y = Array.isArray(item.transform) ? Math.round(item.transform[5]) : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
        if (currentLine.trim()) lines.push(currentLine.trim());
        currentLine = item.str;
      } else {
        currentLine += (currentLine && item.str && !currentLine.endsWith(' ') ? ' ' : '') + item.str;
      }
      if (y !== null) lastY = y;
    }
    if (currentLine.trim()) lines.push(currentLine.trim());
    pages.push(lines.join('\n'));
  }

  return { text: pages.join('\n\n').trim(), pageCount: doc.numPages };
}

/**
 * Rasterizes scanned / image-based PDF pages at 300 DPI using sandboxed Ghostscript (-dSAFER).
 */
async function rasterizePdfPages(pdfPath: string, tempDir: string): Promise<string[]> {
  const outputPattern = path.join(tempDir, 'page-%02d.png');
  await execFileAsync(
    'gs',
    [
      '-dSAFER',
      '-dBATCH',
      '-dNOPAUSE',
      '-dQUIET',
      '-dFirstPage=1',
      `-dLastPage=${MAX_PDF_OCR_PAGES}`,
      '-sDEVICE=png16m',
      '-r300',
      `-sOutputFile=${outputPattern}`,
      pdfPath,
    ],
    { timeout: 30000, maxBuffer: 5 * 1024 * 1024 },
  );

  const entries = (await fs.readdir(tempDir))
    .filter((name) => name.startsWith('page-') && name.endsWith('.png'))
    .sort();
  return entries.map((name) => path.join(tempDir, name));
}

export interface RunOcrOptions {
  originalFilePath?: string | null;
  secondaryBinarizedPath?: string | null;
  qualityAssessment?: 'clear' | 'unclear';
  processedDir?: string;
  outputBasename?: string;
  preferLocalOcrOnly?: boolean;
  ocrMode?: OcrRoutingMode;
  escalationThreshold?: number;
}

interface TieredImageOcrOutput {
  rawText: string;
  confidence: number;
  wordCount: number;
  lineCount: number;
  wordConfidences: Array<{ text: string; confidence: number }>;
  engineLabel: string;
  languageUsed: string;
  selectedVariant: 'enhanced_grayscale' | 'otsu_binarized';
  aiExtractedFields: ExtractedFieldDTO[] | null;
  documentCategory: string | null;
  notes: string | null;
  routingTier: 'local_fast_path' | 'escalated_to_vision' | 'vision_direct' | 'local_only_mode';
  escalationReason: string | null;
}

/**
 * Tiered Hybrid OCR decision engine for any raster scan (standalone image, PDF page, or DOCX embedded scan):
 * - local_only: Strictly offline local Tesseract.js WASM (data sovereignty mode).
 * - vision_first: Direct multimodal Vision OCR with local Tesseract fallback.
 * - hybrid_tiered (default): Clear scans run local Tesseract first; unclear scans or low-confidence/sparse
 *   local parses automatically escalate to the pluggable Vision engine.
 */
async function runTieredImageOcr(params: {
  originalImagePath: string;
  restoredImagePath: string;
  secondaryBinarizedPath?: string | null;
  languageHint: 'eng' | 'hin' | 'eng+hin';
  qualityAssessment: 'clear' | 'unclear';
  ocrMode: OcrRoutingMode;
  escalationThreshold: number;
}): Promise<TieredImageOcrOutput> {
  const langCode =
    params.languageHint === 'hin' ? 'hin' : params.languageHint === 'eng' ? 'eng' : 'eng+hin';
  const visionReady = params.ocrMode !== 'local_only' && isGeminiVisionAvailable();

  const tryVision = async (
    tier: 'vision_direct' | 'escalated_to_vision',
    reason: string | null,
    engineTag: string,
  ): Promise<TieredImageOcrOutput | null> => {
    if (!visionReady) return null;
    const visionOut = await runGeminiVisionOcr({
      primaryImagePath: params.originalImagePath,
      secondaryRestoredPath:
        params.originalImagePath !== params.restoredImagePath ? params.restoredImagePath : null,
      languageHint: params.languageHint,
    });
    if (!visionOut || visionOut.verbatimText.length === 0) return null;
    if (params.secondaryBinarizedPath) {
      await fs.unlink(params.secondaryBinarizedPath).catch(() => {});
    }
    const words = visionOut.verbatimText.split(/\s+/).filter(Boolean);
    const lines = visionOut.verbatimText.split('\n').filter((l) => l.trim().length > 0);
    return {
      rawText: visionOut.verbatimText,
      confidence: visionOut.ocrConfidence,
      wordCount: words.length,
      lineCount: lines.length,
      wordConfidences: words
        .slice(0, 150)
        .map((w) => ({ text: w, confidence: visionOut.ocrConfidence })),
      engineLabel: engineTag,
      languageUsed: visionOut.detectedLanguage,
      selectedVariant: 'enhanced_grayscale',
      aiExtractedFields: visionOut.fields,
      documentCategory: visionOut.documentCategory,
      notes: visionOut.notes,
      routingTier: tier,
      escalationReason: reason,
    };
  };

  // Mode A: Vision First (direct multimodal OCR)
  if (params.ocrMode === 'vision_first') {
    const direct = await tryVision('vision_direct', null, 'gemini-vision (direct)');
    if (direct) return direct;
  }

  // Mode B: Hybrid Tiered — Unclear scan automatically escalates directly to Vision to preserve accuracy
  if (params.ocrMode === 'hybrid_tiered' && params.qualityAssessment === 'unclear' && visionReady) {
    const escalated = await tryVision(
      'escalated_to_vision',
      'Unclear/low-resolution scan quality detected during preprocessing',
      'gemini-vision (hybrid escalated: unclear scan)',
    );
    if (escalated) return escalated;
  }

  // Tier 1: Local Adaptive Tesseract.js WASM (used for local_only, clear hybrid fast-path, or Vision fallback)
  const local = await runAdaptiveImageOcr(
    params.restoredImagePath,
    params.secondaryBinarizedPath,
    langCode,
    params.qualityAssessment,
  );

  // In hybrid_tiered mode on a clear scan, inspect local confidence + field yield to decide whether to stay local or escalate
  if (params.ocrMode === 'hybrid_tiered' && visionReady) {
    const quickExt = extractLandRecordFields(local.best.rawText, local.best.confidence);
    const extractedFieldCount = quickExt.fields.filter((f) => f.status !== 'not_found').length;
    const needsEscalation =
      local.best.confidence < params.escalationThreshold ||
      local.best.wordCount < 10 ||
      extractedFieldCount < 2;

    if (needsEscalation) {
      const reason =
        local.best.confidence < params.escalationThreshold
          ? `Local OCR confidence ${local.best.confidence}% below ${params.escalationThreshold}% threshold`
          : `Local OCR extracted ${extractedFieldCount} structured fields (${local.best.wordCount} words)`;
      const escalated = await tryVision(
        'escalated_to_vision',
        reason,
        `gemini-vision (hybrid escalated from local ${local.best.confidence}%)`,
      );
      if (escalated) return escalated;
    }

    return {
      rawText: local.best.rawText,
      confidence: local.best.confidence,
      wordCount: local.best.wordCount,
      lineCount: local.best.lineCount,
      wordConfidences: local.best.wordConfidences,
      engineLabel: `tesseract.js-wasm (hybrid local fast-path, ${local.passesAttempted}-pass)`,
      languageUsed: langCode,
      selectedVariant: local.selectedVariant,
      aiExtractedFields: null,
      documentCategory: null,
      notes: null,
      routingTier: 'local_fast_path',
      escalationReason: null,
    };
  }

  return {
    rawText: local.best.rawText,
    confidence: local.best.confidence,
    wordCount: local.best.wordCount,
    lineCount: local.best.lineCount,
    wordConfidences: local.best.wordConfidences,
    engineLabel:
      params.ocrMode === 'local_only'
        ? `tesseract.js-wasm (local-only, ${local.passesAttempted}-pass, ${local.selectedVariant})`
        : `tesseract.js-wasm (fallback, ${local.passesAttempted}-pass, ${local.selectedVariant})`,
    languageUsed: langCode,
    selectedVariant: local.selectedVariant,
    aiExtractedFields: null,
    documentCategory: null,
    notes: null,
    routingTier: params.ocrMode === 'local_only' ? 'local_only_mode' : 'local_fast_path',
    escalationReason: null,
  };
}

function mergeVisionFieldsAcrossPages(
  existing: ExtractedFieldDTO[] | null,
  incoming: ExtractedFieldDTO[],
): ExtractedFieldDTO[] {
  if (!existing) return incoming;
  const map = new Map(existing.map((f) => [f.fieldName, f]));
  for (const field of incoming) {
    if (field.status === 'not_found' || !field.extractedValue) continue;
    const prev = map.get(field.fieldName);
    if (!prev || prev.status === 'not_found' || field.confidence > prev.confidence) {
      map.set(field.fieldName, field);
    }
  }
  return Array.from(map.values());
}

export async function runOcrEngine(
  filePath: string,
  documentType: DocumentType,
  languageHint: 'eng' | 'hin' | 'eng+hin' = 'eng+hin',
  options: RunOcrOptions = {},
): Promise<OcrExecutionResult> {
  const startedAt = Date.now();
  const langCode = languageHint === 'hin' ? 'hin' : languageHint === 'eng' ? 'eng' : 'eng+hin';
  const effectiveOcrMode: OcrRoutingMode = options.preferLocalOcrOnly
    ? 'local_only'
    : options.ocrMode ?? 'hybrid_tiered';
  const escalationThreshold = options.escalationThreshold ?? 78;

  // ---------------------------------------------------------------------------
  // 1. Plain Text Documents
  // ---------------------------------------------------------------------------
  if (documentType === 'plain_text') {
    try {
      const rawText = (await fs.readFile(filePath, 'utf-8')).replace(/\r\n/g, '\n').trim();
      const words = rawText ? rawText.split(/\s+/).filter(Boolean) : [];
      const lines = rawText ? rawText.split('\n').filter((l) => l.trim().length > 0) : [];
      const hasDevanagari = /[\u0900-\u097F]/.test(rawText);
      const hasLatin = /[A-Za-z]/.test(rawText);
      const detectedLang = hasDevanagari && hasLatin ? 'eng+hin' : hasDevanagari ? 'hin' : 'eng';

      return {
        engine: 'utf8-text-reader',
        languageUsed: detectedLang,
        rawText,
        meanConfidence: rawText.length > 0 ? 96 : 0,
        wordCount: words.length,
        lineCount: lines.length,
        wordConfidences: words.slice(0, 120).map((w) => ({ text: w, confidence: 96 })),
        processingStatus: rawText.length > 0 ? 'completed' : 'failed',
        processingTimeMs: Math.max(1, Date.now() - startedAt),
        errorInfo: rawText.length > 0 ? null : 'Text file contains no readable characters.',
      };
    } catch (error) {
      return {
        engine: 'utf8-text-reader',
        languageUsed: langCode,
        rawText: '',
        meanConfidence: 0,
        wordCount: 0,
        lineCount: 0,
        wordConfidences: [],
        processingStatus: 'failed',
        processingTimeMs: Math.max(1, Date.now() - startedAt),
        errorInfo: error instanceof Error ? error.message : 'Failed to read text document.',
      };
    }
  }

  // ---------------------------------------------------------------------------
  // 2. PDF Documents (Embedded Text + Automatic Scanned/Unclear PDF Image OCR)
  // ---------------------------------------------------------------------------
  if (documentType === 'pdf_document') {
    try {
      const { text: embeddedText, pageCount } = await extractEmbeddedPdfText(filePath);
      const embeddedWords = embeddedText ? embeddedText.split(/\s+/).filter(Boolean) : [];

      if (embeddedWords.length >= 6 && embeddedText.length >= 30) {
        const lines = embeddedText.split('\n').filter((l) => l.trim().length > 0);
        const hasDevanagari = /[\u0900-\u097F]/.test(embeddedText);
        const hasLatin = /[A-Za-z]/.test(embeddedText);
        const detectedLang = hasDevanagari && hasLatin ? 'eng+hin' : hasDevanagari ? 'hin' : 'eng';

        return {
          engine: 'pdfjs-text-extractor',
          languageUsed: detectedLang,
          rawText: embeddedText,
          meanConfidence: 92,
          wordCount: embeddedWords.length,
          lineCount: lines.length,
          wordConfidences: embeddedWords.slice(0, 120).map((w) => ({ text: w, confidence: 92 })),
          processingStatus: 'completed',
          processingTimeMs: Math.max(1, Date.now() - startedAt),
          errorInfo: null,
        };
      }

      // Scanned / Image-based PDF detected -> Rasterize at 300 DPI via Ghostscript + Adaptive Restoration + Multi-Pass OCR
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-pdf-'));
      try {
        const pageImages = await rasterizePdfPages(filePath, tempDir);
        if (pageImages.length === 0) {
          return {
            engine: 'ghostscript+tesseract.js-wasm',
            languageUsed: langCode,
            rawText: embeddedText,
            meanConfidence: 0,
            wordCount: embeddedWords.length,
            lineCount: 0,
            wordConfidences: [],
            processingStatus: 'failed',
            processingTimeMs: Math.max(1, Date.now() - startedAt),
            errorInfo: 'PDF could not be rasterized into page images for OCR.',
          };
        }

        const processedDir = options.processedDir || path.resolve(process.cwd(), 'uploads', 'processed');
        const baseName = options.outputBasename || `pdf-${Date.now()}`;

        const pageTexts: string[] = [];
        const allWordConf: Array<{ text: string; confidence: number }> = [];
        let weightedConfSum = 0;
        let totalWords = 0;
        let firstProcessedFilename: string | null = null;
        let firstMeta: PreprocessingMetadata | null = null;
        let mergedAiFields: ExtractedFieldDTO[] | null = null;
        let routingTier: TieredImageOcrOutput['routingTier'] =
          effectiveOcrMode === 'local_only' ? 'local_only_mode' : 'local_fast_path';
        let escalationReason: string | null = null;
        let usedVision = false;

        for (let idx = 0; idx < pageImages.length; idx++) {
          const pageBuffer = await fs.readFile(pageImages[idx]);
          const pageOutDir = idx === 0 ? processedDir : tempDir;
          const pageBase = idx === 0 ? baseName : `page-${idx + 1}`;
          const prep = await preprocessImageBuffer(pageBuffer, pageOutDir, pageBase);
          if (!prep.processedFilePath) continue;

          const pageRes = await runTieredImageOcr({
            originalImagePath: pageImages[idx],
            restoredImagePath: prep.processedFilePath,
            secondaryBinarizedPath: prep.secondaryBinarizedPath,
            languageHint,
            qualityAssessment: prep.metadata.qualityAssessment ?? 'unclear',
            ocrMode: effectiveOcrMode,
            escalationThreshold,
          });

          if (pageRes.aiExtractedFields) {
            usedVision = true;
            mergedAiFields = mergeVisionFieldsAcrossPages(mergedAiFields, pageRes.aiExtractedFields);
          }
          if (pageRes.routingTier === 'escalated_to_vision' || pageRes.routingTier === 'vision_direct') {
            routingTier = pageRes.routingTier;
            if (pageRes.escalationReason) escalationReason = pageRes.escalationReason;
          }

          if (idx === 0) {
            firstProcessedFilename = prep.processedFilename;
            firstMeta = {
              ...prep.metadata,
              sourcePagesProcessed: pageImages.length,
              selectedVariant: pageRes.selectedVariant,
              notes: `Scanned PDF (${pageCount} page${pageCount === 1 ? '' : 's'}, rasterized ${pageImages.length} at 300 DPI). ${prep.metadata.notes || ''}`.trim(),
            };
          }

          if (pageRes.rawText) {
            pageTexts.push(
              pageImages.length > 1
                ? `--- Page ${idx + 1} ---\n${pageRes.rawText}`
                : pageRes.rawText,
            );
            weightedConfSum += pageRes.confidence * Math.max(1, pageRes.wordCount);
            totalWords += pageRes.wordCount;
            if (allWordConf.length < 150) {
              allWordConf.push(...pageRes.wordConfidences.slice(0, 150 - allWordConf.length));
            }
          }
        }

        const combinedText = [embeddedText, ...pageTexts].filter(Boolean).join('\n\n').trim();
        const lines = combinedText ? combinedText.split('\n').filter((l) => l.trim().length > 0) : [];
        const meanConfidence =
          totalWords > 0 ? Number((weightedConfSum / totalWords).toFixed(1)) : 0;
        const processingStatus: 'completed' | 'partial' | 'failed' =
          combinedText.length === 0 ? 'failed' : meanConfidence < 45 ? 'partial' : 'completed';

        return {
          engine: usedVision
            ? `ghostscript-300dpi+gemini-vision (${routingTier === 'vision_direct' ? 'direct' : 'hybrid escalated'})`
            : `ghostscript-300dpi+tesseract.js-wasm (${effectiveOcrMode === 'local_only' ? 'local-only' : 'hybrid local fast-path'})`,
          languageUsed: langCode,
          rawText: combinedText,
          meanConfidence,
          wordCount: totalWords,
          lineCount: lines.length,
          wordConfidences: allWordConf,
          processingStatus,
          processingTimeMs: Math.max(1, Date.now() - startedAt),
          errorInfo:
            combinedText.length === 0
              ? 'Scanned PDF pages contained no legible printed text after restoration. Routed for manual verification.'
              : meanConfidence < 45
                ? 'Low OCR confidence on unclear scanned PDF pages. Routed for human verification.'
                : null,
          generatedProcessedFilename: firstProcessedFilename,
          generatedPreprocessingMeta: firstMeta,
          aiExtractedFields: mergedAiFields,
          routingTier,
          escalationReason,
        };
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    } catch (error) {
      return {
        engine: 'pdfjs+ghostscript+tesseract',
        languageUsed: langCode,
        rawText: '',
        meanConfidence: 0,
        wordCount: 0,
        lineCount: 0,
        wordConfidences: [],
        processingStatus: 'failed',
        processingTimeMs: Math.max(1, Date.now() - startedAt),
        errorInfo: error instanceof Error ? error.message : 'Failed to parse PDF document.',
      };
    }
  }

  // ---------------------------------------------------------------------------
  // 3. DOCX Documents (Typed Text + Embedded Clear & Unclear Images OCR)
  // ---------------------------------------------------------------------------
  if (documentType === 'docx_document') {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-docx-'));
    try {
      const docxBuffer = await fs.readFile(filePath);

      // Extract typed Word paragraphs & tables
      let typedText = '';
      try {
        const mammothRes = await mammoth.extractRawText({ buffer: docxBuffer });
        typedText = (mammothRes.value || '').replace(/\r\n/g, '\n').trim();
      } catch (err) {
        console.warn('Mammoth text extraction warning:', err);
      }

      // Extract embedded images from word/media/* safely with ZIP-bomb guards
      const zip = await JSZip.loadAsync(docxBuffer);
      const mediaEntries = Object.values(zip.files)
        .filter((entry) => !entry.dir && entry.name.startsWith('word/media/'))
        .filter((entry) => EMBEDDED_IMAGE_EXTS.has(path.extname(entry.name).toLowerCase()))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, MAX_DOCX_EMBEDDED_IMAGES);

      const processedDir = options.processedDir || path.resolve(process.cwd(), 'uploads', 'processed');
      const baseName = options.outputBasename || `docx-${Date.now()}`;

      const imageTexts: string[] = [];
      const allWordConf: Array<{ text: string; confidence: number }> = [];
      let totalImageWords = 0;
      let weightedImageConfSum = 0;
      let cumulativeMediaBytes = 0;
      let firstProcessedFilename: string | null = null;
      let firstMeta: PreprocessingMetadata | null = null;
      let imagesProcessedCount = 0;
      let mergedAiFields: ExtractedFieldDTO[] | null = null;
      let routingTier: TieredImageOcrOutput['routingTier'] =
        effectiveOcrMode === 'local_only' ? 'local_only_mode' : 'local_fast_path';
      let escalationReason: string | null = null;
      let usedVision = false;

      for (let idx = 0; idx < mediaEntries.length; idx++) {
        const entry = mediaEntries[idx];
        const imgBuffer = await entry.async('nodebuffer');
        cumulativeMediaBytes += imgBuffer.length;
        if (cumulativeMediaBytes > MAX_DOCX_MEDIA_TOTAL_BYTES) break;

        try {
          const rawMediaPath = path.join(tempDir, `raw-media-${idx + 1}${path.extname(entry.name) || '.png'}`);
          await fs.writeFile(rawMediaPath, imgBuffer);

          const outDir = idx === 0 ? processedDir : tempDir;
          const imgBase = idx === 0 ? baseName : `media-${idx + 1}`;
          const prep = await preprocessImageBuffer(imgBuffer, outDir, imgBase);
          if (!prep.processedFilePath) continue;

          const mediaRes = await runTieredImageOcr({
            originalImagePath: rawMediaPath,
            restoredImagePath: prep.processedFilePath,
            secondaryBinarizedPath: prep.secondaryBinarizedPath,
            languageHint,
            qualityAssessment: prep.metadata.qualityAssessment ?? 'unclear',
            ocrMode: effectiveOcrMode,
            escalationThreshold,
          });
          imagesProcessedCount++;

          if (mediaRes.aiExtractedFields) {
            usedVision = true;
            mergedAiFields = mergeVisionFieldsAcrossPages(mergedAiFields, mediaRes.aiExtractedFields);
          }
          if (mediaRes.routingTier === 'escalated_to_vision' || mediaRes.routingTier === 'vision_direct') {
            routingTier = mediaRes.routingTier;
            if (mediaRes.escalationReason) escalationReason = mediaRes.escalationReason;
          }

          if (idx === 0) {
            firstProcessedFilename = prep.processedFilename;
            firstMeta = {
              ...prep.metadata,
              embeddedImagesFound: mediaEntries.length,
              selectedVariant: mediaRes.selectedVariant,
              notes: `DOCX contained ${mediaEntries.length} embedded image(s). ${prep.metadata.notes || ''}`.trim(),
            };
          }

          if (mediaRes.rawText) {
            imageTexts.push(mediaRes.rawText);
            totalImageWords += mediaRes.wordCount;
            weightedImageConfSum += mediaRes.confidence * Math.max(1, mediaRes.wordCount);
            if (allWordConf.length < 150) {
              allWordConf.push(...mediaRes.wordConfidences.slice(0, 150 - allWordConf.length));
            }
          }
        } catch (imgErr) {
          console.warn(`Skipped unsupported/corrupt DOCX media ${entry.name}:`, imgErr);
        }
      }

      const typedWords = typedText ? typedText.split(/\s+/).filter(Boolean) : [];
      const combinedText = [typedText, ...imageTexts].filter(Boolean).join('\n\n').trim();
      const totalWords = typedWords.length + totalImageWords;
      const lines = combinedText ? combinedText.split('\n').filter((l) => l.trim().length > 0) : [];

      const meanConfidence =
        totalWords > 0
          ? Number(
              ((typedWords.length * 95 + weightedImageConfSum) / totalWords).toFixed(1),
            )
          : 0;

      const ocrSuffix = usedVision
        ? `gemini-vision (${routingTier === 'vision_direct' ? 'direct' : 'hybrid escalated'})`
        : `tesseract.js-wasm (${effectiveOcrMode === 'local_only' ? 'local-only' : 'hybrid local fast-path'})`;
      const engineLabel =
        typedWords.length > 0 && imagesProcessedCount > 0
          ? `mammoth-docx+${ocrSuffix}`
          : imagesProcessedCount > 0
            ? `docx-media+${ocrSuffix}`
            : 'mammoth-docx';

      const hasDevanagari = /[\u0900-\u097F]/.test(combinedText);
      const hasLatin = /[A-Za-z]/.test(combinedText);
      const detectedLang =
        imagesProcessedCount > 0
          ? langCode
          : hasDevanagari && hasLatin
            ? 'eng+hin'
            : hasDevanagari
              ? 'hin'
              : 'eng';

      const processingStatus: 'completed' | 'partial' | 'failed' =
        combinedText.length === 0 ? 'failed' : meanConfidence < 45 ? 'partial' : 'completed';

      return {
        engine: engineLabel,
        languageUsed: detectedLang,
        rawText: combinedText,
        meanConfidence,
        wordCount: totalWords,
        lineCount: lines.length,
        wordConfidences:
          allWordConf.length > 0
            ? allWordConf
            : typedWords.slice(0, 120).map((w) => ({ text: w, confidence: 95 })),
        processingStatus,
        processingTimeMs: Math.max(1, Date.now() - startedAt),
        errorInfo:
          combinedText.length === 0
            ? 'DOCX document contained no readable typed text or legible embedded images.'
            : meanConfidence < 45
              ? 'Low OCR confidence on embedded unclear image(s) inside DOCX. Routed for human verification.'
              : null,
        generatedProcessedFilename: firstProcessedFilename,
        generatedPreprocessingMeta: firstMeta,
        aiExtractedFields: mergedAiFields,
        routingTier: imagesProcessedCount > 0 ? routingTier : 'local_fast_path',
        escalationReason,
      };
    } catch (error) {
      return {
        engine: 'mammoth-docx+tesseract.js-wasm',
        languageUsed: langCode,
        rawText: '',
        meanConfidence: 0,
        wordCount: 0,
        lineCount: 0,
        wordConfidences: [],
        processingStatus: 'failed',
        processingTimeMs: Math.max(1, Date.now() - startedAt),
        errorInfo: error instanceof Error ? error.message : 'Failed to process DOCX document.',
      };
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Standalone Scanned Images (Tiered Hybrid Router: Local-First -> Vision Escalation)
  // ---------------------------------------------------------------------------
  try {
    const res = await runTieredImageOcr({
      originalImagePath: options.originalFilePath || filePath,
      restoredImagePath: filePath,
      secondaryBinarizedPath: options.secondaryBinarizedPath,
      languageHint,
      qualityAssessment: options.qualityAssessment ?? 'clear',
      ocrMode: effectiveOcrMode,
      escalationThreshold,
    });

    const processingStatus: 'completed' | 'partial' | 'failed' =
      res.rawText.length === 0 ? 'failed' : res.confidence < 45 ? 'partial' : 'completed';

    return {
      engine: res.engineLabel,
      languageUsed: res.languageUsed,
      rawText: res.rawText,
      meanConfidence: res.confidence,
      wordCount: res.wordCount,
      lineCount: res.lineCount,
      wordConfidences: res.wordConfidences,
      processingStatus,
      processingTimeMs: Math.max(1, Date.now() - startedAt),
      errorInfo:
        res.rawText.length === 0
          ? 'OCR could not recognize legible printed text even after adaptive restoration. Handwritten or severely degraded scans require manual officer entry.'
          : processingStatus === 'completed'
            ? null
            : res.notes ||
              'Low OCR confidence on unclear image (blurry, faded, or handwritten). Record flagged for human verification.',
      aiExtractedFields: res.aiExtractedFields,
      documentCategory: res.documentCategory,
      routingTier: res.routingTier,
      escalationReason: res.escalationReason,
    };
  } catch (error) {
    return {
      engine: 'tesseract.js-wasm',
      languageUsed: langCode,
      rawText: '',
      meanConfidence: 0,
      wordCount: 0,
      lineCount: 0,
      wordConfidences: [],
      processingStatus: 'failed',
      processingTimeMs: Math.max(1, Date.now() - startedAt),
      errorInfo:
        error instanceof Error
          ? `OCR engine error: ${error.message}`
          : 'OCR engine failed to process image.',
    };
  }
}
