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
  structured: {
    ownerName: string | null;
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
      if (buyer?.[1]) parts.push(`क्रेता (बहक): ${buyer[1].trim()}`);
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

  return buildExtractionSummary(matchedMap);
}

function buildExtractionSummary(matchedMap: Map<LandFieldName, ExtractedFieldDTO>): ExtractionSummary {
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
    structured: {
      ownerName: getVal('ownerName'),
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
  for (const field of deterministic.fields) {
    if (field.status !== 'not_found' && field.extractedValue) {
      merged.set(field.fieldName, field);
    }
  }

  for (const vf of visionFields) {
    if (vf.status === 'not_found' || !vf.extractedValue) continue;
    const rawVal = cleanCapturedValue(vf.extractedValue);
    if (!rawVal || PLACEHOLDER_MISSING.test(rawVal)) continue;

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

  return buildExtractionSummary(merged);
}

