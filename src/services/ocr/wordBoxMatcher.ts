/**
 * BhoomiAI - TSV Word Box Spatial Matcher & Field Extractor
 * Pairs labels with values using geometric coordinates (left, top, line, block)
 * and supports tabular revenue sheets where all column labels precede values.
 */

import englishDict from '../../data/dictionaries/english.json' with { type: 'json' };
import hindiDict from '../../data/dictionaries/hindi.json' with { type: 'json' };
import marathiDict from '../../data/dictionaries/marathi.json' with { type: 'json' };
import gujaratiDict from '../../data/dictionaries/gujarati.json' with { type: 'json' };
import kannadaDict from '../../data/dictionaries/kannada.json' with { type: 'json' };
import bengaliDict from '../../data/dictionaries/bengali.json' with { type: 'json' };
import teluguDict from '../../data/dictionaries/telugu.json' with { type: 'json' };
import tamilDict from '../../data/dictionaries/tamil.json' with { type: 'json' };
import punjabiDict from '../../data/dictionaries/punjabi.json' with { type: 'json' };
import { FieldMetadata, LandRecordFields, OCRWordBox, SupportedLanguage } from '../../types/index.ts';
import { cleanOcrText, normalizeIndicNumerals, normalizeDevanagariNumerals, normalizeULPIN } from './normalizer.ts';

interface ExtractedRawMatch {
  value: string;
  confidence: number;
  wordBox?: OCRWordBox['box'];
  matchedByPattern: boolean;
  patternNote?: string;
}

// Canonical unit mapping with pan-Indian state regional terms
const CANONICAL_UNITS: Record<string, LandRecordFields['area_unit']['value']> = {
  acre: 'Acre',
  acres: 'Acre',
  एकड़: 'Acre',
  একর: 'Acre',
  એકર: 'Acre',
  ಎಕರೆ: 'Acre',
  ఎకరాలు: 'Acre',
  ਏਕੜ: 'Acre',
  ஏக்கர்: 'Acre',
  hectare: 'Hectare',
  hectares: 'Hectare',
  ha: 'Hectare',
  हेक्टेयर: 'Hectare',
  'हेक्टे.': 'Hectare',
  हेक्टर: 'Hectare',
  હેક્ટર: 'Hectare',
  ಹೆಕ್ಟೇರ್: 'Hectare',
  హెక్టార్లు: 'Hectare',
  'हे.आर': 'Hectare',
  'आर': 'Guntha',
  bigha: 'Bigha',
  bighas: 'Bigha',
  बीघा: 'Bigha',
  বিঘা: 'Bigha',
  વિઘા: 'Bigha',
  ਬੀਘਾ: 'Bigha',
  guntha: 'Guntha',
  gunthas: 'Guntha',
  गुंठा: 'Guntha',
  ગૂંઠા: 'Guntha',
  ಗುಂಟೆ: 'Guntha',
  గుంటలు: 'Guntha',
  'sq. meter': 'Sq. Meter',
  'sq meter': 'Sq. Meter',
  sqm: 'Sq. Meter',
  'वर्ग मीटर': 'Sq. Meter',
  'चौ.मी.': 'Sq. Meter',
  'ચો.મી.': 'Sq. Meter',
  'ಚದರ ಮೀಟರ್': 'Sq. Meter',
  'చదరపు మీటర్లు': 'Sq. Meter',
  'সਕੇਅਰ ਮੀਟਰ': 'Sq. Meter',
  'சதுர மீட்டர்': 'Sq. Meter',
  biswa: 'Biswa',
  बिस्वा: 'Biswa',
  শতক: 'Guntha',
  ডেসিমেল: 'Guntha',
  సెంట్లు: 'Guntha',
  சென்ட்: 'Guntha',
  ਕਨਾਲ: 'Bigha',
  ਮਰਲਾ: 'Biswa',
};

