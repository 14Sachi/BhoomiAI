export type OcrTierName = 'tesseract' | 'local_vlm' | 'vision';

export const DEFAULT_OCR_TIER_ORDER: readonly OcrTierName[] = [
  'tesseract',
  'local_vlm',
  'vision',
];

const DEFAULT_TIMEOUT_MS = 30_000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_RETRIES = 2;
const MAX_RETRIES = 4;
const HEALTH_TIMEOUT_MS = 2_000;

export interface LocalVlmLine {
  text: string;
  confidence: number;
  box: [number, number, number, number] | null;
}

export interface LocalVlmOcrResponse {
  text: string;
  meanConfidence: number;
  lines: LocalVlmLine[];
  model: string;
  device: string;
  processingTimeMs: number;
}

export interface LocalVlmHealthStatus {
  configured: boolean;
  reachable: boolean;
  status: 'unconfigured' | 'ready' | 'degraded' | 'unreachable';
  model?: string | null;
  device?: string | null;
  modelLoaded?: boolean;
  error?: string | null;
}

export interface LocalVlmCallOptions {
  baseUrl?: string | null;
  apiKey?: string | null;
  timeoutMs?: number;
  retries?: number;
  languageHint?: 'eng' | 'hin' | 'eng+hin';
  includeBoxes?: boolean;
  mimeType?: string;
  fetchImpl?: typeof fetch;
}

export class LocalVlmError extends Error {
  readonly code: 'unconfigured' | 'invalid_url' | 'timeout' | 'http_error' | 'network_error' | 'invalid_response';
  readonly statusCode?: number;

  constructor(
    code: LocalVlmError['code'],
    message: string,
    statusCode?: number,
  ) {
    super(message);
    this.name = 'LocalVlmError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function validateSidecarBaseUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  // Never propagate embedded credentials in logs or sidecar requests
  parsed.username = '';
  parsed.password = '';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString().replace(/\/+$/, '');
}

export function getConfiguredSidecarUrl(
  env: Record<string, string | undefined> = process.env,
): string | null {
  return validateSidecarBaseUrl(env['OCR_SIDECAR_URL']);
}

export function parseOcrTierOrder(
  raw: string | null | undefined = process.env['OCR_TIER_ORDER'],
): OcrTierName[] {
  if (!raw || !raw.trim()) {
    return [...DEFAULT_OCR_TIER_ORDER];
  }
  const seen = new Set<OcrTierName>();
  for (const token of raw.split(/[,\s>]+/)) {
    const normalized = token.trim().toLowerCase();
    if (normalized === 'tesseract' || normalized === 'local_vlm' || normalized === 'vision') {
      seen.add(normalized);
    }
  }
  return seen.size > 0 ? Array.from(seen) : [...DEFAULT_OCR_TIER_ORDER];
}

function resolveTimeoutMs(explicit?: number): number {
  const envVal = Number.parseInt(process.env['OCR_SIDECAR_TIMEOUT_MS'] ?? '', 10);
  const candidate = explicit ?? (Number.isFinite(envVal) ? envVal : DEFAULT_TIMEOUT_MS);
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(candidate)));
}

function resolveRetries(explicit?: number): number {
  const envVal = Number.parseInt(process.env['OCR_SIDECAR_RETRIES'] ?? '', 10);
  const candidate = explicit ?? (Number.isFinite(envVal) ? envVal : DEFAULT_RETRIES);
  return Math.max(0, Math.min(MAX_RETRIES, Math.floor(candidate)));
}

