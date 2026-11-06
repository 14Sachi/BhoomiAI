/**
 * BhoomiAI - Multi-Script Indic Numerals & Text Normalizer
 * Normalizes numerals across Devanagari, Gujarati, Bengali, Gurmukhi,
 * Kannada, Telugu, Tamil, Odia, and Malayalam to standard ASCII digits.
 * Detects dominant script and sanitizes text for tabular parsing.
 */

import { SupportedLanguage } from '../../types/index.ts';

// Comprehensive Indic Digits Mapping Table (Unicode standard offsets 0x00 to 0x09)
const INDIC_DIGIT_MAP: Record<string, string> = {
  // Devanagari (Hindi, Marathi, Sanskrit)
  '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9',
  // Bengali / Assamese
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
  // Gurmukhi (Punjabi)
  '੦': '0', '੧': '1', '੨': '2', '੩': '3', '੪': '4', '੫': '5', '੬': '6', '੭': '7', '੮': '8', '੯': '9',
  // Gujarati
  '૦': '0', '૧': '1', '૨': '2', '૩': '3', '૪': '4', '૫': '5', '૬': '6', '૭': '7', '૮': '8', '૯': '9',
  // Odia
  '୦': '0', '୧': '1', '୨': '2', '୩': '3', '୪': '4', '୫': '5', '୬': '6', '୭': '7', '୮': '8', '୯': '9',
  // Telugu
  '౦': '0', '౧': '1', '౨': '2', '౩': '3', '౪': '4', '౫': '5', '౬': '6', '౭': '7', '౮': '8', '౯': '9',
  // Kannada
  '೦': '0', '೧': '1', '೨': '2', '೩': '3', '೪': '4', '೫': '5', '೬': '6', '೭': '7', '೮': '8', '೯': '9',
  // Malayalam
  '൦': '0', '൧': '1', '൨': '2', '൩': '3', '൪': '4', '൫': '5', '൬': '6', '൭': '7', '൮': '8', '൯': '9',
  // Tamil
  '௦': '0', '௧': '1', '௨': '2', '௩': '3', '௪': '4', '௫': '5', '௬': '6', '௭': '7', '௮': '8', '௯': '9',
};

// Regex matching all Indic digits in Unicode ranges
const ALL_INDIC_DIGITS_REGEX = /[\u0966-\u096F\u09E6-\u09EF\u0A66-\u0A6F\u0AE6-\u0AEF\u0B66-\u0B6F\u0C66-\u0C6F\u0CE6-\u0CEF\u0D66-\u0D6F\u0BE6-\u0BEF]/g;

/**
 * Normalizes all Indic script numerals to standard ASCII digits 0-9.
 */
export function normalizeIndicNumerals(text: string): string {
  if (!text) return '';
  return text.replace(ALL_INDIC_DIGITS_REGEX, (digit) => INDIC_DIGIT_MAP[digit] || digit);
}

// Backward-compatible alias
export const normalizeDevanagariNumerals = normalizeIndicNumerals;

/**
 * Cleans OCR text while strictly preserving tabs and structured line-breaks.
 */
export function cleanOcrText(text: string): string {
  if (!text) return '';
  return normalizeIndicNumerals(text)
    .replace(/[\r]+/g, '')
    .replace(/[ ]{2,}/g, '  ')
    .trim();
}

/**
 * Validates 14-character alphanumeric Unique Land Parcel Identification Number (ULPIN).
 * Hard rule: validated only if printed; never generated or guessed.
 */
export function normalizeULPIN(input: string | null | undefined): string | null {
  if (!input) return null;
  const clean = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length === 14) {
    return clean;
  }
  return null;
}

/**
 * Statistical Script & Language Detector for Air-Gapped Operation.
 * Examines Unicode codepoints and character distributions without external network calls.
 */
export function detectDocumentScriptAndLanguage(text: string): {
  script: string;
  language: SupportedLanguage;
  confidence: number;
} {
  if (!text || text.trim().length === 0) {
    return { script: 'Latin', language: 'eng', confidence: 50 };
  }

  let devanagariCount = 0;
  let gujaratiCount = 0;
  let bengaliCount = 0;
  let gurmukhiCount = 0;
  let kannadaCount = 0;
  let teluguCount = 0;
  let tamilCount = 0;
  let latinCount = 0;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x0900 && code <= 0x097f) devanagariCount++;
    else if (code >= 0x0a80 && code <= 0x0aff) gujaratiCount++;
    else if (code >= 0x0980 && code <= 0x09ff) bengaliCount++;
    else if (code >= 0x0a00 && code <= 0x0a7f) gurmukhiCount++;
    else if (code >= 0x0c80 && code <= 0x0cff) kannadaCount++;
    else if (code >= 0x0c00 && code <= 0x0c7f) teluguCount++;
    else if (code >= 0x0b80 && code <= 0x0bff) tamilCount++;
    else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) latinCount++;
  }

  const counts = [
    { script: 'Devanagari', count: devanagariCount, lang: 'hin' as SupportedLanguage },
    { script: 'Gujarati', count: gujaratiCount, lang: 'guj' as SupportedLanguage },
    { script: 'Bengali', count: bengaliCount, lang: 'ben' as SupportedLanguage },
    { script: 'Gurmukhi', count: gurmukhiCount, lang: 'pan' as SupportedLanguage },
    { script: 'Kannada', count: kannadaCount, lang: 'kan' as SupportedLanguage },
    { script: 'Telugu', count: teluguCount, lang: 'tel' as SupportedLanguage },
    { script: 'Tamil', count: tamilCount, lang: 'tam' as SupportedLanguage },
    { script: 'Latin', count: latinCount, lang: 'eng' as SupportedLanguage },
  ];

  counts.sort((a, b) => b.count - a.count);
  const total = counts.reduce((sum, item) => sum + item.count, 0);

  if (total === 0 || counts[0].count === 0) {
    return { script: 'Latin', language: 'eng', confidence: 60 };
  }

  const primary = counts[0];
  const conf = Math.min(99, Math.round((primary.count / total) * 100));

  // Differentiate Marathi from Hindi in Devanagari by distinctive Marathi vocabulary
  if (primary.script === 'Devanagari') {
    const marathiKeywords = /खातेदाराचे|भोगवटदार|सर्व्हे|फेरफार|सातबारा|जिल्हा|तालुका|गाव/i;
    if (marathiKeywords.test(text)) {
      return { script: 'Devanagari (Marathi)', language: 'mar', confidence: conf };
    }
  }

  // Check for bilingual (Latin + Indic script)
  if (latinCount > 0.25 * total && primary.count > 0.25 * total && primary.script !== 'Latin') {
    return { script: `${primary.script} + Latin`, language: 'bilingual', confidence: conf };
  }

  return {
    script: primary.script,
    language: primary.lang,
    confidence: conf,
  };
}
