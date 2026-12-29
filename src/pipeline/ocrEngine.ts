import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import type {
  DocumentType,
  ExtractedFieldDTO,
  OcrEngineTier,
  OcrFailureReason,
  OcrRoutingMode,
  PreprocessingMetadata,
} from '../types/bhoomi.ts';
import { extractLandRecordFields } from './extractor.ts';
import { MAX_PDF_PAGES } from './fileValidator.ts';
import { isGeminiVisionAvailable, runGeminiVisionOcr } from './geminiVisionOcr.ts';
import {
  getConfiguredSidecarUrl,
  parseOcrTierOrder,
  runLocalVlmOcr,
  type LocalVlmCallOptions,
  type LocalVlmOcrResponse,
  type OcrTierName,
} from './localVlmClient.ts';
import { classifyOcrFailureReason, encodeOcrFailureInfo, encodeOcrWarningInfo } from './ocrFailure.ts';
import { preprocessImageBuffer } from './preprocessor.ts';
import { ensureTessdataDownloaded, resolveTessdataDir } from './tessdataManager.ts';

export type { OcrFailureReason };

export type TessdataDownloaderFn = (
  langs: readonly string[],
  cacheDir?: string,
) => Promise<string[]>;

class TessdataUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TessdataUnavailableError';
  }
}

export interface OcrExecutionResult {
  engine: string;
  engineTier: OcrEngineTier;
  languageUsed: string;
  rawText: string;
  meanConfidence: number;
  wordCount: number;
  lineCount: number;
  wordConfidences: Array<{ text: string; confidence: number }>;
  processingStatus: 'completed' | 'partial' | 'failed';
  processingTimeMs: number;
  errorInfo: string | null;
  failureReason?: OcrFailureReason | null;
  warning?: string | null;
  degradedFromLanguage?: string | null;
  // Updated preprocessing artifacts when OCR rasterizes a scanned PDF or extracts embedded DOCX images
  generatedProcessedFilename?: string | null;
  generatedProcessedBuffer?: Buffer | null;
  generatedPreprocessingMeta?: PreprocessingMetadata | null;
  // Structured fields extracted directly by multimodal vision OCR (merged with deterministic parser)
  aiExtractedFields?: ExtractedFieldDTO[] | null;
  documentCategory?: string | null;
  routingTier?:
    | 'local_fast_path'
    | 'escalated_to_local_vlm'
    | 'local_vlm_direct'
    | 'escalated_to_vision'
    | 'vision_direct'
    | 'local_only_mode';
  escalationReason?: string | null;
}

export const MAX_PDF_OCR_PAGES = 5;
export const GHOSTSCRIPT_TIMEOUT_MS = 30_000;
export const GHOSTSCRIPT_MAX_OUTPUT_BYTES = 50 * 1024 * 1024; // 50 MB across rasterized pages
export const GHOSTSCRIPT_MAX_STDIO_BYTES = 2 * 1024 * 1024;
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

interface ResolvedOcrLanguage {
  effectiveLang: string;
  degradedFromLanguage: string | null;
  warning: string | null;
}

