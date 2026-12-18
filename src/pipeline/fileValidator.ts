import path from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import JSZip from 'jszip';
import type { DocumentType } from '../types/bhoomi.ts';

export const MAX_UPLOAD_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_PDF_PAGES = 25;
export const MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_DOCX_ENTRY_COUNT = 500;
export const MAX_DOCX_COMPRESSION_RATIO = 200;
export const DOCX_RATIO_CHECK_THRESHOLD_BYTES = 2 * 1024 * 1024; // 2 MB

interface ExtensionRule {
  documentType: DocumentType;
  canonicalMime: string;
  allowedMimes: string[];
  expectedMagicExts: string[];
  expectedMagicMimes: string[];
}

const ALLOWED_EXTENSIONS: Record<string, ExtensionRule> = {
  '.jpg': {
    documentType: 'scanned_image',
    canonicalMime: 'image/jpeg',
    allowedMimes: ['image/jpeg', 'image/jpg'],
    expectedMagicExts: ['jpg'],
    expectedMagicMimes: ['image/jpeg'],
  },
  '.jpeg': {
    documentType: 'scanned_image',
    canonicalMime: 'image/jpeg',
    allowedMimes: ['image/jpeg', 'image/jpg'],
    expectedMagicExts: ['jpg'],
    expectedMagicMimes: ['image/jpeg'],
  },
  '.png': {
    documentType: 'scanned_image',
    canonicalMime: 'image/png',
    allowedMimes: ['image/png'],
    expectedMagicExts: ['png'],
    expectedMagicMimes: ['image/png'],
  },
  '.webp': {
    documentType: 'scanned_image',
    canonicalMime: 'image/webp',
    allowedMimes: ['image/webp'],
    expectedMagicExts: ['webp'],
    expectedMagicMimes: ['image/webp'],
  },
  '.bmp': {
    documentType: 'scanned_image',
    canonicalMime: 'image/bmp',
    allowedMimes: ['image/bmp', 'image/x-ms-bmp'],
    expectedMagicExts: ['bmp'],
    expectedMagicMimes: ['image/bmp'],
  },
  '.tif': {
    documentType: 'scanned_image',
    canonicalMime: 'image/tiff',
    allowedMimes: ['image/tiff'],
    expectedMagicExts: ['tif'],
    expectedMagicMimes: ['image/tiff'],
  },
  '.tiff': {
    documentType: 'scanned_image',
    canonicalMime: 'image/tiff',
    allowedMimes: ['image/tiff'],
    expectedMagicExts: ['tif'],
    expectedMagicMimes: ['image/tiff'],
  },
  '.pdf': {
    documentType: 'pdf_document',
    canonicalMime: 'application/pdf',
    allowedMimes: ['application/pdf'],
    expectedMagicExts: ['pdf'],
    expectedMagicMimes: ['application/pdf'],
  },
  '.docx': {
    documentType: 'docx_document',
    canonicalMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    allowedMimes: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/zip',
      'application/x-zip-compressed',
    ],
    expectedMagicExts: ['docx', 'zip'],
    expectedMagicMimes: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/zip',
    ],
  },
  '.txt': {
    documentType: 'plain_text',
    canonicalMime: 'text/plain',
    allowedMimes: ['text/plain', 'application/octet-stream'],
    expectedMagicExts: [],
    expectedMagicMimes: [],
  },
};

export interface FileValidationOptions {
  maxFileSizeBytes?: number;
  maxPdfPages?: number;
  maxDocxUncompressedBytes?: number;
  maxDocxEntries?: number;
  maxDocxCompressionRatio?: number;
  docxRatioCheckThresholdBytes?: number;
}

export interface FileValidationResult {
  valid: boolean;
  documentType?: DocumentType;
  detectedMimeType?: string;
  sanitizedOriginalName?: string;
  extension?: string;
  error?: string;
}

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || 'document');
  return base.replace(/[^\w.\-\u0900-\u097F ]+/g, '_').slice(0, 180) || 'document';
}

