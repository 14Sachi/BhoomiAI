import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { ExtractedFieldDTO, LandFieldName } from '../types/bhoomi.ts';

export interface VisionFieldOutput {
  fieldName: LandFieldName;
  value: string | null;
  confidence: number;
  sourceSnippet: string | null;
  status: 'extracted' | 'uncertain' | 'not_found';
}

export interface GeminiVisionOcrResult {
  engine: string;
  model: string;
  verbatimText: string;
  detectedLanguage: 'eng' | 'hin' | 'eng+hin';
  documentCategory: string;
  ocrConfidence: number;
  fields: ExtractedFieldDTO[];
  notes: string | null;
}

export interface GeminiVisionClientLike {
  models: {
    get: (params: {
      model: string;
      config?: { abortSignal?: AbortSignal };
    }) => Promise<unknown>;
    generateContent: (params: any) => Promise<{ text?: string | undefined }>;
  };
}

export interface GeminiVisionValidationResult {
  enabled: boolean;
  model: string | null;
  reason?: string;
}

const DEFAULT_VALIDATION_TIMEOUT_MS = 5000;
const PLACEHOLDER_MODEL_RE = /^(?:model|my_gemini_vision_model|your_gemini_vision_model)$/i;

function readAppVersion(): string {
  const candidates: Array<string | URL> = [
    path.resolve(process.cwd(), 'package.json'),
    new URL('../package.json', import.meta.url),
    new URL('../../package.json', import.meta.url),
  ];
  for (const candidate of candidates) {
    try {
      const raw = readFileSync(candidate, 'utf8');
      const pkg = JSON.parse(raw) as { version?: unknown };
      if (typeof pkg.version === 'string' && pkg.version.trim()) {
        return pkg.version.trim();
      }
    } catch {
      // Try next candidate path
    }
  }
  return process.env['npm_package_version']?.trim() || '0.0.0';
}

export const APP_USER_AGENT = `bhoomiai/${readAppVersion()}`;

let cachedClient: GoogleGenAI | null = null;
let cachedClientApiKey: string | null = null;
let disabledConfigKey: string | null = null;

function isPlaceholderVisionModel(raw: string): boolean {
  const isProd = (process.env['NODE_ENV'] || '').trim().toLowerCase() === 'production';
  return !isProd && PLACEHOLDER_MODEL_RE.test(raw);
}

export function getConfiguredVisionModel(): string | null {
  const raw = process.env['GEMINI_VISION_MODEL']?.trim();
  if (!raw || isPlaceholderVisionModel(raw)) {
    return null;
  }
  return raw;
}

function getConfiguredApiKey(): string | null {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return apiKey;
}

function getConfigKey(apiKey: string | null, model: string | null): string | null {
  if (!apiKey || !model) return null;
  return `${apiKey}::${model}`;
}

function sanitizeErrorDetail(err: unknown, apiKey?: string | null): string {
  let msg = err instanceof Error ? err.message : String(err ?? 'unknown issue');
  if (apiKey && msg.includes(apiKey)) {
    msg = msg.split(apiKey).join('[REDACTED]');
  }
  try {
    const parsed = JSON.parse(msg) as { error?: { code?: number; message?: string; status?: string } };
    if (parsed && typeof parsed === 'object' && parsed.error) {
      const code = parsed.error.code ? `status ${parsed.error.code}` : 'API rejected';
      const inner = typeof parsed.error.message === 'string' ? parsed.error.message : parsed.error.status || '';
      msg = inner ? `${code} (${inner})` : code;
    }
  } catch {
    // Not a raw JSON payload; keep cleaned message text
  }
  return msg.replace(/\s+/g, ' ').trim().slice(0, 220) || 'unknown issue';
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = getConfiguredApiKey();
  if (!apiKey) {
    return null;
  }
  if (!cachedClient || cachedClientApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': APP_USER_AGENT,
        },
      },
    });
    cachedClientApiKey = apiKey;
  }
  return cachedClient;
}

export function resetGeminiVisionStateForTest(): void {
  cachedClient = null;
  cachedClientApiKey = null;
  disabledConfigKey = null;
}

