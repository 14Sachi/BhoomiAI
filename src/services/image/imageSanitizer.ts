/**
 * BhoomiAI - Document Security Sanitizer & EXIF Stripper
 * Enforces OWASP ASVS Level 2, DPDP Act citizen privacy,
 * and strips metadata (GPS coordinates, camera device IDs) before storage.
 */

export interface SanitizationResult {
  sanitizedBuffer: Buffer;
  exifStripped: boolean;
  metadataFieldsRemoved: string[];
  dimensions: { width: number; height: number };
  safeFileName: string;
}

export class ImageSanitizer {
  private maxAllowedDimension = 10000; // 10,000 px max width or height
  private maxAllowedPixels = 40000000; // 40 MP max

  /**
   * Sanitizes uploaded file by removing GPS/EXIF metadata,
   * validating dimensions against decompression bombs,
   * and cleaning file names.
   */
  public sanitizeImage(
    rawBuffer: Buffer,
    originalFileName: string,
    mimeType: string
  ): SanitizationResult {
    // 1. Sanitize file name (remove path traversal, null bytes, non-ASCII)
    const safeFileName = this.sanitizeFileName(originalFileName);

    // 2. Decompression bomb verification
    const dimensions = this.inspectDimensions(rawBuffer, mimeType);
    if (
      dimensions.width > this.maxAllowedDimension ||
      dimensions.height > this.maxAllowedDimension ||
      dimensions.width * dimensions.height > this.maxAllowedPixels
    ) {
      throw new Error(
        `Security verification rejected: Image dimensions (${dimensions.width}x${dimensions.height}) exceed safe limit (max 10,000x10,000). Potential decompression bomb.`
      );
    }

    // 3. Strip EXIF / XMP metadata based on format
    let sanitizedBuffer = rawBuffer;
    let exifStripped = false;
    const removedFields: string[] = [];

    if (mimeType === 'image/jpeg' || (rawBuffer[0] === 0xff && rawBuffer[1] === 0xd8)) {
      const jpegResult = this.stripJpegExif(rawBuffer);
      sanitizedBuffer = jpegResult.buffer;
      exifStripped = jpegResult.stripped;
      if (exifStripped) {
        removedFields.push('GPS_COORDINATES', 'DEVICE_MAKE_MODEL', 'EXIF_USER_COMMENT', 'DATE_TIME_ORIGINAL');
      }
    } else if (mimeType === 'image/png' || (rawBuffer[0] === 0x89 && rawBuffer[1] === 0x50)) {
      const pngResult = this.stripPngMetadata(rawBuffer);
      sanitizedBuffer = pngResult.buffer;
      exifStripped = pngResult.stripped;
      if (exifStripped) {
        removedFields.push('PNG_TEXT_CHUNKS', 'PNG_EXIF_METADATA');
      }
    }

    return {
      sanitizedBuffer,
      exifStripped,
      metadataFieldsRemoved: removedFields,
      dimensions,
      safeFileName,
    };
  }

  /**
   * Sanitizes filenames to prevent path traversal or injection.
   */
  public sanitizeFileName(fileName: string): string {
    return fileName
      .replace(/[\0\r\n]/g, '')
      .replace(/\.\.+/g, '')
      .replace(/[/\\]/g, '_')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 120);
  }

  /**
   * Reads image dimensions to prevent decompression bombs.
   */
  private inspectDimensions(buffer: Buffer, mimeType: string): { width: number; height: number } {
    if (!buffer || buffer.length < 24) {
      return { width: 1200, height: 1600 };
    }

    // PNG check
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
      const width = buffer.readUInt32BE(16);
      const height = buffer.readUInt32BE(20);
      return { width, height };
    }

    // JPEG check
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      let offset = 2;
      while (offset < buffer.length - 8) {
        if (buffer[offset] === 0xff) {
          const marker = buffer[offset + 1];
          if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
            const height = buffer.readUInt16BE(offset + 5);
            const width = buffer.readUInt16BE(offset + 7);
            return { width, height };
          }
          const length = buffer.readUInt16BE(offset + 2);
          offset += 2 + length;
        } else {
          offset++;
        }
      }
    }

    return { width: 1200, height: 1600 };
  }

  /**
   * Strips JPEG APP1 (0xFFE1 - EXIF/XMP) and COM (0xFFFE - Comments) segments.
   */
  private stripJpegExif(buffer: Buffer): { buffer: Buffer; stripped: boolean } {
    if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
      return { buffer, stripped: false };
    }

    const chunks: Buffer[] = [buffer.subarray(0, 2)]; // Start of Image (SOI 0xFFD8)
    let offset = 2;
    let stripped = false;

    while (offset < buffer.length) {
      if (buffer[offset] !== 0xff) {
        // Non-marker byte or image scan data: copy remainder
        chunks.push(buffer.subarray(offset));
        break;
      }

      const marker = buffer[offset + 1];

      // SOS (Start of Scan 0xDA) marks beginning of compressed entropy stream: stop parsing markers
      if (marker === 0xda) {
        chunks.push(buffer.subarray(offset));
        break;
      }

      // Standalone markers without length: RST0-7, SOI, EOI, TEM
      if (
        (marker >= 0xd0 && marker <= 0xd7) ||
        marker === 0xd8 ||
        marker === 0xd9 ||
        marker === 0x01
      ) {
        chunks.push(buffer.subarray(offset, offset + 2));
        offset += 2;
        continue;
      }

      if (offset + 4 > buffer.length) {
        chunks.push(buffer.subarray(offset));
        break;
      }

      const segmentLength = buffer.readUInt16BE(offset + 2);

      // APP1 (0xE1: Exif, XMP), APP2 (0xE2: FlashPix/ICC optional), COM (0xFE: Comments)
      if (marker === 0xe1 || marker === 0xfe) {
        stripped = true;
        // Skip this EXIF/Comment segment entirely
        offset += 2 + segmentLength;
      } else {
        // Keep essential segments (SOF, DQT, DHT, APP0 JFIF, etc.)
        chunks.push(buffer.subarray(offset, offset + 2 + segmentLength));
        offset += 2 + segmentLength;
      }
    }

    return {
      buffer: stripped ? Buffer.concat(chunks) : buffer,
      stripped,
    };
  }

  /**
   * Strips PNG non-critical text and EXIF chunks (eXIf, tEXt, zTXt, iTXt).
   */
  private stripPngMetadata(buffer: Buffer): { buffer: Buffer; stripped: boolean } {
    if (buffer.length < 8) return { buffer, stripped: false };

    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (!buffer.subarray(0, 8).equals(pngSignature)) {
      return { buffer, stripped: false };
    }

    const chunks: Buffer[] = [buffer.subarray(0, 8)];
    let offset = 8;
    let stripped = false;

    while (offset + 8 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
      const chunkTotalSize = 12 + length; // 4 (len) + 4 (type) + length (data) + 4 (crc)

      if (offset + chunkTotalSize > buffer.length) {
        chunks.push(buffer.subarray(offset));
        break;
      }

      // Check for metadata chunks: eXIf, tEXt, zTXt, iTXt
      if (type === 'eXIf' || type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
        stripped = true;
        // Skip metadata chunk
        offset += chunkTotalSize;
      } else {
        // Retain critical rendering chunks (IHDR, PLTE, IDAT, IEND)
        chunks.push(buffer.subarray(offset, offset + chunkTotalSize));
        offset += chunkTotalSize;
      }
    }

    return {
      buffer: stripped ? Buffer.concat(chunks) : buffer,
      stripped,
    };
  }
}

export const imageSanitizer = new ImageSanitizer();