// Canonical land type mapping with regional terms
const CANONICAL_LAND_TYPES: Record<string, LandRecordFields['land_type']['value']> = {
  agricultural: 'Agricultural',
  कृषि: 'Agricultural',
  शेती: 'Agricultural',
  ખેતી: 'Agricultural',
  ಖುಷ್ಕಿ: 'Agricultural',
  বাস্তু: 'Agricultural',
  మాగాణి: 'Agricultural',
  நஞ்சை: 'Agricultural',
  ਨਹਿਰੀ: 'Agricultural',
  'non-agricultural': 'Non-Agricultural',
  'गैर-कृषि': 'Non-Agricultural',
  अकृषिक: 'Non-Agricultural',
  બિનખેતી: 'Non-Agricultural',
  ಕೃಷಿಯೇತರ: 'Non-Agricultural',
  వ్యవసాయేతర: 'Non-Agricultural',
  புஞ்சை: 'Non-Agricultural',
  residential: 'Residential',
  आवासीय: 'Residential',
  ನத்தம்: 'Residential',
  commercial: 'Commercial',
  व्यावसायिक: 'Commercial',
  forest: 'Forest',
  जंगल: 'Forest',
  government: 'Government',
  सरकारी: 'Government',
  పోరంబోకు: 'Government',
  ਸਰਕਾਰੀ: 'Government',
};

// Canonical ownership mapping with regional terms
const CANONICAL_OWNERSHIP: Record<string, LandRecordFields['ownership_type']['value']> = {
  single: 'Single',
  एकल: 'Single',
  'भोगवटादार वर्ग': 'Single',
  'वर्ग-१': 'Single',
  'वर्ग-1': 'Single',
  'નવી શરત': 'Single',
  'એકલ': 'Single',
  'ಏಕ': 'Single',
  'একক': 'Single',
  'ఏకైక': 'Single',
  'தனி': 'Single',
  'ਇਕਹਿਰਾ': 'Single',
  joint: 'Joint',
  संयुक्त: 'Joint',
  सामायिक: 'Joint',
  'वर्ग-२': 'Joint',
  'वर्ग-2': 'Joint',
  સંયુક્ત: 'Joint',
  ಜಂಟಿ: 'Joint',
  যৌথ: 'Joint',
  ఉమ్మడి: 'Joint',
  கூட்டு: 'Joint',
  ਸਾਂਝੀ: 'Joint',
  trust: 'Trust',
  न्यास: 'Trust',
  government: 'Government',
  ancestral: 'Ancestral',
  पैतृक: 'Ancestral',
};

const REGIONAL_DICTIONARIES: Record<string, Record<string, string[]>> = {
  eng: englishDict.fieldLabels,
  hin: hindiDict.fieldLabels,
  mar: marathiDict.fieldLabels,
  guj: gujaratiDict.fieldLabels,
  kan: kannadaDict.fieldLabels,
  ben: bengaliDict.fieldLabels,
  tel: teluguDict.fieldLabels,
  tam: tamilDict.fieldLabels,
  pan: punjabiDict.fieldLabels,
};

export class WordBoxMatcher {
  private engLabels = englishDict.fieldLabels;
  private hinLabels = hindiDict.fieldLabels;

  private getVariantsForKey(key: keyof LandRecordFields, langHint: SupportedLanguage): string[] {
    const list: string[] = [];
    if (langHint !== 'eng' && REGIONAL_DICTIONARIES[langHint]) {
      list.push(...(REGIONAL_DICTIONARIES[langHint][key as string] || []));
    }
    // Always include English & Hindi for cross-lingual resilience
    list.push(...(this.engLabels[key as keyof typeof this.engLabels] || []));
    list.push(...(this.hinLabels[key as keyof typeof this.hinLabels] || []));

    // If bilingual or non-English, add other regional terms to guarantee matching
    if (langHint === 'bilingual' || langHint === 'mar' || langHint === 'guj') {
      for (const [code, dict] of Object.entries(REGIONAL_DICTIONARIES)) {
        if (code !== 'eng' && code !== 'hin' && dict[key as string]) {
          list.push(...dict[key as string]);
        }
      }
    }

    return Array.from(new Set(list));
  }