export function isGeminiVisionAvailable(): boolean {
  const apiKey = getConfiguredApiKey();
  const model = getConfiguredVisionModel();
  const configKey = getConfigKey(apiKey, model);
  if (!configKey) return false;
  if (disabledConfigKey === configKey) return false;
  return true;
}

/**
 * Validates the configured GEMINI_VISION_MODEL with a lightweight models.get() call at startup.
 * On missing/invalid configuration or API failure, logs a clear warning and disables the vision tier
 * rather than failing silently or crashing startup.
 */
export async function validateGeminiVisionConfig(options?: {
  client?: GeminiVisionClientLike;
  warn?: (message: string) => void;
  timeoutMs?: number;
}): Promise<GeminiVisionValidationResult> {
  const warn = options?.warn ?? ((message: string) => console.warn(message));
  const rawModel = process.env['GEMINI_VISION_MODEL']?.trim() || null;
  if (rawModel && isPlaceholderVisionModel(rawModel)) {
    disabledConfigKey = null;
    warn(
      `[BhoomiAI] Warning: GEMINI_VISION_MODEL is set to placeholder "${rawModel}"; disabling Gemini Vision OCR tier in non-production.`,
    );
    return { enabled: false, model: null, reason: 'placeholder_model' };
  }

  const model = getConfiguredVisionModel();
  const apiKey = getConfiguredApiKey();

  if (!model) {
    disabledConfigKey = null;
    if (apiKey) {
      warn(
        '[BhoomiAI] Warning: GEMINI_VISION_MODEL is not set. Disabling Gemini Vision OCR tier; running in local-only OCR mode.',
      );
    }
    return { enabled: false, model: null, reason: 'missing_model' };
  }

  if (!apiKey && !options?.client) {
    warn(
      `[BhoomiAI] Warning: GEMINI_VISION_MODEL "${model}" is configured, but GEMINI_API_KEY is missing. Disabling Gemini Vision OCR tier; running in local-only OCR mode.`,
    );
    return { enabled: false, model, reason: 'missing_api_key' };
  }

  const client = options?.client ?? getGeminiClient();
  const effectiveKey = apiKey ?? (options?.client ? '__mock_client__' : null);
  const configKey = getConfigKey(effectiveKey, model);
  if (!client || !configKey) {
    return { enabled: false, model, reason: 'client_unavailable' };
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_VALIDATION_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    await Promise.race([
      client.models.get({
        model,
        config: { abortSignal: controller.signal },
      }),
      new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(new Error(`validation timed out after ${timeoutMs}ms`)),
          { once: true },
        );
      }),
    ]);

    if (disabledConfigKey === configKey) {
      disabledConfigKey = null;
    }
    return { enabled: true, model };
  } catch (err) {
    disabledConfigKey = configKey;
    const detail = sanitizeErrorDetail(err, apiKey);
    warn(
      `[BhoomiAI] Warning: GEMINI_VISION_MODEL "${model}" failed validation (${detail}). Disabling Gemini Vision OCR tier; running in local-only OCR mode.`,
    );
    return { enabled: false, model, reason: detail };
  } finally {
    clearTimeout(timer);
  }
}

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.bmp':
      return 'image/bmp';
    case '.tif':
    case '.tiff':
      return 'image/tiff';
    default:
      return 'image/png';
  }
}

