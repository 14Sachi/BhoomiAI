import fs from 'node:fs/promises';
import path from 'node:path';
import sharp, { type OutputInfo } from 'sharp';
import type { DocumentType, PreprocessingMetadata } from '../types/bhoomi.ts';

export interface PreprocessOutput {
  processedFilePath: string | null;
  processedFilename: string | null;
  secondaryBinarizedPath?: string | null;
  processedBuffer?: Buffer | null;
  secondaryBinarizedBuffer?: Buffer | null;
  metadata: PreprocessingMetadata;
}

/**
 * Computes Otsu's optimal global binarization threshold from raw 8-bit grayscale pixels.
 * Effectively separates faded ink from uneven/yellowed paper backgrounds.
 */
export function computeOtsuThreshold(grayscalePixels: Uint8Array | Buffer): number {
  const hist = new Uint32Array(256);
  const total = grayscalePixels.length;
  if (total === 0) return 155;

  for (let i = 0; i < total; i++) {
    hist[grayscalePixels[i]]++;
  }

  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxBetweenVar = -1;
  let threshold = 155;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const diff = mB - mF;
    const betweenVar = wB * wF * diff * diff;

    if (betweenVar > maxBetweenVar) {
      maxBetweenVar = betweenVar;
      threshold = t;
    }
  }

  // Clamp to safe document OCR bounds so extreme solid pages don't turn completely black/white
  return Math.max(70, Math.min(215, threshold));
}

/**
 * Computes discrete 3x3 Laplacian variance on grayscale pixel buffer to measure focus/blur.
 * Higher values = crisp edges (clear scan); lower values = blurry/out-of-focus/low-contrast.
 */
export function computeLaplacianSharpness(
  data: Uint8Array | Buffer,
  width: number,
  height: number,
): number {
  if (width < 3 || height < 3) return 0;
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const lap =
        4 * data[row + x] -
        data[row + x - 1] -
        data[row + x + 1] -
        data[row - width + x] -
        data[row + width + x];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }

  if (count === 0) return 0;
  const mean = sum / count;
  const variance = sumSq / count - mean * mean;
  return Number(Math.max(0, variance).toFixed(1));
}

/**
 * Estimates document skew (-6° to +6°) using horizontal row-projection variance
 * on a downscaled grayscale buffer.
 */
