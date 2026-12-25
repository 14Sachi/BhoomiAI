import {
  LAND_FIELD_ORDER,
  type DocumentKindHint,
  type ExtractedFieldDTO,
  type LandFieldName,
} from '../types/bhoomi.ts';
import type { LlmExtractionResult } from './llmExtractor.ts';
import { maskSensitiveIds, stripSensitiveIds } from './piiRedaction.ts';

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

export function normalizeDevanagariNumerals(input: string): string {
  return input.replace(/[०-९]/g, (ch) => DEVANAGARI_DIGITS[ch] ?? ch);
}

const AREA_UNIT_NORMALIZATION: Array<{ pattern: RegExp; canonical: string }> = [
  { pattern: /\b(hectares?|hect\.?|ha\.?)\b|हेक्टेयर|हैक्टेयर|हे\./i, canonical: 'Hectare' },
  { pattern: /\b(acres?|ac\.?)\b|एकड़|एकर/i, canonical: 'Acre' },
  { pattern: /\b(bighas?)\b|बीघा|बिघा/i, canonical: 'Bigha' },
  { pattern: /\b(gunthas?|guntas?)\b|गुंठा|गुंठे/i, canonical: 'Guntha' },
  { pattern: /\b(biswas?)\b|बिस्वा/i, canonical: 'Biswa' },
  { pattern: /\b(ares?)\b|एयर|आर/i, canonical: 'Are' },
  { pattern: /\b(sq\.?\s*m(?:eters?|etres?)?|sqm|m2)\b|वर्ग\s*मीटर/i, canonical: 'Sq. Meter' },
  { pattern: /\b(sq\.?\s*f(?:ee)?t|sqft|ft2)\b|वर्ग\s*फुट/i, canonical: 'Sq. Feet' },
];

const LAND_TYPE_NORMALIZATION: Array<{ pattern: RegExp; canonical: string }> = [
  { pattern: /irrigated\s+agri|सिंचित\s*कृषि|सिंचित/i, canonical: 'Irrigated Agricultural' },
  { pattern: /unirrigated|rainfed|असिंचित/i, canonical: 'Unirrigated Agricultural' },
  { pattern: /agri(?:cultural|culture)?|कृषि|खेती|काश्त/i, canonical: 'Agricultural' },
  { pattern: /residential|abadi|आवासीय|आबादी/i, canonical: 'Residential' },
  { pattern: /commercial|व्यावसायिक|वाणिज्यिक/i, canonical: 'Commercial' },
  { pattern: /industrial|औद्योगिक/i, canonical: 'Industrial' },
  { pattern: /barren|wasteland|बंजर|परती/i, canonical: 'Barren / Wasteland' },
  { pattern: /forest|वन\s*भूमि|वन/i, canonical: 'Forest Land' },
  { pattern: /grazing|pasture|चरागाह/i, canonical: 'Grazing / Pasture' },
];

interface FieldLabelDefinition {
  field: LandFieldName;
  method: string;
  labelPatterns: string[];
}

/**
 * Single canonical list of all known English, Hindi, and Marathi field labels.
 * Used both to capture field values and to cut values before the next label on the same line.
 */