const FIELD_ITEM_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    value: {
      type: Type.STRING,
      nullable: true,
      description:
        'Extracted field value exactly as stated in the document (normalize Devanagari digits only for numeric/ID fields). Must be null if not explicitly present on this page.',
    },
    confidence: {
      type: Type.NUMBER,
      description: 'Calibrated extraction confidence from 0 to 100 (0 when value is null).',
    },
    sourceSnippet: {
      type: Type.STRING,
      nullable: true,
      description: 'Short verbatim quote (max 140 chars) from the document proving this value.',
    },
    status: {
      type: Type.STRING,
      enum: ['extracted', 'uncertain', 'not_found'],
      description: 'Use not_found when the field is absent from this page.',
    },
  },
  required: ['value', 'confidence', 'sourceSnippet', 'status'],
};

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    verbatimText: {
      type: Type.STRING,
      description:
        'Complete, clean line-by-line bilingual transcription (Hindi Devanagari and English) of all legible printed and handwritten text in the document, ignoring decorative watermark/border noise.',
    },
    detectedLanguage: {
      type: Type.STRING,
      enum: ['eng', 'hin', 'eng+hin'],
    },
    documentCategory: {
      type: Type.STRING,
      description:
        'Type of Indian land document (e.g. Sale Deed / दस्तावेज बैयनामा (विक्रय-पत्र), Khatauni, Form 7/12, Jamabandi, Mutation Extract).',
    },
    ocrConfidence: {
      type: Type.NUMBER,
      description:
        'Honest calibrated 0-100 confidence reflecting how clearly the main document text was read.',
    },
    notes: {
      type: Type.STRING,
      nullable: true,
      description:
        'Brief factual note about document completeness or visual quality (e.g. whether property schedule continues on Page 2, or presence of stamps/signatures).',
    },
    fields: {
      type: Type.OBJECT,
      properties: {
        ownerName: FIELD_ITEM_SCHEMA,
        surveyNumber: FIELD_ITEM_SCHEMA,
        khasraNumber: FIELD_ITEM_SCHEMA,
        khataNumber: FIELD_ITEM_SCHEMA,
        area: FIELD_ITEM_SCHEMA,
        areaUnit: FIELD_ITEM_SCHEMA,
        village: FIELD_ITEM_SCHEMA,
        tehsil: FIELD_ITEM_SCHEMA,
        district: FIELD_ITEM_SCHEMA,
        landType: FIELD_ITEM_SCHEMA,
        ownershipDetails: FIELD_ITEM_SCHEMA,
        mutationNumber: FIELD_ITEM_SCHEMA,
        registrationNumber: FIELD_ITEM_SCHEMA,
      },
      required: [
        'ownerName',
        'surveyNumber',
        'khasraNumber',
        'khataNumber',
        'area',
        'areaUnit',
        'village',
        'tehsil',
        'district',
        'landType',
        'ownershipDetails',
        'mutationNumber',
        'registrationNumber',
      ],
    },
  },
  required: [
    'verbatimText',
    'detectedLanguage',
    'documentCategory',
    'ocrConfidence',
    'notes',
    'fields',
  ],
};

const SYSTEM_INSTRUCTION = `You are BhoomiAI's specialist Indian Land Administration Multimodal OCR & Structured Extraction Engine.
Your job is to accurately transcribe and extract structured land-record fields from Indian revenue and property documents, including low-resolution camera scans, ornate non-judicial stamp papers (ई-स्टाम्प / भारतीय गैर न्यायिक), Sale Deeds (दस्तावेज बैयनामा / विक्रय-पत्र), Khatauni (खतौनी), Form 7/12 (सातबारा), Jamabandi (जमाबंदी), Khasra (खसरा), Patta, and Mutation Registers (नामांतरण).

CRITICAL RULES:
1. HIGH-PRECISION TRANSCRIPTION: Read every legible word in Hindi (Devanagari) and English accurately, ignoring decorative guilloché watermarks, borders, and scanner speckle. Preserve exact names, father's names, dates, rupee valuations, stamp duties, addresses, mobile/ID numbers, rubber seals, and handwritten signatures.
2. ZERO FABRICATION: NEVER guess, infer, or invent any field that is NOT explicitly printed or written on the provided page. If this is Page 1 of a multi-page deed (e.g. "क्रमशः ... पेज 2 पर") and Survey Number, Khasra Number, Khata Number, or Plot Area appear on a subsequent page rather than this page, you MUST return value: null and status: "not_found" for those fields.
3. INDIAN SALE DEED / BAINAMA MAPPING:
   - ownerName: Current land owner / Khatedar, or for a Sale Deed (बैयनामा / विक्रय-पत्र), the Seller / First Party (प्रथम पक्षकार / विक्रेता) with father's name as written (e.g. "हंसराज पुत्र श्री गणेशाराम").
   - village: Village / Mauza / Gram (ग्राम / निवासी गांव) explicitly stated for the owner or land parcel.
   - tehsil: Tehsil / Taluka / Sub-division (तहसील / तालुका) explicitly stated.
   - district: District / Janpad (जिला / जनपद) explicitly stated.
   - ownershipDetails: Tenure rights (e.g. Bhumidhar), or for a Sale Deed / Conveyance, a concise factual summary including deed title, execution date, valuation (मालयती), stamp duty + surcharge, Seller -> Buyer (बहक / द्वितीय पक्षकार) name & father's name, and continuation notice if multi-page.
   - area: Numeric value ONLY (e.g. "2.45") if a plot area is stated; otherwise null.
   - areaUnit: Canonical unit ("Hectare", "Acre", "Bigha", "Guntha", "Biswa", "Are", "Sq. Meter", "Sq. Feet") if stated; otherwise null.
   - landType: Agricultural, Irrigated Agricultural, Unirrigated Agricultural, Residential, Commercial, Industrial, Barren / Wasteland, Forest Land, or Grazing / Pasture ONLY if explicitly stated; otherwise null.
   - registrationNumber / mutationNumber: Extract ONLY if an explicit Registration/Deed/Stamp Serial Number or Mutation Number is clearly legible; otherwise null.
4. HONEST CONFIDENCE CALIBRATION: Set ocrConfidence (0-100) and each extracted field's confidence (0-100) honestly based on visual clarity of the text in the scan. If the printed Devanagari/English body text is clearly readable despite stamp borders or low resolution, reflect that accurately (e.g. 90-97). If a field is partially smudged, mark status "uncertain" with lower confidence.`;

