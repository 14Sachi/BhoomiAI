import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';

const gunzipAsync = promisify(gunzip);

export function resolveTessdataDir(overrideDir?: string): string {
  return path.resolve(
    process.cwd(),
    overrideDir ?? (process.env['BHOOMI_TESSDATA_DIR'] || path.join('uploads', 'tessdata')),
  );
}

export const TESSDATA_CACHE_DIR = resolveTessdataDir();

export const DEFAULT_TESSDATA_LANGS = ['eng', 'hin'] as const;

export const MIN_TESSDATA_BYTES_BY_LANG: Record<string, number> = {
  eng: 1_000_000,
  hin: 500_000,
  mar: 500_000,
};

export const DEFAULT_MIN_TESSDATA_BYTES = 100_000;
export const DEFAULT_DOWNLOAD_RETRIES = 3;
export const DEFAULT_RETRY_BASE_DELAY_MS = 500;

export function getMinTessdataSizeBytes(lang: string): number {
  const overrideRaw = process.env['BHOOMI_TESSDATA_MIN_BYTES']?.trim();
  if (overrideRaw) {
    const parsed = Number(overrideRaw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  return MIN_TESSDATA_BYTES_BY_LANG[lang] ?? DEFAULT_MIN_TESSDATA_BYTES;
}

export function getConfiguredTessdataLanguages(): string[] {
  const raw = process.env['BHOOMI_TESSDATA_LANGS']?.trim();
  if (!raw) return [...DEFAULT_TESSDATA_LANGS];
  const parsed = raw
    .split(/[,+\s]+/)
    .map((l) => l.trim().replace(/[^a-z0-9_]/gi, ''))
    .filter(Boolean);
  return parsed.length > 0 ? Array.from(new Set(parsed)) : [...DEFAULT_TESSDATA_LANGS];
}

export interface TessdataLanguageStatus {
  available: boolean;
  sizeBytes: number;
  minSizeBytes: number;
  path: string;
  reason?: 'missing' | 'empty' | 'too_small';
}

export interface TessdataInspectionResult {
  dir: string;
  allAvailable: boolean;
  missing: string[];
  languages: Record<string, TessdataLanguageStatus>;
}

export interface EnsureTessdataOptions {
  fetchFn?: typeof fetch;
  maxRetries?: number;
  baseDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  baseUrl?: string;
  minSizeBytesByLang?: Record<string, number>;
  warnFn?: (message: string) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function inspectTessdataStatus(
  langs: readonly string[] = getConfiguredTessdataLanguages(),
  cacheDir: string = resolveTessdataDir(),
  minSizeBytesByLang?: Record<string, number>,
): Promise<TessdataInspectionResult> {
  const resolvedDir = path.resolve(cacheDir);
  const uniqueLangs = Array.from(
    new Set(
      langs
        .flatMap((entry) => entry.split('+'))
        .map((l) => l.trim().replace(/[^a-z0-9_]/gi, ''))
        .filter(Boolean),
    ),
  );

  const languages: Record<string, TessdataLanguageStatus> = {};
  const missing: string[] = [];

  for (const lang of uniqueLangs) {
    const filePath = path.join(resolvedDir, `${lang}.traineddata`);
    const minSizeBytes = minSizeBytesByLang?.[lang] ?? getMinTessdataSizeBytes(lang);
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) {
        languages[lang] = { available: false, sizeBytes: 0, minSizeBytes, path: filePath, reason: 'missing' };
        missing.push(lang);
      } else if (stat.size === 0) {
        languages[lang] = { available: false, sizeBytes: 0, minSizeBytes, path: filePath, reason: 'empty' };
        missing.push(lang);
      } else if (stat.size < minSizeBytes) {
        languages[lang] = {
          available: false,
          sizeBytes: stat.size,
          minSizeBytes,
          path: filePath,
          reason: 'too_small',
        };
        missing.push(lang);
      } else {
        languages[lang] = { available: true, sizeBytes: stat.size, minSizeBytes, path: filePath };
      }
    } catch {
      languages[lang] = {
        available: false,
        sizeBytes: 0,
        minSizeBytes,
        path: filePath,
        reason: 'missing',
      };
      missing.push(lang);
    }
  }

  return {
    dir: resolvedDir,
    allAvailable: missing.length === 0,
    missing,
    languages,
  };
}

export function formatTessdataStatusSummary(status: TessdataInspectionResult): string {
  return Object.entries(status.languages)
    .map(([lang, info]) => {
      if (info.available) return `${lang}=ok(${info.sizeBytes}B)`;
      if (info.reason === 'empty') return `${lang}=EMPTY(0B)`;
      if (info.reason === 'too_small') {
        return `${lang}=TOO_SMALL(${info.sizeBytes}B < min ${info.minSizeBytes}B)`;
      }
      return `${lang}=MISSING`;
    })
    .join(', ');
}

export function formatActionableTessdataError(
  status: TessdataInspectionResult,
  detail?: string,
): string {
  const summary = formatTessdataStatusSummary(status);
  const filesNeeded = status.missing.map((lang) => `${lang}.traineddata`).join(', ');
  const mirrorNote = process.env['BHOOMI_TESSDATA_BASE_URL']?.trim()
    ? `Mirror in use (BHOOMI_TESSDATA_BASE_URL): ${process.env['BHOOMI_TESSDATA_BASE_URL'].trim()}`
    : 'Set BHOOMI_TESSDATA_BASE_URL to an accessible mirror URL if the default CDN is blocked.';
  const causePart = detail ? ` Cause: ${detail}.` : '';
  return (
    `Missing or invalid Tesseract language data in ${status.dir}: ${status.missing.join(', ')} (${summary}).` +
    causePart +
    ` Expected valid file(s): ${filesNeeded}. Check network/proxy connectivity, run "npm run prepare-tessdata", ` +
    `or copy the file(s) manually into ${status.dir}. ${mirrorNote}`
  );
}

const inFlightDownloads = new Map<string, Promise<string>>();

export function getTessdataUrl(lang: string, baseUrlOverride?: string): string {
  const configured = (baseUrlOverride ?? process.env['BHOOMI_TESSDATA_BASE_URL'])?.trim();
  if (configured) {
    const clean = configured.replace(/\/$/, '');
    const resolvedBase = clean.includes('{lang}') ? clean.replaceAll('{lang}', lang) : clean;
    return `${resolvedBase}/${lang}.traineddata.gz`;
  }
  return `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`;
}

async function downloadSingleLanguage(
  lang: string,
  cacheDir: string,
  options: EnsureTessdataOptions = {},
): Promise<string> {
  const safeLang = lang.replace(/[^a-z0-9_]/gi, '');
  if (!safeLang) {
    throw new Error(`Invalid Tesseract language code: ${lang}`);
  }

  const minSizeBytes = options.minSizeBytesByLang?.[safeLang] ?? getMinTessdataSizeBytes(safeLang);
  const maxRetries = Math.max(0, Math.trunc(options.maxRetries ?? DEFAULT_DOWNLOAD_RETRIES));
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
  const fetchFn = options.fetchFn ?? fetch;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const warnFn = options.warnFn ?? ((msg: string) => console.warn(msg));

  await fs.mkdir(cacheDir, { recursive: true });
  const targetPath = path.join(cacheDir, `${safeLang}.traineddata`);

  try {
    const stat = await fs.stat(targetPath);
    if (stat.isFile() && stat.size >= minSizeBytes) {
      return targetPath;
    }
    warnFn(
      `[BhoomiAI] Existing ${targetPath} is invalid (${stat.size}B < minimum ${minSizeBytes}B); re-downloading.`,
    );
  } catch {
    // File not cached yet; proceed to download
  }

  const url = getTessdataUrl(safeLang, options.baseUrl);
  const totalAttempts = maxRetries + 1;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${attempt}.tmp`;
    try {
      const response = await fetchFn(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`);
      }

      const compressed = Buffer.from(await response.arrayBuffer());
      if (compressed.length === 0) {
        throw new Error('empty compressed response');
      }

      const raw = await gunzipAsync(compressed);
      if (raw.length === 0) {
        throw new Error('decompressed payload is empty (0B)');
      }
      if (raw.length < minSizeBytes) {
        throw new Error(
          `decompressed payload too small (${raw.length}B < minimum ${minSizeBytes}B)`,
        );
      }

      await fs.writeFile(tmpPath, raw);
      const writtenStat = await fs.stat(tmpPath);
      if (writtenStat.size < minSizeBytes) {
        throw new Error(
          `written file too small (${writtenStat.size}B < minimum ${minSizeBytes}B)`,
        );
      }
      await fs.rename(tmpPath, targetPath);
      return targetPath;
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => {});
      const reason = err instanceof Error ? err.message : String(err);
      lastError = new Error(reason);
      if (attempt < totalAttempts) {
        const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
        warnFn(
          `[BhoomiAI] Tessdata download failed for "${safeLang}" (attempt ${attempt}/${totalAttempts}, ${url}): ${reason}. Retrying in ${delayMs}ms...`,
        );
        if (delayMs > 0) {
          await sleepFn(delayMs);
        }
      }
    }
  }

  throw new Error(
    `Failed to download ${safeLang}.traineddata from ${url} into ${targetPath} after ${totalAttempts} attempt(s): ${lastError?.message ?? 'unknown error'}. ` +
      `Check network/proxy access, set BHOOMI_TESSDATA_BASE_URL to a reachable mirror, or place ${safeLang}.traineddata manually in ${cacheDir}.`,
  );
}

