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
  path: string;
}

export interface TessdataInspectionResult {
  dir: string;
  allAvailable: boolean;
  missing: string[];
  languages: Record<string, TessdataLanguageStatus>;
}

export async function inspectTessdataStatus(
  langs: readonly string[] = getConfiguredTessdataLanguages(),
  cacheDir: string = resolveTessdataDir(),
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
    try {
      const stat = await fs.stat(filePath);
      const available = stat.isFile() && stat.size > 0;
      languages[lang] = {
        available,
        sizeBytes: available ? stat.size : 0,
        path: filePath,
      };
      if (!available) missing.push(lang);
    } catch {
      languages[lang] = {
        available: false,
        sizeBytes: 0,
        path: filePath,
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

const inFlightDownloads = new Map<string, Promise<string>>();

function getTessdataUrl(lang: string): string {
  const baseUrl =
    process.env['BHOOMI_TESSDATA_BASE_URL']?.replace(/\/$/, '') ||
    `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${lang}/4.0.0_best_int`;
  return `${baseUrl}/${lang}.traineddata.gz`;
}

async function downloadSingleLanguage(lang: string, cacheDir: string): Promise<string> {
  const safeLang = lang.replace(/[^a-z0-9_]/gi, '');
  if (!safeLang) {
    throw new Error(`Invalid Tesseract language code: ${lang}`);
  }

  await fs.mkdir(cacheDir, { recursive: true });
  const targetPath = path.join(cacheDir, `${safeLang}.traineddata`);

  try {
    const stat = await fs.stat(targetPath);
    if (stat.size > 0) {
      return targetPath;
    }
  } catch {
    // File not cached yet; proceed to download
  }

  const url = getTessdataUrl(safeLang);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download ${safeLang}.traineddata.gz (HTTP ${response.status})`);
  }

  const compressed = Buffer.from(await response.arrayBuffer());
  const raw = await gunzipAsync(compressed);
  if (raw.length === 0) {
    throw new Error(`Downloaded empty tessdata payload for ${safeLang}`);
  }

  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, raw);
  await fs.rename(tmpPath, targetPath);
  return targetPath;
}

/**
 * Ensures requested Tesseract traineddata files are cached on disk at build or startup
 * instead of committing large binary model files into git.
 */
export async function ensureTessdataDownloaded(
  langs: readonly string[] = getConfiguredTessdataLanguages(),
  cacheDir: string = resolveTessdataDir(),
): Promise<string[]> {
  const resolvedDir = path.resolve(cacheDir);
  const uniqueLangs = Array.from(
    new Set(
      langs
        .flatMap((entry) => entry.split('+'))
        .map((l) => l.trim())
        .filter(Boolean),
    ),
  );

  const results: string[] = [];
  for (const lang of uniqueLangs) {
    const key = `${resolvedDir}:${lang}`;
    let promise = inFlightDownloads.get(key);
    if (!promise) {
      promise = downloadSingleLanguage(lang, resolvedDir).finally(() => {
        inFlightDownloads.delete(key);
      });
      inFlightDownloads.set(key, promise);
    }
    results.push(await promise);
  }
  return results;
}

const __filename = fileURLToPath(import.meta.url);
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const isDirectRun =
  invokedPath === __filename &&
  /^tessdataManager\.(?:ts|js|mjs|cjs)$/.test(path.basename(invokedPath));
if (isDirectRun) {
  const cliLangs = process.argv.slice(2);
  const langs = cliLangs.length > 0 ? cliLangs : DEFAULT_TESSDATA_LANGS;
  ensureTessdataDownloaded(langs)
    .then((paths) => {
      console.log(`[BhoomiAI] Tessdata ready (${paths.length} language file(s)).`);
    })
    .catch((err) => {
      console.error(
        '[BhoomiAI] Failed to download tessdata:',
        err instanceof Error ? err.message : 'unknown error',
      );
      process.exit(1);
    });
}
