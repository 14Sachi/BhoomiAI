import { z } from 'zod';
import {
  LAND_FIELD_ORDER,
  type DocumentKindHint,
  type ExtractedFieldDTO,
  type LandFieldName,
} from '../types/bhoomi.ts';
import { containsSensitiveId, maskSensitiveIds } from './piiRedaction.ts';

const DEVANAGARI_DIGITS: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

const DEFAULT_TIMEOUT_MS = 30_000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_RETRIES = 2;
const MAX_RETRIES = 4;
const HEALTH_TIMEOUT_MS = 2_000;
const DEFAULT_OLLAMA_MODEL = 'qwen2.5:7b-instruct';

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export type LlmExtractableFieldName = LandFieldName | 'buyerName' | 'ownerRelation';

export const ALL_LLM_FIELD_NAMES: readonly LlmExtractableFieldName[] = [
  ...LAND_FIELD_ORDER,
  'buyerName',
  'ownerRelation',
];

export interface EvidenceMatch {
  start: number;
  end: number;
  snippet: string;
}

export interface LlmGroundedField {
  fieldName: LlmExtractableFieldName;
  extractedValue: string | null;
  status: 'extracted' | 'not_found';
  source: 'llm';
  evidenceStart: number | null;
  evidenceEnd: number | null;
  sourceSnippet: string | null;
  rejectedByGrounding: boolean;
}

export interface LlmExtractionResult {
  ok: boolean;
  model: string;
  fields: Partial<Record<LandFieldName, ExtractedFieldDTO>>;
  buyerField: ExtractedFieldDTO | null;
  ownerRelation: string | null;
  ownerRelationEvidence: EvidenceMatch | null;
  documentKind: DocumentKindHint | null;
  proposedCount: number;
  acceptedCount: number;
  groundingRejectedCount: number;
  groundingRejectedFields: string[];
  attempts: number;
  durationMs: number;
  failureReason: string | null;
}

export interface OllamaHealthStatus {
  configured: boolean;
  reachable: boolean;
  status: 'unconfigured' | 'ready' | 'degraded' | 'unreachable' | 'blocked_non_localhost';
  model: string | null;
  modelInstalled?: boolean;
  error?: string | null;
}

export interface LlmExtractionOptions {
  baseUrl?: string | null;
  model?: string | null;
  timeoutMs?: number;
  retries?: number;
  documentKindHint?: DocumentKindHint;
  fetchImpl?: typeof fetch;
}

const NullableStringSchema = z.string().nullable();

export const OllamaStructuredOutputSchema = z
  .object({
    ownerName: NullableStringSchema,
    surveyNumber: NullableStringSchema,
    khasraNumber: NullableStringSchema,
    khataNumber: NullableStringSchema,
    area: NullableStringSchema,
    areaUnit: NullableStringSchema,
    village: NullableStringSchema,
    tehsil: NullableStringSchema,
    district: NullableStringSchema,
    landType: NullableStringSchema,
    ownershipDetails: NullableStringSchema,
    mutationNumber: NullableStringSchema,
    registrationNumber: NullableStringSchema,
    buyerName: NullableStringSchema,
    ownerRelation: NullableStringSchema,
    documentKind: z.enum(['land_record_extract', 'sale_deed']).nullable(),
  })
  .strict();

export type OllamaStructuredOutput = z.infer<typeof OllamaStructuredOutputSchema>;

function buildOllamaJsonSchema(): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const field of ALL_LLM_FIELD_NAMES) {
    properties[field] = {
      type: ['string', 'null'],
    };
  }
  properties['documentKind'] = {
    enum: ['land_record_extract', 'sale_deed', null],
  };

  return {
    type: 'object',
    additionalProperties: false,
    required: [...ALL_LLM_FIELD_NAMES, 'documentKind'],
    properties,
  };
}

export const OLLAMA_EXTRACTION_JSON_SCHEMA = buildOllamaJsonSchema();