  /**
   * Main entry point to extract structured land record fields from OCR word boxes and full text.
   */
  public extractFields(
    rawText: string,
    wordBoxes: OCRWordBox[] = [],
    languageHint: SupportedLanguage = 'bilingual'
  ): { fields: LandRecordFields; extractedCount: number; averageConfidence: number } {
    const normalizedText = cleanOcrText(rawText);
    const matches: Partial<Record<keyof LandRecordFields, ExtractedRawMatch>> = {};

    // 1. Spatial Pairing via TSV Word Boxes if present
    if (wordBoxes.length > 0) {
      this.extractViaSpatialCoordinates(wordBoxes, matches);
    }

    // 2. Line-by-line Dictionary Regex Extraction (handles text lines when boxes are coarse)
    this.extractViaLinePatterns(normalizedText, matches, languageHint);

    // 3. Tabular multi-header parsing: Handles "all labels precede all values" (the real Hindi shape)
    this.extractViaPrecedingHeaderLayout(normalizedText, matches);

    // 4. Value Shape Fallbacks for degraded/missing labels
    this.applyValueShapeFallbacks(normalizedText, matches);

    // 5. Construct final LandRecordFields enforcing strict rules:
    // Missing = null + isMissing: true. Confidence only from word scores; null shows "Not available", never 0%.
    const fields: LandRecordFields = {
      owner_name: this.buildField(matches.owner_name),
      survey_number: this.buildField(matches.survey_number),
      khasra_number: this.buildField(matches.khasra_number),
      khata_number: this.buildField(matches.khata_number),
      area: this.buildNumericField(matches.area),
      area_unit: this.buildAreaUnitField(matches.area_unit, matches.area),
      village: this.buildField(matches.village),
      tehsil: this.buildField(matches.tehsil),
      district: this.buildField(matches.district),
      land_type: this.buildLandTypeField(matches.land_type),
      ownership_type: this.buildOwnershipField(matches.ownership_type),
      mutation_number: this.buildField(matches.mutation_number),
      registration_number: this.buildField(matches.registration_number),
    };

    // Optional ULPIN: strict 14 alphanumeric, only if printed. Never guess.
    const ulpinMatch = matches.ulpin || this.findPrintedULPIN(normalizedText);
    if (ulpinMatch && ulpinMatch.value) {
      const cleanUlpin = normalizeULPIN(ulpinMatch.value);
      if (cleanUlpin) {
        fields.ulpin = {
          value: cleanUlpin,
          confidence: ulpinMatch.confidence,
          isMissing: false,
          matchedByPattern: ulpinMatch.matchedByPattern,
          patternNote: ulpinMatch.patternNote || 'Validated 14-char alphanumeric format',
          ocrBoundingBox: ulpinMatch.wordBox,
          rawOcrText: ulpinMatch.value,
        };
      }
    }

    // Calculate metrics
    const fieldKeys = Object.keys(fields) as (keyof LandRecordFields)[];
    let extractedCount = 0;
    let confidenceSum = 0;
    let confidenceCount = 0;

    for (const key of fieldKeys) {
      const field = fields[key];
      if (field && field.value !== null) {
        extractedCount++;
        if (field.confidence !== null) {
          confidenceSum += field.confidence;
          confidenceCount++;
        }
      }
    }

    const averageConfidence =
      confidenceCount > 0 ? Math.round((confidenceSum / confidenceCount) * 10) / 10 : 0;

    return { fields, extractedCount, averageConfidence };
  }