function isUnsafeZipEntryName(name: string): boolean {
  if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/')) {
    return true;
  }
  if (/^[a-zA-Z]:/.test(name)) {
    return true;
  }
  const segments = name.split('/');
  return segments.some((seg) => seg === '..');
}

async function readZipEntryBounded(
  entry: JSZip.JSZipObject,
  maxAllowedTotalBytes: number,
  currentTotalBytes: number,
  compressedArchiveBytes: number,
  maxRatio: number,
  ratioThresholdBytes: number,
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const stream = entry.nodeStream('nodebuffer') as NodeJS.ReadableStream & {
      destroy?: (err?: Error) => void;
    };
    let entryBytes = 0;
    let settled = false;

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      if (typeof stream.destroy === 'function') {
        stream.destroy();
      }
      reject(new Error(message));
    };

    stream.on('data', (chunk: Buffer | Uint8Array) => {
      entryBytes += chunk.byteLength;
      const cumulative = currentTotalBytes + entryBytes;
      if (cumulative > maxAllowedTotalBytes) {
        fail(
          `DOCX archive exceeds maximum decompressed size limit (${Math.round(maxAllowedTotalBytes / (1024 * 1024))} MB).`,
        );
        return;
      }
      if (
        cumulative > ratioThresholdBytes &&
        cumulative / Math.max(1, compressedArchiveBytes) > maxRatio
      ) {
        fail('DOCX archive exceeds safe compression ratio limit (potential zip bomb).');
      }
    });

    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(entryBytes);
    });
  });
}

async function validateDocxStructure(
  buffer: Buffer,
  options: FileValidationOptions,
): Promise<string | null> {
  const maxUncompressed = options.maxDocxUncompressedBytes ?? MAX_DOCX_UNCOMPRESSED_BYTES;
  const maxEntries = options.maxDocxEntries ?? MAX_DOCX_ENTRY_COUNT;
  const maxRatio = options.maxDocxCompressionRatio ?? MAX_DOCX_COMPRESSION_RATIO;
  const ratioThreshold = options.docxRatioCheckThresholdBytes ?? DOCX_RATIO_CHECK_THRESHOLD_BYTES;

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    return 'Invalid DOCX archive: file is not a valid ZIP container.';
  }

  const entries = Object.values(zip.files);
  if (entries.length === 0 || entries.length > maxEntries) {
    return `Invalid DOCX archive: entry count (${entries.length}) exceeds safe limit (${maxEntries}).`;
  }

  let declaredTotal = 0;
  for (const entry of entries) {
    const rawName = entry.unsafeOriginalName ?? entry.name;
    if (isUnsafeZipEntryName(rawName) || isUnsafeZipEntryName(entry.name)) {
      return 'Invalid DOCX archive: unsafe zip entry path detected.';
    }
    const internalData = (entry as unknown as { _data?: { uncompressedSize?: number } })._data;
    if (
      internalData &&
      typeof internalData.uncompressedSize === 'number' &&
      Number.isFinite(internalData.uncompressedSize) &&
      internalData.uncompressedSize >= 0
    ) {
      declaredTotal += internalData.uncompressedSize;
      if (declaredTotal > maxUncompressed) {
        return `DOCX archive exceeds maximum decompressed size limit (${Math.round(maxUncompressed / (1024 * 1024))} MB).`;
      }
    }
  }

  const documentXml = zip.file('word/document.xml');
  if (!documentXml || documentXml.dir) {
    return 'Invalid DOCX archive: missing required word/document.xml content.';
  }

  let cumulativeDecompressed = 0;
  try {
    for (const entry of entries) {
      if (entry.dir) continue;
      const entrySize = await readZipEntryBounded(
        entry,
        maxUncompressed,
        cumulativeDecompressed,
        buffer.byteLength,
        maxRatio,
        ratioThreshold,
      );
      cumulativeDecompressed += entrySize;
    }
  } catch (err) {
    return err instanceof Error ? err.message : 'DOCX archive failed decompression safety checks.';
  }

  if (cumulativeDecompressed === 0) {
    return 'Invalid DOCX archive: archive contains no decompressed content.';
  }

  return null;
}