const FIELD_LABEL_DEFS: FieldLabelDefinition[] = [
  {
    field: 'ownerName',
    method: 'bilingual_label_pattern',
    labelPatterns: [
      `name\\s*of\\s*(?:the\\s*)?(?:owner|holder|pattadar)`,
      `owner(?:'s)?\\s*name`,
      `land\\s*owner`,
      `khatedar(?:\\s*name)?`,
      `bhumidhar(?:\\s*name)?`,
      `holder(?:'s)?\\s*name`,
      `भूमि\\s*स्वामी(?:\\s*का\\s*नाम)?`,
      `खातेदार(?:\\s*का\\s*नाम)?`,
      `काश्तकार(?:\\s*का\\s*नाम)?`,
      `मालिक(?:\\s*का\\s*नाम)?`,
      `स्वामी\\s*का\\s*नाम`,
    ],
  },
  {
    field: 'surveyNumber',
    method: 'bilingual_label_pattern',
    labelPatterns: [
      `s\\.?\\s*no\\.?\\s*\\/?\\s*survey`,
      `survey\\s*(?:no\\.?|number|num|#)`,
      `gat\\s*(?:no\\.?|number)`,
      `सर्वे\\s*(?:क्रमांक|संख्या|नं\\.?|नंबर)`,
      `गट\\s*(?:क्रमांक|संख्या|नं\\.?)`,
    ],
  },
  {
    field: 'khasraNumber',
    method: 'bilingual_label_pattern',
    labelPatterns: [
      `khasra\\s*(?:no\\.?|number|num|#)`,
      `plot\\s*(?:no\\.?|number)`,
      `खसरा\\s*(?:संख्या|क्रमांक|नं\\.?|नंबर)`,
      `गाटा\\s*(?:संख्या|नं\\.?)`,
    ],
  },
  {
    field: 'khataNumber',
    method: 'bilingual_label_pattern',
    labelPatterns: [
      `khata(?:uni)?\\s*(?:no\\.?|number|num|#)`,
      `khewat\\s*(?:no\\.?|number)`,
      `jamabandi\\s*(?:no\\.?|number)`,
      `account\\s*(?:no\\.?|number)`,
      `खाता\\s*(?:संख्या|क्रमांक|नं\\.?|नंबर)`,
      `खतौनी\\s*(?:संख्या|नं\\.?)`,
      `जमाबंदी\\s*(?:संख्या|नं\\.?)`,
    ],
  },
  {
    field: 'area',
    method: 'bilingual_numeric_pattern',
    labelPatterns: [
      `total\\s*(?:plot\\s*)?area`,
      `plot\\s*area`,
      `land\\s*area`,
      `area`,
      `extent`,
      `कुल\\s*क्षेत्रफल`,
      `क्षेत्रफल`,
      `रकबा`,
    ],
  },
  {
    field: 'areaUnit',
    method: 'unit_label_pattern',
    labelPatterns: [
      `measurement\\s*unit`,
      `area\\s*unit`,
      `unit`,
      `माप\\s*इकाई`,
      `इकाई`,
    ],
  },
  {
    field: 'village',
    method: 'bilingual_label_pattern',
    labelPatterns: [
      `village(?:\\s*name)?`,
      `gram(?:\\s*panchayat)?`,
      `mauza`,
      `mouza`,
      `ग्राम(?:\\s*का\\s*नाम)?`,
      `मौजा`,
      `गांव`,
      `गाँव`,
    ],
  },
  {
    field: 'tehsil',
    method: 'bilingual_label_pattern',
    labelPatterns: [
      `sub[\\-\\s]?division`,
      `tehsil`,
      `tahsil`,
      `taluka`,
      `taluk`,
      `block`,
      `तहसील`,
      `तालुका`,
      `प्रखंड`,
      `अनुमंडल`,
    ],
  },
  {
    field: 'district',
    method: 'bilingual_label_pattern',
    labelPatterns: [
      `district`,
      `dist\\.?`,
      `janpad`,
      `जिला`,
      `जनपद`,
      `ज़िला`,
    ],
  },
  {
    field: 'landType',
    method: 'bilingual_classification_pattern',
    labelPatterns: [
      `land\\s*(?:type|class(?:ification)?|category|use)`,
      `classification`,
      `भूमि\\s*(?:का\\s*)?(?:प्रकार|श्रेणी|किस्म)`,
      `जमीन\\s*का\\s*प्रकार`,
      `किस्म\\s*जमीन`,
    ],
  },
  {
    field: 'ownershipDetails',
    method: 'bilingual_label_pattern',
    labelPatterns: [
      `ownership\\s*(?:details?|type|status|rights?|nature)`,
      `encumbrance(?:s|\\s*(?:details?|status|remarks?))?`,
      `tenure(?:\\s*type)?`,
      `rights?\\s*type`,
      `स्वामित्व\\s*(?:विवरण|प्रकार|स्थिति)`,
      `भार\\s*(?:विवरण|स्थिति)?`,
      `बोजा`,
      `भूमि\\s*अधिकार`,
      `हकदारी`,
    ],
  },
  {
    field: 'mutationNumber',
    method: 'bilingual_label_pattern',
    labelPatterns: [
      `dakhil\\s*kharij\\s*(?:no\\.?|number)?`,
      `mutation\\s*(?:no\\.?|number|id|#)`,
      `ferfar\\s*(?:no\\.?|number)?`,
      `नामांतरण\\s*(?:संख्या|क्रमांक|नं\\.?)`,
      `दाखिल\\s*खारिज\\s*(?:संख्या|नं\\.?)`,
      `फेरफार\\s*(?:क्र\\.?|संख्या)`,
    ],
  },
  {
    field: 'registrationNumber',
    method: 'bilingual_label_pattern',
    labelPatterns: [
      `registration\\s*(?:no\\.?|number|id|#)`,
      `reg\\.?\\s*(?:no\\.?|number)`,
      `deed\\s*(?:no\\.?|number)`,
      `document\\s*(?:no\\.?|number)`,
      `पंजीकरण\\s*(?:संख्या|क्रमांक|नं\\.?)`,
      `निबंधन\\s*(?:संख्या|नं\\.?)`,
      `रजिस्ट्री\\s*(?:संख्या|नं\\.?)`,
    ],
  },
];

// Additional party and sensitive-ID labels so extracted values never run into them
const EXTRA_KNOWN_LABEL_PATTERNS: string[] = [
  `seller`,
  `vendor`,
  `buyer`,
  `purchaser`,
  `vendee`,
  `aadha?ar(?:\\s*(?:no\\.?|number|card|id))?`,
  `uidai`,
  `आधार(?:\\s*(?:संख्या|नं\\.?))?`,
  `pan(?:\\s*(?:no\\.?|number|card|id))?`,
  `पैन(?:\\s*(?:संख्या|नं\\.?))?`,
];

const ALL_KNOWN_LABEL_PATTERNS: string[] = [
  ...FIELD_LABEL_DEFS.flatMap((def) => def.labelPatterns),
  ...EXTRA_KNOWN_LABEL_PATTERNS,
].sort((a, b) => b.length - a.length);

const ALL_KNOWN_LABELS_ALT = ALL_KNOWN_LABEL_PATTERNS.join('|');

// Boundary matching any known label on the same line:
// - 3+ spaces or a tab followed by a known label (with or without trailing separator)
// - 2+ spaces or `,`/`;` followed by a known label and `:`/`-`/`–`/`—`/`=`
// - single+ whitespace followed by a known label and `:`/`=`
const NEXT_LABEL_BOUNDARY_RE = new RegExp(
  `(?:(?: {3,}|\\t+)(?:${ALL_KNOWN_LABELS_ALT})(?:\\s*[:\\-–—=]|(?=\\s|$))|` +
    `(?: {2,}|[,;]\\s*)(?:${ALL_KNOWN_LABELS_ALT})\\s*[:\\-–—=]|` +
    `\\s+(?:${ALL_KNOWN_LABELS_ALT})\\s*[:=])`,
  'i',
);

interface FieldPatternRule {
  field: LandFieldName;
  patterns: RegExp[];
  method: string;
}

const FIELD_RULES: FieldPatternRule[] = FIELD_LABEL_DEFS.map((def) => ({
  field: def.field,
  method: def.method,
  patterns: [
    new RegExp(
      `(?<=^|[\\s,;|(])(?:${def.labelPatterns.join('|')})\\s*[:\\-–—=]+\\s*(.+)`,
      'i',
    ),
  ],
}));

const PLACEHOLDER_MISSING = /^(?:n\/?a|na|none|nil|null|-+|_+|\?+|not\s*available|unknown|उपलब्ध\s*नहीं|लागू\s*नहीं)$/i;