function sanitizeLineBox(raw: unknown): [number, number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const nums = raw.map((v) => Number(v));
  if (!nums.every((n) => Number.isFinite(n))) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseOcrPayload(payload: unknown): LocalVlmOcrResponse {
  if (!payload || typeof payload !== 'object') {
    throw new LocalVlmError('invalid_response', 'Sidecar returned a non-object JSON payload.');
  }
  const rec = payload as Record<string, unknown>;
  if (typeof rec['text'] !== 'string') {
    throw new LocalVlmError('invalid_response', 'Sidecar response is missing string field "text".');
  }

  const lines: LocalVlmLine[] = [];
  if (Array.isArray(rec['lines'])) {
    for (const item of rec['lines']) {
      if (!item || typeof item !== 'object') continue;
      const lr = item as Record<string, unknown>;
      if (typeof lr['text'] !== 'string') continue;
      const confRaw = Number(lr['confidence']);
      const confidence = Number.isFinite(confRaw)
        ? Math.max(0, Math.min(100, Number(confRaw.toFixed(1))))
        : 0;
      lines.push({
        text: lr['text'],
        confidence,
        box: sanitizeLineBox(lr['box']),
      });
    }
  }

  const rawMean = Number(rec['meanConfidence']);
  const meanConfidence = Number.isFinite(rawMean)
    ? Math.max(0, Math.min(100, Number(rawMean.toFixed(1))))
    : lines.length > 0
      ? Number(
          (lines.reduce((acc, ln) => acc + ln.confidence, 0) / lines.length).toFixed(1),
        )
      : 0;

  const processingTimeMsRaw = Number(rec['processingTimeMs']);
  return {
    text: rec['text'].replace(/\r\n/g, '\n').trim(),
    meanConfidence,
    lines,
    model: typeof rec['model'] === 'string' && rec['model'].trim() ? rec['model'].trim() : 'PaddleOCR-VL-1.6',
    device: typeof rec['device'] === 'string' && rec['device'].trim() ? rec['device'].trim() : 'unknown',
    processingTimeMs:
      Number.isFinite(processingTimeMsRaw) && processingTimeMsRaw > 0
        ? Math.round(processingTimeMsRaw)
        : 0,
  };
}

function buildHeaders(apiKey?: string | null): Record<string, string> {
  const effectiveKey = (apiKey ?? process.env['OCR_SIDECAR_API_KEY'] ?? '').trim();
  return effectiveKey ? { 'X-Sidecar-Key': effectiveKey } : {};
}

export async function checkLocalVlmHealth(
  options: {
    baseUrl?: string | null;
    apiKey?: string | null;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<LocalVlmHealthStatus> {
  const rawUrl = options.baseUrl ?? process.env['OCR_SIDECAR_URL'];
  if (!rawUrl || !rawUrl.trim()) {
    return { configured: false, reachable: false, status: 'unconfigured' };
  }

  const baseUrl = validateSidecarBaseUrl(rawUrl);
  if (!baseUrl) {
    return {
      configured: true,
      reachable: false,
      status: 'degraded',
      error: 'OCR_SIDECAR_URL must use http:// or https://.',
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(200, Math.min(10_000, options.timeoutMs ?? HEALTH_TIMEOUT_MS));

  try {
    const res = await fetchFn(`${baseUrl}/health`, {
      method: 'GET',
      headers: buildHeaders(options.apiKey),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return {
        configured: true,
        reachable: true,
        status: 'degraded',
        error: `Sidecar health returned HTTP ${res.status}`,
      };
    }
    const body = (await res.json()) as Record<string, unknown>;
    const ready = body['ready'] === true || body['status'] === 'ready';
    return {
      configured: true,
      reachable: true,
      status: ready ? 'ready' : 'degraded',
      model: typeof body['model'] === 'string' ? body['model'] : null,
      device: typeof body['device'] === 'string' ? body['device'] : null,
      modelLoaded: body['modelLoaded'] === true,
      error: typeof body['error'] === 'string' ? body['error'].slice(0, 240) : null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unreachable';
    return {
      configured: true,
      reachable: false,
      status: 'unreachable',
      error: msg.slice(0, 200),
    };
  }
}

export async function runLocalVlmOcr(
  imageBuffer: Buffer,
  options: LocalVlmCallOptions = {},
): Promise<LocalVlmOcrResponse> {
  const rawUrl = options.baseUrl ?? process.env['OCR_SIDECAR_URL'];
  if (!rawUrl || !rawUrl.trim()) {
    throw new LocalVlmError('unconfigured', 'OCR_SIDECAR_URL is not configured.');
  }

  const baseUrl = validateSidecarBaseUrl(rawUrl);
  if (!baseUrl) {
    throw new LocalVlmError('invalid_url', 'OCR_SIDECAR_URL must use http:// or https://.');
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = resolveTimeoutMs(options.timeoutMs);
  const retries = resolveRetries(options.retries);
  const mimeType = options.mimeType || 'image/png';
  const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png';
  const headers = buildHeaders(options.apiKey);

  let lastError: LocalVlmError | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(imageBuffer)], { type: mimeType }),
      `page.${ext}`,
    );
    form.append('language', options.languageHint ?? 'eng+hin');
    form.append('include_boxes', options.includeBoxes ? 'true' : 'false');

    try {
      const res = await fetchFn(`${baseUrl}/ocr`, {
        method: 'POST',
        headers,
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const err = new LocalVlmError(
          'http_error',
          `OCR sidecar returned HTTP ${res.status}.`,
          res.status,
        );
        // Do not retry 4xx client errors other than 429
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          throw err;
        }
        lastError = err;
      } else {
        const json = await res.json();
        return parseOcrPayload(json);
      }
    } catch (err) {
      if (err instanceof LocalVlmError) {
        if (err.code === 'http_error' && err.statusCode && err.statusCode >= 400 && err.statusCode < 500 && err.statusCode !== 429) {
          throw err;
        }
        if (err.code === 'invalid_response') {
          throw err;
        }
        lastError = err;
      } else if (
        err instanceof Error &&
        (err.name === 'TimeoutError' || err.name === 'AbortError')
      ) {
        lastError = new LocalVlmError(
          'timeout',
          `OCR sidecar request timed out after ${timeoutMs}ms.`,
        );
      } else {
        const msg = err instanceof Error ? err.message : 'connection failed';
        lastError = new LocalVlmError('network_error', `OCR sidecar unreachable: ${msg}`);
      }
    }

    if (attempt < retries) {
      const delayMs = 200 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError ?? new LocalVlmError('network_error', 'OCR sidecar request failed.');
}