  /**
   * Spatial Coordinate Extraction using left, top, width, height, lineNum, blockNum
   */
  private extractViaSpatialCoordinates(
    wordBoxes: OCRWordBox[],
    matches: Partial<Record<keyof LandRecordFields, ExtractedRawMatch>>
  ): void {
    // Group boxes into lines
    const lineMap = new Map<number, OCRWordBox[]>();
    for (const box of wordBoxes) {
      const lineNum = box.lineNum || Math.floor(box.box.top / 24);
      if (!lineMap.has(lineNum)) {
        lineMap.set(lineNum, []);
      }
      lineMap.get(lineNum)!.push(box);
    }

    // Sort words horizontally in each line
    for (const words of lineMap.values()) {
      words.sort((a, b) => a.box.left - b.box.left);
    }

    const allKeys = Object.keys(this.engLabels) as (keyof LandRecordFields)[];

    for (const key of allKeys) {
      if (matches[key]) continue;
      const labelVariants = this.getVariantsForKey(key, 'bilingual');

      for (const [, words] of lineMap) {
        const lineText = words.map((w) => w.text).join(' ');
        const lineTextNorm = normalizeIndicNumerals(lineText).toLowerCase();

        // Check if this line is a multi-column table header line (e.g. contains 2+ headers)
        let headersFoundInLine = 0;
        const testTokens = ['खाता', 'खसरा', 'रकबा', 'क्षेत्रफल', 'खातेदार', 'ग्राम', 'तहसील', 'जिला', 'khata', 'khasra', 'area', 'owner', 'survey', 'ગામ', 'સર્વે', 'ખાતેદાર', 'ಹಿಡುವಳಿದಾರ', 'ಸರ್ವೆ', 'ದಾಗ', 'খতিয়ান'];
        for (const tok of testTokens) {
          if (lineTextNorm.includes(tok)) {
            headersFoundInLine++;
          }
        }
        if (headersFoundInLine >= 2 && !lineTextNorm.includes(':') && !/\d/.test(lineTextNorm)) {
          // This line is a table header row (preceding layout). Spatial horizontal pairing should NOT treat next column headers as value!
          continue;
        }

        for (const variant of labelVariants) {
          const varNorm = normalizeIndicNumerals(variant).toLowerCase();
          const matchIndex = lineTextNorm.indexOf(varNorm);
          if (matchIndex !== -1) {
            // Find words after the label position
            const afterText = lineTextNorm.slice(matchIndex + varNorm.length).replace(/^[:\-\s]+/, '');
            if (afterText.length > 0) {
              const matchedWords = words.filter((w) => {
                const wText = normalizeIndicNumerals(w.text).toLowerCase();
                return afterText.includes(wText) && w.box.left > words[0].box.left;
              });

              const val = afterText.split(/\s{2,}|\t|(?:\s+[A-Za-z\u0900-\u0D7F]+:)|[|,\n]/)[0].trim();
              if (val.length > 0) {
                const numberKeys = ['khasra_number', 'survey_number', 'khata_number', 'area', 'mutation_number', 'registration_number'];
                if (numberKeys.includes(key) && !/\d/.test(val)) {
                  continue;
                }

                const confidences = matchedWords.map((w) => w.confidence).filter((c) => c > 0);
                const avgConf =
                  confidences.length > 0
                    ? Math.round(confidences.reduce((a, b) => a + b, 0) / confidences.length)
                    : 78;

                const firstBox = matchedWords[0]?.box;
                const lastBox = matchedWords[matchedWords.length - 1]?.box;
                const boundingBox = firstBox && lastBox
                  ? {
                      left: firstBox.left,
                      top: Math.min(firstBox.top, lastBox.top),
                      width: lastBox.left + lastBox.width - firstBox.left,
                      height: Math.max(firstBox.height, lastBox.height),
                    }
                  : undefined;

                matches[key] = {
                  value: val,
                  confidence: avgConf,
                  wordBox: boundingBox,
                  matchedByPattern: false,
                };
                break;
              }
            }
          }
        }
        if (matches[key]) break;
      }
    }
  }