const SYSTEM_PROMPT = [
  'You are a strict information extraction engine for Indian land records and sale deeds (English, Hindi, Marathi).',
  'Return ONLY a JSON object matching the provided schema.',
  'Extract values ONLY if the exact text appears verbatim inside the provided OCR text (do not paraphrase, translate, infer, or guess).',
  'If a field is not explicitly present, return null.',
  'For sale deeds: put the seller/vendor name (without honorifics like Smt., Sri., Shri., Mr., Mrs., Ms., Dr., M/s, and without relation clauses like S/o, D/o, W/o, C/o) into ownerName; put the relation clause (e.g. "D/o X W/o Y") into ownerRelation; put the buyer/purchaser/vendee name (without honorifics or relation clause) into buyerName.',
  'Do NOT guess village, tehsil, or district from address lines unless explicitly labeled or part of a Hindi legal domicile clause.',
  'Never extract Aadhaar or PAN numbers.',
  'Set documentKind to "sale_deed" for sale/conveyance deeds, "land_record_extract" for 7/12/Khatauni/Jamabandi/Khasra extracts, or null if unclear.',
].join('\n');

export function validateOllamaBaseUrl(
  rawUrl: string | null | undefined,
): { url: string | null; error: string | null; blockedRemote: boolean } {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    return { url: null, error: null, blockedRemote: false };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { url: null, error: 'OLLAMA_URL is not a valid URL.', blockedRemote: false };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      url: null,
      error: 'OLLAMA_URL must use http:// or https://.',
      blockedRemote: false,
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!LOCALHOST_HOSTNAMES.has(host)) {
    return {
      url: null,
      error: 'OLLAMA_URL must target localhost only (localhost, 127.0.0.1, or ::1). OCR text is never sent outside localhost.',
      blockedRemote: true,
    };
  }

  // Strip embedded credentials, query strings, and fragments
  parsed.username = '';
  parsed.password = '';
  parsed.search = '';
  parsed.hash = '';
  return {
    url: parsed.toString().replace(/\/+$/, ''),
    error: null,
    blockedRemote: false,
  };
}

export function getConfiguredOllamaConfig(
  env: Record<string, string | undefined> = process.env,
): { rawUrl: string; url: string | null; model: string; error: string | null; blockedRemote: boolean } {
  const rawUrl = (env['OLLAMA_URL'] ?? '').trim();
  const model = (env['OLLAMA_MODEL'] ?? '').trim() || DEFAULT_OLLAMA_MODEL;
  const validated = validateOllamaBaseUrl(rawUrl);
  return {
    rawUrl,
    url: validated.url,
    model,
    error: validated.error,
    blockedRemote: validated.blockedRemote,
  };
}

function resolveTimeoutMs(explicit?: number): number {
  const envVal = Number.parseInt(process.env['OLLAMA_TIMEOUT_MS'] ?? '', 10);
  const candidate = explicit ?? (Number.isFinite(envVal) ? envVal : DEFAULT_TIMEOUT_MS);
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(candidate)));
}

function resolveRetries(explicit?: number): number {
  const envVal = Number.parseInt(process.env['OLLAMA_RETRIES'] ?? '', 10);
  const candidate = explicit ?? (Number.isFinite(envVal) ? envVal : DEFAULT_RETRIES);
  return Math.max(0, Math.min(MAX_RETRIES, Math.floor(candidate)));
}

function normalizeCharForGrounding(ch: string): string {
  return DEVANAGARI_DIGITS[ch] ?? ch;
}