async function validatePdfStructure(
  buffer: Buffer,
  options: FileValidationOptions,
): Promise<string | null> {
  const maxPages = options.maxPdfPages ?? MAX_PDF_PAGES;
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  try {
    const doc = await loadingTask.promise;
    const pageCount = doc.numPages;
    if (!Number.isInteger(pageCount) || pageCount < 1) {
      return 'PDF document contains zero pages or is unreadable.';
    }
    if (pageCount > maxPages) {
      return `PDF document has ${pageCount} pages, exceeding the maximum allowed ${maxPages} pages.`;
    }
    return null;
  } catch {
    return 'Invalid or unreadable PDF structure.';
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

export async function validateUploadedFile(
  originalName: string,
  mimeType: string,
  content: Buffer | Uint8Array,
  options: FileValidationOptions = {},
): Promise<FileValidationResult> {
  if (!originalName || typeof originalName !== 'string') {
    return { valid: false, error: 'Filename is required.' };
  }

  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const maxFileSize = options.maxFileSizeBytes ?? MAX_UPLOAD_SIZE_BYTES;
  const sizeBytes = buffer.byteLength;

  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { valid: false, error: 'Uploaded file is empty (0 bytes).' };
  }
  if (sizeBytes > maxFileSize) {
    return {
      valid: false,
      error: `File exceeds the maximum allowed size of ${Math.round(maxFileSize / (1024 * 1024))} MB.`,
    };
  }

  const ext = path.extname(originalName).toLowerCase();
  const rule = ALLOWED_EXTENSIONS[ext];
  if (!rule) {
    return {
      valid: false,
      error: `Unsupported file format "${ext || 'unknown'}". Supported formats: JPG, JPEG, PNG, WEBP, BMP, TIFF, PDF, DOCX, TXT.`,
    };
  }

  const normalizedMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const mimeAcceptable =
    normalizedMime === '' ||
    normalizedMime === 'application/octet-stream' ||
    rule.allowedMimes.includes(normalizedMime);

  if (!mimeAcceptable) {
    return {
      valid: false,
      error: `MIME type "${normalizedMime}" does not match extension "${ext}".`,
    };
  }

  const detected = await fileTypeFromBuffer(buffer);

  if (rule.documentType === 'plain_text') {
    if (detected) {
      return {
        valid: false,
        error: `File signature (${detected.mime}) does not match claimed extension "${ext}".`,
      };
    }
    if (buffer.includes(0)) {
      return {
        valid: false,
        error: 'Binary data is not allowed in plain text (.txt) uploads.',
      };
    }
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      return {
        valid: false,
        error: 'Plain text (.txt) upload must contain valid UTF-8 text.',
      };
    }
  } else {
    if (!detected) {
      return {
        valid: false,
        error: `Could not verify magic-byte file signature for extension "${ext}".`,
      };
    }
    if (
      !rule.expectedMagicExts.includes(detected.ext) ||
      !rule.expectedMagicMimes.includes(detected.mime)
    ) {
      return {
        valid: false,
        error: `File contents (${detected.mime}) do not match claimed format "${ext}".`,
      };
    }
    if (rule.documentType === 'docx_document') {
      const docxErr = await validateDocxStructure(buffer, options);
      if (docxErr) {
        return { valid: false, error: docxErr };
      }
    } else if (rule.documentType === 'pdf_document') {
      const pdfErr = await validatePdfStructure(buffer, options);
      if (pdfErr) {
        return { valid: false, error: pdfErr };
      }
    }
  }

  return {
    valid: true,
    documentType: rule.documentType,
    detectedMimeType: rule.canonicalMime,
    sanitizedOriginalName: sanitizeFilename(originalName),
    extension: ext,
  };
}