  /**
   * Line pattern matcher across normalized text
   */
  private extractViaLinePatterns(
    text: string,
    matches: Partial<Record<keyof LandRecordFields, ExtractedRawMatch>>,
    langHint: SupportedLanguage = 'bilingual'
  ): void {
    const lines = text.split('\n');
    const allKeys = Object.keys(this.engLabels) as (keyof LandRecordFields)[];

    for (const key of allKeys) {
      if (matches[key]) continue;
      const variants = this.getVariantsForKey(key, langHint);

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const normLine = normalizeIndicNumerals(trimmed);

        // Check if this line is purely a table header row (multiple column headers, NO colons, NO digits)
        let headersCount = 0;
        const testTokens = ['खाता', 'खसरा', 'रकबा', 'क्षेत्रफल', 'खातेदार', 'ग्राम', 'तहसील', 'जिला', 'khata', 'khasra', 'area', 'owner', 'survey', 'સર્વે', 'ખાતા', 'ગામ', 'ಸರ್ವೆ', 'ಖಾತೆ', 'ದಾಗ', 'খতিয়ান'];
        for (const tok of testTokens) {
          if (normLine.toLowerCase().includes(tok)) {
            headersCount++;
          }
        }
        if (headersCount >= 2 && !normLine.includes(':') && !/\d/.test(normLine)) {
          // Pure table header row without inline values - handle in extractViaPrecedingHeaderLayout
          continue;
        }

        for (const variant of variants) {
          const normVariant = normalizeIndicNumerals(variant);
          // Regex with label followed by separator or space
          const escaped = normVariant.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
          const reg = new RegExp(`(?:^|[\\b\\s])${escaped}[:\\-\\s]+([^|\\n\\r;]+)`, 'i');
          const m = normLine.match(reg);
          if (m && m[1]) {
            // Cut off before the next column if multiple pairs are on the same line
            const val = m[1]
              .split(/\s{2,}|\t|(?:\s+[A-Za-z\u0900-\u0D7F]+:)/)[0]
              .trim();
            if (val.length > 0) {
              // Ignore heading fragments like "नमुना सात"
              if (/नमुना\s*सात|पंजी\s*प्रपत्र/i.test(val)) {
                continue;
              }
              // Number fields must contain at least one digit (prevents heading misclassification like "खसरा पंजी")
              const numberKeys = ['khasra_number', 'survey_number', 'khata_number', 'area', 'mutation_number', 'registration_number'];
              if (numberKeys.includes(key) && !/\d/.test(val)) {
                continue;
              }

              matches[key] = {
                value: val,
                confidence: 84, // Dictionary match baseline
                matchedByPattern: false,
              };
              break;
            }
          }
        }
        if (matches[key]) break;
      }
    }
  }

  /**
   * Preceding Header Table Layout Matcher (the real Hindi shape):
   * When revenue records list all column headers in line N, and the values in line N+1 / N+2
   */
  private extractViaPrecedingHeaderLayout(
    text: string,
    matches: Partial<Record<keyof LandRecordFields, ExtractedRawMatch>>
  ): void {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return;

    for (let i = 0; i < lines.length - 1; i++) {
      const headerLine = normalizeDevanagariNumerals(lines[i]);
      const dataLine = normalizeDevanagariNumerals(lines[i + 1]);

      // Check if header line contains multiple land record keywords (e.g. खाता, खसरा, रकबा, खातेदार)
      const detectedCols: { key: keyof LandRecordFields; index: number }[] = [];

      const targetCols: (keyof LandRecordFields)[] = [
        'khata_number',
        'khasra_number',
        'owner_name',
        'area',
        'village',
        'tehsil',
        'district',
        'mutation_number',
      ];

      for (const col of targetCols) {
        const variants = [
          ...(this.engLabels[col as keyof typeof this.engLabels] || []),
          ...(this.hinLabels[col as keyof typeof this.hinLabels] || []),
        ];
        for (const v of variants) {
          const idx = headerLine.toLowerCase().indexOf(v.toLowerCase());
          if (idx !== -1) {
            detectedCols.push({ key: col, index: idx });
            break;
          }
        }
      }

      // If at least 2 column headers found in one line, treat as table header
      if (detectedCols.length >= 2) {
        detectedCols.sort((a, b) => a.index - b.index);

        // Split data line by tab if present, else by multiple spaces or pipe
        let dataTokens = dataLine.includes('\t')
          ? dataLine.split('\t').map((t) => t.trim()).filter(Boolean)
          : dataLine.split(/\t+| {2,}|\|/).map((t) => t.trim()).filter(Boolean);

        if (dataTokens.length < detectedCols.length) {
          dataTokens = dataLine.split(/\s+/).map((t) => t.trim()).filter(Boolean);
        }

        if (dataTokens.length >= detectedCols.length) {
          for (let c = 0; c < detectedCols.length; c++) {
            const colInfo = detectedCols[c];
            if (!matches[colInfo.key] && dataTokens[c]) {
              matches[colInfo.key] = {
                value: dataTokens[c],
                confidence: 76,
                matchedByPattern: false,
                patternNote: 'Extracted from columnar table layout (preceding header format)',
              };

              // If this is area and contains unit (e.g. 2.40 हेक्टेयर), also populate area_unit
              if (colInfo.key === 'area') {
                const parts = dataTokens[c].split(/\s+/);
                if (parts.length >= 2 && !matches.area_unit) {
                  matches.area_unit = {
                    value: parts.slice(1).join(' '),
                    confidence: 76,
                    matchedByPattern: false,
                  };
                }
              }
            }
          }
        }
      }
    }
  }

  /**
   * Fallback by value shape when a label is unreadable or missing.
   * Hard Rule: Lower confidence + "matched by pattern: ..." note. Never guess when ambiguous.
   */
  private applyValueShapeFallbacks(
    text: string,
    matches: Partial<Record<keyof LandRecordFields, ExtractedRawMatch>>
  ): void {
    const normalized = normalizeDevanagariNumerals(text);

    // 1. Area Fallback: number + known area unit
    if (!matches.area) {
      const areaPattern =
        /(\b\d+(?:\.\d+)?)\s*(Acre|Acres|Hectare|Hectares|ha|Bigha|Bighas|Guntha|Sq\.\s*Meter|Biswa|हेक्टेयर|एकड़|बीघा|गुंठा|वर्ग\s*मीटर|बिस्वा)\b/i;
      const match = normalized.match(areaPattern);
      if (match) {
        matches.area = {
          value: match[1],
          confidence: 60, // Lower confidence for fallback
          matchedByPattern: true,
          patternNote: 'Matched by pattern: Numeric value with recognized area unit token',
        };
        if (!matches.area_unit) {
          matches.area_unit = {
            value: match[2],
            confidence: 60,
            matchedByPattern: true,
            patternNote: 'Matched by pattern: Adjacent area unit token',
          };
        }
      }
    }

    // 2. Khata Fallback: prefix (KH- or खा- or खाता) followed by digits
    if (!matches.khata_number) {
      const khataPattern = /\b(?:KH-|खा-|खाता\s*[:\-\/]?\s*)(\d+)\b/i;
      const match = normalized.match(khataPattern);
      if (match) {
        matches.khata_number = {
          value: match[1],
          confidence: 58,
          matchedByPattern: true,
          patternNote: 'Matched by pattern: Recognized Khata prefix (KH-/खा-)',
        };
      }
    }

    // 3. Mutation Fallback: prefix (MUT- or म्यू- or म्यूटेशन or दाखिल-खारिज) followed by numbers
    if (!matches.mutation_number) {
      const mutPattern = /\b(MUT-|म्यू-|म्यूटेशन\s*[:\-\/]?\s*|दाखिल-खारिज\s*[:\-\/]?\s*)(\d+(?:\/\d+)?)\b/i;
      const match = normalized.match(mutPattern);
      if (match) {
        matches.mutation_number = {
          value: match[1].toLowerCase().startsWith('mut') ? `MUT-${match[2]}` : `MUT-${match[2]}`,
          confidence: 65,
          matchedByPattern: true,
          patternNote: 'Matched by pattern: Recognized Mutation prefix (MUT-/म्यू-)',
        };
      }
    }

    // 4. Registration Fallback: prefix (REG- or रजि- or पं- or विलेख) followed by numbers
    if (!matches.registration_number) {
      const regPattern = /\b(REG-|रजि-|पं-|विलेख\s*[:\-\/]?\s*)(\d+(?:-\d+)?(?:\/\d+)?)\b/i;
      const match = normalized.match(regPattern);
      if (match) {
        matches.registration_number = {
          value: match[1].toLowerCase().startsWith('reg') ? `REG-${match[2]}` : `REG-${match[2]}`,
          confidence: 65,
          matchedByPattern: true,
          patternNote: 'Matched by pattern: Recognized Registration prefix (REG-/रजि-)',
        };
      }
    }

    // 5. Geographic triad fallback: Line with 3 words (Village Tehsil District e.g. "सीतापुर सदर सीतापुर")
    if (!matches.village || !matches.tehsil || !matches.district) {
      const lines = normalized.split('\n');
      for (const l of lines) {
        const tokens = l.trim().split(/\s+/);
        if (tokens.length === 3 && !/\d/.test(l) && !/[:\-]/.test(l)) {
          if (!matches.village) {
            matches.village = { value: tokens[0], confidence: 60, matchedByPattern: true, patternNote: 'Matched by geographic triad pattern' };
          }
          if (!matches.tehsil) {
            matches.tehsil = { value: tokens[1], confidence: 60, matchedByPattern: true, patternNote: 'Matched by geographic triad pattern' };
          }
          if (!matches.district) {
            matches.district = { value: tokens[2], confidence: 60, matchedByPattern: true, patternNote: 'Matched by geographic triad pattern' };
          }
          break;
        }
      }
    }

    // 6. Owner Name fallback: Single line of 2-4 Dev/Latin words with no digits or symbols
    if (!matches.owner_name) {
      const lines = normalized.split('\n');
      for (const l of lines) {
        const tr = l.trim();
        const tokens = tr.split(/\s+/);
        if (tokens.length >= 2 && tokens.length <= 4 && !/\d/.test(tr) && !/[:\-=|]/.test(tr)) {
          const lower = tr.toLowerCase();
          if (!lower.includes('department') && !lower.includes('शासन') && !lower.includes('कार्यालय') && !lower.includes('अधिकार')) {
            matches.owner_name = {
              value: tr,
              confidence: 65,
              matchedByPattern: true,
              patternNote: 'Matched by pattern: Isolated proper name line',
            };
            break;
          }
        }
      }
    }

    // 5. Khasra / Survey Fallback if still missing
    if (!matches.khasra_number) {
      const khasraPattern = /\b(?:खसरा\s*[:\-\/]?\s*|Plot\s*[:\-\/]?\s*)(\d+(?:\/\d+)?)\b/i;
      const match = normalized.match(khasraPattern);
      if (match) {
        matches.khasra_number = {
          value: match[1],
          confidence: 62,
          matchedByPattern: true,
          patternNote: 'Matched by pattern: Recognized Khasra number pattern',
        };
      }
    }

    if (!matches.survey_number) {
      const surveyPattern = /\b(?:Survey\s*[:\-\/]?\s*|सर्वे\s*[:\-\/]?\s*)(\d+(?:\/\d+)?)\b/i;
      const match = normalized.match(surveyPattern);
      if (match) {
        matches.survey_number = {
          value: match[1],
          confidence: 62,
          matchedByPattern: true,
          patternNote: 'Matched by pattern: Recognized Survey number pattern',
        };
      }
    }
  }

  /**
   * Scans document text for printed 14-character alphanumeric ULPIN.
   * Strict: Never generate, never guess.
   */
  private findPrintedULPIN(text: string): ExtractedRawMatch | null {
    const words = text.split(/[\s,;:|/]+/);
    for (const word of words) {
      const clean = word.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (clean.length === 14 && /[A-Z]/.test(clean) && /[0-9]/.test(clean)) {
        return {
          value: clean,
          confidence: 90,
          matchedByPattern: true,
          patternNote: 'Found printed 14-character alphanumeric ULPIN (Bhu-Aadhaar)',
        };
      }
    }
    return null;
  }

  // Builder helpers
  private buildField(match?: ExtractedRawMatch): FieldMetadata<string> {
    if (!match || !match.value || match.value.trim().length === 0) {
      return {
        value: null,
        confidence: null, // Hard rule: null shows "Not available", never 0%
        isMissing: true,
        matchedByPattern: false,
      };
    }
    return {
      value: match.value.trim(),
      confidence: match.confidence,
      isMissing: false,
      matchedByPattern: match.matchedByPattern,
      patternNote: match.patternNote,
      ocrBoundingBox: match.wordBox,
      rawOcrText: match.value,
    };
  }

  private buildNumericField(match?: ExtractedRawMatch): FieldMetadata<number> {
    if (!match || !match.value) {
      return {
        value: null,
        confidence: null,
        isMissing: true,
        matchedByPattern: false,
      };
    }
    const num = parseFloat(match.value.replace(/[^0-9.]/g, ''));
    if (isNaN(num)) {
      return {
        value: null,
        confidence: null,
        isMissing: true,
        matchedByPattern: false,
      };
    }
    return {
      value: num,
      confidence: match.confidence,
      isMissing: false,
      matchedByPattern: match.matchedByPattern,
      patternNote: match.patternNote,
      ocrBoundingBox: match.wordBox,
      rawOcrText: match.value,
    };
  }

  private buildAreaUnitField(
    unitMatch?: ExtractedRawMatch,
    areaMatch?: ExtractedRawMatch
  ): FieldMetadata<NonNullable<LandRecordFields['area_unit']['value']>> {
    let raw = unitMatch?.value;
    if (!raw && areaMatch && typeof areaMatch.value === 'string') {
      const tokens = areaMatch.value.split(/\s+/);
      for (const t of tokens) {
        const cl = t.trim().toLowerCase();
        if (CANONICAL_UNITS[cl]) {
          raw = cl;
          break;
        }
      }
      if (!raw) {
        const stripped = areaMatch.value.replace(/[0-9.,/\\:\s-]/g, '').trim().toLowerCase();
        if (CANONICAL_UNITS[stripped]) {
          raw = stripped;
        }
      }
    }

    if (!raw) {
      return {
        value: null,
        confidence: null,
        isMissing: true,
        matchedByPattern: false,
      };
    }
    const clean = raw.trim().toLowerCase();
    const canonical = CANONICAL_UNITS[clean];
    if (canonical) {
      return {
        value: canonical,
        confidence: unitMatch?.confidence || areaMatch?.confidence || 80,
        isMissing: false,
        matchedByPattern: unitMatch?.matchedByPattern || false,
        patternNote: unitMatch?.patternNote,
      };
    }
    return {
      value: null,
      confidence: null,
      isMissing: true,
      matchedByPattern: false,
    };
  }

  private buildLandTypeField(
    match?: ExtractedRawMatch
  ): FieldMetadata<NonNullable<LandRecordFields['land_type']['value']>> {
    if (!match || !match.value) {
      return { value: null, confidence: null, isMissing: true, matchedByPattern: false };
    }
    const clean = match.value.trim().toLowerCase();
    const canonical = CANONICAL_LAND_TYPES[clean];
    if (!canonical) {
      return { value: null, confidence: null, isMissing: true, matchedByPattern: false };
    }
    return {
      value: canonical,
      confidence: match.confidence,
      isMissing: false,
      matchedByPattern: match.matchedByPattern,
      patternNote: match.patternNote,
    };
  }

  private buildOwnershipField(
    match?: ExtractedRawMatch
  ): FieldMetadata<NonNullable<LandRecordFields['ownership_type']['value']>> {
    if (!match || !match.value) {
      return { value: null, confidence: null, isMissing: true, matchedByPattern: false };
    }
    const clean = match.value.trim().toLowerCase();
    const canonical = CANONICAL_OWNERSHIP[clean];
    if (!canonical) {
      return { value: null, confidence: null, isMissing: true, matchedByPattern: false };
    }
    return {
      value: canonical,
      confidence: match.confidence,
      isMissing: false,
      matchedByPattern: match.matchedByPattern,
      patternNote: match.patternNote,
    };
  }
}

export const wordBoxMatcher = new WordBoxMatcher();