function normalizeWhitespaceAndDigitsWithOffsets(text: string): {
  normalized: string;
  starts: number[];
  ends: number[];
} {
  let normalized = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;

  // Skip leading whitespace
  while (i < text.length && /\s/.test(text[i])) {
    i += 1;
  }

  let pendingSpaceStart = -1;
  let pendingSpaceEnd = -1;

  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (pendingSpaceStart === -1) {
        pendingSpaceStart = i;
      }
      pendingSpaceEnd = i + 1;
      i += 1;
      continue;
    }

    if (pendingSpaceStart !== -1 && normalized.length > 0) {
      normalized += ' ';
      starts.push(pendingSpaceStart);
      ends.push(pendingSpaceEnd);
      pendingSpaceStart = -1;
      pendingSpaceEnd = -1;
    }

    const mapped = normalizeCharForGrounding(ch);
    normalized += mapped;
    starts.push(i);
    ends.push(i + 1);
    i += 1;
  }

  return { normalized, starts, ends };
}

export function normalizeForGrounding(input: string): string {
  return normalizeWhitespaceAndDigitsWithOffsets(input).normalized;
}

/**
 * Verifies that `candidate` appears verbatim in `ocrText` after whitespace and
 * Devanagari-numeral normalization, returning original character offsets `[start, end)`.
 */
export function findVerbatimEvidenceOffsets(
  ocrText: string,
  candidate: string | null | undefined,
): EvidenceMatch | null {
  if (!ocrText || !candidate) return null;
  const trimmedCandidate = candidate
    .replace(/^[\s,;:.\-–—]+|[\s,;:–—-]+$/g, '')
    .trim();
  if (!trimmedCandidate) return null;

  // Never accept values containing Aadhaar or PAN numbers
  if (containsSensitiveId(trimmedCandidate)) return null;

  const normCandidate = normalizeForGrounding(trimmedCandidate);
  if (!normCandidate) return null;

  const { normalized: normSource, starts, ends } = normalizeWhitespaceAndDigitsWithOffsets(ocrText);
  if (!normSource) return null;

  const idx = normSource.indexOf(normCandidate);
  if (idx === -1) return null;

  const start = starts[idx];
  const end = ends[idx + normCandidate.length - 1];
  const contextStart = Math.max(0, start - 20);
  const contextEnd = Math.min(ocrText.length, end + 20);
  const rawSnippet = ocrText.slice(contextStart, contextEnd).replace(/\s+/g, ' ').trim();

  return {
    start,
    end,
    snippet: maskSensitiveIds(rawSnippet).slice(0, 180),
  };
}