/**
 * Ensures requested Tesseract traineddata files are cached on disk at build or startup
 * instead of committing large binary model files into git.
 */
export async function ensureTessdataDownloaded(
  langs: readonly string[] = getConfiguredTessdataLanguages(),
  cacheDir: string = resolveTessdataDir(),
  options: EnsureTessdataOptions = {},
): Promise<string[]> {
  const resolvedDir = path.resolve(cacheDir);
  const uniqueLangs = Array.from(
    new Set(
      langs
        .flatMap((entry) => entry.split('+'))
        .map((l) => l.trim().replace(/[^a-z0-9_]/gi, ''))
        .filter(Boolean),
    ),
  );

  const results: string[] = [];
  for (const lang of uniqueLangs) {
    const key = `${resolvedDir}:${lang}`;
    // Only deduplicate concurrent calls when no custom test options are passed
    const useCache =
      !options.fetchFn &&
      options.maxRetries === undefined &&
      options.baseUrl === undefined &&
      !options.minSizeBytesByLang;
    if (useCache) {
      let promise = inFlightDownloads.get(key);
      if (!promise) {
        promise = downloadSingleLanguage(lang, resolvedDir, options).finally(() => {
          inFlightDownloads.delete(key);
        });
        inFlightDownloads.set(key, promise);
      }
      results.push(await promise);
    } else {
      results.push(await downloadSingleLanguage(lang, resolvedDir, options));
    }
  }
  return results;
}

