import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ORIGINALS_DIR, orchestrateDocumentProcessing } from '../pipeline/orchestrator.ts';
import type { DocumentType } from '../types/bhoomi.ts';

export const FIXTURES_DIR = path.resolve(process.cwd(), 'tests', 'fixtures');

interface SampleDefinition {
  originalFilename: string;
  fixtureFile: string;
  mimeType: string;
  documentType: DocumentType;
  languageHint: 'eng' | 'hin' | 'eng+hin';
  renderSvgToPng?: boolean;
}

export const SAMPLE_DOCUMENTS: SampleDefinition[] = [
  {
    originalFilename: 'Synthetic_Form_7-12_Extract.txt',
    fixtureFile: 'synthetic_form_7_12_extract.txt',
    mimeType: 'text/plain',
    documentType: 'plain_text',
    languageHint: 'eng',
  },
  {
    originalFilename: 'Synthetic_Khatauni_Hindi.txt',
    fixtureFile: 'synthetic_khatauni_hindi.txt',
    mimeType: 'text/plain',
    documentType: 'plain_text',
    languageHint: 'hin',
  },
  {
    originalFilename: 'Synthetic_Legacy_Incomplete.txt',
    fixtureFile: 'synthetic_legacy_incomplete.txt',
    mimeType: 'text/plain',
    documentType: 'plain_text',
    languageHint: 'eng+hin',
  },
  {
    originalFilename: 'Synthetic_Jamabandi_Area_Anomaly.txt',
    fixtureFile: 'synthetic_jamabandi_area_anomaly.txt',
    mimeType: 'text/plain',
    documentType: 'plain_text',
    languageHint: 'eng',
  },
  {
    originalFilename: 'Synthetic_Duplicate_Scan.txt',
    fixtureFile: 'synthetic_duplicate_scan.txt',
    mimeType: 'text/plain',
    documentType: 'plain_text',
    languageHint: 'eng',
  },
  {
    originalFilename: 'Synthetic_Scanned_Extract.png',
    fixtureFile: 'synthetic_scanned_extract.svg',
    mimeType: 'image/png',
    documentType: 'scanned_image',
    languageHint: 'eng',
    renderSvgToPng: true,
  },
];

async function renderSyntheticFixturePng(svgFixturePath: string, outputPath: string): Promise<number> {
  const svgBuffer = await fs.readFile(svgFixturePath);
  await sharp(svgBuffer).png().toFile(outputPath);
  const stat = await fs.stat(outputPath);
  return stat.size;
}

export async function processSampleDocumentBatch(actor: {
  userId: number | null;
  actorLabel: string;
}): Promise<Array<{ filename: string; documentId: number; landRecordId: number | null; status: string }>> {
  await fs.mkdir(ORIGINALS_DIR, { recursive: true });
  const results: Array<{
    filename: string;
    documentId: number;
    landRecordId: number | null;
    status: string;
  }> = [];

  for (const sample of SAMPLE_DOCUMENTS) {
    const ext = path.extname(sample.originalFilename);
    const storedFilename = `${crypto.randomUUID()}${ext}`;
    const targetPath = path.join(ORIGINALS_DIR, storedFilename);
    const fixturePath = path.join(FIXTURES_DIR, sample.fixtureFile);
    let sizeBytes = 0;

    if (sample.renderSvgToPng) {
      sizeBytes = await renderSyntheticFixturePng(fixturePath, targetPath);
    } else {
      const content = await fs.readFile(fixturePath, 'utf-8');
      await fs.writeFile(targetPath, content, 'utf-8');
      sizeBytes = Buffer.byteLength(content, 'utf-8');
    }

    const res = await orchestrateDocumentProcessing({
      originalFilename: sample.originalFilename,
      storedFilename,
      originalFilePath: targetPath,
      mimeType: sample.mimeType,
      fileSizeBytes: sizeBytes,
      documentType: sample.documentType,
      languageHint: sample.languageHint,
      uploadedByUserId: actor.userId,
      actorLabel: actor.actorLabel,
    });

    results.push({
      filename: sample.originalFilename,
      documentId: res.documentId,
      landRecordId: res.landRecordId,
      status: res.processingStatus,
    });
  }

  return results;
}
