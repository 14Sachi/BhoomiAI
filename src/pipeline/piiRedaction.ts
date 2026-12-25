/**
 * Deterministic redaction helpers for Indian personal identity numbers:
 * - Aadhaar (12 digits, contiguous or 4-4-4 grouped with spaces/hyphens)
 * - PAN (5 letters + 4 digits + 1 letter, e.g. ABCDE1234F)
 */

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

const AADHAAR_PATTERN =
  /(?<![0-9०-९A-Za-z])(?:[0-9०-९]{4}[ \t-][0-9०-९]{4}[ \t-][0-9०-९]{4}|[0-9०-९]{12})(?![0-9०-९A-Za-z])/g;

const PAN_PATTERN = /(?<![0-9A-Za-z])[A-Za-z]{5}[0-9]{4}[A-Za-z](?![0-9A-Za-z])/g;

const LABELED_AADHAAR_OR_PAN_RE =
  /(?:^|[\s,;|(])(?:aadha?ar|uidai|आधार|pan(?:\s*(?:no\.?|number|card))?|पैन)\s*(?:no\.?|number|card|id|संख्या|नं\.?)?\s*[:\-–—=]*\s*(?:[0-9०-९]{4}[ \t-][0-9०-९]{4}[ \t-][0-9०-९]{4}|[0-9०-९]{12}|[A-Za-z]{5}[0-9]{4}[A-Za-z])(?![0-9०-९A-Za-z])/gi;

function isLikelyAadhaarOrPanToken(token: string): boolean {
  const ascii = token.replace(/[०-९]/g, (ch) => DEVANAGARI_DIGITS[ch] ?? ch);
  return /^\d{4}[ \t-]\d{4}[ \t-]\d{4}$/.test(ascii) || /^\d{12}$/.test(ascii);
}

/**
 * Masks any Aadhaar (12-digit) or PAN (ABCDE1234F) patterns inside arbitrary text
 * such as logs, error messages, and audit descriptions.
 */
export function maskSensitiveIds(input: string): string {
  if (!input) return input;
  return input
    .replace(AADHAAR_PATTERN, (match) =>
      isLikelyAadhaarOrPanToken(match) ? '[REDACTED_AADHAAR]' : match,
    )
    .replace(PAN_PATTERN, '[REDACTED_PAN]');
}

/**
 * Returns true if the input contains an unmasked Aadhaar or PAN pattern.
 */
export function containsSensitiveId(input: string): boolean {
  if (!input) return false;
  AADHAAR_PATTERN.lastIndex = 0;
  PAN_PATTERN.lastIndex = 0;
  return AADHAAR_PATTERN.test(input) || PAN_PATTERN.test(input);
}

/**
 * Removes labeled or standalone Aadhaar/PAN numbers from extracted field values/snippets
 * so identity numbers are never stored or displayed as extracted fields.
 */
export function stripSensitiveIds(input: string | null | undefined): string | null {
  if (!input) return null;
  const stripped = input
    .replace(LABELED_AADHAAR_OR_PAN_RE, ' ')
    .replace(AADHAAR_PATTERN, ' ')
    .replace(PAN_PATTERN, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;:.\-–—]+|[\s,;:–—-]+$/g, '')
    .trim();
  return stripped.length > 0 ? stripped : null;
}

/**
 * Formats an error or arbitrary value into a log-safe string with Aadhaar/PAN masked.
 */
export function sanitizeLogMessage(value: unknown): string {
  if (value instanceof Error) {
    return maskSensitiveIds(value.message || value.name || 'Error');
  }
  if (typeof value === 'string') {
    return maskSensitiveIds(value);
  }
  if (value === null || value === undefined) {
    return '';
  }
  try {
    return maskSensitiveIds(JSON.stringify(value));
  } catch {
    return maskSensitiveIds(String(value));
  }
}

/**
 * Recursively masks Aadhaar/PAN strings inside structured log/audit payloads.
 */
export function sanitizeForLog(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return maskSensitiveIds(value);
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: maskSensitiveIds(value.message),
    };
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForLog(item, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = sanitizeForLog(v, seen);
  }
  return out;
}
