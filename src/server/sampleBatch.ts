import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ORIGINALS_DIR, orchestrateDocumentProcessing } from '../pipeline/orchestrator.ts';
import type { DocumentType } from '../types/bhoomi.ts';

interface SampleDefinition {
  originalFilename: string;
  mimeType: string;
  documentType: DocumentType;
  languageHint: 'eng' | 'hin' | 'eng+hin';
  textContent?: string;
  generateScannedImage?: boolean;
}

const SAMPLE_DOCUMENTS: SampleDefinition[] = [
  {
    originalFilename: 'MH_Pune_Shirur_7-12_Extract.txt',
    mimeType: 'text/plain',
    documentType: 'plain_text',
    languageHint: 'eng',
    textContent: `GOVERNMENT OF MAHARASHTRA — REVENUE DEPARTMENT
RECORD OF RIGHTS (FORM 7/12 EXTRACT)

Owner Name: Ramesh Kumar Deshmukh
Survey Number: 142/2A
Khasra Number: 88/4
Khata Number: KH-2041
Total Area: 2.45 Hectares
Village: Shirur
Tehsil: Haveli
District: Pune
Land Type: Irrigated Agricultural
Ownership Details: Bhumidhar Class I (Self-Cultivated)
Mutation Number: MUT-2024-8841
Registration Number: REG-MH-2021-44102`,
  },
  {
    originalFilename: 'UP_Lucknow_Khatauni_Hindi.txt',
    mimeType: 'text/plain',
    documentType: 'plain_text',
    languageHint: 'hin',
    textContent: `उत्तर प्रदेश राजस्व परिषद — उद्धरण खतौनी (प्रमाणित प्रति)

भूमि स्वामी का नाम: श्रीमती कमला देवी शर्मा
सर्वे क्रमांक: २४५/३
खसरा संख्या: ११२/क
खाता संख्या: ००४१८
कुल क्षेत्रफल: ३.७५ हेक्टेयर
ग्राम: रामपुर कलां
तहसील: सदर
जिला: लखनऊ
भूमि का प्रकार: सिंचित कृषि
स्वामित्व विवरण: संक्रमणीय भूमिधर (पैतृक)
नामांतरण संख्या: नाम-२०२३-७१२
पंजीकरण संख्या: निब-२०२२-९९०४`,
  },
  {
    originalFilename: 'Legacy_Register_1984_Incomplete.txt',
    mimeType: 'text/plain',
    documentType: 'plain_text',
    languageHint: 'eng+hin',
    textContent: `LEGACY TALUKA REVENUE REGISTER (FADED ENTRY — 1984)
Owner Name:
Survey Number: 91/4B
Khasra Number: 33/1
Area: 1.90 Acres
Village: Khed
District: Satara
Land Type: Unirrigated Agricultural
Ownership Details: Joint family holding (faded margin notes)`,
  },
  {
    originalFilename: 'Jamabandi_Area_Anomaly_Nashik.txt',
    mimeType: 'text/plain',
    documentType: 'plain_text',
    languageHint: 'eng',
    textContent: `REVENUE EXTRACT — JAMABANDI REGISTER
Owner Name: Maheshwar Rao Patil
Survey Number: 308/1
Khasra Number: 119/A
Khata Number: KH-772
Area: 4.5? (smudged)
Village: Sinnar
Tehsil: Sinnar
District: Nashik
Land Type: Agricultural
Ownership Details: Occupancy Class I`,
  },
  {
    originalFilename: 'MH_Pune_Shirur_Duplicate_Scan.txt',
    mimeType: 'text/plain',
    documentType: 'plain_text',
    languageHint: 'eng',
    textContent: `REVENUE OFFICE RE-SCAN — DUPLICATE ENTRY CHECK
Owner Name: Ramesh K. Deshmukh
Survey Number: 142/2A
Khasra Number: 88/4
Khata Number: KH-2041
Total Area: 2.80 Hectares
Village: Shirur
Tehsil: Haveli
District: Pune
Land Type: Irrigated Agricultural
Ownership Details: Bhumidhar Class I
Mutation Number: MUT-2025-0109`,
  },
  {
    originalFilename: 'Scanned_Extract_Satara_Wai.png',
    mimeType: 'image/png',
    documentType: 'scanned_image',
    languageHint: 'eng',
    generateScannedImage: true,
  },
];

async function createRealisticScannedLandRecordPng(outputPath: string): Promise<number> {
  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="1100" height="820" viewBox="0 0 1100 820">
    <rect width="1100" height="820" fill="#EAE4D3" />
    <rect x="34" y="34" width="1032" height="752" fill="#F2EDE0" stroke="#7A7363" stroke-width="2" />
    <g transform="rotate(-1.2 550 410)" font-family="DejaVu Sans, Arial, sans-serif" fill="#23211D">
      <text x="550" y="96" text-anchor="middle" font-size="28" font-weight="700">STATE LAND REVENUE ADMINISTRATION</text>
      <text x="550" y="132" text-anchor="middle" font-size="20" font-weight="600">LAND RECORD EXTRACT (FORM 7/12 — ARCHIVE SCAN)</text>
      <line x1="90" y1="158" x2="1010" y2="158" stroke="#5E584C" stroke-width="2" />

      <text x="100" y="218" font-size="24">Owner Name: Vikram Singh Chauhan</text>
      <text x="100" y="266" font-size="24">Survey Number: 512/4A</text>
      <text x="100" y="314" font-size="24">Khasra Number: 140/2</text>
      <text x="100" y="362" font-size="24">Khata Number: KH-3319</text>
      <text x="100" y="410" font-size="24">Total Area: 1.85 Hectares</text>
      <text x="100" y="458" font-size="24">Village: Wai</text>
      <text x="100" y="506" font-size="24">Tehsil: Wai</text>
      <text x="100" y="554" font-size="24">District: Satara</text>
      <text x="100" y="602" font-size="24">Land Type: Agricultural</text>
      <text x="100" y="650" font-size="24">Ownership Details: Bhumidhar Self-Cultivated</text>
      <text x="100" y="698" font-size="24">Mutation Number: MUT-2024-5520</text>
      <text x="100" y="746" font-size="24">Registration Number: REG-MH-2020-18922</text>
    </g>
  </svg>`;

  await sharp(Buffer.from(svg)).png().toFile(outputPath);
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
    let sizeBytes = 0;

    if (sample.generateScannedImage) {
      sizeBytes = await createRealisticScannedLandRecordPng(targetPath);
    } else {
      const content = sample.textContent ?? '';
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
