import path from 'node:path';
import type { DocumentType } from '../types/bhoomi.ts';

export const MAX_UPLOAD_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

const ALLOWED_EXTENSIONS: Record<string, { documentType: DocumentType; allowedMimes: string[] }> = {
  '.jpg': { documentType: 'scanned_image', allowedMimes: ['image/jpeg', 'image/jpg'] },
  '.jpeg': { documentType: 'scanned_image', allowedMimes: ['image/jpeg', 'image/jpg'] },
  '.png': { documentType: 'scanned_image', allowedMimes: ['image/png'] },
  '.webp': { documentType: 'scanned_image', allowedMimes: ['image/webp'] },
  '.bmp': { documentType: 'scanned_image', allowedMimes: ['image/bmp', 'image/x-ms-bmp'] },
  '.tif': { documentType: 'scanned_image', allowedMimes: ['image/tiff'] },
  '.tiff': { documentType: 'scanned_image', allowedMimes: ['image/tiff'] },
  '.pdf': { documentType: 'pdf_document', allowedMimes: ['application/pdf'] },
  '.docx': {
    documentType: 'docx_document',
    allowedMimes: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/zip',
      'application/x-zip-compressed',
    ],
  },
  '.txt': { documentType: 'plain_text', allowedMimes: ['text/plain', 'application/octet-stream'] },
};

export interface FileValidationResult {
  valid: boolean;
  documentType?: DocumentType;
  sanitizedOriginalName?: string;
  extension?: string;
  error?: string;
}

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || 'document');
  return base.replace(/[^\w.\-\u0900-\u097F ]+/g, '_').slice(0, 180) || 'document';
}

export function validateUploadedFile(
  originalName: string,
  mimeType: string,
  sizeBytes: number,
): FileValidationResult {
  if (!originalName || typeof originalName !== 'string') {
    return { valid: false, error: 'Filename is required.' };
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { valid: false, error: 'Uploaded file is empty (0 bytes).' };
  }
  if (sizeBytes > MAX_UPLOAD_SIZE_BYTES) {
    return {
      valid: false,
      error: `File exceeds the maximum allowed size of ${Math.round(MAX_UPLOAD_SIZE_BYTES / (1024 * 1024))} MB.`,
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

  return {
    valid: true,
    documentType: rule.documentType,
    sanitizedOriginalName: sanitizeFilename(originalName),
    extension: ext,
  };
}
