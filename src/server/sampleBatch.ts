import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { orchestrateDocumentProcessing } from '../pipeline/orchestrator.ts';
import {
  getStorageProvider,
  originalStorageKey,
  type StorageProvider,
} from '../storage/storageProvider.ts';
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

async function renderSyntheticFixturePngBuffer(svgFixturePath: string): Promise<Buffer> {
  const svgBuffer = await fs.readFile(svgFixturePath);
  return sharp(svgBuffer).png().toBuffer();
}

export async function processSampleDocumentBatch(actor: {
  userId: number | null;
  actorLabel: string;
  storage?: StorageProvider;
}): Promise<Array<{ filename: string; documentId: number; landRecordId: number | null; status: string }>> {
  const storage = actor.storage ?? getStorageProvider();
  const results: Array<{
    filename: string;
    documentId: number;
    landRecordId: number | null;
    status: string;
  }> = [];

  for (const sample of SAMPLE_DOCUMENTS) {
    const ext = path.extname(sample.originalFilename);
    const storedFilename = `${crypto.randomUUID()}${ext}`;
    const fixturePath = path.join(FIXTURES_DIR, sample.fixtureFile);

    const fileBuffer = sample.renderSvgToPng
      ? await renderSyntheticFixturePngBuffer(fixturePath)
      : await fs.readFile(fixturePath);

    await storage.put(originalStorageKey(storedFilename), fileBuffer, {
      contentType: sample.mimeType,
    });

    const res = await orchestrateDocumentProcessing({
      originalFilename: sample.originalFilename,
      storedFilename,
      mimeType: sample.mimeType,
      fileSizeBytes: fileBuffer.byteLength,
      documentType: sample.documentType,
      languageHint: sample.languageHint,
      uploadedByUserId: actor.userId,
      actorLabel: actor.actorLabel,
      storage,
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