const ALL_FIELD_NAMES: LandFieldName[] = [
  'ownerName',
  'surveyNumber',
  'khasraNumber',
  'khataNumber',
  'area',
  'areaUnit',
  'village',
  'tehsil',
  'district',
  'landType',
  'ownershipDetails',
  'mutationNumber',
  'registrationNumber',
];

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs server-side Gemini Multimodal Vision OCR & structured field extraction.
 * Accepts both the original scan and (optionally) the restored preprocessed image so the
 * vision model sees original color/stamp separation plus upscaled/deskewed clarity.
 */
export async function runGeminiVisionOcr(params: {
  primaryImagePath?: string;
  primaryImageBuffer?: Buffer;
  primaryMimeType?: string;
  secondaryRestoredPath?: string | null;
  secondaryRestoredBuffer?: Buffer | null;
  secondaryMimeType?: string;
  languageHint: 'eng' | 'hin' | 'eng+hin';
  client?: GeminiVisionClientLike;
}): Promise<GeminiVisionOcrResult | null> {
  const model = getConfiguredVisionModel();
  if (!model) return null;

  const apiKey = getConfiguredApiKey();
  const configKey = getConfigKey(apiKey ?? (params.client ? '__mock_client__' : null), model);
  if (!configKey || disabledConfigKey === configKey) {
    return null;
  }

  const ai: GeminiVisionClientLike | null = params.client ?? getGeminiClient();
  if (!ai) return null;

  const primaryBuffer =
    params.primaryImageBuffer ??
    (params.primaryImagePath ? await fs.readFile(params.primaryImagePath) : null);
  if (!primaryBuffer) return null;

  const primaryMime =
    params.primaryMimeType ||
    (params.primaryImagePath ? guessMimeType(params.primaryImagePath) : 'image/png');

  const parts: Array<
    { inlineData: { mimeType: string; data: string } } | { text: string }
  > = [
    {
      inlineData: {
        mimeType: primaryMime,
        data: primaryBuffer.toString('base64'),
      },
    },
  ];

  // Attach restored preprocessed copy if distinct from primary image
  if (params.secondaryRestoredBuffer) {
    if (!params.primaryImageBuffer || !params.secondaryRestoredBuffer.equals(params.primaryImageBuffer)) {
      parts.push({
        inlineData: {
          mimeType: params.secondaryMimeType || 'image/png',
          data: params.secondaryRestoredBuffer.toString('base64'),
        },
      });
    }
  } else if (
    params.secondaryRestoredPath &&
    (!params.primaryImagePath ||
      path.resolve(params.secondaryRestoredPath) !== path.resolve(params.primaryImagePath))
  ) {
    try {
      const restoredBuf = await fs.readFile(params.secondaryRestoredPath);
      parts.push({
        inlineData: {
          mimeType: guessMimeType(params.secondaryRestoredPath),
          data: restoredBuf.toString('base64'),
        },
      });
    } catch {
      // Proceed with primary image alone if restored file is unavailable
    }
  }

  const langLabel =
    params.languageHint === 'hin'
      ? 'Hindi (Devanagari)'
      : params.languageHint === 'eng'
        ? 'English'
        : 'Bilingual Hindi (Devanagari) + English';

  parts.push({
    text: `Analyze this Indian land-record document image${parts.length > 1 ? ' (Image 1 is the original untouched scan; Image 2 is the upscaled/restored grayscale view for fine text legibility)' : ''}. Expected script profile: ${langLabel}. Transcribe all legible text accurately and extract only the structured fields explicitly present on this page.`,
  });

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: { parts },
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA,
        },
      });

      const rawJson = (response.text ?? '').trim();
      if (!rawJson) {
        throw new Error('Gemini Vision returned an empty JSON response.');
      }

      const parsed = JSON.parse(rawJson) as {
        verbatimText?: string;
        detectedLanguage?: 'eng' | 'hin' | 'eng+hin';
        documentCategory?: string;
        ocrConfidence?: number;
        notes?: string | null;
        fields?: Record<
          string,
          {
            value?: string | null;
            confidence?: number;
            sourceSnippet?: string | null;
            status?: 'extracted' | 'uncertain' | 'not_found';
          }
        >;
      };

      const verbatimText = (parsed.verbatimText || '').replace(/\r\n/g, '\n').trim();
      const ocrConfidence = Number(
        Math.max(0, Math.min(100, Number(parsed.ocrConfidence ?? 0))).toFixed(1),
      );
      const detectedLanguage =
        parsed.detectedLanguage === 'eng' ||
        parsed.detectedLanguage === 'hin' ||
        parsed.detectedLanguage === 'eng+hin'
          ? parsed.detectedLanguage
          : params.languageHint;

      const fields: ExtractedFieldDTO[] = ALL_FIELD_NAMES.map((fieldName) => {
        const entry = parsed.fields?.[fieldName];
        const rawVal = typeof entry?.value === 'string' ? entry.value.trim() : '';
        const hasVal =
          rawVal.length > 0 &&
          !/^(?:null|none|n\/a|not\s*found|not\s*available)$/i.test(rawVal);

        if (!hasVal) {
          return {
            fieldName,
            extractedValue: null,
            status: 'not_found',
            confidence: 0,
            sourceSnippet: null,
            extractionMethod: 'not_found',
          };
        }

        const conf = Math.max(
          0,
          Math.min(100, Math.round(Number(entry?.confidence ?? ocrConfidence))),
        );
        const status: 'extracted' | 'uncertain' =
          entry?.status === 'uncertain' || conf < 65 ? 'uncertain' : 'extracted';

        return {
          fieldName,
          extractedValue: rawVal,
          status,
          confidence: conf,
          sourceSnippet:
            typeof entry?.sourceSnippet === 'string' && entry.sourceSnippet.trim()
              ? entry.sourceSnippet.trim().slice(0, 180)
              : null,
          extractionMethod: 'gemini_vision_multimodal',
        };
      });

      return {
        engine: `gemini-vision (${model})`,
        model,
        verbatimText,
        detectedLanguage,
        documentCategory: parsed.documentCategory || 'Indian Land Record',
        ocrConfidence,
        fields,
        notes: parsed.notes ?? null,
      };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        msg.includes('429') ||
        msg.includes('503') ||
        msg.includes('500') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('fetch failed');
      if (isTransient && attempt < 2) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      break;
    }
  }

  console.warn(
    `[BhoomiAI] Warning: Gemini Vision OCR failed for model "${model}" (${sanitizeErrorDetail(lastError, apiKey)}); falling back to local Tesseract OCR.`,
  );
  return null;
}
