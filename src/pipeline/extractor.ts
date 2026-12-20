import {
  LAND_FIELD_ORDER,
  type ExtractedFieldDTO,
  type LandFieldName,
} from '../types/bhoomi.ts';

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

interface FieldPatternRule {
  field: LandFieldName;
  patterns: RegExp[];
  method: string;
}

const FIELD_RULES: FieldPatternRule[] = [
  {
    field: 'ownerName',
    method: 'bilingual_label_pattern',
    patterns: [
      /(?:owner(?:'s)?\s*name|land\s*owner|khatedar(?:\s*name)?|bhumidhar(?:\s*name)?|holder(?:'s)?\s*name|name\s*of\s*(?:the\s*)?(?:owner|holder|pattadar)|भूमि\s*स्वामी(?:\s*का\s*नाम)?|खातेदार(?:\s*का\s*नाम)?|काश्तकार(?:\s*का\s*नाम)?|मालिक(?:\s*का\s*नाम)?|स्वामी\s*का\s*नाम)\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'surveyNumber',
    method: 'bilingual_label_pattern',
    patterns: [
      /(?:survey\s*(?:no\.?|number|num|#)|gat\s*(?:no\.?|number)|s\.?\s*no\.?\s*\/?\s*survey|सर्वे\s*(?:क्रमांक|संख्या|नं\.?|नंबर)|गट\s*(?:क्रमांक|संख्या|नं\.?))\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'khasraNumber',
    method: 'bilingual_label_pattern',
    patterns: [
      /(?:khasra\s*(?:no\.?|number|num|#)|plot\s*(?:no\.?|number)|खसरा\s*(?:संख्या|क्रमांक|नं\.?|नंबर)|गाटा\s*(?:संख्या|नं\.?))\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'khataNumber',
    method: 'bilingual_label_pattern',
    patterns: [
      /(?:khata(?:uni)?\s*(?:no\.?|number|num|#)|khewat\s*(?:no\.?|number)|jamabandi\s*(?:no\.?|number)|account\s*(?:no\.?|number)|खाता\s*(?:संख्या|क्रमांक|नं\.?|नंबर)|खतौनी\s*(?:संख्या|नं\.?)|जमाबंदी\s*(?:संख्या|नं\.?))\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'area',
    method: 'bilingual_numeric_pattern',
    patterns: [
      /(?:total\s*(?:plot\s*)?area|plot\s*area|land\s*area|area|extent|क्षेत्रफल|रकबा|कुल\s*क्षेत्रफल)\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'areaUnit',
    method: 'unit_label_pattern',
    patterns: [
      /(?:area\s*unit|measurement\s*unit|unit|इकाई|माप\s*इकाई)\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'village',
    method: 'bilingual_label_pattern',
    patterns: [
      /(?:village(?:\s*name)?|mauza|mouza|gram(?:\s*panchayat)?|ग्राम(?:\s*का\s*नाम)?|मौजा|गांव|गाँव)\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'tehsil',
    method: 'bilingual_label_pattern',
    patterns: [
      /(?:tehsil|tahsil|taluka|taluk|sub[\-\s]?division|block|तहसील|तालुका|प्रखंड|अनुमंडल)\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'district',
    method: 'bilingual_label_pattern',
    patterns: [/(?:district|dist\.?|janpad|जिला|जनपद|ज़िला)\s*[:\-–—=]+\s*(.+)/i],
  },
  {
    field: 'landType',
    method: 'bilingual_classification_pattern',
    patterns: [
      /(?:land\s*(?:type|class(?:ification)?|category|use)|classification|भूमि\s*(?:का\s*)?(?:प्रकार|श्रेणी|किस्म)|जमीन\s*का\s*प्रकार|किस्म\s*जमीन)\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'ownershipDetails',
    method: 'bilingual_label_pattern',
    patterns: [
      /(?:ownership\s*(?:details?|type|status|rights?|nature)|tenure(?:\s*type)?|rights?\s*type|स्वामित्व\s*(?:विवरण|प्रकार|स्थिति)|भूमि\s*अधिकार|हकदारी)\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'mutationNumber',
    method: 'bilingual_label_pattern',
    patterns: [
      /(?:mutation\s*(?:no\.?|number|id|#)|dakhil\s*kharij\s*(?:no\.?|number)?|ferfar\s*(?:no\.?|number)?|नामांतरण\s*(?:संख्या|क्रमांक|नं\.?)|दाखिल\s*खारिज\s*(?:संख्या|नं\.?)|फेरफार\s*(?:क्र\.?|संख्या))\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
  {
    field: 'registrationNumber',
    method: 'bilingual_label_pattern',
    patterns: [
      /(?:registration\s*(?:no\.?|number|id|#)|reg\.?\s*(?:no\.?|number)|deed\s*(?:no\.?|number)|document\s*(?:no\.?|number)|पंजीकरण\s*(?:संख्या|क्रमांक|नं\.?)|निबंधन\s*(?:संख्या|नं\.?)|रजिस्ट्री\s*(?:संख्या|नं\.?))\s*[:\-–—=]+\s*(.+)/i,
    ],
  },
];

const PLACEHOLDER_MISSING = /^(?:n\/?a|na|none|nil|null|-+|_+|\?+|not\s*available|unknown|उपलब्ध\s*नहीं|लागू\s*नहीं)$/i;

function cleanCapturedValue(raw: string): string {
  // Trim trailing pipe/separator segments that belong to another column on the same line
  let cleaned = raw.trim();
  // If line has multi-column separator `|` or double tab, keep first segment
  cleaned = cleaned.split(/\s*\|\s*|\t{2,}/)[0].trim();
  // Trim trailing punctuation like stray commas/semicolons
  cleaned = cleaned.replace(/[;,]+$/, '').trim();
  return cleaned;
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
  buyerName: string | null;
  buyerField: ExtractedFieldDTO | null;
  structured: {
    ownerName: string | null;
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
  /\b(?:absolute\s+sale\s+deed|sale\s+deed|conveyance\s+deed|hereinafter\s+(?:called|referred\s+to\s+as)\s+(?:the\s+)?(?:seller|vendor|buyer|purchaser|vendee|executant|claimant|transferor|transferee)|in\s+favou?r\s+of|seller|vendor|purchaser|buyer)\b/i;

const HONORIFIC_PARTY_RE =
  /((?:Smt\.?|Sri\.?|Shri\.?|Mr\.?|Mrs\.?|Ms\.?|M\/s\.?)\s+[A-Z][A-Za-z.' ]{1,65}?(?:\s+(?:S\/[Oo]|D\/[Oo]|W\/[Oo]|C\/[Oo]|son\s+of|daughter\s+of|wife\s+of)\s+[A-Za-z.' ]{2,65}?){0,3})(?=\s*(?:,|;|\.|aged\b|age\b|adult\b|R\/[Oo]\b|residing\b|resident\b|hereinafter\b|in\s+favou?r\b|occupation\b|pan\b|aadhaar\b|hereby\b|and\b\s+(?:Smt|Sri|Shri|Mr|Mrs|Ms|M\/s)\b|$))/gi;

const PARTY_RELATION_RE = /\b(?:S\/[Oo]|D\/[Oo]|W\/[Oo]|C\/[Oo]|son\s+of|daughter\s+of|wife\s+of)\b/i;

const STOP_ADDR_VALUE_RE =
  /\s*(?:,|;|\b(?:taluka|taluk|tal\.?|tehsil|tahsil|mandal|block|district|dist\.?|hobli|post|p\.?o\.?|p\.?s\.?|pin(?:\s*code)?|state|hereinafter|called|referred|aged|age|adult|in\s+favou?r|karnataka|maharashtra|rajasthan|madhya\s+pradesh|uttar\s+pradesh|tamil\s+nadu|telangana|andhra\s+pradesh|gujarat|kerala|bihar|west\s+bengal|punjab|haryana|odisha|india)\b|\d{6}|$)/i;

const BAD_LOCATION_TOKENS =
  /^(?:the|and|of|at|in|to|for|called|seller|vendor|buyer|purchaser|schedule|property|road|street|house|flat|plot|door|no|number|residing|resident|aged|years|hereinafter|above|said|aforesaid|situated|lying|being|measuring|bounded|east|west|north|south)$/i;

function cleanPartyName(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/[,;:\-]+$/, '')
    .trim();
}

function findEnglishPartyCandidate(
  segment: string,
  requireRelationIfNoRole: boolean,
): { value: string; snippet: string } | null {
  const normalized = segment.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  HONORIFIC_PARTY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HONORIFIC_PARTY_RE.exec(normalized)) !== null) {
    const candidate = cleanPartyName(match[1]);
    if (candidate.length < 4) continue;
    // Strip trailing single word like "Late" if regex stopped early
    if (requireRelationIfNoRole && !PARTY_RELATION_RE.test(candidate) && !/^M\/s\.?\s+/i.test(candidate)) {
      continue;
    }
    return {
      value: candidate,
      snippet: normalized.slice(Math.max(0, match.index - 12), Math.min(normalized.length, match.index + candidate.length + 32)).trim().slice(0, 180),
    };
  }
  return null;
}

function extractEnglishDeedParties(rawText: string): {
  seller: { value: string; snippet: string } | null;
  buyer: { value: string; snippet: string } | null;
  deedType: string | null;
} {
  const collapsed = rawText.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ');
  if (!ENGLISH_DEED_SIGNAL_RE.test(collapsed)) {
    return { seller: null, buyer: null, deedType: null };
  }

  const deedTypeMatch = collapsed.match(/\b(absolute\s+sale\s+deed|sale\s+deed|deed\s+of\s+absolute\s+sale|conveyance\s+deed)\b/i);
  const deedType = deedTypeMatch ? deedTypeMatch[1].replace(/\s+/g, ' ').trim() : null;

  const flat = collapsed.replace(/\n+/g, ' ');
  const favourSplit = flat.split(/\bin\s+favou?r\s+of\b/i);

  let seller: { value: string; snippet: string } | null = null;
  let buyer: { value: string; snippet: string } | null = null;

  if (favourSplit.length >= 2) {
    const beforeFavour = favourSplit[0];
    const afterFavour = favourSplit.slice(1).join(' in favour of ');

    // Prefer a clause explicitly labelled SELLER/VENDOR before "in favour of"
    const sellerClauseMatch = beforeFavour.match(
      /([^.;]{0,240}?hereinafter\s+(?:called|referred\s+to\s+as)\s+(?:the\s+)?(?:seller|vendor|executant|transferor|first\s+party))/i,
    );
    if (sellerClauseMatch) {
      seller = findEnglishPartyCandidate(sellerClauseMatch[1], false);
    }
    if (!seller) {
      seller = findEnglishPartyCandidate(beforeFavour, true);
    }

    // Prefer a party right after "in favour of"
    const buyerAnchor = afterFavour.slice(0, 320);
    buyer = findEnglishPartyCandidate(buyerAnchor, true) ?? findEnglishPartyCandidate(buyerAnchor, false);
  }

  // Fallback role-anchored patterns when "in favour of" is missing or reordered
  if (!seller) {
    const sellerRoleMatch = flat.match(
      /((?:Smt\.?|Sri\.?|Shri\.?|Mr\.?|Mrs\.?|Ms\.?|M\/s\.?)[^.;]{3,220}?)hereinafter\s+(?:called|referred\s+to\s+as)\s+(?:the\s+)?(?:seller|vendor|executant|transferor|first\s+party)/i,
    );
    if (sellerRoleMatch) {
      seller = findEnglishPartyCandidate(sellerRoleMatch[1], false);
    }
  }
  if (!buyer) {
    const buyerRoleMatch = flat.match(
      /((?:Smt\.?|Sri\.?|Shri\.?|Mr\.?|Mrs\.?|Ms\.?|M\/s\.?)[^.;]{3,220}?)hereinafter\s+(?:called|referred\s+to\s+as)\s+(?:the\s+)?(?:buyer|purchaser|vendee|claimant|transferee|second\s+party)/i,
    );
    if (buyerRoleMatch) {
      buyer = findEnglishPartyCandidate(buyerRoleMatch[1], false);
    }
  }

  // Also check explicit "Seller:" / "Vendor:" / "Buyer:" / "Purchaser:" labels without requiring S/o
  if (!seller) {
    const labelSeller = collapsed.match(/\b(?:seller|vendor)\s*[:\-–—]\s*([^\n,;]{3,120})/i);
    if (labelSeller && labelSeller[1] && !PLACEHOLDER_MISSING.test(labelSeller[1].trim())) {
      const cleaned = cleanPartyName(labelSeller[1]);
      if (cleaned.length >= 3) {
        seller = { value: cleaned, snippet: labelSeller[0].trim().slice(0, 180) };
      }
    }
  }
  if (!buyer) {
    const labelBuyer = collapsed.match(/\b(?:buyer|purchaser|vendee)\s*[:\-–—]\s*([^\n,;]{3,120})/i);
    if (labelBuyer && labelBuyer[1] && !PLACEHOLDER_MISSING.test(labelBuyer[1].trim())) {
      const cleaned = cleanPartyName(labelBuyer[1]);
      if (cleaned.length >= 3) {
        buyer = { value: cleaned, snippet: labelBuyer[0].trim().slice(0, 180) };
      }
    }
  }

  // Avoid assigning identical party to both seller and buyer
  if (seller && buyer && seller.value.toLowerCase() === buyer.value.toLowerCase()) {
    buyer = null;
  }

  return { seller, buyer, deedType };
}

function cleanLocationCandidate(raw: string): string | null {
  let val = raw.replace(/\s+/g, ' ').trim();
  const stopMatch = val.match(STOP_ADDR_VALUE_RE);
  if (stopMatch && stopMatch.index !== undefined) {
    val = val.slice(0, stopMatch.index).trim();
  }
  val = val.replace(/^[.:\-–—\s]+|[.:\-–—,\s]+$/g, '').trim();
  if (val.length < 2 || val.length > 45) return null;
  if (/^\d+$/.test(val)) return null;
  if (PLACEHOLDER_MISSING.test(val) || BAD_LOCATION_TOKENS.test(val)) return null;
  // Require at least one letter and avoid multi-clause sentence fragments
  if (!/[A-Za-z]/.test(val) || val.split(/\s+/).length > 4) return null;
  return val;
}

function collectLocationCandidatesFromSegment(segment: string): {
  village: Array<{ value: string; snippet: string }>;
  tehsil: Array<{ value: string; snippet: string }>;
  district: Array<{ value: string; snippet: string }>;
} {
  const out = {
    village: [] as Array<{ value: string; snippet: string }>,
    tehsil: [] as Array<{ value: string; snippet: string }>,
    district: [] as Array<{ value: string; snippet: string }>,
  };

  const normalized = segment.replace(/\s+/g, ' ').trim();
  const addMatches = (
    target: Array<{ value: string; snippet: string }>,
    regex: RegExp,
  ) => {
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(normalized)) !== null) {
      const cleaned = cleanLocationCandidate(m[1]);
      if (cleaned) {
        target.push({ value: cleaned, snippet: m[0].trim().slice(0, 180) });
      }
    }
  };

  addMatches(out.village, /\b(?:village|vill\.?|mauza|mouza|gram)\s+(?:of\s+)?([A-Za-z][A-Za-z .'-]{1,40})/gi);
  addMatches(out.village, /\b([A-Za-z][A-Za-z'-]{2,30})\s+(?:village|mauza|mouza)\b/gi);
  addMatches(out.tehsil, /\b(?:taluka|taluk|tal\.?|tehsil|tahsil|mandal|block)\s+(?:of\s+)?([A-Za-z][A-Za-z .'-]{1,40})/gi);
  addMatches(out.tehsil, /\b([A-Za-z][A-Za-z'-]{2,30})\s+(?:taluka|taluk|tehsil|tahsil|mandal)\b/gi);
  addMatches(out.district, /\b(?:district|dist\.?|dist)\s+(?:of\s+)?([A-Za-z][A-Za-z .'-]{1,45})/gi);
  addMatches(out.district, /\b([A-Za-z][A-Za-z'-]{2,30}(?:\s+[A-Za-z'-]{2,20})?)\s+district\b/gi);

  return out;
}

function pickUnambiguousCandidate(
  candidates: Array<{ value: string; snippet: string }>,
): { value: string; snippet: string } | null {
  const unique = new Map<string, { value: string; snippet: string }>();
  for (const c of candidates) {
    const key = c.value.toLowerCase().replace(/\s+/g, ' ');
    if (!unique.has(key)) {
      unique.set(key, c);
    }
  }
  return unique.size === 1 ? [...unique.values()][0] : null;
}

function extractEnglishAddressLocations(rawText: string): {
  village: { value: string; snippet: string } | null;
  tehsil: { value: string; snippet: string } | null;
  district: { value: string; snippet: string } | null;
} {
  const normalized = rawText.replace(/\r\n/g, '\n');

  // Prefer explicit property schedule section if present
  const scheduleMatch = normalized.match(
    /\b(?:schedule\s+of\s+(?:the\s+)?property|property\s+schedule|description\s+of\s+(?:the\s+)?property|schedule\s*[:\-–—]?)\b([\s\S]{10,1200})/i,
  );
  const scheduleCands = scheduleMatch
    ? collectLocationCandidatesFromSegment(scheduleMatch[1])
    : { village: [], tehsil: [], district: [] };

  // Collect R/o, residing at, resident of address clauses across document
  const roSegments: string[] = [];
  const roRe =
    /\b(?:R\/[Oo]|residing\s+at|resident\s+of)\s*[:\-–—]?\s*([^\n;]{4,220})/gi;
  let m: RegExpExecArray | null;
  while ((m = roRe.exec(normalized)) !== null) {
    roSegments.push(
      m[1].split(/\b(?:hereinafter|in\s+favou?r\s+of|aged\b|called\s+the\b)\b/i)[0],
    );
  }

  const roCands = {
    village: [] as Array<{ value: string; snippet: string }>,
    tehsil: [] as Array<{ value: string; snippet: string }>,
    district: [] as Array<{ value: string; snippet: string }>,
  };
  for (const seg of roSegments) {
    const parsed = collectLocationCandidatesFromSegment(seg);
    roCands.village.push(...parsed.village);
    roCands.tehsil.push(...parsed.tehsil);
    roCands.district.push(...parsed.district);
  }

  const resolveField = (
    sched: Array<{ value: string; snippet: string }>,
    ro: Array<{ value: string; snippet: string }>,
  ): { value: string; snippet: string } | null => {
    if (sched.length > 0) {
      return pickUnambiguousCandidate(sched);
    }
    return pickUnambiguousCandidate(ro);
  };

  return {
    village: resolveField(scheduleCands.village, roCands.village),
    tehsil: resolveField(scheduleCands.tehsil, roCands.tehsil),
    district: resolveField(scheduleCands.district, roCands.district),
  };
}

/**
 * Bilingual (Hindi + English) deterministic land-record field extraction engine.
 * Never fabricates missing fields: absent values are returned as `not_found`.
 */
export function extractLandRecordFields(
  rawText: string,
  ocrMeanConfidence: number,
): ExtractionSummary {
  const safeOcrConf = Math.max(0, Math.min(100, Number.isFinite(ocrMeanConfidence) ? ocrMeanConfidence : 0));
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const matchedMap = new Map<LandFieldName, ExtractedFieldDTO>();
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
                    sourceSnippet: segment.slice(0, 180),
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
              sourceSnippet: segment.slice(0, 180),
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
  const engParties = extractEnglishDeedParties(rawText);
  if (!matchedMap.has('ownerName') && engParties.seller) {
    matchedMap.set('ownerName', {
      fieldName: 'ownerName',
      extractedValue: engParties.seller.value,
      status: proseStatus,
      confidence: proseConf,
      sourceSnippet: engParties.seller.snippet,
      extractionMethod: 'english_legal_prose_parser',
    });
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
  if (!matchedMap.has('ownershipDetails') && engParties.deedType) {
    matchedMap.set('ownershipDetails', {
      fieldName: 'ownershipDetails',
      extractedValue: engParties.deedType,
      status: proseStatus,
      confidence: proseConf,
      sourceSnippet: engParties.deedType.slice(0, 180),
      extractionMethod: 'english_legal_prose_parser',
    });
  }

  if (!matchedMap.has('village') || !matchedMap.has('tehsil') || !matchedMap.has('district')) {
    const addr = extractEnglishAddressLocations(rawText);
    if (!matchedMap.has('village') && addr.village) {
      matchedMap.set('village', {
        fieldName: 'village',
        extractedValue: addr.village.value,
        status: proseStatus,
        confidence: proseConf,
        sourceSnippet: addr.village.snippet,
        extractionMethod: 'english_address_parser',
      });
    }
    if (!matchedMap.has('tehsil') && addr.tehsil) {
      matchedMap.set('tehsil', {
        fieldName: 'tehsil',
        extractedValue: addr.tehsil.value,
        status: proseStatus,
        confidence: proseConf,
        sourceSnippet: addr.tehsil.snippet,
        extractionMethod: 'english_address_parser',
      });
    }
    if (!matchedMap.has('district') && addr.district) {
      matchedMap.set('district', {
        fieldName: 'district',
        extractedValue: addr.district.value,
        status: proseStatus,
        confidence: proseConf,
        sourceSnippet: addr.district.snippet,
        extractionMethod: 'english_address_parser',
      });
    }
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

  return buildExtractionSummary(matchedMap, buyerField);
}

function buildExtractionSummary(
  matchedMap: Map<LandFieldName, ExtractedFieldDTO>,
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
    buyerName: buyerField?.extractedValue ?? null,
    buyerField,
    structured: {
      ownerName: getVal('ownerName'),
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
      const confidence = Math.max(0, Math.min(99, Math.round(vf.confidence)));
      const status: 'extracted' | 'uncertain' = vf.status === 'uncertain' ? 'uncertain' : 'extracted';
      if (!buyerField || confidence > buyerField.confidence + 4) {
        buyerField = {
          fieldName: 'buyerName',
          extractedValue: rawVal,
          status,
          confidence,
          sourceSnippet: vf.sourceSnippet,
          extractionMethod: vf.extractionMethod || 'gemini_vision_multimodal',
        };
      }
      continue;
    }

    let normalizedVal = rawVal;
    let status: 'extracted' | 'uncertain' = vf.status === 'uncertain' ? 'uncertain' : 'extracted';
    let confidence = Math.max(0, Math.min(99, Math.round(vf.confidence)));

    if (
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
            sourceSnippet: vf.sourceSnippet,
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
        sourceSnippet: vf.sourceSnippet,
        extractionMethod: vf.extractionMethod || 'gemini_vision_multimodal',
      });
    }
  }

  return buildExtractionSummary(merged, buyerField);
}