export function cleanCapturedValue(raw: string): string {
  // Trim trailing pipe/double-tab segments that belong to another column on the same line
  let cleaned = raw.split(/\s*\|\s*|\t{2,}/)[0] ?? '';
  // Cut at the next known label on the same line (including 3+ spaces or tab before a known label)
  const boundaryMatch = cleaned.match(NEXT_LABEL_BOUNDARY_RE);
  if (boundaryMatch && boundaryMatch.index !== undefined) {
    cleaned = cleaned.slice(0, boundaryMatch.index);
  }
  // Never keep Aadhaar/PAN numbers inside extracted field values
  cleaned = stripSensitiveIds(cleaned) ?? '';
  // Collapse internal whitespace to single spaces
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  // Trim surrounding stray punctuation while preserving internal colons/slashes/decimals
  cleaned = cleaned.replace(/^[\s,;:.\-–—]+|[\s,;:–—-]+$/g, '').trim();
  return cleaned;
}

const ENGLISH_HONORIFIC_PREFIX_RE = /^(?:(?:Smt|Sri|Shri|Mr|Mrs|Ms|Dr|M\/s)\.?\s+)+/i;
const ENGLISH_RELATION_START_RE =
  /\b(?:S\/[Oo]|D\/[Oo]|W\/[Oo]|C\/[Oo]|son\s+of|daughter\s+of|wife\s+of|care\s+of)\b/i;

/**
 * Strips leading English honorifics (Smt, Sri, Shri, Mr, Mrs, Ms, Dr, M/s) and
 * splits trailing relation clauses (S/o, D/o, W/o, C/o, son/daughter/wife/care of)
 * into a separate relation string. Non-English relation forms (e.g. Hindi पुत्र) are preserved.
 */
export function splitHonorificAndRelation(raw: string): {
  name: string;
  relation: string | null;
} {
  const sanitized = (stripSensitiveIds(raw) ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:.\-–—]+|[\s,;:–—-]+$/g, '')
    .trim();
  if (!sanitized) return { name: '', relation: null };

  const withoutHonorific = sanitized.replace(ENGLISH_HONORIFIC_PREFIX_RE, '').trim();
  const relMatch = withoutHonorific.match(ENGLISH_RELATION_START_RE);
  if (relMatch && relMatch.index !== undefined && relMatch.index > 0) {
    const cleanName = withoutHonorific
      .slice(0, relMatch.index)
      .replace(/[\s,;:.\-–—]+$/, '')
      .trim();
    const cleanRelation = withoutHonorific
      .slice(relMatch.index)
      .replace(/[\s,;:–—-]+$/, '')
      .trim();
    if (cleanName.length >= 2) {
      return {
        name: cleanName,
        relation: cleanRelation.length > 0 ? cleanRelation : null,
      };
    }
  }

  return { name: withoutHonorific, relation: null };
}

function detectAreaUnit(text: string): string | null {
  for (const rule of AREA_UNIT_NORMALIZATION) {
    if (rule.pattern.test(text)) {
      return rule.canonical;
    }
  }
  return null;
}

function normalizeLandType(raw: string): string {
  for (const rule of LAND_TYPE_NORMALIZATION) {
    if (rule.pattern.test(raw)) {
      return rule.canonical;
    }
  }
  return raw;
}

export interface ExtractionSummary {
  fields: ExtractedFieldDTO[];
  ownerRelation: string | null;
  buyerName: string | null;
  buyerField: ExtractedFieldDTO | null;
  usedLlm?: boolean;
  llmModel?: string | null;
  llmFallbackReason?: string | null;
  llmGroundingRejectedCount?: number;
  structured: {
    ownerName: string | null;
    ownerRelation: string | null;
    buyerName: string | null;
    surveyNumber: string | null;
    khasraNumber: string | null;
    khataNumber: string | null;
    area: number | null;
    areaRaw: string | null;
    areaUnit: string | null;
    village: string | null;
    tehsil: string | null;
    district: string | null;
    landType: string | null;
    ownershipDetails: string | null;
    mutationNumber: string | null;
    registrationNumber: string | null;
  };
}