/**
 * Startup verification helper: logs absolute tessdata path and per-language status,
 * attempts prefetch for missing/invalid files, and throws in production if any
 * configured language remains unavailable.
 */
export async function verifyStartupTessdata(params?: {
  isProduction?: boolean;
  langs?: readonly string[];
  cacheDir?: string;
  options?: EnsureTessdataOptions;
  logFn?: (msg: string) => void;
  warnFn?: (msg: string) => void;
}): Promise<TessdataInspectionResult> {
  const isProduction = params?.isProduction ?? process.env['NODE_ENV'] === 'production';
  const tessdataDir = resolveTessdataDir(params?.cacheDir);
  const requiredLangs = params?.langs ?? getConfiguredTessdataLanguages();
  const logFn = params?.logFn ?? ((msg: string) => console.log(msg));
  const warnFn = params?.warnFn ?? ((msg: string) => console.warn(msg));

  logFn(`[BhoomiAI] Tesseract tessdata directory: ${tessdataDir}`);
  let prefetchError: string | undefined;
  try {
    await ensureTessdataDownloaded(requiredLangs, tessdataDir, {
      ...params?.options,
      warnFn,
    });
  } catch (err) {
    prefetchError = err instanceof Error ? err.message : 'unknown error';
    warnFn(`[BhoomiAI] Warning: Unable to prefetch Tesseract tessdata at startup: ${prefetchError}`);
  }

  const tessdataStatus = await inspectTessdataStatus(
    requiredLangs,
    tessdataDir,
    params?.options?.minSizeBytesByLang,
  );
  const langSummary = formatTessdataStatusSummary(tessdataStatus);
  if (tessdataStatus.allAvailable) {
    logFn(`[BhoomiAI] Tessdata ready (${tessdataDir}): ${langSummary}`);
    return tessdataStatus;
  }

  const actionable = formatActionableTessdataError(tessdataStatus, prefetchError);
  if (isProduction) {
    throw new Error(actionable);
  }
  warnFn(`[BhoomiAI] Warning: ${actionable}`);
  return tessdataStatus;
}

const __filename = fileURLToPath(import.meta.url);
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const isDirectRun =
  invokedPath === __filename &&
  /^tessdataManager\.(?:ts|js|mjs|cjs)$/.test(path.basename(invokedPath));
if (isDirectRun) {
  import('dotenv/config')
    .catch(() => {})
    .then(async () => {
      const cliLangs = process.argv.slice(2);
      const langs = cliLangs.length > 0 ? cliLangs : getConfiguredTessdataLanguages();
      const targetDir = resolveTessdataDir();
      console.log(
        `[BhoomiAI] Preparing Tesseract tessdata in ${targetDir} for language(s): ${langs.join(', ')}`,
      );
      await ensureTessdataDownloaded(langs, targetDir);
      const status = await inspectTessdataStatus(langs, targetDir);
      const summary = formatTessdataStatusSummary(status);
      if (!status.allAvailable) {
        throw new Error(formatActionableTessdataError(status));
      }
      console.log(`[BhoomiAI] Tessdata ready (${status.dir}): ${summary}`);
    })
    .catch((err) => {
      console.error(
        '[BhoomiAI] ERROR: Failed to prepare Tesseract language data:',
        err instanceof Error ? err.message : 'unknown error',
      );
      process.exit(1);
    });
}