export async function checkOllamaHealth(
  options: {
    baseUrl?: string | null;
    model?: string | null;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<OllamaHealthStatus> {
  const rawUrl = (options.baseUrl ?? process.env['OLLAMA_URL'] ?? '').trim();
  const model = (options.model ?? process.env['OLLAMA_MODEL'] ?? '').trim() || DEFAULT_OLLAMA_MODEL;

  if (!rawUrl) {
    return {
      configured: false,
      reachable: false,
      status: 'unconfigured',
      model,
    };
  }

  const validated = validateOllamaBaseUrl(rawUrl);
  if (!validated.url) {
    return {
      configured: true,
      reachable: false,
      status: validated.blockedRemote ? 'blocked_non_localhost' : 'degraded',
      model,
      error: validated.error,
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(200, Math.min(10_000, options.timeoutMs ?? HEALTH_TIMEOUT_MS));

  try {
    const res = await fetchFn(`${validated.url}/api/tags`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      return {
        configured: true,
        reachable: true,
        status: 'degraded',
        model,
        error: `Ollama returned HTTP ${res.status}`,
      };
    }

    const body = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    const installedNames = Array.isArray(body?.models)
      ? body.models
          .map((m) => (typeof m?.name === 'string' ? m.name : typeof m?.model === 'string' ? m.model : ''))
          .filter(Boolean)
      : [];
    const targetLower = model.toLowerCase();
    const modelInstalled = installedNames.some(
      (name) => name.toLowerCase() === targetLower || name.toLowerCase() === `${targetLower}:latest`,
    );

    return {
      configured: true,
      reachable: true,
      status: modelInstalled ? 'ready' : 'degraded',
      model,
      modelInstalled,
      error: modelInstalled ? null : `Model "${model}" is not pulled in Ollama.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unreachable';
    return {
      configured: true,
      reachable: false,
      status: 'unreachable',
      model,
      error: maskSensitiveIds(msg).slice(0, 200),
    };
  }
}

function emptyLlmResult(
  model: string,
  failureReason: string,
  attempts: number,
  durationMs: number,
): LlmExtractionResult {
  return {
    ok: false,
    model,
    fields: {},
    buyerField: null,
    ownerRelation: null,
    ownerRelationEvidence: null,
    documentKind: null,
    proposedCount: 0,
    acceptedCount: 0,
    groundingRejectedCount: 0,
    groundingRejectedFields: [],
    attempts,
    durationMs,
    failureReason: maskSensitiveIds(failureReason).slice(0, 300),
  };
}

function extractJsonContentFromOllamaPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Ollama returned a non-object JSON payload.');
  }
  const rec = payload as Record<string, unknown>;
  const message = rec['message'];
  if (message && typeof message === 'object') {
    const content = (message as Record<string, unknown>)['content'];
    if (typeof content === 'string' && content.trim()) {
      return content.trim();
    }
  }
  if (typeof rec['response'] === 'string' && rec['response'].trim()) {
    return rec['response'].trim();
  }
  throw new Error('Ollama response did not contain message.content JSON.');
}

const PLACEHOLDER_MISSING = /^(?:n\/?a|na|none|nil|null|-+|_+|\?+|not\s*available|not_found|unknown)$/i;

/**
 * Grounds structured LLM output against the original OCR text.
 * Every non-null field must appear verbatim after whitespace & Devanagari-numeral
 * normalization; otherwise it is set to `not_found` and counted as rejected.
 */
export function groundOllamaOutput(
  ocrText: string,
  parsed: OllamaStructuredOutput,
  model: string,
  attempts: number,
  durationMs: number,
): LlmExtractionResult {
  const fields: Partial<Record<LandFieldName, ExtractedFieldDTO>> = {};
  let buyerField: ExtractedFieldDTO | null = null;
  let ownerRelation: string | null = null;
  let ownerRelationEvidence: EvidenceMatch | null = null;
  let proposedCount = 0;
  let acceptedCount = 0;
  let groundingRejectedCount = 0;
  const groundingRejectedFields: string[] = [];

  for (const fieldName of ALL_LLM_FIELD_NAMES) {
    const rawCandidate = parsed[fieldName];
    if (rawCandidate === null || rawCandidate === undefined) continue;
    const trimmed = rawCandidate.replace(/^[\s,;:.\-–—]+|[\s,;:–—-]+$/g, '').trim();
    if (!trimmed || PLACEHOLDER_MISSING.test(trimmed)) continue;

    proposedCount += 1;
    const evidence = findVerbatimEvidenceOffsets(ocrText, trimmed);
    if (!evidence) {
      groundingRejectedCount += 1;
      groundingRejectedFields.push(fieldName);
      if (fieldName !== 'buyerName' && fieldName !== 'ownerRelation') {
        fields[fieldName] = {
          fieldName,
          extractedValue: null,
          status: 'not_found',
          confidence: 0,
          sourceSnippet: null,
          extractionMethod: 'ollama_llm_rejected',
          source: 'llm',
          evidenceStart: null,
          evidenceEnd: null,
        };
      }
      continue;
    }

    acceptedCount += 1;
    const normalizedVal = ocrText.slice(evidence.start, evidence.end).replace(/\s+/g, ' ').trim();
    const maskedVal = containsSensitiveId(normalizedVal) ? null : normalizedVal;
    if (!maskedVal) {
      groundingRejectedCount += 1;
      acceptedCount -= 1;
      groundingRejectedFields.push(fieldName);
      continue;
    }

    if (fieldName === 'ownerRelation') {
      ownerRelation = maskedVal;
      ownerRelationEvidence = evidence;
      continue;
    }

    const dto: ExtractedFieldDTO = {
      fieldName,
      extractedValue: maskedVal,
      status: 'extracted',
      confidence: 70,
      sourceSnippet: evidence.snippet,
      extractionMethod: 'ollama_llm',
      source: 'llm',
      evidenceStart: evidence.start,
      evidenceEnd: evidence.end,
    };

    if (fieldName === 'buyerName') {
      buyerField = dto;
    } else {
      fields[fieldName] = dto;
    }
  }

  return {
    ok: true,
    model,
    fields,
    buyerField,
    ownerRelation,
    ownerRelationEvidence,
    documentKind: parsed.documentKind,
    proposedCount,
    acceptedCount,
    groundingRejectedCount,
    groundingRejectedFields,
    attempts,
    durationMs,
    failureReason: null,
  };
}

/**
 * Calls a local-only Ollama server's structured-output API (`/api/chat`) at
 * temperature 0 with strict JSON schema validation, 2 retries, timeout, and
 * verbatim grounding checks. Never throws and never sends OCR text off localhost.
 */
export async function extractWithOllama(
  ocrText: string,
  options: LlmExtractionOptions = {},
): Promise<LlmExtractionResult> {
  const startMs = Date.now();
  const rawUrl = (options.baseUrl ?? process.env['OLLAMA_URL'] ?? '').trim();
  const model = (options.model ?? process.env['OLLAMA_MODEL'] ?? '').trim() || DEFAULT_OLLAMA_MODEL;

  if (!rawUrl) {
    return emptyLlmResult(model, 'OLLAMA_URL is not configured.', 0, Date.now() - startMs);
  }

  const validated = validateOllamaBaseUrl(rawUrl);
  if (!validated.url) {
    return emptyLlmResult(
      model,
      validated.error ?? 'Invalid OLLAMA_URL.',
      0,
      Date.now() - startMs,
    );
  }

  if (!ocrText.trim()) {
    return emptyLlmResult(model, 'Empty OCR text.', 0, Date.now() - startMs);
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = resolveTimeoutMs(options.timeoutMs);
  const retries = resolveRetries(options.retries);
  const safeOcrText = maskSensitiveIds(ocrText);
  const hintLine = options.documentKindHint
    ? `Document kind hint: ${options.documentKindHint}\n\n`
    : '';
  const userPrompt = `${hintLine}OCR Text:\n${safeOcrText}`;

  let lastReason = 'Ollama extraction failed.';
  let attempts = 0;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    attempts = attempt + 1;
    try {
      const res = await fetchFn(`${validated.url}/api/chat`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          stream: false,
          format: OLLAMA_EXTRACTION_JSON_SCHEMA,
          options: {
            temperature: 0,
          },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        lastReason = `Ollama returned HTTP ${res.status}.`;
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          return emptyLlmResult(model, lastReason, attempts, Date.now() - startMs);
        }
      } else {
        const payload = await res.json();
        const contentStr = extractJsonContentFromOllamaPayload(payload);
        const parsedJson = JSON.parse(contentStr) as unknown;
        const checked = OllamaStructuredOutputSchema.safeParse(parsedJson);
        if (!checked.success) {
          lastReason = `Ollama output failed schema validation: ${checked.error.issues[0]?.message ?? 'invalid schema'}.`;
        } else {
          return groundOllamaOutput(
            ocrText,
            checked.data,
            model,
            attempts,
            Date.now() - startMs,
          );
        }
      }
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        lastReason = `Ollama request timed out after ${timeoutMs}ms.`;
      } else if (err instanceof SyntaxError) {
        lastReason = 'Ollama returned invalid JSON.';
      } else {
        const msg = err instanceof Error ? err.message : 'connection failed';
        lastReason = `Ollama request failed: ${msg}`;
      }
    }

    if (attempt < retries) {
      const backoffMs = 150 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }

  return emptyLlmResult(model, lastReason, attempts, Date.now() - startMs);
}