async function resolveAvailableOcrLanguage(
  langCode: string,
  downloader: TessdataDownloaderFn = ensureTessdataDownloaded,
  cacheDir: string = resolveTessdataDir(),
): Promise<ResolvedOcrLanguage> {
  const parts = Array.from(
    new Set(
      langCode
        .split('+')
        .map((l) => l.trim())
        .filter(Boolean),
    ),
  );

  if (parts.length === 2 && parts.includes('eng') && parts.includes('hin')) {
    try {
      await downloader(['eng'], cacheDir);
    } catch (engErr) {
      const msg = engErr instanceof Error ? engErr.message : String(engErr);
      throw new TessdataUnavailableError(`English language data ('eng') unavailable: ${msg}`);
    }

    try {
      await downloader(['hin'], cacheDir);
      return { effectiveLang: 'eng+hin', degradedFromLanguage: null, warning: null };
    } catch (hinErr) {
      const msg = hinErr instanceof Error ? hinErr.message : String(hinErr);
      return {
        effectiveLang: 'eng',
        degradedFromLanguage: 'eng+hin',
        warning: `Hindi language data ('hin') is unavailable (${msg}); retried with English ('eng') only. Confidence tier capped at low.`,
      };
    }
  }

  try {
    await downloader(parts, cacheDir);
    return { effectiveLang: parts.join('+'), degradedFromLanguage: null, warning: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new TessdataUnavailableError(`Language data ('${parts.join('+')}') unavailable: ${msg}`);
  }
}

type TesseractWorker = Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>>;

async function recognizeWithWorker(
  worker: TesseractWorker,
  imageInput: string | Buffer,
): Promise<SingleImageOcrPass> {
  const { data } = await worker.recognize(imageInput);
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
}

function scoreOcrCandidate(pass: SingleImageOcrPass): number {
  if (pass.wordCount === 0) return 0;
  // Combine confidence and extracted textual yield while preventing empty high-conf noise from winning
  return pass.confidence * Math.log2(pass.wordCount + 2);
}

/**
 * Runs adaptive dual-pass OCR on a preprocessed image (primary enhanced grayscale vs Otsu binarized).
 * Automatically picks the superior pass for unclear, blurry, dark, or faded scans while reusing
 * a single Tesseract WASM worker across both passes.
 */
async function runAdaptiveImageOcr(
  primaryInput: string | Buffer,
  secondaryInput: string | Buffer | null | undefined,
  langCode: string,
  qualityAssessment: 'clear' | 'unclear' = 'clear',
  downloader: TessdataDownloaderFn = ensureTessdataDownloaded,
): Promise<{
  best: SingleImageOcrPass;
  passesAttempted: number;
  selectedVariant: 'enhanced_grayscale' | 'otsu_binarized';
  promotedBuffer: Buffer | null;
  languageUsed: string;
  degradedFromLanguage: string | null;
  warning: string | null;
}> {
  const cacheDir = resolveTessdataDir();
  const resolvedLang = await resolveAvailableOcrLanguage(langCode, downloader, cacheDir);
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker(resolvedLang.effectiveLang, 1, {
    cachePath: cacheDir,
    logger: () => {},
  });

  try {
    const pass1 = await recognizeWithWorker(worker, primaryInput);

    const shouldTrySecondPass =
      Boolean(secondaryInput) &&
      (qualityAssessment === 'unclear' || pass1.confidence < 78 || pass1.wordCount < 10);

    if (!shouldTrySecondPass || !secondaryInput) {
      return {
        best: pass1,
        passesAttempted: 1,
        selectedVariant: 'enhanced_grayscale',
        promotedBuffer: null,
        languageUsed: resolvedLang.effectiveLang,
        degradedFromLanguage: resolvedLang.degradedFromLanguage,
        warning: resolvedLang.warning,
      };
    }

    try {
      const pass2 = await recognizeWithWorker(worker, secondaryInput);
      if (scoreOcrCandidate(pass2) > scoreOcrCandidate(pass1) * 1.03) {
        let promotedBuffer: Buffer | null = null;
        if (Buffer.isBuffer(secondaryInput)) {
          promotedBuffer = secondaryInput;
        } else if (typeof primaryInput === 'string') {
          // Promote winning binarized variant over primary processed path so officer sees the exact OCR input
          await fs.copyFile(secondaryInput, primaryInput).catch(() => {});
        }
        return {
          best: pass2,
          passesAttempted: 2,
          selectedVariant: 'otsu_binarized',
          promotedBuffer,
          languageUsed: resolvedLang.effectiveLang,
          degradedFromLanguage: resolvedLang.degradedFromLanguage,
          warning: resolvedLang.warning,
        };
      }
      return {
        best: pass1,
        passesAttempted: 2,
        selectedVariant: 'enhanced_grayscale',
        promotedBuffer: null,
        languageUsed: resolvedLang.effectiveLang,
        degradedFromLanguage: resolvedLang.degradedFromLanguage,
        warning: resolvedLang.warning,
      };
    } finally {
      if (typeof secondaryInput === 'string') {
        await fs.unlink(secondaryInput).catch(() => {});
      }
    }
  } finally {
    await worker.terminate();
  }
}

async function extractEmbeddedPdfText(
  pdfSource: string | Buffer,
): Promise<{ text: string; pageCount: number }> {
  const rawBuffer = Buffer.isBuffer(pdfSource) ? pdfSource : await fs.readFile(pdfSource);
  const data = new Uint8Array(rawBuffer);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data,
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  try {
    const doc = await loadingTask.promise;
    if (doc.numPages > MAX_PDF_PAGES) {
      throw new Error(
        `PDF document has ${doc.numPages} pages, exceeding the maximum allowed ${MAX_PDF_PAGES} pages.`,
      );
    }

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
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

/**
 * Constructs Ghostscript CLI arguments exclusively from resolved server temp paths and fixed flags.
 * User-controlled filenames or parameters are never interpolated into Ghostscript arguments.
 */
export function buildGhostscriptPdfArgs(
  safeTempDir: string,
  maxPages: number = MAX_PDF_OCR_PAGES,
): { inputPdfPath: string; outputPattern: string; args: string[] } {
  const resolvedTempDir = path.resolve(safeTempDir);
  const safeMaxPages = Math.max(1, Math.min(MAX_PDF_PAGES, Math.floor(maxPages)));
  const inputPdfPath = path.join(resolvedTempDir, 'input.pdf');
  const outputPattern = path.join(resolvedTempDir, 'page-%02d.png');

  return {
    inputPdfPath,
    outputPattern,
    args: [
      '-dSAFER',
      '-dBATCH',
      '-dNOPAUSE',
      '-dQUIET',
      '-dFirstPage=1',
      `-dLastPage=${safeMaxPages}`,
      '-sDEVICE=png16m',
      '-r300',
      `-sOutputFile=${outputPattern}`,
      '--',
      inputPdfPath,
    ],
  };
}

async function measureDirectoryOutputBytes(
  dirPath: string,
): Promise<{ totalBytes: number; pageFiles: string[] }> {
  const entries = (await fs.readdir(dirPath))
    .filter((name) => name.startsWith('page-') && name.endsWith('.png'))
    .sort();

  let totalBytes = 0;
  const pageFiles: string[] = [];
  for (const name of entries) {
    const fullPath = path.join(dirPath, name);
    const stat = await fs.lstat(fullPath).catch(() => null);
    if (!stat) continue;
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('Unexpected non-regular output file created during PDF rasterization.');
    }
    totalBytes += stat.size;
    pageFiles.push(fullPath);
  }
  return { totalBytes, pageFiles };
}

export interface GhostscriptLookupOptions {
  platform?: NodeJS.Platform;
  pathEnv?: string;
  existsSync?: (candidate: string) => boolean;
  readdirSync?: (dir: string) => string[];
  programFilesDirs?: string[];
}

export function resolveGhostscriptBinary(options: GhostscriptLookupOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const pathEnv = options.pathEnv ?? process.env['PATH'] ?? '';
  const existsSync = options.existsSync ?? fsSync.existsSync;
  const readdirSync = options.readdirSync ?? ((dir: string) => fsSync.readdirSync(dir));
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const pathDelimiter = platform === 'win32' ? ';' : ':';
  const candidates =
    platform === 'win32' ? ['gswin64c.exe', 'gswin32c.exe', 'gs.exe'] : ['gs'];

  const dirs = pathEnv
    .split(pathDelimiter)
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  for (const dir of dirs) {
    for (const exe of candidates) {
      const candidatePath = pathApi.join(dir, exe);
      if (existsSync(candidatePath)) {
        return candidatePath;
      }
    }
  }

  if (platform === 'win32') {
    const programDirs = options.programFilesDirs ?? [
      process.env['ProgramFiles'] || 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    ];
    for (const baseDir of programDirs) {
      const gsRoot = pathApi.join(baseDir, 'gs');
      try {
        const versions = readdirSync(gsRoot).sort().reverse();
        for (const ver of versions) {
          for (const exe of ['gswin64c.exe', 'gswin32c.exe']) {
            const candidatePath = pathApi.join(gsRoot, ver, 'bin', exe);
            if (existsSync(candidatePath)) {
              return candidatePath;
            }
          }
        }
      } catch {
        // Directory absent or unreadable; continue searching
      }
    }
  }

  return null;
}

function buildMissingGhostscriptMessage(platform: NodeJS.Platform = process.platform): string {
  const checked =
    platform === 'win32' ? 'gswin64c.exe, gswin32c.exe, or gs.exe' : 'gs';
  return `Ghostscript binary not found (checked ${checked} in PATH${platform === 'win32' ? ' and Program Files\\gs' : ''}). Ghostscript is only required for scanned/image-only PDFs — standalone images, DOCX files, and text-layer PDFs do not depend on it.`;
}

/**
 * Rasterizes scanned / image-based PDF pages at 300 DPI using sandboxed Ghostscript (-dSAFER),
 * fixed internal filenames (no user input in arguments), strict timeout, and output size limit.
 */
export async function rasterizePdfPages(
  pdfSource: Buffer | string,
  tempDir: string,
  options: { timeoutMs?: number; maxOutputBytes?: number; maxPages?: number } = {},
): Promise<string[]> {
  const gsBinary = resolveGhostscriptBinary();
  if (!gsBinary) {
    throw new Error(buildMissingGhostscriptMessage());
  }

  const timeoutMs = Math.max(1, options.timeoutMs ?? GHOSTSCRIPT_TIMEOUT_MS);
  const maxOutputBytes = Math.max(1, options.maxOutputBytes ?? GHOSTSCRIPT_MAX_OUTPUT_BYTES);
  const resolvedTempDir = path.resolve(tempDir);
  const { inputPdfPath, args } = buildGhostscriptPdfArgs(
    resolvedTempDir,
    options.maxPages ?? MAX_PDF_OCR_PAGES,
  );

  // Stage input inside isolated tempDir under fixed server-controlled basename 'input.pdf'
  if (Buffer.isBuffer(pdfSource)) {
    await fs.writeFile(inputPdfPath, pdfSource);
  } else {
    const resolvedSource = path.resolve(pdfSource);
    if (resolvedSource !== inputPdfPath) {
      await fs.copyFile(resolvedSource, inputPdfPath);
    }
  }

  await new Promise<void>((resolve, reject) => {
    const child = spawn(gsBinary, args, {
      shell: false,
      cwd: resolvedTempDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let settled = false;
    let stdioBytes = 0;
    const stderrChunks: Buffer[] = [];
    let pollInFlight = false;

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      clearInterval(pollHandle);
      if (!child.killed) {
        child.kill('SIGKILL');
      }
      reject(err);
    };

    const checkOutputBudget = async () => {
      if (settled || pollInFlight) return;
      pollInFlight = true;
      try {
        const { totalBytes } = await measureDirectoryOutputBytes(resolvedTempDir);
        if (totalBytes > maxOutputBytes) {
          finishError(
            new Error(
              `Ghostscript output exceeded maximum allowed size limit (${maxOutputBytes} bytes).`,
            ),
          );
        }
      } catch (err) {
        finishError(err instanceof Error ? err : new Error('Ghostscript output inspection failed.'));
      } finally {
        pollInFlight = false;
      }
    };

    const timeoutHandle = setTimeout(() => {
      finishError(new Error(`Ghostscript rasterization timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    const pollHandle = setInterval(() => {
      void checkOutputBudget();
    }, 75);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdioBytes += chunk.byteLength;
      if (stdioBytes > GHOSTSCRIPT_MAX_STDIO_BYTES) {
        finishError(new Error('Ghostscript stdout/stderr exceeded buffer limit.'));
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stdioBytes += chunk.byteLength;
      if (stdioBytes > GHOSTSCRIPT_MAX_STDIO_BYTES) {
        finishError(new Error('Ghostscript stdout/stderr exceeded buffer limit.'));
        return;
      }
      if (stderrChunks.length < 16) {
        stderrChunks.push(chunk);
      }
    });

    child.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        finishError(new Error(buildMissingGhostscriptMessage()));
        return;
      }
      finishError(err);
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      clearInterval(pollHandle);

      if (code === 0) {
        resolve();
        return;
      }
      const stderrText = Buffer.concat(stderrChunks).toString('utf-8').trim().slice(0, 300);
      reject(
        new Error(
          stderrText
            ? `Ghostscript exited with code ${code ?? signal}: ${stderrText}`
            : `Ghostscript exited with code ${code ?? signal}.`,
        ),
      );
    });
  });

  const { totalBytes, pageFiles } = await measureDirectoryOutputBytes(resolvedTempDir);
  if (totalBytes > maxOutputBytes) {
    for (const file of pageFiles) {
      await fs.unlink(file).catch(() => {});
    }
    throw new Error(
      `Ghostscript output exceeded maximum allowed size limit (${maxOutputBytes} bytes).`,
    );
  }

  return pageFiles;
}

export interface RunOcrOptions {
  originalFilePath?: string | null;
  fileBuffer?: Buffer | null;
  originalMimeType?: string;
  restoredBuffer?: Buffer | null;
  secondaryBinarizedPath?: string | null;
  secondaryBinarizedBuffer?: Buffer | null;
  qualityAssessment?: 'clear' | 'unclear';
  processedDir?: string | null;
  outputBasename?: string;
  preferLocalOcrOnly?: boolean;
  ocrMode?: OcrRoutingMode;
  escalationThreshold?: number;
  ghostscriptTimeoutMs?: number;
  ghostscriptMaxOutputBytes?: number;
  tessdataDownloader?: TessdataDownloaderFn;
  tierOrder?: OcrTierName[];
  forceLocalVlm?: boolean;
  localVlmCaller?: (
    imageBuffer: Buffer,
    options?: LocalVlmCallOptions,
  ) => Promise<LocalVlmOcrResponse>;
}

interface TieredImageOcrOutput {
  rawText: string;
  confidence: number;
  wordCount: number;
  lineCount: number;
  wordConfidences: Array<{ text: string; confidence: number }>;
  engineLabel: string;
  engineTier: OcrEngineTier;
  languageUsed: string;
  degradedFromLanguage?: string | null;
  warning?: string | null;
  failureReason?: OcrFailureReason | null;
  selectedVariant: 'enhanced_grayscale' | 'otsu_binarized';
  promotedBuffer?: Buffer | null;
  aiExtractedFields: ExtractedFieldDTO[] | null;
  documentCategory: string | null;
  notes: string | null;
  routingTier:
    | 'local_fast_path'
    | 'escalated_to_local_vlm'
    | 'local_vlm_direct'
    | 'escalated_to_vision'
    | 'vision_direct'
    | 'local_only_mode';
  escalationReason: string | null;
}

/**
 * Tiered Hybrid OCR decision engine for any raster scan (standalone image, PDF page, or DOCX embedded scan):
 * - local_only: Strictly offline local Tesseract.js WASM (data sovereignty mode).
 * - vision_first: Direct multimodal Vision OCR with local Tesseract fallback.
 * - hybrid_tiered (default): Follows OCR_TIER_ORDER (default tesseract,local_vlm,vision).
 *   Tesseract stays first tier and fallback; sidecar failures never fail an upload and are
 *   recorded in failureReason ('local_vlm_unavailable').
 */
async function runTieredImageOcr(params: {
  originalImagePath?: string;
  originalImageBuffer?: Buffer;
  originalMimeType?: string;
  restoredImagePath?: string;
  restoredImageBuffer?: Buffer;
  secondaryBinarizedPath?: string | null;
  secondaryBinarizedBuffer?: Buffer | null;
  languageHint: 'eng' | 'hin' | 'eng+hin';
  qualityAssessment: 'clear' | 'unclear';
  ocrMode: OcrRoutingMode;
  escalationThreshold: number;
  tessdataDownloader?: TessdataDownloaderFn;
  tierOrder?: OcrTierName[];
  forceLocalVlm?: boolean;
  localVlmCaller?: (
    imageBuffer: Buffer,
    options?: LocalVlmCallOptions,
  ) => Promise<LocalVlmOcrResponse>;
}): Promise<TieredImageOcrOutput> {
  const langCode =
    params.languageHint === 'hin' ? 'hin' : params.languageHint === 'eng' ? 'eng' : 'eng+hin';
  const tierOrder = params.tierOrder ?? parseOcrTierOrder();
  const visionReady =
    params.ocrMode !== 'local_only' &&
    !params.forceLocalVlm &&
    tierOrder.includes('vision') &&
    isGeminiVisionAvailable();
  const localVlmReady =
    params.ocrMode !== 'local_only' &&
    (params.forceLocalVlm === true || tierOrder.includes('local_vlm')) &&
    Boolean(params.localVlmCaller || getConfiguredSidecarUrl());

  let sidecarFailureReason: OcrFailureReason | null = null;
  let sidecarWarning: string | null = null;

  const tryLocalVlm = async (
    tier: 'local_vlm_direct' | 'escalated_to_local_vlm',
    reason: string | null,
    engineTag: string,
  ): Promise<TieredImageOcrOutput | null> => {
    if (!localVlmReady) return null;
    try {
      const imageBuffer =
        params.originalImageBuffer ??
        params.restoredImageBuffer ??
        (params.originalImagePath
          ? await fs.readFile(params.originalImagePath)
          : params.restoredImagePath
            ? await fs.readFile(params.restoredImagePath)
            : null);
      if (!imageBuffer) {
        return null;
      }

      const callSidecar = params.localVlmCaller ?? runLocalVlmOcr;
      const sidecarOut = await callSidecar(imageBuffer, {
        languageHint: params.languageHint,
        mimeType: params.originalMimeType ?? 'image/png',
      });
      if (!sidecarOut || sidecarOut.text.trim().length === 0) {
        sidecarFailureReason = 'local_vlm_unavailable';
        sidecarWarning = 'Local VLM sidecar returned empty text; fell back to Tesseract.';
        return null;
      }
      if (params.secondaryBinarizedPath) {
        await fs.unlink(params.secondaryBinarizedPath).catch(() => {});
      }

      const text = sidecarOut.text.trim();
      const words = text.split(/\s+/).filter(Boolean);
      const lines = text.split('\n').filter((l) => l.trim().length > 0);
      const wordConfidences: Array<{ text: string; confidence: number }> = [];
      for (const ln of sidecarOut.lines) {
        for (const w of ln.text.split(/\s+/).filter(Boolean)) {
          if (wordConfidences.length < 150) {
            wordConfidences.push({ text: w, confidence: ln.confidence });
          }
        }
      }
      if (wordConfidences.length === 0) {
        for (const w of words.slice(0, 150)) {
          wordConfidences.push({ text: w, confidence: sidecarOut.meanConfidence });
        }
      }

      return {
        rawText: text,
        confidence: sidecarOut.meanConfidence,
        wordCount: words.length,
        lineCount: lines.length,
        wordConfidences,
        engineLabel: `${sidecarOut.model} (${engineTag})`,
        engineTier: 'local_vlm',
        languageUsed: langCode,
        selectedVariant: 'enhanced_grayscale',
        aiExtractedFields: null,
        documentCategory: null,
        notes: null,
        routingTier: tier,
        escalationReason: reason,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'sidecar unavailable';
      sidecarFailureReason = 'local_vlm_unavailable';
      sidecarWarning = `Local VLM sidecar unavailable (${msg}); fell back to Tesseract.`;
      return null;
    }
  };

  const tryVision = async (
    tier: 'vision_direct' | 'escalated_to_vision',
    reason: string | null,
    engineTag: string,
  ): Promise<TieredImageOcrOutput | null> => {
    if (!visionReady) return null;
    const visionOut = await runGeminiVisionOcr({
      primaryImagePath: params.originalImagePath,
      primaryImageBuffer: params.originalImageBuffer,
      primaryMimeType: params.originalMimeType,
      secondaryRestoredPath:
        params.originalImagePath &&
        params.restoredImagePath &&
        params.originalImagePath !== params.restoredImagePath
          ? params.restoredImagePath
          : null,
      secondaryRestoredBuffer: params.restoredImageBuffer ?? null,
      secondaryMimeType: 'image/png',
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
      engineTier: 'vision',
      languageUsed: visionOut.detectedLanguage,
      selectedVariant: 'enhanced_grayscale',
      aiExtractedFields: visionOut.fields,
      documentCategory: visionOut.documentCategory,
      notes: visionOut.notes,
      routingTier: tier,
      escalationReason: reason,
    };
  };

  const tryEscalationTier = async (
    tierName: OcrTierName,
    reason: string,
    localVlmMode: 'local_vlm_direct' | 'escalated_to_local_vlm',
    visionMode: 'vision_direct' | 'escalated_to_vision',
    localVlmTag: string,
    visionTag: string,
  ): Promise<TieredImageOcrOutput | null> => {
    if (tierName === 'local_vlm' && localVlmReady) {
      return tryLocalVlm(localVlmMode, reason, localVlmTag);
    }
    if (tierName === 'vision' && visionReady) {
      return tryVision(visionMode, reason, visionTag);
    }
    return null;
  };

  const buildLocalOutput = (
    local: Awaited<ReturnType<typeof runAdaptiveImageOcr>>,
    engineLabel: string,
    routingTier: TieredImageOcrOutput['routingTier'],
  ): TieredImageOcrOutput => {
    const combinedWarning = [local.warning, sidecarWarning].filter(Boolean).join(' ') || null;
    return {
      rawText: local.best.rawText,
      confidence: local.best.confidence,
      wordCount: local.best.wordCount,
      lineCount: local.best.lineCount,
      wordConfidences: local.best.wordConfidences,
      engineLabel,
      engineTier: 'local',
      languageUsed: local.languageUsed,
      degradedFromLanguage: local.degradedFromLanguage,
      warning: combinedWarning,
      failureReason: sidecarFailureReason,
      selectedVariant: local.selectedVariant,
      promotedBuffer: local.promotedBuffer,
      aiExtractedFields: null,
      documentCategory: null,
      notes: combinedWarning,
      routingTier,
      escalationReason: null,
    };
  };

  // Explicit single-tier evaluation/override: run local_vlm directly, falling back to Tesseract on failure
  if (params.forceLocalVlm) {
    const directVlm = await tryLocalVlm('local_vlm_direct', null, 'direct');
    if (directVlm) return directVlm;
  }

  // Mode A: Vision First (direct multimodal OCR)
  if (!params.forceLocalVlm && params.ocrMode === 'vision_first') {
    const direct = await tryVision('vision_direct', null, 'gemini-vision (direct)');
    if (direct) return direct;
  }

  // Optional tier-order override when local_vlm or vision is explicitly placed ahead of tesseract
  if (!params.forceLocalVlm && params.ocrMode === 'hybrid_tiered' && tierOrder[0] !== 'tesseract') {
    const first = await tryEscalationTier(
      tierOrder[0],
      'Configured first tier in OCR_TIER_ORDER',
      'local_vlm_direct',
      'vision_direct',
      'direct',
      'gemini-vision (direct)',
    );
    if (first) return first;
  }

  // Mode B: Hybrid Tiered — Unclear scan automatically escalates per OCR_TIER_ORDER to preserve accuracy
  if (
    !params.forceLocalVlm &&
    params.ocrMode === 'hybrid_tiered' &&
    params.qualityAssessment === 'unclear' &&
    (localVlmReady || visionReady)
  ) {
    for (const tierName of tierOrder) {
      if (tierName === 'tesseract') continue;
      const escalated = await tryEscalationTier(
        tierName,
        'Unclear/low-resolution scan quality detected during preprocessing',
        'escalated_to_local_vlm',
        'escalated_to_vision',
        'hybrid escalated: unclear scan',
        'gemini-vision (hybrid escalated: unclear scan)',
      );
      if (escalated) return escalated;
    }
  }

  // Tier 1 (and universal fallback): Local Adaptive Tesseract.js WASM
  const primaryInput = params.restoredImageBuffer ?? params.restoredImagePath;
  if (!primaryInput) {
    throw new Error('No restored image input available for OCR.');
  }
  const secondaryInput = params.secondaryBinarizedBuffer ?? params.secondaryBinarizedPath;
  const local = await runAdaptiveImageOcr(
    primaryInput,
    secondaryInput,
    langCode,
    params.qualityAssessment,
    params.tessdataDownloader,
  );

  // In hybrid_tiered mode on a clear scan, inspect local confidence + field yield to decide whether to stay local or escalate
  if (!params.forceLocalVlm && params.ocrMode === 'hybrid_tiered' && (localVlmReady || visionReady)) {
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
      for (const tierName of tierOrder) {
        if (tierName === 'tesseract') continue;
        const escalated = await tryEscalationTier(
          tierName,
          reason,
          'escalated_to_local_vlm',
          'escalated_to_vision',
          `hybrid escalated from local ${local.best.confidence}%`,
          `gemini-vision (hybrid escalated from local ${local.best.confidence}%)`,
        );
        if (escalated) return escalated;
      }
    }

    return buildLocalOutput(
      local,
      `tesseract.js-wasm (hybrid local fast-path, ${local.passesAttempted}-pass)`,
      'local_fast_path',
    );
  }

  return buildLocalOutput(
    local,
    params.ocrMode === 'local_only'
      ? `tesseract.js-wasm (local-only, ${local.passesAttempted}-pass, ${local.selectedVariant})`
      : `tesseract.js-wasm (fallback, ${local.passesAttempted}-pass, ${local.selectedVariant})`,
    params.ocrMode === 'local_only' ? 'local_only_mode' : 'local_fast_path',
  );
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
      const rawContent = options.fileBuffer
        ? options.fileBuffer.toString('utf-8')
        : await fs.readFile(filePath, 'utf-8');
      const rawText = rawContent.replace(/\r\n/g, '\n').trim();
      const words = rawText ? rawText.split(/\s+/).filter(Boolean) : [];
      const lines = rawText ? rawText.split('\n').filter((l) => l.trim().length > 0) : [];
      const hasDevanagari = /[\u0900-\u097F]/.test(rawText);
      const hasLatin = /[A-Za-z]/.test(rawText);
      const detectedLang = hasDevanagari && hasLatin ? 'eng+hin' : hasDevanagari ? 'hin' : 'eng';

      return {
        engine: 'utf8-text-reader',
        engineTier: 'local',
        languageUsed: detectedLang,
        rawText,
        meanConfidence: rawText.length > 0 ? 96 : 0,
        wordCount: words.length,
        lineCount: lines.length,
        wordConfidences: words.slice(0, 120).map((w) => ({ text: w, confidence: 96 })),
        processingStatus: rawText.length > 0 ? 'completed' : 'failed',
        processingTimeMs: Math.max(1, Date.now() - startedAt),
        errorInfo:
          rawText.length > 0
            ? null
            : encodeOcrFailureInfo('no_text', 'Text file contains no readable characters.'),
        failureReason: rawText.length > 0 ? null : 'no_text',
      };
    } catch (error) {
      const failureReason = classifyOcrFailureReason(error, 'engine_error');
      const detail = error instanceof Error ? error.message : 'Failed to read text document.';
      return {
        engine: 'utf8-text-reader',
        engineTier: 'local',
        languageUsed: langCode,
        rawText: '',
        meanConfidence: 0,
        wordCount: 0,
        lineCount: 0,
        wordConfidences: [],
        processingStatus: 'failed',
        processingTimeMs: Math.max(1, Date.now() - startedAt),
        errorInfo: encodeOcrFailureInfo(failureReason, detail),
        failureReason,
      };
    }
  }

  // ---------------------------------------------------------------------------
  // 2. PDF Documents (Embedded Text + Automatic Scanned/Unclear PDF Image OCR)
  // ---------------------------------------------------------------------------
  if (documentType === 'pdf_document') {
    try {
      const pdfSource = options.fileBuffer ?? filePath;
      const { text: embeddedText, pageCount } = await extractEmbeddedPdfText(pdfSource);
      const embeddedWords = embeddedText ? embeddedText.split(/\s+/).filter(Boolean) : [];

      if (embeddedWords.length >= 6 && embeddedText.length >= 30) {
        const lines = embeddedText.split('\n').filter((l) => l.trim().length > 0);
        const hasDevanagari = /[\u0900-\u097F]/.test(embeddedText);
        const hasLatin = /[A-Za-z]/.test(embeddedText);
        const detectedLang = hasDevanagari && hasLatin ? 'eng+hin' : hasDevanagari ? 'hin' : 'eng';

        return {
          engine: 'pdfjs-text-extractor',
          engineTier: 'local',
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
        const pageImages = await rasterizePdfPages(options.fileBuffer ?? filePath, tempDir, {
          timeoutMs: options.ghostscriptTimeoutMs,
          maxOutputBytes: options.ghostscriptMaxOutputBytes,
        });
        if (pageImages.length === 0) {
          return {
            engine: 'ghostscript+tesseract.js-wasm',
            engineTier: 'local',
            languageUsed: langCode,
            rawText: embeddedText,
            meanConfidence: 0,
            wordCount: embeddedWords.length,
            lineCount: 0,
            wordConfidences: [],
            processingStatus: 'failed',
            processingTimeMs: Math.max(1, Date.now() - startedAt),
            errorInfo: encodeOcrFailureInfo(
              'preprocess_error',
              'PDF could not be rasterized into page images for OCR.',
            ),
            failureReason: 'preprocess_error',
          };
        }

        const processedDir = options.processedDir ?? null;
        const baseName = options.outputBasename || `pdf-${Date.now()}`;

        const pageTexts: string[] = [];
        const allWordConf: Array<{ text: string; confidence: number }> = [];
        let weightedConfSum = 0;
        let totalWords = 0;
        let firstProcessedFilename: string | null = null;
        let firstProcessedBuffer: Buffer | null = null;
        let firstMeta: PreprocessingMetadata | null = null;
        let mergedAiFields: ExtractedFieldDTO[] | null = null;
        let routingTier: TieredImageOcrOutput['routingTier'] =
          effectiveOcrMode === 'local_only' ? 'local_only_mode' : 'local_fast_path';
        let escalationReason: string | null = null;
        let usedVision = false;
        let usedLocalVlm = false;
        let sidecarFailureReason: OcrFailureReason | null = null;
        let degradedFromLanguage: string | null = null;
        const warnings = new Set<string>();

        for (let idx = 0; idx < pageImages.length; idx++) {
          const pageBuffer = await fs.readFile(pageImages[idx]);
          const pageOutDir = idx === 0 ? processedDir : tempDir;
          const pageBase = idx === 0 ? baseName : `page-${idx + 1}`;
          const prep = await preprocessImageBuffer(pageBuffer, pageOutDir, pageBase);
          if (!prep.processedBuffer && !prep.processedFilePath) continue;

          const pageRes = await runTieredImageOcr({
            originalImageBuffer: pageBuffer,
            originalMimeType: 'image/png',
            restoredImagePath: prep.processedFilePath ?? undefined,
            restoredImageBuffer: prep.processedBuffer ?? undefined,
            secondaryBinarizedPath: prep.secondaryBinarizedPath,
            secondaryBinarizedBuffer: prep.secondaryBinarizedBuffer ?? undefined,
            languageHint,
            qualityAssessment: prep.metadata.qualityAssessment ?? 'unclear',
            ocrMode: effectiveOcrMode,
            escalationThreshold,
            tessdataDownloader: options.tessdataDownloader,
            tierOrder: options.tierOrder,
            forceLocalVlm: options.forceLocalVlm,
            localVlmCaller: options.localVlmCaller,
          });

          if (pageRes.aiExtractedFields) {
            usedVision = true;
            mergedAiFields = mergeVisionFieldsAcrossPages(mergedAiFields, pageRes.aiExtractedFields);
          }
          if (pageRes.engineTier === 'local_vlm') {
            usedLocalVlm = true;
          }
          if (pageRes.failureReason) {
            sidecarFailureReason = pageRes.failureReason;
          }
          if (
            pageRes.routingTier === 'escalated_to_vision' ||
            pageRes.routingTier === 'vision_direct' ||
            pageRes.routingTier === 'escalated_to_local_vlm' ||
            pageRes.routingTier === 'local_vlm_direct'
          ) {
            routingTier = pageRes.routingTier;
            if (pageRes.escalationReason) escalationReason = pageRes.escalationReason;
          }
          if (pageRes.degradedFromLanguage) {
            degradedFromLanguage = pageRes.degradedFromLanguage;
          }
          if (pageRes.warning) {
            warnings.add(pageRes.warning);
          }

          if (idx === 0) {
            firstProcessedFilename = prep.processedFilename;
            firstProcessedBuffer = pageRes.promotedBuffer ?? prep.processedBuffer ?? null;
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

        const warningNote = warnings.size > 0 ? Array.from(warnings).join(' ') : null;
        const resolvedFailureReason: OcrFailureReason | null =
          combinedText.length === 0 ? 'no_text' : sidecarFailureReason;
        const baseErrorInfo =
          combinedText.length === 0
            ? encodeOcrFailureInfo(
                'no_text',
                warningNote
                  ? `${warningNote} Scanned PDF pages contained no legible printed text after restoration.`
                  : 'Scanned PDF pages contained no legible printed text after restoration. Routed for manual verification.',
              )
            : meanConfidence < 45
              ? [warningNote, 'Low OCR confidence on unclear scanned PDF pages. Routed for human verification.']
                  .filter(Boolean)
                  .join(' ')
              : warningNote;
        return {
          engine: usedVision
            ? `ghostscript-300dpi+gemini-vision (${routingTier === 'vision_direct' ? 'direct' : 'hybrid escalated'})`
            : usedLocalVlm
              ? `ghostscript-300dpi+paddleocr-vl-1.6 (${routingTier === 'local_vlm_direct' ? 'direct' : 'hybrid escalated'})`
              : `ghostscript-300dpi+tesseract.js-wasm (${effectiveOcrMode === 'local_only' ? 'local-only' : 'hybrid local fast-path'})`,
          engineTier: usedVision ? 'vision' : usedLocalVlm ? 'local_vlm' : 'local',
          languageUsed: degradedFromLanguage ? 'eng' : langCode,
          rawText: combinedText,
          meanConfidence,
          wordCount: totalWords,
          lineCount: lines.length,
          wordConfidences: allWordConf,
          processingStatus,
          processingTimeMs: Math.max(1, Date.now() - startedAt),
          errorInfo:
            combinedText.length > 0 && resolvedFailureReason
              ? encodeOcrWarningInfo(resolvedFailureReason, baseErrorInfo)
              : baseErrorInfo,
          failureReason: resolvedFailureReason,
          warning: warningNote,
          degradedFromLanguage,
          generatedProcessedFilename: firstProcessedFilename,
          generatedProcessedBuffer: firstProcessedBuffer,
          generatedPreprocessingMeta: firstMeta,
          aiExtractedFields: mergedAiFields,
          routingTier,
          escalationReason,
        };
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    } catch (error) {
      const failureReason =
        error instanceof TessdataUnavailableError
          ? 'language_data_unavailable'
          : classifyOcrFailureReason(error, 'engine_error');
      const detail = error instanceof Error ? error.message : 'Failed to parse PDF document.';
      return {
        engine: 'pdfjs+ghostscript+tesseract',
        engineTier: 'local',
        languageUsed: langCode,
        rawText: '',
        meanConfidence: 0,
        wordCount: 0,
        lineCount: 0,
        wordConfidences: [],
        processingStatus: 'failed',
        processingTimeMs: Math.max(1, Date.now() - startedAt),
        errorInfo: encodeOcrFailureInfo(failureReason, detail),
        failureReason,
      };
    }
  }

  // ---------------------------------------------------------------------------
  // 3. DOCX Documents (Typed Text + Embedded Clear & Unclear Images OCR)
  // ---------------------------------------------------------------------------
  if (documentType === 'docx_document') {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bhoomi-docx-'));
    try {
      const docxBuffer = options.fileBuffer ?? (await fs.readFile(filePath));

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

      const processedDir = options.processedDir ?? null;
      const baseName = options.outputBasename || `docx-${Date.now()}`;

      const imageTexts: string[] = [];
      const allWordConf: Array<{ text: string; confidence: number }> = [];
      let totalImageWords = 0;
      let weightedImageConfSum = 0;
      let cumulativeMediaBytes = 0;
      let firstProcessedFilename: string | null = null;
      let firstProcessedBuffer: Buffer | null = null;
      let firstMeta: PreprocessingMetadata | null = null;
      let imagesProcessedCount = 0;
      let mergedAiFields: ExtractedFieldDTO[] | null = null;
      let routingTier: TieredImageOcrOutput['routingTier'] =
        effectiveOcrMode === 'local_only' ? 'local_only_mode' : 'local_fast_path';
      let escalationReason: string | null = null;
      let usedVision = false;
      let usedLocalVlm = false;
      let sidecarFailureReason: OcrFailureReason | null = null;
      let degradedFromLanguage: string | null = null;
      const warnings = new Set<string>();

      for (let idx = 0; idx < mediaEntries.length; idx++) {
        const entry = mediaEntries[idx];
        const imgBuffer = await entry.async('nodebuffer');
        cumulativeMediaBytes += imgBuffer.length;
        if (cumulativeMediaBytes > MAX_DOCX_MEDIA_TOTAL_BYTES) break;

        try {
          const mediaExt = path.extname(entry.name).toLowerCase() || '.png';
          const outDir = idx === 0 ? processedDir : null;
          const imgBase = idx === 0 ? baseName : `media-${idx + 1}`;
          const prep = await preprocessImageBuffer(imgBuffer, outDir, imgBase);
          if (!prep.processedBuffer && !prep.processedFilePath) continue;

          const mediaMime =
            mediaExt === '.jpg' || mediaExt === '.jpeg'
              ? 'image/jpeg'
              : mediaExt === '.webp'
                ? 'image/webp'
                : 'image/png';

          const mediaRes = await runTieredImageOcr({
            originalImageBuffer: imgBuffer,
            originalMimeType: mediaMime,
            restoredImagePath: prep.processedFilePath ?? undefined,
            restoredImageBuffer: prep.processedBuffer ?? undefined,
            secondaryBinarizedPath: prep.secondaryBinarizedPath,
            secondaryBinarizedBuffer: prep.secondaryBinarizedBuffer ?? undefined,
            languageHint,
            qualityAssessment: prep.metadata.qualityAssessment ?? 'unclear',
            ocrMode: effectiveOcrMode,
            escalationThreshold,
            tessdataDownloader: options.tessdataDownloader,
            tierOrder: options.tierOrder,
            forceLocalVlm: options.forceLocalVlm,
            localVlmCaller: options.localVlmCaller,
          });
          imagesProcessedCount++;

          if (mediaRes.aiExtractedFields) {
            usedVision = true;
            mergedAiFields = mergeVisionFieldsAcrossPages(mergedAiFields, mediaRes.aiExtractedFields);
          }
          if (mediaRes.engineTier === 'local_vlm') {
            usedLocalVlm = true;
          }
          if (mediaRes.failureReason) {
            sidecarFailureReason = mediaRes.failureReason;
          }
          if (
            mediaRes.routingTier === 'escalated_to_vision' ||
            mediaRes.routingTier === 'vision_direct' ||
            mediaRes.routingTier === 'escalated_to_local_vlm' ||
            mediaRes.routingTier === 'local_vlm_direct'
          ) {
            routingTier = mediaRes.routingTier;
            if (mediaRes.escalationReason) escalationReason = mediaRes.escalationReason;
          }
          if (mediaRes.degradedFromLanguage) {
            degradedFromLanguage = mediaRes.degradedFromLanguage;
          }
          if (mediaRes.warning) {
            warnings.add(mediaRes.warning);
          }

          if (idx === 0) {
            firstProcessedFilename = prep.processedFilename;
            firstProcessedBuffer = mediaRes.promotedBuffer ?? prep.processedBuffer ?? null;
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
        : usedLocalVlm
          ? `paddleocr-vl-1.6 (${routingTier === 'local_vlm_direct' ? 'direct' : 'hybrid escalated'})`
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

      const warningNote = warnings.size > 0 ? Array.from(warnings).join(' ') : null;
      const resolvedFailureReason: OcrFailureReason | null =
        combinedText.length === 0 ? 'no_text' : sidecarFailureReason;
      const baseErrorInfo =
        combinedText.length === 0
          ? encodeOcrFailureInfo(
              'no_text',
              warningNote
                ? `${warningNote} DOCX document contained no readable typed text or legible embedded images.`
                : 'DOCX document contained no readable typed text or legible embedded images.',
            )
          : meanConfidence < 45
            ? [warningNote, 'Low OCR confidence on embedded unclear image(s) inside DOCX. Routed for human verification.']
                .filter(Boolean)
                .join(' ')
            : warningNote;
      return {
        engine: engineLabel,
        engineTier: usedVision ? 'vision' : usedLocalVlm ? 'local_vlm' : 'local',
        languageUsed: degradedFromLanguage ? 'eng' : detectedLang,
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
          combinedText.length > 0 && resolvedFailureReason
            ? encodeOcrWarningInfo(resolvedFailureReason, baseErrorInfo)
            : baseErrorInfo,
        failureReason: resolvedFailureReason,
        warning: warningNote,
        degradedFromLanguage,
        generatedProcessedFilename: firstProcessedFilename,
        generatedProcessedBuffer: firstProcessedBuffer,
        generatedPreprocessingMeta: firstMeta,
        aiExtractedFields: mergedAiFields,
        routingTier: imagesProcessedCount > 0 ? routingTier : 'local_fast_path',
        escalationReason,
      };
    } catch (error) {
      const failureReason =
        error instanceof TessdataUnavailableError
          ? 'language_data_unavailable'
          : classifyOcrFailureReason(error, 'engine_error');
      const detail = error instanceof Error ? error.message : 'Failed to process DOCX document.';
      return {
        engine: 'mammoth-docx+tesseract.js-wasm',
        engineTier: 'local',
        languageUsed: langCode,
        rawText: '',
        meanConfidence: 0,
        wordCount: 0,
        lineCount: 0,
        wordConfidences: [],
        processingStatus: 'failed',
        processingTimeMs: Math.max(1, Date.now() - startedAt),
        errorInfo: encodeOcrFailureInfo(failureReason, detail),
        failureReason,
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
      originalImagePath: options.originalFilePath || (!options.fileBuffer ? filePath : undefined),
      originalImageBuffer: options.fileBuffer ?? undefined,
      originalMimeType: options.originalMimeType,
      restoredImagePath: !options.restoredBuffer ? filePath : undefined,
      restoredImageBuffer: options.restoredBuffer ?? undefined,
      secondaryBinarizedPath: options.secondaryBinarizedPath,
      secondaryBinarizedBuffer: options.secondaryBinarizedBuffer ?? undefined,
      languageHint,
      qualityAssessment: options.qualityAssessment ?? 'clear',
      ocrMode: effectiveOcrMode,
      escalationThreshold,
      tessdataDownloader: options.tessdataDownloader,
      tierOrder: options.tierOrder,
      forceLocalVlm: options.forceLocalVlm,
      localVlmCaller: options.localVlmCaller,
    });

    const processingStatus: 'completed' | 'partial' | 'failed' =
      res.rawText.length === 0 ? 'failed' : res.confidence < 45 ? 'partial' : 'completed';

    const resolvedFailureReason: OcrFailureReason | null =
      res.rawText.length === 0 ? 'no_text' : (res.failureReason ?? null);
    const warningNote = res.warning ?? null;
    const baseErrorInfo =
      res.rawText.length === 0
        ? encodeOcrFailureInfo(
            'no_text',
            warningNote
              ? `${warningNote} OCR could not recognize legible printed text even after adaptive restoration.`
              : 'OCR could not recognize legible printed text even after adaptive restoration. Handwritten or severely degraded scans require manual officer entry.',
          )
        : processingStatus === 'completed'
          ? warningNote
          : [
              warningNote,
              res.notes && res.notes !== warningNote
                ? res.notes
                : 'Low OCR confidence on unclear image (blurry, faded, or handwritten). Record flagged for human verification.',
            ]
              .filter(Boolean)
              .join(' ');
    const errorInfo =
      res.rawText.length > 0 && resolvedFailureReason
        ? encodeOcrWarningInfo(resolvedFailureReason, baseErrorInfo)
        : baseErrorInfo;

    return {
      engine: res.engineLabel,
      engineTier: res.engineTier,
      languageUsed: res.languageUsed,
      rawText: res.rawText,
      meanConfidence: res.confidence,
      wordCount: res.wordCount,
      lineCount: res.lineCount,
      wordConfidences: res.wordConfidences,
      processingStatus,
      processingTimeMs: Math.max(1, Date.now() - startedAt),
      errorInfo,
      failureReason: resolvedFailureReason,
      warning: warningNote,
      degradedFromLanguage: res.degradedFromLanguage ?? null,
      generatedProcessedBuffer: res.promotedBuffer ?? null,
      aiExtractedFields: res.aiExtractedFields,
      documentCategory: res.documentCategory,
      routingTier: res.routingTier,
      escalationReason: res.escalationReason,
    };
  } catch (error) {
    const failureReason =
      error instanceof TessdataUnavailableError
        ? 'language_data_unavailable'
        : classifyOcrFailureReason(error, 'engine_error');
    const detail =
      error instanceof Error ? error.message : 'OCR engine failed to process image.';
    return {
      engine: 'tesseract.js-wasm',
      engineTier: 'local',
      languageUsed: langCode,
      rawText: '',
      meanConfidence: 0,
      wordCount: 0,
      lineCount: 0,
      wordConfidences: [],
      processingStatus: 'failed',
      processingTimeMs: Math.max(1, Date.now() - startedAt),
      errorInfo: encodeOcrFailureInfo(failureReason, detail),
      failureReason,
    };
  }
}