async function estimateSkewDegrees(inputBuffer: Buffer): Promise<number> {
  const candidateAngles = [-6, -4, -3, -2, -1, 0, 1, 2, 3, 4, 6];
  let bestAngle = 0;
  let bestVariance = -1;

  // Decode and downscale once instead of re-decoding the full image for every candidate angle
  const baseSmall = await sharp(inputBuffer)
    .rotate()
    .grayscale()
    .resize({ width: 320, withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  for (const angle of candidateAngles) {
    const { data, info } =
      angle === 0
        ? baseSmall
        : await sharp(baseSmall.data, {
            raw: {
              width: baseSmall.info.width,
              height: baseSmall.info.height,
              channels: baseSmall.info.channels,
            },
          })
            .rotate(angle, { background: { r: 255, g: 255, b: 255, alpha: 1 } })
            .grayscale()
            .raw()
            .toBuffer({ resolveWithObject: true });

    const thresh = computeOtsuThreshold(data);
    const rowSums = new Float64Array(info.height);
    for (let y = 0; y < info.height; y++) {
      let darkCount = 0;
      const rowOffset = y * info.width;
      for (let x = 0; x < info.width; x++) {
        if (data[rowOffset + x] < thresh) darkCount++;
      }
      rowSums[y] = darkCount;
    }

    let mean = 0;
    for (let y = 0; y < info.height; y++) mean += rowSums[y];
    mean /= Math.max(1, info.height);

    let variance = 0;
    for (let y = 0; y < info.height; y++) {
      const d = rowSums[y] - mean;
      variance += d * d;
    }
    variance /= Math.max(1, info.height);

    if (variance > bestVariance) {
      bestVariance = variance;
      bestAngle = angle;
    }
  }

  return bestAngle;
}

/**
 * Adaptive image restoration & preprocessing pipeline for BOTH clear and unclear scans
 * (blurry, faded, low-resolution, dark/underexposed, washed-out, skewed, or noisy).
 * Reusable for standalone images, rasterized PDF pages, and embedded DOCX images.
 */
export async function preprocessImageBuffer(
  inputBuffer: Buffer,
  processedDir: string | null,
  outputBasename: string,
): Promise<PreprocessOutput> {
  if (processedDir) {
    await fs.mkdir(processedDir, { recursive: true });
  }

  const baseImage = sharp(inputBuffer).rotate();
  const [meta, stats] = await Promise.all([baseImage.metadata(), baseImage.stats()]);

  const origWidth = meta.width ?? 0;
  const origHeight = meta.height ?? 0;
  const meanLum = Number((stats.channels[0]?.mean ?? 128).toFixed(1));
  const contrastStd = Number((stats.channels[0]?.stdev ?? 40).toFixed(1));

  // Measure edge sharpness on a normalized 480px grayscale sample
  const sharpProbe = await sharp(inputBuffer)
    .rotate()
    .grayscale()
    .resize({ width: 480, withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const sharpnessScore = computeLaplacianSharpness(
    sharpProbe.data,
    sharpProbe.info.width,
    sharpProbe.info.height,
  );

  // Detect quality issues honestly
  const qualityIssues: string[] = [];
  if (origWidth > 0 && origWidth < 1000) qualityIssues.push('low_resolution');
  if (sharpnessScore < 140) qualityIssues.push('blurry_or_soft_focus');
  if (contrastStd < 42) qualityIssues.push('low_contrast_faded');
  if (meanLum < 95) qualityIssues.push('underexposed_dark');
  if (meanLum > 230) qualityIssues.push('overexposed_washed_out');

  const estimatedSkewDeg = await estimateSkewDegrees(inputBuffer);
  if (Math.abs(estimatedSkewDeg) >= 2) qualityIssues.push(`skewed_${estimatedSkewDeg}deg`);

  const isUnclear = qualityIssues.length > 0;
  const qualityAssessment: 'clear' | 'unclear' = isUnclear ? 'unclear' : 'clear';
  const operations: string[] = ['exif_auto_orient', 'grayscale_conversion'];

  // Build adaptive restoration pipeline (preserves white paper background while recovering faded/blurry ink)
  let pipeline = sharp(inputBuffer).rotate().grayscale();

  // 1. Resolution normalization (Lanczos3 upscaling for small/unclear scans)
  if (origWidth > 0 && origWidth < 1800) {
    const scaleFactor = isUnclear ? 2.4 : 1.8;
    const targetWidth = Math.min(2600, Math.max(1800, Math.round(origWidth * scaleFactor)));
    pipeline = pipeline.resize({ width: targetWidth, kernel: sharp.kernel.lanczos3 });
    operations.push(`upscale_lanczos3_${origWidth}px_to_${targetWidth}px`);
  } else if (origWidth > 3200) {
    pipeline = pipeline.resize({ width: 2600 });
    operations.push(`downscale_${origWidth}px_to_2600px`);
  }

  // 2. Deskew correction (fill rotated corners with local paper tone to avoid artificial black triangles)
  const borderFill = Math.max(180, Math.min(255, Math.round(meanLum)));
  if (estimatedSkewDeg !== 0) {
    pipeline = pipeline.rotate(estimatedSkewDeg, {
      background: { r: borderFill, g: borderFill, b: borderFill, alpha: 1 },
    });
    operations.push(`deskew_correction_${estimatedSkewDeg}deg`);
  }

  // Materialize raw pixels between full-frame histogram/convolution passes so libvips does
  // not re-evaluate upstream median/normalize filters repeatedly across overlapping tiles.
  if (!isUnclear || origWidth >= 900) {
    pipeline = pipeline.median(3);
    operations.push('median_noise_reduction_3x3');
  }
  const stage1Raw = await pipeline.grayscale().raw().toBuffer({ resolveWithObject: true });
  let stagePipeline = sharp(stage1Raw.data, {
    raw: {
      width: stage1Raw.info.width,
      height: stage1Raw.info.height,
      channels: stage1Raw.info.channels,
    },
  });

  // 4. Illumination & contrast recovery (stretch ink to pure black and paper to pure white)
  if (meanLum < 95) {
    // Underexposed/dark scan: lift midtones then percentile-normalize
    stagePipeline = stagePipeline.gamma(1.7).normalize({ lower: 1, upper: 96 });
    operations.push('gamma_brightening_1.7', 'percentile_contrast_normalization');
  } else if (meanLum > 230 || contrastStd < 42) {
    // Faded / washed-out / low-contrast scan: clip darkest 0.5% to black and brightest 95% to white
    stagePipeline = stagePipeline.normalize({ lower: 0.5, upper: 95 });
    operations.push('faded_ink_percentile_stretch');
  } else {
    stagePipeline = stagePipeline.normalize({ lower: 1, upper: 98 });
    operations.push('histogram_normalization');
  }
  const stage2Raw = await stagePipeline.grayscale().raw().toBuffer({ resolveWithObject: true });

  // 5. Edge restoration / deblurring (unsharp mask tuned for printed text strokes)
  // Keep explicit .grayscale() after sharpen() so libvips stays single-channel b-w.
  let finalRaw: { data: Buffer; info: OutputInfo };
  if (isUnclear) {
    const sharpenedRaw = await sharp(stage2Raw.data, {
      raw: {
        width: stage2Raw.info.width,
        height: stage2Raw.info.height,
        channels: stage2Raw.info.channels,
      },
    })
      .sharpen({ sigma: 1.6, m1: 0.8, m2: 2.2 })
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    finalRaw = await sharp(sharpenedRaw.data, {
      raw: {
        width: sharpenedRaw.info.width,
        height: sharpenedRaw.info.height,
        channels: sharpenedRaw.info.channels,
      },
    })
      .normalize({ lower: 0.5, upper: 96 })
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    operations.push('deblur_unsharp_mask_strong', 'post_deblur_white_balance');
  } else {
    finalRaw = await sharp(stage2Raw.data, {
      raw: {
        width: stage2Raw.info.width,
        height: stage2Raw.info.height,
        channels: stage2Raw.info.channels,
      },
    })
      .sharpen({ sigma: 1.0 })
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    operations.push('unsharp_mask_sharpening');
  }

  const finalSharpInput = () =>
    sharp(finalRaw.data, {
      raw: {
        width: finalRaw.info.width,
        height: finalRaw.info.height,
        channels: finalRaw.info.channels,
      },
    });

  const processedFilename = `${outputBasename}-processed.png`;
  const processedFilePath = processedDir ? path.join(processedDir, processedFilename) : null;
  const enhancedBuffer = await finalSharpInput().png({ compressionLevel: 6 }).toBuffer();
  if (processedFilePath) {
    await fs.writeFile(processedFilePath, enhancedBuffer);
  }

  // 6. Generate secondary Otsu adaptive-binarized variant for dual-pass OCR on unclear/low-contrast images
  let secondaryBinarizedPath: string | null = null;
  let secondaryBinarizedBuffer: Buffer | null = null;
  if (isUnclear || contrastStd < 58) {
    const rawGray = finalRaw.data;
    const pixelCount = rawGray.length;
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < pixelCount; i++) {
      const v = rawGray[i];
      sum += v;
      sumSq += v * v;
    }
    const outMean = pixelCount > 0 ? sum / pixelCount : 220;
    const outStd = pixelCount > 0 ? Math.sqrt(Math.max(0, sumSq / pixelCount - outMean * outMean)) : 35;
    let otsu = computeOtsuThreshold(rawGray);
    // Paper-preserving guard: never threshold above paper background mean
    if (outMean > 170 && otsu > outMean - Math.max(12, outStd * 0.4)) {
      otsu = Math.max(80, Math.round(outMean - Math.max(18, outStd * 0.7)));
    }
    secondaryBinarizedBuffer = await finalSharpInput()
      .threshold(otsu)
      .png({ compressionLevel: 6 })
      .toBuffer();
    if (processedDir) {
      const binFilename = `${outputBasename}-binarized.png`;
      secondaryBinarizedPath = path.join(processedDir, binFilename);
      await fs.writeFile(secondaryBinarizedPath, secondaryBinarizedBuffer);
    }
    operations.push(`otsu_binarization_variant_t${otsu}`);
  }

  return {
    processedFilePath,
    processedFilename,
    secondaryBinarizedPath,
    processedBuffer: enhancedBuffer,
    secondaryBinarizedBuffer,
    metadata: {
      applied: true,
      engine: 'sharp-libvips-cv (adaptive clear/unclear restoration profile)',
      originalWidth: origWidth,
      originalHeight: origHeight,
      processedWidth: finalRaw.info.width ?? origWidth,
      processedHeight: finalRaw.info.height ?? origHeight,
      meanLuminanceBefore: meanLum,
      contrastStdBefore: contrastStd,
      sharpnessScore,
      estimatedSkewDeg,
      qualityAssessment,
      qualityIssues,
      operations,
      notes: isUnclear
        ? `Unclear scan detected (${qualityIssues.join(', ')}). Applied adaptive upscaling, deskew, percentile ink recovery, deblurring, and dual-pass Otsu OCR while preserving original untouched.`
        : 'Clear scan detected. Applied gentle resolution normalization, deskew, denoising, and sharpening while preserving original untouched.',
    },
  };
}

/**
 * Entry point for standalone uploaded files.
 * For PDFs and DOCX files, rasterization and embedded-image preprocessing are invoked inside ocrEngine.
 */
export async function preprocessDocumentBuffer(
  inputBuffer: Buffer,
  documentType: DocumentType,
  outputBasename: string,
  processedDir: string | null = null,
): Promise<PreprocessOutput> {
  if (documentType !== 'scanned_image') {
    return {
      processedFilePath: null,
      processedFilename: null,
      secondaryBinarizedPath: null,
      processedBuffer: null,
      secondaryBinarizedBuffer: null,
      metadata: {
        applied: false,
        engine: 'deferred',
        operations: [],
        notes:
          documentType === 'plain_text'
            ? 'Plain text document does not require raster image preprocessing.'
            : documentType === 'pdf_document'
              ? 'PDF document will use embedded text extraction or automatic 300-DPI rasterization + adaptive image restoration if scanned.'
              : 'DOCX document will extract typed text and automatically restore + OCR any embedded clear or unclear images.',
      },
    };
  }

  return preprocessImageBuffer(inputBuffer, processedDir, outputBasename);
}

/**
 * Entry point for standalone uploaded files.
 * For PDFs and DOCX files, rasterization and embedded-image preprocessing are invoked inside ocrEngine.
 */
export async function preprocessDocument(
  originalFilePath: string,
  processedDir: string,
  documentType: DocumentType,
  outputBasename: string,
): Promise<PreprocessOutput> {
  if (documentType !== 'scanned_image') {
    return preprocessDocumentBuffer(Buffer.alloc(0), documentType, outputBasename, processedDir);
  }

  const inputBuffer = await fs.readFile(originalFilePath);
  return preprocessImageBuffer(inputBuffer, processedDir, outputBasename);
}