const ENGLISH_DEED_SIGNAL_RE =
  /\b(?:absolute\s+sale\s+deed|sale\s+deed|conveyance\s+deed|hereinafter\s+(?:called|referred\s+to\s+as)\s+(?:the\s+)?["'“”]?(?:seller|vendor|buyer|purchaser|vendee|executant|claimant|transferor|transferee)["'“”]?|in\s+favou?r\s+of|seller|vendor|purchaser|buyer|vendee)\b/i;

const HONORIFIC_PARTY_RE =
  /((?:Smt|Sri|Shri|Mr|Mrs|Ms|Dr|M\/s)\.?\s+[A-Za-z][A-Za-z'./ ]{1,120}?)(?=\s*(?:,|;|\baged?\b|\badult\b|\bR\/[Oo]\b|\bresiding\b|\bresident\b|\bhereinafter\b|\bin\s+favou?r\b|\boccupation\b|\bpan\b|\baadh?aa?r\b|\buidai\b|\bhereby\b|\band\s+(?:Smt|Sri|Shri|Mr|Mrs|Ms|Dr|M\/s)\b|(?<=[A-Za-z]{2})\.(?=\s+(?:the|this|that|schedule|hereinafter|in|aged|age|occupation|residing|resident|r\/o|pan|aadha?ar|hereby)\b|\s*$)|$))/gi;

const PARTY_RELATION_RE =
  /\b(?:S\/[Oo]|D\/[Oo]|W\/[Oo]|C\/[Oo]|son\s+of|daughter\s+of|wife\s+of|care\s+of)\b/i;

interface ParsedPartyCandidate {
  value: string;
  relation: string | null;
  snippet: string;
}

function cleanPartyName(raw: string): string {
  return (stripSensitiveIds(raw) ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[,;:\-–—]+$/, '')
    .trim();
}

function findEnglishPartyCandidate(
  segment: string,
  requireRelationIfNoRole: boolean,
): ParsedPartyCandidate | null {
  const normalized = segment.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  HONORIFIC_PARTY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HONORIFIC_PARTY_RE.exec(normalized)) !== null) {
    const rawCandidate = cleanPartyName(match[1]);
    if (rawCandidate.length < 4) continue;
    if (
      requireRelationIfNoRole &&
      !PARTY_RELATION_RE.test(rawCandidate) &&
      !/^M\/s\.?\s+/i.test(rawCandidate)
    ) {
      continue;
    }
    const { name, relation } = splitHonorificAndRelation(rawCandidate);
    if (name.length < 2) continue;
    const rawSnippet = normalized
      .slice(
        Math.max(0, match.index - 12),
        Math.min(normalized.length, match.index + rawCandidate.length + 32),
      )
      .trim()
      .slice(0, 180);
    return {
      value: name,
      relation,
      snippet: maskSensitiveIds(rawSnippet),
    };
  }
  return null;
}

function extractEnglishDeedParties(
  rawText: string,
  isSaleDeedHint: boolean,
): {
  seller: ParsedPartyCandidate | null;
  buyer: ParsedPartyCandidate | null;
} {
  const collapsed = rawText.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ');
  if (!isSaleDeedHint && !ENGLISH_DEED_SIGNAL_RE.test(collapsed)) {
    return { seller: null, buyer: null };
  }

  const flat = collapsed.replace(/\n+/g, ' ');
  const favourSplit = flat.split(/\bin\s+favou?r\s+of\b/i);

  let seller: ParsedPartyCandidate | null = null;
  let buyer: ParsedPartyCandidate | null = null;

  if (favourSplit.length >= 2) {
    const beforeFavour = favourSplit[0];
    const afterFavour = favourSplit.slice(1).join(' in favour of ');

    // Prefer a clause explicitly labelled SELLER/VENDOR before "in favour of" (allows dots in initials and quotes around "SELLER")
    const sellerClauseMatch = beforeFavour.match(
      /([\s\S]{0,420}?hereinafter\s+(?:called|referred\s+to\s+as)\s+(?:the\s+)?["'“”]?(?:seller|vendor|executant|transferor|first\s+party)["'“”]?)/i,
    );
    if (sellerClauseMatch) {
      seller = findEnglishPartyCandidate(sellerClauseMatch[1], false);
    }
    if (!seller) {
      seller = findEnglishPartyCandidate(beforeFavour, true);
    }

    // Prefer a party right after "in favour of"
    const buyerAnchor = afterFavour.slice(0, 360);
    buyer =
      findEnglishPartyCandidate(buyerAnchor, true) ?? findEnglishPartyCandidate(buyerAnchor, false);
  }

  // Fallback role-anchored patterns when "in favour of" is missing or reordered
  if (!seller) {
    const sellerRoleMatch = flat.match(
      /((?:Smt|Sri|Shri|Mr|Mrs|Ms|Dr|M\/s)\.?[\s\S]{3,320}?)hereinafter\s+(?:called|referred\s+to\s+as)\s+(?:the\s+)?["'“”]?(?:seller|vendor|executant|transferor|first\s+party)["'“”]?/i,
    );
    if (sellerRoleMatch) {
      seller = findEnglishPartyCandidate(sellerRoleMatch[1], false);
    }
  }
  if (!buyer) {
    const buyerRoleMatch = flat.match(
      /((?:Smt|Sri|Shri|Mr|Mrs|Ms|Dr|M\/s)\.?[\s\S]{3,320}?)hereinafter\s+(?:called|referred\s+to\s+as)\s+(?:the\s+)?["'“”]?(?:buyer|purchaser|vendee|claimant|transferee|second\s+party)["'“”]?/i,
    );
    if (buyerRoleMatch) {
      buyer = findEnglishPartyCandidate(buyerRoleMatch[1], false);
    }
  }

  // Also check sections introduced by "PURCHASER" or "VENDEE"
  if (!buyer) {
    const purchaserBlock = flat.match(/\b(?:purchaser|vendee)\b\s*[:\-–—]?\s*([\s\S]{3,280})/i);
    if (purchaserBlock) {
      buyer =
        findEnglishPartyCandidate(purchaserBlock[1], true) ??
        findEnglishPartyCandidate(purchaserBlock[1], false);
    }
  }

  // Also check explicit "Seller:" / "Vendor:" / "Buyer:" / "Purchaser:" / "Vendee:" labels
  if (!seller) {
    const labelSeller = collapsed.match(/\b(?:seller|vendor)\s*[:\-–—]\s*([^\n,;]{3,140})/i);
    if (labelSeller && labelSeller[1] && !PLACEHOLDER_MISSING.test(labelSeller[1].trim())) {
      const cleaned = cleanPartyName(labelSeller[1]);
      const { name, relation } = splitHonorificAndRelation(cleaned);
      if (name.length >= 2) {
        seller = {
          value: name,
          relation,
          snippet: maskSensitiveIds(labelSeller[0].trim().slice(0, 180)),
        };
      }
    }
  }
  if (!buyer) {
    const labelBuyer = collapsed.match(/\b(?:buyer|purchaser|vendee)\s*[:\-–—]\s*([^\n,;]{3,140})/i);
    if (labelBuyer && labelBuyer[1] && !PLACEHOLDER_MISSING.test(labelBuyer[1].trim())) {
      const cleaned = cleanPartyName(labelBuyer[1]);
      const { name, relation } = splitHonorificAndRelation(cleaned);
      if (name.length >= 2) {
        buyer = {
          value: name,
          relation,
          snippet: maskSensitiveIds(labelBuyer[0].trim().slice(0, 180)),
        };
      }
    }
  }

  // Avoid assigning identical party to both seller and buyer
  if (seller && buyer && seller.value.toLowerCase() === buyer.value.toLowerCase()) {
    buyer = null;
  }

  return { seller, buyer };
}

/**
 * Bilingual (Hindi + English) deterministic land-record field extraction engine.
 * Never fabricates missing fields: absent values are returned as `not_found`.
 */
export function extractLandRecordFields(
  rawText: string,
  ocrMeanConfidence: number,
  options?: { documentKind?: DocumentKindHint },
): ExtractionSummary {
  const safeOcrConf = Math.max(0, Math.min(100, Number.isFinite(ocrMeanConfidence) ? ocrMeanConfidence : 0));
  const isSaleDeedHint = options?.documentKind === 'sale_deed';
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const matchedMap = new Map<LandFieldName, ExtractedFieldDTO>();
  let ownerRelation: string | null = null;
  let buyerField: ExtractedFieldDTO | null = null;

  // Pass 1: Line-by-line bilingual key-value extraction
  for (const rule of FIELD_RULES) {
    for (const line of lines) {
      // Handle multi-field lines separated by `|` or `;`
      const segments = line.split(/\s*\|\s*/);
      let found = false;

      for (const segment of segments) {
        for (const pattern of rule.patterns) {
          const m = segment.match(pattern);
          if (m && m[1]) {
            const rawCaptured = cleanCapturedValue(m[1]);
            if (!rawCaptured || PLACEHOLDER_MISSING.test(rawCaptured)) {
              continue;
            }

            let finalValue = rawCaptured;
            let fieldConfidence = Math.min(99, Math.round(safeOcrConf * 0.96 + 2));
            let status: 'extracted' | 'uncertain' = fieldConfidence >= 65 ? 'extracted' : 'uncertain';

            if (
              rule.field === 'surveyNumber' ||
              rule.field === 'khasraNumber' ||
              rule.field === 'khataNumber' ||
              rule.field === 'mutationNumber' ||
              rule.field === 'registrationNumber'
            ) {
              finalValue = normalizeDevanagariNumerals(rawCaptured);
            } else if (rule.field === 'ownerName') {
              const split = splitHonorificAndRelation(rawCaptured);
              finalValue = split.name;
              if (split.relation && !ownerRelation) {
                ownerRelation = split.relation;
              }
              if (!finalValue) {
                continue;
              }
            } else if (rule.field === 'landType') {
              finalValue = normalizeLandType(rawCaptured);
            } else if (rule.field === 'areaUnit') {
              finalValue = detectAreaUnit(rawCaptured) ?? rawCaptured;
            } else if (rule.field === 'area') {
              const norm = normalizeDevanagariNumerals(rawCaptured);
              // Require either end-of-string or whitespace after the numeric token so malformed
              // tokens like "4.5?" or "4.5x" are preserved for the validation engine to reject.
              const numMatch = norm.match(/^([+-]?\d+(?:[.,]\d+)?)(?:\s+(.*))?$/);
              if (numMatch) {
                finalValue = numMatch[1].replace(',', '.');
                const trailingUnit = detectAreaUnit(numMatch[2] || '');
                if (trailingUnit && !matchedMap.has('areaUnit')) {
                  matchedMap.set('areaUnit', {
                    fieldName: 'areaUnit',
                    extractedValue: trailingUnit,
                    status: fieldConfidence >= 65 ? 'extracted' : 'uncertain',
                    confidence: fieldConfidence,
                    sourceSnippet: maskSensitiveIds(segment.slice(0, 180)),
                    extractionMethod: 'area_inline_unit_parser',
                  });
                }
              } else {
                // Keep malformed raw text so the validation engine catches it explicitly
                finalValue = norm;
                fieldConfidence = Math.min(fieldConfidence, 52);
                status = 'uncertain';
              }
            }

            // Flag very short or noisy values as uncertain
            if (finalValue.length < 2 && rule.field === 'ownerName') {
              fieldConfidence = Math.min(fieldConfidence, 45);
              status = 'uncertain';
            }

            matchedMap.set(rule.field, {
              fieldName: rule.field,
              extractedValue: finalValue,
              status,
              confidence: fieldConfidence,
              sourceSnippet: maskSensitiveIds(segment.slice(0, 180)),
              extractionMethod: rule.method,
            });
            found = true;
            break;
          }
        }
        if (found) break;
      }
      if (found) break;
    }
  }

  // Pass 2: Narrative Hindi legal deed prose fallback (e.g., Rajasthan/UP Sale Deed / दस्तावेज बैयनामा / विक्रय-पत्र)
  const fullNormalized = normalizeDevanagariNumerals(rawText.replace(/\r\n/g, '\n'));
  const proseConf = Math.min(96, Math.round(safeOcrConf * 0.94 + 2));
  const proseStatus: 'extracted' | 'uncertain' = proseConf >= 65 ? 'extracted' : 'uncertain';

  if (!matchedMap.has('ownerName')) {
    const sellerMatch = fullNormalized.match(
      /(?:दिनांक\s*[\d./-]+\s*को\s+|विक्रेता\s*[:\-–]?\s*)([^\n,।]{3,80}?(?:पुत्र|पुत्री|पत्नी|विधवा)\s*(?:श्री|स्वर्गीय|स्व\.)?\s*[^\n,।]{2,50}?)(?=\s+(?:उम्र|आयु|जाति|निवासी|साकिन|कौम)|[,।\n])/,
    );
    if (sellerMatch && sellerMatch[1]) {
      const val = cleanCapturedValue(sellerMatch[1]);
      if (val.length >= 4) {
        matchedMap.set('ownerName', {
          fieldName: 'ownerName',
          extractedValue: val,
          status: proseStatus,
          confidence: proseConf,
          sourceSnippet: sellerMatch[0].trim().slice(0, 180),
          extractionMethod: 'hindi_legal_prose_parser',
        });
      }
    }
  }

  if (!matchedMap.has('village')) {
    const villageProse = fullNormalized.match(
      /(?:निवासी|साकिन)\s+([^\s,।\n]{2,40}(?:\s+[^\s,।\n]{2,30})?)\s+(?=तहसील|तालुका)/,
    );
    if (villageProse && villageProse[1]) {
      matchedMap.set('village', {
        fieldName: 'village',
        extractedValue: cleanCapturedValue(villageProse[1]),
        status: proseStatus,
        confidence: proseConf,
        sourceSnippet: villageProse[0].trim().slice(0, 180),
        extractionMethod: 'hindi_legal_prose_parser',
      });
    }
  }

  if (!matchedMap.has('tehsil')) {
    const tehsilProse = fullNormalized.match(
      /(?:तहसील|तालुका)\s+([^\s,।\n]{2,40})\s+(?=जिला|जनपद|ज़िला)/,
    );
    if (tehsilProse && tehsilProse[1]) {
      matchedMap.set('tehsil', {
        fieldName: 'tehsil',
        extractedValue: cleanCapturedValue(tehsilProse[1]),
        status: proseStatus,
        confidence: proseConf,
        sourceSnippet: tehsilProse[0].trim().slice(0, 180),
        extractionMethod: 'hindi_legal_prose_parser',
      });
    }
  }

  if (!matchedMap.has('district')) {
    const distProse = fullNormalized.match(
      /(?:जिला|जनपद|ज़िला)\s+([^\s,।()\n]{2,45})/,
    );
    if (distProse && distProse[1]) {
      matchedMap.set('district', {
        fieldName: 'district',
        extractedValue: cleanCapturedValue(distProse[1]),
        status: proseStatus,
        confidence: proseConf,
        sourceSnippet: distProse[0].trim().slice(0, 180),
        extractionMethod: 'hindi_legal_prose_parser',
      });
    }
  }

  if (!matchedMap.has('ownershipDetails')) {
    const deedMatch = fullNormalized.match(
      /(दस्तावेज\s*बैय?नामा(?:\s*\(विक्रय[\-\s]?पत्र\))?|विक्रय[\-\s]?पत्र|बैयनामा)/,
    );
    if (deedMatch) {
      const malyati = fullNormalized.match(/मालयती\s*[:\-–—]?\s*([\d,]+)/);
      const buyer = fullNormalized.match(/बहक\s+([^\n,।]{3,80}?(?:पुत्र|पुत्री|पत्नी)\s*(?:श्री)?\s*[^\n,।]{2,45}?)(?=\s+(?:उम्र|आयु|जाति|निवासी)|[,।\n])/);
      const parts = [deedMatch[1].trim()];
      if (malyati?.[1]) parts.push(`मालयती रु. ${malyati[1]}/-`);
      if (buyer?.[1]) {
        const cleanedBuyer = buyer[1].trim();
        parts.push(`क्रेता (बहक): ${cleanedBuyer}`);
        if (!buyerField) {
          buyerField = {
            fieldName: 'buyerName',
            extractedValue: cleanedBuyer,
            status: proseStatus,
            confidence: proseConf,
            sourceSnippet: buyer[0].trim().slice(0, 180),
            extractionMethod: 'hindi_legal_prose_parser',
          };
        }
      }
      matchedMap.set('ownershipDetails', {
        fieldName: 'ownershipDetails',
        extractedValue: parts.join('; '),
        status: proseStatus,
        confidence: proseConf,
        sourceSnippet: deedMatch[0].slice(0, 180),
        extractionMethod: 'hindi_legal_prose_parser',
      });
    }
  }

  // Pass 2b: Narrative English legal deed prose fallback (e.g., Absolute Sale Deed)
  // Do NOT guess village, tehsil, or district from address text; leave them not_found unless explicitly labeled.
  const engParties = extractEnglishDeedParties(rawText, isSaleDeedHint);
  if (!matchedMap.has('ownerName') && engParties.seller) {
    matchedMap.set('ownerName', {
      fieldName: 'ownerName',
      extractedValue: engParties.seller.value,
      status: proseStatus,
      confidence: proseConf,
      sourceSnippet: engParties.seller.snippet,
      extractionMethod: 'english_legal_prose_parser',
    });
    if (!ownerRelation && engParties.seller.relation) {
      ownerRelation = engParties.seller.relation;
    }
  }
  if (!buyerField && engParties.buyer) {
    buyerField = {
      fieldName: 'buyerName',
      extractedValue: engParties.buyer.value,
      status: proseStatus,
      confidence: proseConf,
      sourceSnippet: engParties.buyer.snippet,
      extractionMethod: 'english_legal_prose_parser',
    };
  }

  // Pass 3: Infer areaUnit from full text near area if area was found without explicit unit
  if (matchedMap.has('area') && !matchedMap.has('areaUnit')) {
    const areaSnippet = matchedMap.get('area')?.sourceSnippet ?? '';
    const unitFromSnippet = detectAreaUnit(areaSnippet);
    if (unitFromSnippet) {
      const conf = Math.max(50, Math.round(safeOcrConf * 0.9));
      matchedMap.set('areaUnit', {
        fieldName: 'areaUnit',
        extractedValue: unitFromSnippet,
        status: conf >= 65 ? 'extracted' : 'uncertain',
        confidence: conf,
        sourceSnippet: areaSnippet,
        extractionMethod: 'area_snippet_unit_inference',
      });
    }
  }

  return buildExtractionSummary(matchedMap, ownerRelation, buyerField);
}

function buildExtractionSummary(
  matchedMap: Map<LandFieldName, ExtractedFieldDTO>,
  ownerRelation: string | null = null,
  buyerField: ExtractedFieldDTO | null = null,
): ExtractionSummary {
  const fields: ExtractedFieldDTO[] = LAND_FIELD_ORDER.map((fieldName) => {
    const existing = matchedMap.get(fieldName);
    if (existing) return existing;
    return {
      fieldName,
      extractedValue: null,
      status: 'not_found',
      confidence: 0,
      sourceSnippet: null,
      extractionMethod: 'not_found',
    };
  });

  const getVal = (name: LandFieldName): string | null =>
    matchedMap.get(name)?.extractedValue ?? null;

  const areaRaw = getVal('area');
  let parsedArea: number | null = null;
  if (areaRaw !== null) {
    const strictNum = /^[+-]?\d+(?:\.\d+)?$/.test(areaRaw.trim()) ? Number(areaRaw.trim()) : Number.NaN;
    if (Number.isFinite(strictNum)) {
      parsedArea = strictNum;
    }
  }

  return {
    fields,
    ownerRelation,
    buyerName: buyerField?.extractedValue ?? null,
    buyerField,
    structured: {
      ownerName: getVal('ownerName'),
      ownerRelation,
      buyerName: buyerField?.extractedValue ?? null,
      surveyNumber: getVal('surveyNumber'),
      khasraNumber: getVal('khasraNumber'),
      khataNumber: getVal('khataNumber'),
      area: parsedArea,
      areaRaw,
      areaUnit: getVal('areaUnit'),
      village: getVal('village'),
      tehsil: getVal('tehsil'),
      district: getVal('district'),
      landType: getVal('landType'),
      ownershipDetails: getVal('ownershipDetails'),
      mutationNumber: getVal('mutationNumber'),
      registrationNumber: getVal('registrationNumber'),
    },
  };
}

/**
 * Merges deterministic bilingual extraction with Gemini Multimodal Vision structured fields.
 * Applies the same strict numeric area parsing, Devanagari numeral normalization, and canonical
 * unit/land-type mapping so downstream validation and duplicate detection stay 100% deterministic.
 */
export function mergeWithVisionExtraction(
  deterministic: ExtractionSummary,
  visionFields: ExtractedFieldDTO[] | null | undefined,
): ExtractionSummary {
  if (!visionFields || visionFields.length === 0) {
    return deterministic;
  }

  const merged = new Map<LandFieldName, ExtractedFieldDTO>();
  let ownerRelation: string | null = deterministic.ownerRelation ?? null;
  let buyerField: ExtractedFieldDTO | null = deterministic.buyerField ?? null;
  for (const field of deterministic.fields) {
    if (field.fieldName === 'buyerName') continue;
    if (field.status !== 'not_found' && field.extractedValue) {
      merged.set(field.fieldName, field);
    }
  }

  for (const vf of visionFields) {
    if (vf.status === 'not_found' || !vf.extractedValue) continue;
    const rawVal = cleanCapturedValue(vf.extractedValue);
    if (!rawVal || PLACEHOLDER_MISSING.test(rawVal)) continue;

    if (vf.fieldName === 'buyerName') {
      const { name: cleanBuyer } = splitHonorificAndRelation(rawVal);
      if (!cleanBuyer) continue;
      const confidence = Math.max(0, Math.min(99, Math.round(vf.confidence)));
      const status: 'extracted' | 'uncertain' = vf.status === 'uncertain' ? 'uncertain' : 'extracted';
      if (!buyerField || confidence > buyerField.confidence + 4) {
        buyerField = {
          fieldName: 'buyerName',
          extractedValue: cleanBuyer,
          status,
          confidence,
          sourceSnippet: vf.sourceSnippet ? maskSensitiveIds(vf.sourceSnippet) : null,
          extractionMethod: vf.extractionMethod || 'gemini_vision_multimodal',
        };
      }
      continue;
    }

    let normalizedVal = rawVal;
    let candidateRelation: string | null = null;
    let status: 'extracted' | 'uncertain' = vf.status === 'uncertain' ? 'uncertain' : 'extracted';
    let confidence = Math.max(0, Math.min(99, Math.round(vf.confidence)));

    if (vf.fieldName === 'ownerName') {
      const split = splitHonorificAndRelation(rawVal);
      normalizedVal = split.name;
      candidateRelation = split.relation;
      if (!normalizedVal) continue;
    } else if (
      vf.fieldName === 'surveyNumber' ||
      vf.fieldName === 'khasraNumber' ||
      vf.fieldName === 'khataNumber' ||
      vf.fieldName === 'mutationNumber' ||
      vf.fieldName === 'registrationNumber'
    ) {
      normalizedVal = normalizeDevanagariNumerals(rawVal);
    } else if (vf.fieldName === 'landType') {
      normalizedVal = normalizeLandType(rawVal);
    } else if (vf.fieldName === 'areaUnit') {
      normalizedVal = detectAreaUnit(rawVal) ?? rawVal;
    } else if (vf.fieldName === 'area') {
      const norm = normalizeDevanagariNumerals(rawVal);
      const numMatch = norm.match(/^([+-]?\d+(?:[.,]\d+)?)(?:\s+(.*))?$/);
      if (numMatch) {
        normalizedVal = numMatch[1].replace(',', '.');
        const trailingUnit = detectAreaUnit(numMatch[2] || '');
        if (trailingUnit && !merged.has('areaUnit')) {
          merged.set('areaUnit', {
            fieldName: 'areaUnit',
            extractedValue: trailingUnit,
            status,
            confidence,
            sourceSnippet: vf.sourceSnippet ? maskSensitiveIds(vf.sourceSnippet) : null,
            extractionMethod: 'gemini_vision_multimodal',
          });
        }
      } else {
        normalizedVal = norm;
        confidence = Math.min(confidence, 52);
        status = 'uncertain';
      }
    }

    const existing = merged.get(vf.fieldName);
    // Prefer Vision field when deterministic didn't find it OR when Vision produced richer/higher-confidence structured prose extraction
    if (
      !existing ||
      existing.extractionMethod === 'hindi_legal_prose_parser' ||
      existing.extractionMethod === 'english_legal_prose_parser' ||
      confidence > existing.confidence + 4
    ) {
      merged.set(vf.fieldName, {
        fieldName: vf.fieldName,
        extractedValue: normalizedVal,
        status,
        confidence,
        sourceSnippet: vf.sourceSnippet ? maskSensitiveIds(vf.sourceSnippet) : null,
        extractionMethod: vf.extractionMethod || 'gemini_vision_multimodal',
      });
      if (vf.fieldName === 'ownerName' && candidateRelation) {
        ownerRelation = candidateRelation;
      }
    }
  }

  return buildExtractionSummary(merged, ownerRelation, buyerField);
}

/**
 * Merges deterministic/rule-based extraction with grounded local LLM extraction.
 * Rule-based values ALWAYS win on conflict; LLM values only fill missing gaps
 * and carry `source: 'llm'` plus verbatim character offsets (`evidenceStart`/`evidenceEnd`).
 */
export function mergeWithLlmExtraction(
  deterministic: ExtractionSummary,
  llmResult: LlmExtractionResult | null | undefined,
): ExtractionSummary {
  if (!llmResult) {
    return deterministic;
  }

  if (!llmResult.ok) {
    return {
      ...deterministic,
      usedLlm: false,
      llmModel: llmResult.model,
      llmFallbackReason: llmResult.failureReason,
      llmGroundingRejectedCount: llmResult.groundingRejectedCount,
    };
  }

  const merged = new Map<LandFieldName, ExtractedFieldDTO>();
  let ownerRelation: string | null = deterministic.ownerRelation ?? null;
  let buyerField: ExtractedFieldDTO | null = deterministic.buyerField ?? null;
  let filledByLlm = 0;

  for (const field of deterministic.fields) {
    if (field.fieldName === 'buyerName') continue;
    if (field.status !== 'not_found' && field.extractedValue) {
      merged.set(field.fieldName, {
        ...field,
        source: field.source ?? (field.extractionMethod === 'gemini_vision_multimodal' ? 'vision' : 'rules'),
      });
    }
  }

  for (const fieldName of LAND_FIELD_ORDER) {
    // Rule-based value always wins on conflict
    if (merged.has(fieldName)) continue;

    const llmField = llmResult.fields[fieldName];
    if (!llmField || llmField.status === 'not_found' || !llmField.extractedValue) {
      continue;
    }

    const rawVal = cleanCapturedValue(llmField.extractedValue);
    if (!rawVal || PLACEHOLDER_MISSING.test(rawVal)) continue;

    let normalizedVal = rawVal;
    let status: 'extracted' | 'uncertain' = 'extracted';
    let confidence = Math.min(72, Math.max(0, Math.round(llmField.confidence)));

    if (fieldName === 'ownerName') {
      const split = splitHonorificAndRelation(rawVal);
      normalizedVal = split.name;
      if (!ownerRelation && split.relation) {
        ownerRelation = split.relation;
      }
      if (!normalizedVal) continue;
    } else if (
      fieldName === 'surveyNumber' ||
      fieldName === 'khasraNumber' ||
      fieldName === 'khataNumber' ||
      fieldName === 'mutationNumber' ||
      fieldName === 'registrationNumber'
    ) {
      normalizedVal = normalizeDevanagariNumerals(rawVal);
    } else if (fieldName === 'landType') {
      normalizedVal = normalizeLandType(rawVal);
    } else if (fieldName === 'areaUnit') {
      normalizedVal = detectAreaUnit(rawVal) ?? rawVal;
    } else if (fieldName === 'area') {
      const norm = normalizeDevanagariNumerals(rawVal);
      const numMatch = norm.match(/^([+-]?\d+(?:[.,]\d+)?)(?:\s+(.*))?$/);
      if (numMatch) {
        normalizedVal = numMatch[1].replace(',', '.');
      } else {
        normalizedVal = norm;
        confidence = Math.min(confidence, 52);
        status = 'uncertain';
      }
    }

    merged.set(fieldName, {
      fieldName,
      extractedValue: normalizedVal,
      status,
      confidence,
      sourceSnippet: llmField.sourceSnippet ? maskSensitiveIds(llmField.sourceSnippet) : null,
      extractionMethod: 'ollama_llm',
      source: 'llm',
      evidenceStart: llmField.evidenceStart ?? null,
      evidenceEnd: llmField.evidenceEnd ?? null,
    });
    filledByLlm += 1;
  }

  if (!ownerRelation && llmResult.ownerRelation) {
    const cleanRel = cleanCapturedValue(llmResult.ownerRelation);
    if (cleanRel && !PLACEHOLDER_MISSING.test(cleanRel)) {
      ownerRelation = cleanRel;
      filledByLlm += 1;
    }
  }

  if (
    (!buyerField || buyerField.status === 'not_found' || !buyerField.extractedValue) &&
    llmResult.buyerField &&
    llmResult.buyerField.status !== 'not_found' &&
    llmResult.buyerField.extractedValue
  ) {
    const { name: cleanBuyer } = splitHonorificAndRelation(
      cleanCapturedValue(llmResult.buyerField.extractedValue),
    );
    if (cleanBuyer) {
      buyerField = {
        fieldName: 'buyerName',
        extractedValue: cleanBuyer,
        status: 'extracted',
        confidence: Math.min(72, Math.max(0, Math.round(llmResult.buyerField.confidence))),
        sourceSnippet: llmResult.buyerField.sourceSnippet
          ? maskSensitiveIds(llmResult.buyerField.sourceSnippet)
          : null,
        extractionMethod: 'ollama_llm',
        source: 'llm',
        evidenceStart: llmResult.buyerField.evidenceStart ?? null,
        evidenceEnd: llmResult.buyerField.evidenceEnd ?? null,
      };
      filledByLlm += 1;
    }
  }

  const summary = buildExtractionSummary(merged, ownerRelation, buyerField);
  return {
    ...summary,
    usedLlm: filledByLlm > 0,
    llmModel: llmResult.model,
    llmFallbackReason: null,
    llmGroundingRejectedCount: llmResult.groundingRejectedCount,
  };
}


