import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { LAND_FIELD_ORDER, type DocumentType, type LandFieldName } from '../src/types/bhoomi.ts';

/**
 * Deterministic PRNG (Mulberry32) with fixed seed so degraded scan generation
 * is 100% reproducible byte-for-byte across machines.
 */
const EVAL_SEED = 20261220;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type EvalFields = Record<LandFieldName, string | null>;

interface EvalDocSpec {
  id: string;
  ext: 'txt' | 'png';
  documentType: DocumentType;
  languageHint: 'eng' | 'hin' | 'eng+hin';
  script: 'latin' | 'devanagari' | 'bilingual';
  quality: 'digital_text' | 'clean_scan' | 'degraded_scan';
  variant: 'standard' | 'tricky';
  title: string;
  subtitle: string;
  lines: string[];
  groundTruth: EvalFields;
  degradation?: {
    skewDeg: number;
    blurSigma: number;
    brightness: number;
    saturation: number;
    scale: number;
    noiseSpeckles: number;
    bgHex: string;
    inkHex: string;
  };
  notes: string;
}

const EVAL_ROOT = path.resolve(process.cwd(), 'tests', 'eval');
const DOCS_DIR = path.join(EVAL_ROOT, 'docs');
const GT_DIR = path.join(EVAL_ROOT, 'ground-truth');

function emptyFields(overrides: Partial<EvalFields>): EvalFields {
  const fields = {} as EvalFields;
  for (const key of LAND_FIELD_ORDER) {
    fields[key] = overrides[key] ?? null;
  }
  return fields;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildSvgDocument(spec: EvalDocSpec, rng: () => number): string {
  const width = 1120;
  const lineSpacing = spec.script === 'latin' ? 44 : 46;
  const startY = 198;
  const height = Math.max(820, startY + spec.lines.length * lineSpacing + 70);
  const bg = spec.degradation?.bgHex ?? '#FAF9F5';
  const paper = spec.degradation ? '#EFEAD8' : '#FFFFFF';
  const ink = spec.degradation?.inkHex ?? '#16181A';
  const border = spec.degradation ? '#8B826E' : '#CBD5E1';
  const skew = spec.degradation?.skewDeg ?? 0;
  const fontFamily =
    spec.script === 'latin'
      ? 'DejaVu Sans, Arial, sans-serif'
      : 'Noto Sans Devanagari, DejaVu Sans, sans-serif';

  const speckles: string[] = [];
  const count = spec.degradation?.noiseSpeckles ?? 0;
  for (let i = 0; i < count; i++) {
    const cx = Math.round(rng() * width);
    const cy = Math.round(rng() * height);
    const r = (0.8 + rng() * 1.9).toFixed(1);
    const opacity = (0.14 + rng() * 0.28).toFixed(2);
    speckles.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="#4A4539" opacity="${opacity}" />`);
  }

  const faintLines: string[] = [];
  if (spec.degradation) {
    const streakCount = 4 + Math.floor(rng() * 5);
    for (let i = 0; i < streakCount; i++) {
      const y = Math.round(80 + rng() * (height - 140));
      faintLines.push(
        `<line x1="20" y1="${y}" x2="${width - 20}" y2="${y + Math.round((rng() - 0.5) * 6)}" stroke="#9C927E" stroke-width="0.9" opacity="0.22" />`,
      );
    }
  }

  const textElements = spec.lines.map((line, idx) => {
    const y = startY + idx * lineSpacing;
    return `<text x="92" y="${y}" font-size="${spec.script === 'latin' ? 23 : 22}" font-weight="400">${escapeXml(line)}</text>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="${bg}" />
  <rect x="30" y="30" width="${width - 60}" height="${height - 60}" fill="${paper}" stroke="${border}" stroke-width="2" />
  <g transform="rotate(${skew} ${width / 2} ${height / 2})" font-family="${fontFamily}" fill="${ink}">
    <text x="${width / 2}" y="92" text-anchor="middle" font-size="26" font-weight="700">${escapeXml(spec.title)}</text>
    <text x="${width / 2}" y="128" text-anchor="middle" font-size="18" font-weight="600">${escapeXml(spec.subtitle)}</text>
    <line x1="82" y1="150" x2="${width - 82}" y2="150" stroke="${border}" stroke-width="2" />
    ${textElements.join('\n    ')}
  </g>
  ${faintLines.join('\n  ')}
  ${speckles.join('\n  ')}
</svg>`;
}

async function renderScanPng(spec: EvalDocSpec, rng: () => number): Promise<Buffer> {
  const svg = buildSvgDocument(spec, rng);
  let pipeline = sharp(Buffer.from(svg, 'utf-8'), { density: 150 });

  if (spec.degradation) {
    const { scale, blurSigma, brightness, saturation } = spec.degradation;
    const targetWidth = Math.round(1120 * scale);
    pipeline = pipeline
      .resize({ width: targetWidth })
      .modulate({ brightness, saturation });
    if (blurSigma > 0.3) {
      pipeline = pipeline.blur(blurSigma);
    }
    // Bake in realistic slight compression artifacting deterministically
    const jpegBuf = await pipeline.jpeg({ quality: 62 }).toBuffer();
    return sharp(jpegBuf).png().toBuffer();
  }

  return pipeline.png().toBuffer();
}

function buildSpecs(): EvalDocSpec[] {
  const specs: EvalDocSpec[] = [
    // --- 1. English Digital Text (Standard) : eval_01..eval_04 ---
    {
      id: 'eval_01',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'eng',
      script: 'latin',
      quality: 'digital_text',
      variant: 'standard',
      title: 'SYNTHETIC FORM 7/12',
      subtitle: 'SAMPLE REVENUE RECORD',
      lines: [
        'SYNTHETIC EVALUATION FIXTURE — NOT A REAL LAND RECORD',
        'RECORD OF RIGHTS (FORM 7/12 EXTRACT)',
        'Owner Name: Demo Holder One',
        'Survey Number: SYN-101/1A',
        'Khasra Number: SYN-11/2',
        'Khata Number: KH-SYN-1001',
        'Total Area: 2.40 Hectares',
        'Village: Samplepur',
        'Tehsil: Demo Tehsil',
        'District: Testnagar',
        'Land Type: Irrigated Agricultural',
        'Ownership Details: Bhumidhar Class I (Synthetic)',
        'Mutation Number: MUT-SYN-101',
        'Registration Number: REG-SYN-1001',
      ],
      groundTruth: emptyFields({
        ownerName: 'Demo Holder One',
        surveyNumber: 'SYN-101/1A',
        khasraNumber: 'SYN-11/2',
        khataNumber: 'KH-SYN-1001',
        area: '2.40',
        areaUnit: 'Hectare',
        village: 'Samplepur',
        tehsil: 'Demo Tehsil',
        district: 'Testnagar',
        landType: 'Irrigated Agricultural',
        ownershipDetails: 'Bhumidhar Class I (Synthetic)',
        mutationNumber: 'MUT-SYN-101',
        registrationNumber: 'REG-SYN-1001',
      }),
      notes: 'Clean English Form 7/12 synthetic text with all 13 fields.',
    },
    {
      id: 'eval_02',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'eng',
      script: 'latin',
      quality: 'digital_text',
      variant: 'standard',
      title: 'SYNTHETIC JAMABANDI',
      subtitle: 'SAMPLE REVENUE RECORD',
      lines: [
        'SYNTHETIC EVALUATION FIXTURE — JAMABANDI REGISTER',
        'Owner Name: Sample Farmer Two',
        'Survey Number: SYN-204/3',
        'Khasra Number: SYN-22/5',
        'Khata Number: KH-SYN-2002',
        'Plot Area: 5.50 Acres',
        'Village: Testwadi',
        'Tehsil: North Block',
        'District: Demodist',
        'Land Type: Unirrigated Agricultural',
        'Ownership Details: Joint Tenure (Synthetic)',
        'Mutation Number: MUT-SYN-202',
        'Registration Number: REG-SYN-2002',
      ],
      groundTruth: emptyFields({
        ownerName: 'Sample Farmer Two',
        surveyNumber: 'SYN-204/3',
        khasraNumber: 'SYN-22/5',
        khataNumber: 'KH-SYN-2002',
        area: '5.50',
        areaUnit: 'Acre',
        village: 'Testwadi',
        tehsil: 'North Block',
        district: 'Demodist',
        landType: 'Unirrigated Agricultural',
        ownershipDetails: 'Joint Tenure (Synthetic)',
        mutationNumber: 'MUT-SYN-202',
        registrationNumber: 'REG-SYN-2002',
      }),
      notes: 'Clean English Jamabandi with Acres unit.',
    },
    {
      id: 'eval_03',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'eng',
      script: 'latin',
      quality: 'digital_text',
      variant: 'standard',
      title: 'SYNTHETIC SALE DEED',
      subtitle: 'SAMPLE SUMMARY',
      lines: [
        'SYNTHETIC EVALUATION FIXTURE — SALE DEED ABSTRACT',
        'Owner Name: Fixture Buyer Three',
        'Survey Number: SYN-309/B',
        'Khasra Number: SYN-33/1',
        'Khata Number: KH-SYN-3003',
        'Area: 185.75 Sq. Meter',
        'Village: Examplegaon',
        'Taluka: Model Taluka',
        'District: Mockpur',
        'Land Classification: Residential',
        'Ownership Details: Freehold Plot (Synthetic)',
        'Mutation Number: MUT-SYN-303',
        'Registration Number: REG-SYN-3003',
      ],
      groundTruth: emptyFields({
        ownerName: 'Fixture Buyer Three',
        surveyNumber: 'SYN-309/B',
        khasraNumber: 'SYN-33/1',
        khataNumber: 'KH-SYN-3003',
        area: '185.75',
        areaUnit: 'Sq. Meter',
        village: 'Examplegaon',
        tehsil: 'Model Taluka',
        district: 'Mockpur',
        landType: 'Residential',
        ownershipDetails: 'Freehold Plot (Synthetic)',
        mutationNumber: 'MUT-SYN-303',
        registrationNumber: 'REG-SYN-3003',
      }),
      notes: 'Clean English residential plot abstract with Sq. Meter unit.',
    },
    {
      id: 'eval_04',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'eng',
      script: 'latin',
      quality: 'digital_text',
      variant: 'standard',
      title: 'SYNTHETIC MUTATION EXTRACT',
      subtitle: 'SAMPLE RECORD',
      lines: [
        'SYNTHETIC EVALUATION FIXTURE — MUTATION EXTRACT',
        'Owner Name: Test Occupant Four',
        'Survey Number: SYN-415/2',
        'Khasra Number: SYN-44/7',
        'Khata Number: KH-SYN-4004',
        'Total Area: 12.00 Guntha',
        'Village: Dummykheda',
        'Tehsil: East Tehsil',
        'District: Samplezilla',
        'Land Type: Commercial',
        'Ownership Details: Leasehold (Synthetic)',
        'Mutation Number: MUT-SYN-404',
        'Registration Number: REG-SYN-4004',
      ],
      groundTruth: emptyFields({
        ownerName: 'Test Occupant Four',
        surveyNumber: 'SYN-415/2',
        khasraNumber: 'SYN-44/7',
        khataNumber: 'KH-SYN-4004',
        area: '12.00',
        areaUnit: 'Guntha',
        village: 'Dummykheda',
        tehsil: 'East Tehsil',
        district: 'Samplezilla',
        landType: 'Commercial',
        ownershipDetails: 'Leasehold (Synthetic)',
        mutationNumber: 'MUT-SYN-404',
        registrationNumber: 'REG-SYN-4004',
      }),
      notes: 'Clean English mutation extract with Guntha unit.',
    },

    // --- 2. English Digital Text (Tricky / Alternate Labels / Missing Fields) : eval_05..eval_08 ---
    {
      id: 'eval_05',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'eng',
      script: 'latin',
      quality: 'digital_text',
      variant: 'tricky',
      title: 'SYNTHETIC ALTERNATE LABELS',
      subtitle: 'TRICKY LAYOUT',
      lines: [
        'SYNTHETIC EVALUATION FIXTURE — ALTERNATE LABELS',
        'Name of the Pattadar: Demo Pattadar Five',
        'Gat No.: SYN-502/1 | Sheet: A',
        'Plot No.: SYN-55/9 | Zone: R2',
        'Khewat No.: KW-SYN-5005',
        'Extent: 1.25 ha.',
        'Mauza: Altgram | Circle: East',
        'Taluk: West Taluk',
        'Dist.: Testnagar',
        'Land Use: Industrial',
        'Tenure Type: Industrial Lease (Synthetic)',
        'Ferfar No.: FER-SYN-505',
        'Deed No.: DEED-SYN-5005',
      ],
      groundTruth: emptyFields({
        ownerName: 'Demo Pattadar Five',
        surveyNumber: 'SYN-502/1',
        khasraNumber: 'SYN-55/9',
        khataNumber: 'KW-SYN-5005',
        area: '1.25',
        areaUnit: 'Hectare',
        village: 'Altgram',
        tehsil: 'West Taluk',
        district: 'Testnagar',
        landType: 'Industrial',
        ownershipDetails: 'Industrial Lease (Synthetic)',
        mutationNumber: 'FER-SYN-505',
        registrationNumber: 'DEED-SYN-5005',
      }),
      notes: 'Multi-column pipe-delimited lines and alternate revenue labels (Gat, Khewat, Extent, Ferfar, Deed).',
    },
    {
      id: 'eval_06',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'eng',
      script: 'latin',
      quality: 'digital_text',
      variant: 'tricky',
      title: 'SYNTHETIC PARTIAL RECORD',
      subtitle: 'MISSING FIELDS',
      lines: [
        'SYNTHETIC EVALUATION FIXTURE — INCOMPLETE ARCHIVE',
        'Owner Name: Legacy Holder Six',
        'Survey Number: SYN-610/C',
        'Khasra Number: N/A',
        'Khata Number: Unknown',
        'Area: 0.90 Acres',
        'Village: Oldsamplepur',
        'Tehsil: ---',
        'District: Demodist',
        'Land Type: Forest Land',
      ],
      groundTruth: emptyFields({
        ownerName: 'Legacy Holder Six',
        surveyNumber: 'SYN-610/C',
        area: '0.90',
        areaUnit: 'Acre',
        village: 'Oldsamplepur',
        district: 'Demodist',
        landType: 'Forest Land',
      }),
      notes: 'Tests placeholder rejection (N/A, Unknown, ---) and honest null abstention on missing fields.',
    },
    {
      id: 'eval_07',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'eng',
      script: 'latin',
      quality: 'digital_text',
      variant: 'tricky',
      title: 'SYNTHETIC NARRATIVE EXTRACT',
      subtitle: 'UNLABELED PROSE',
      lines: [
        'SYNTHETIC EVALUATION FIXTURE — PROSE CERTIFICATE',
        'This certifies that Demo Citizen Seven holds agricultural parcel',
        'bearing survey SYN 714/2 in village Prosepur, tehsil Demo Tehsil,',
        'district Mockpur, measuring approximately 3.10 hectares.',
        'Land Type: Agricultural',
      ],
      groundTruth: emptyFields({
        ownerName: 'Demo Citizen Seven',
        surveyNumber: 'SYN-714/2',
        area: '3.10',
        areaUnit: 'Hectare',
        village: 'Prosepur',
        tehsil: 'Demo Tehsil',
        district: 'Mockpur',
        landType: 'Agricultural',
      }),
      notes: 'Deliberately hard prose-style certificate without key:value colons to measure real recall gaps.',
    },
    {
      id: 'eval_08',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'eng',
      script: 'latin',
      quality: 'digital_text',
      variant: 'tricky',
      title: 'SYNTHETIC AREA SEPARATED',
      subtitle: 'UNIT ON SEPARATE LINE',
      lines: [
        'SYNTHETIC EVALUATION FIXTURE — SPLIT AREA UNIT',
        'Khatedar Name = Demo Khatedar Eight',
        'Survey # = SYN-822/A',
        'Area = 4.25',
        'Measurement Unit = Bigha',
        'Village Name = Bighagram',
        'Sub-Division = South Block',
        'District = Samplezilla',
        'Category = Barren / Wasteland',
        'Registration ID = REG-SYN-8008',
      ],
      groundTruth: emptyFields({
        ownerName: 'Demo Khatedar Eight',
        surveyNumber: 'SYN-822/A',
        area: '4.25',
        areaUnit: 'Bigha',
        village: 'Bighagram',
        tehsil: 'South Block',
        district: 'Samplezilla',
        landType: 'Barren / Wasteland',
        registrationNumber: 'REG-SYN-8008',
      }),
      notes: 'Uses = separator and split Area + Measurement Unit lines.',
    },

    // --- 3. Hindi/Devanagari Digital Text (Standard) : eval_09..eval_12 ---
    {
      id: 'eval_09',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'hin',
      script: 'devanagari',
      quality: 'digital_text',
      variant: 'standard',
      title: 'कृत्रिम खतौनी',
      subtitle: 'नमूना राजस्व अभिलेख',
      lines: [
        'कृत्रिम परीक्षण दस्तावेज़ — वास्तविक भूमि अभिलेख नहीं',
        'भूमि स्वामी का नाम: नमूना धारक नौ',
        'सर्वे क्रमांक: १५२/१',
        'खसरा संख्या: ४५/क',
        'खाता संख्या: ००९०१',
        'कुल क्षेत्रफल: ३.२० हेक्टेयर',
        'ग्राम: नमूनाग्राम',
        'तहसील: परीक्षण तहसील',
        'जिला: नमूनानगर',
        'भूमि का प्रकार: सिंचित कृषि',
        'स्वामित्व विवरण: संक्रमणीय भूमिधर (कृत्रिम)',
        'नामांतरण संख्या: नाम-SYN-09',
        'पंजीकरण संख्या: निब-SYN-009',
      ],
      groundTruth: emptyFields({
        ownerName: 'नमूना धारक नौ',
        surveyNumber: '152/1',
        khasraNumber: '45/क',
        khataNumber: '00901',
        area: '3.20',
        areaUnit: 'Hectare',
        village: 'नमूनाग्राम',
        tehsil: 'परीक्षण तहसील',
        district: 'नमूनानगर',
        landType: 'Irrigated Agricultural',
        ownershipDetails: 'संक्रमणीय भूमिधर (कृत्रिम)',
        mutationNumber: 'नाम-SYN-09',
        registrationNumber: 'निब-SYN-009',
      }),
      notes: 'Standard Hindi Khatauni with Devanagari numerals and all 13 fields.',
    },
    {
      id: 'eval_10',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'hin',
      script: 'devanagari',
      quality: 'digital_text',
      variant: 'standard',
      title: 'कृत्रिम जमाबंदी',
      subtitle: 'नमूना अभिलेख',
      lines: [
        'कृत्रिम परीक्षण दस्तावेज़ — जमाबंदी प्रति',
        'खातेदार का नाम: कृत्रिम किसान दस',
        'सर्वे संख्या: २६०/२',
        'खसरा क्रमांक: ८८/ख',
        'जमाबंदी संख्या: ०१०२',
        'रकबा: ६.५० एकड़',
        'मौजा: उदाहरणपुर',
        'तालुका: मॉडल तालुका',
        'जनपद: टेस्टनगर',
        'भूमि श्रेणी: असिंचित कृषि',
        'स्वामित्व प्रकार: संयुक्त खातेदार (कृत्रिम)',
        'नामांतरण क्रमांक: नाम-SYN-10',
        'पंजीकरण क्रमांक: निब-SYN-010',
      ],
      groundTruth: emptyFields({
        ownerName: 'कृत्रिम किसान दस',
        surveyNumber: '260/2',
        khasraNumber: '88/ख',
        khataNumber: '0102',
        area: '6.50',
        areaUnit: 'Acre',
        village: 'उदाहरणपुर',
        tehsil: 'मॉडल तालुका',
        district: 'टेस्टनगर',
        landType: 'Unirrigated Agricultural',
        ownershipDetails: 'संयुक्त खातेदार (कृत्रिम)',
        mutationNumber: 'नाम-SYN-10',
        registrationNumber: 'निब-SYN-010',
      }),
      notes: 'Hindi Jamabandi with alternate Devanagari labels (रकबा, मौजा, जनपद) and एकड़ unit.',
    },
    {
      id: 'eval_11',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'hin',
      script: 'devanagari',
      quality: 'digital_text',
      variant: 'standard',
      title: 'कृत्रिम आवासीय भूखंड',
      subtitle: 'नमूना विवरण',
      lines: [
        'कृत्रिम परीक्षण दस्तावेज़ — आवासीय भूखंड',
        'मालिक का नाम: मॉडल क्रेता ग्यारह',
        'सर्वे नं.: ३१८/ग',
        'खसरा नं.: ६४/३',
        'खाता क्रमांक: १११०',
        'क्षेत्रफल: २४०.०० वर्ग मीटर',
        'गाँव: डमीवाडी',
        'तहसील: पूर्व तहसील',
        'ज़िला: नमूनाज़िला',
        'जमीन का प्रकार: आवासीय',
        'स्वामित्व विवरण: पूर्ण स्वामित्व (कृत्रिम)',
        'दाखिल खारिज संख्या: दख-SYN-11',
        'रजिस्ट्री संख्या: रज-SYN-011',
      ],
      groundTruth: emptyFields({
        ownerName: 'मॉडल क्रेता ग्यारह',
        surveyNumber: '318/ग',
        khasraNumber: '64/3',
        khataNumber: '1110',
        area: '240.00',
        areaUnit: 'Sq. Meter',
        village: 'डमीवाडी',
        tehsil: 'पूर्व तहसील',
        district: 'नमूनाज़िला',
        landType: 'Residential',
        ownershipDetails: 'पूर्ण स्वामित्व (कृत्रिम)',
        mutationNumber: 'दख-SYN-11',
        registrationNumber: 'रज-SYN-011',
      }),
      notes: 'Hindi residential extract with वर्ग मीटर, दाखिल खारिज, and रजिस्ट्री labels.',
    },
    {
      id: 'eval_12',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'hin',
      script: 'devanagari',
      quality: 'digital_text',
      variant: 'standard',
      title: 'कृत्रिम कृषि अभिलेख',
      subtitle: 'नमूना बीघा क्षेत्रफल',
      lines: [
        'कृत्रिम परीक्षण दस्तावेज़ — खसरा प्रति',
        'भूमि स्वामी: डेमो काश्तकार बारह',
        'सर्वे क्रमांक: ४४०/१',
        'गाटा संख्या: ७७/१',
        'खतौनी संख्या: १२२०',
        'क्षेत्रफल: ३.७५ बीघा',
        'गांव: सैंपलखेड़ा',
        'प्रखंड: उत्तर प्रखंड',
        'जिला: परीक्षणनगर',
        'भूमि का प्रकार: कृषि',
        'भूमि अधिकार: स्थायी पट्टा (कृत्रिम)',
        'नामांतरण संख्या: नाम-SYN-12',
        'निबंधन संख्या: निब-SYN-012',
      ],
      groundTruth: emptyFields({
        ownerName: 'डेमो काश्तकार बारह',
        surveyNumber: '440/1',
        khasraNumber: '77/1',
        khataNumber: '1220',
        area: '3.75',
        areaUnit: 'Bigha',
        village: 'सैंपलखेड़ा',
        tehsil: 'उत्तर प्रखंड',
        district: 'परीक्षणनगर',
        landType: 'Agricultural',
        ownershipDetails: 'स्थायी पट्टा (कृत्रिम)',
        mutationNumber: 'नाम-SYN-12',
        registrationNumber: 'निब-SYN-012',
      }),
      notes: 'Hindi extract with गाटा संख्या, खतौनी संख्या, बीघा, and प्रखंड.',
    },

    // --- 4. Bilingual / Tricky Hindi Text : eval_13..eval_16 ---
    {
      id: 'eval_13',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'eng+hin',
      script: 'bilingual',
      quality: 'digital_text',
      variant: 'tricky',
      title: 'BILINGUAL 7/12 EXTRACT',
      subtitle: 'SYNTHETIC MARATHI/ENGLISH',
      lines: [
        'SYNTHETIC BILINGUAL FIXTURE — NOT A REAL RECORD',
        'खातेदार: डेमो धारक तेरह',
        'गट क्रमांक: SYN-530/2',
        'Khasra No.: SYN-95/1',
        'Khata Number: KH-SYN-1300',
        'Total Area: 1.60 हेक्टेयर',
        'Village: सैंपलवाडी',
        'तालुका: Haveli Demo',
        'District: Testnagar',
        'भूमि किस्म: सिंचित कृषि',
        'फेरफार क्र.: FER-SYN-13',
        'Registration Number: REG-SYN-1300',
      ],
      groundTruth: emptyFields({
        ownerName: 'डेमो धारक तेरह',
        surveyNumber: 'SYN-530/2',
        khasraNumber: 'SYN-95/1',
        khataNumber: 'KH-SYN-1300',
        area: '1.60',
        areaUnit: 'Hectare',
        village: 'सैंपलवाडी',
        tehsil: 'Haveli Demo',
        district: 'Testnagar',
        landType: 'Irrigated Agricultural',
        mutationNumber: 'FER-SYN-13',
        registrationNumber: 'REG-SYN-1300',
      }),
      notes: 'Mixed Devanagari/English labels (गट क्रमांक, फेरफार क्र., भूमि किस्म).',
    },
    {
      id: 'eval_14',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'hin',
      script: 'devanagari',
      quality: 'digital_text',
      variant: 'tricky',
      title: 'कृत्रिम अपूर्ण खतौनी',
      subtitle: 'अनुपस्थित क्षेत्र',
      lines: [
        'कृत्रिम परीक्षण दस्तावेज़ — अपूर्ण अभिलेख',
        'भूमि स्वामी का नाम: अनाम नमूना चौदह',
        'सर्वे क्रमांक: ६०८/क',
        'खसरा संख्या: उपलब्ध नहीं',
        'खाता संख्या: लागू नहीं',
        'क्षेत्रफल: ०.८० हेक्टेयर',
        'ग्राम: पुरानाग्राम',
        'जिला: नमूनानगर',
      ],
      groundTruth: emptyFields({
        ownerName: 'अनाम नमूना चौदह',
        surveyNumber: '608/क',
        area: '0.80',
        areaUnit: 'Hectare',
        village: 'पुरानाग्राम',
        district: 'नमूनानगर',
      }),
      notes: 'Hindi partial record with उपलब्ध नहीं / लागू नहीं placeholders and missing optional fields.',
    },
    {
      id: 'eval_15',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'eng+hin',
      script: 'bilingual',
      quality: 'digital_text',
      variant: 'tricky',
      title: 'BILINGUAL PIPE TABLE',
      subtitle: 'SYNTHETIC TEST',
      lines: [
        'SYNTHETIC BILINGUAL MULTI-COLUMN FIXTURE',
        'Owner Name: Sample Holder Fifteen | ID: SYN-15',
        'सर्वे क्रमांक: ७१५/२ | खसरा: ५८',
        'Area: 2.05 Acres | Tax: Zero',
        'ग्राम: मोकमपुर | तहसील: डेमो',
        'District: Mockpur',
        'Land Type: Grazing / Pasture',
        'Ownership Details: Community Pasture (Synthetic)',
      ],
      groundTruth: emptyFields({
        ownerName: 'Sample Holder Fifteen',
        surveyNumber: '715/2',
        khasraNumber: '58',
        area: '2.05',
        areaUnit: 'Acre',
        village: 'मोकमपुर',
        tehsil: 'डेमो',
        district: 'Mockpur',
        landType: 'Grazing / Pasture',
        ownershipDetails: 'Community Pasture (Synthetic)',
      }),
      notes: 'Multi-field lines separated by | pipes (tests whether extractor drops inline second column).',
    },
    {
      id: 'eval_16',
      ext: 'txt',
      documentType: 'plain_text',
      languageHint: 'hin',
      script: 'devanagari',
      quality: 'digital_text',
      variant: 'tricky',
      title: 'कृत्रिम रिक्त विवरण',
      subtitle: 'न्यूनतम अभिलेख',
      lines: [
        'कृत्रिम परीक्षण दस्तावेज़ — न्यूनतम सूचना',
        'काश्तकार का नाम: डेमो सोलह',
        'खसरा संख्या: १६१/४',
        'कुल क्षेत्रफल: १.१५ हेक्टेयर',
        'जिला: टेस्टनगर',
      ],
      groundTruth: emptyFields({
        ownerName: 'डेमो सोलह',
        khasraNumber: '161/4',
        area: '1.15',
        areaUnit: 'Hectare',
        district: 'टेस्टनगर',
      }),
      notes: 'Intentionally missing required surveyNumber and village (tests incomplete routing and calibration).',
    },
  ];

  // --- 5. English Clean Scanned Images : eval_17..eval_21 ---
  const engCleanData = [
    {
      id: 'eval_17',
      owner: 'Demo Scan Alpha',
      survey: 'SYN-170/1A',
      khasra: 'SYN-17/1',
      khata: 'KH-1701',
      area: '1.85',
      areaText: '1.85 Hectares',
      unit: 'Hectare',
      village: 'Samplepur',
      tehsil: 'Demo Tehsil',
      district: 'Testnagar',
      landType: 'Agricultural',
      ownership: 'Bhumidhar Synthetic',
      mutation: 'MUT-SYN-170',
      reg: 'REG-SYN-1701',
    },
    {
      id: 'eval_18',
      owner: 'Sample Scan Beta',
      survey: 'SYN-180/2B',
      khasra: 'SYN-18/3',
      khata: 'KH-1802',
      area: '3.40',
      areaText: '3.40 Acres',
      unit: 'Acre',
      village: 'Testwadi',
      tehsil: 'North Block',
      district: 'Demodist',
      landType: 'Irrigated Agricultural',
      ownership: 'Joint Holding Synthetic',
      mutation: 'MUT-SYN-180',
      reg: 'REG-SYN-1802',
    },
    {
      id: 'eval_19',
      owner: 'Fixture Scan Gamma',
      survey: 'SYN-190/4',
      khasra: 'SYN-19/5',
      khata: 'KH-1903',
      area: '210.50',
      areaText: '210.50 Sq. Meter',
      unit: 'Sq. Meter',
      village: 'Examplegaon',
      tehsil: 'Model Taluka',
      district: 'Mockpur',
      landType: 'Residential',
      ownership: 'Freehold Synthetic',
      mutation: 'MUT-SYN-190',
      reg: 'REG-SYN-1903',
    },
    {
      id: 'eval_20',
      owner: 'Mock Scan Delta',
      survey: 'SYN-200/A',
      khasra: 'SYN-20/2',
      khata: 'KH-2004',
      area: '6.00',
      areaText: '6.00 Guntha',
      unit: 'Guntha',
      village: 'Dummykheda',
      tehsil: 'East Tehsil',
      district: 'Samplezilla',
      landType: 'Commercial',
      ownership: 'Leasehold Synthetic',
      mutation: 'MUT-SYN-200',
      reg: 'REG-SYN-2004',
    },
    {
      id: 'eval_21',
      owner: 'Model Scan Epsilon',
      survey: 'SYN-210/3',
      khasra: null,
      khata: 'KH-2105',
      area: '0.75',
      areaText: '0.75 Hectares',
      unit: 'Hectare',
      village: 'Greenfield',
      tehsil: 'South Block',
      district: 'Testnagar',
      landType: 'Unirrigated Agricultural',
      ownership: null,
      mutation: 'MUT-SYN-210',
      reg: null,
    },
  ];

  for (const d of engCleanData) {
    const lines = [
      `Owner Name: ${d.owner}`,
      `Survey Number: ${d.survey}`,
      ...(d.khasra ? [`Khasra Number: ${d.khasra}`] : []),
      `Khata Number: ${d.khata}`,
      `Total Area: ${d.areaText}`,
      `Village: ${d.village}`,
      `Tehsil: ${d.tehsil}`,
      `District: ${d.district}`,
      `Land Type: ${d.landType}`,
      ...(d.ownership ? [`Ownership Details: ${d.ownership}`] : []),
      `Mutation Number: ${d.mutation}`,
      ...(d.reg ? [`Registration Number: ${d.reg}`] : []),
    ];
    specs.push({
      id: d.id,
      ext: 'png',
      documentType: 'scanned_image',
      languageHint: 'eng',
      script: 'latin',
      quality: 'clean_scan',
      variant: d.khasra ? 'standard' : 'tricky',
      title: 'SYNTHETIC LAND REVENUE EXTRACT',
      subtitle: 'CLEAN SCAN FIXTURE — NOT A REAL RECORD',
      lines,
      groundTruth: emptyFields({
        ownerName: d.owner,
        surveyNumber: d.survey,
        khasraNumber: d.khasra,
        khataNumber: d.khata,
        area: d.area,
        areaUnit: d.unit,
        village: d.village,
        tehsil: d.tehsil,
        district: d.district,
        landType: d.landType,
        ownershipDetails: d.ownership,
        mutationNumber: d.mutation,
        registrationNumber: d.reg,
      }),
      notes: 'Clean high-contrast English PNG scan rendered from SVG.',
    });
  }

  // --- 6. English Degraded Scanned Images : eval_22..eval_26 ---
  const engDegradedConfigs = [
    {
      id: 'eval_22',
      owner: 'Degraded Holder One',
      survey: 'SYN-220/1B',
      khasra: 'SYN-22/8',
      khata: 'KH-2201',
      area: '2.75',
      areaText: '2.75 Hectares',
      unit: 'Hectare',
      village: 'Dustypur',
      tehsil: 'Demo Tehsil',
      district: 'Testnagar',
      landType: 'Agricultural',
      ownership: 'Bhumidhar Synthetic',
      mutation: 'MUT-SYN-220',
      reg: 'REG-SYN-2201',
      degradation: {
        skewDeg: -1.8,
        blurSigma: 0.7,
        brightness: 0.96,
        saturation: 0.85,
        scale: 0.82,
        noiseSpeckles: 120,
        bgHex: '#EAE2CE',
        inkHex: '#35312A',
      },
    },
    {
      id: 'eval_23',
      owner: 'Degraded Holder Two',
      survey: 'SYN-230/4A',
      khasra: 'SYN-23/2',
      khata: 'KH-2302',
      area: '4.10',
      areaText: '4.10 Acres',
      unit: 'Acre',
      village: 'Fadedgaon',
      tehsil: 'West Taluk',
      district: 'Demodist',
      landType: 'Irrigated Agricultural',
      ownership: 'Occupancy Synthetic',
      mutation: 'MUT-SYN-230',
      reg: 'REG-SYN-2302',
      degradation: {
        skewDeg: 2.3,
        blurSigma: 1.0,
        brightness: 0.94,
        saturation: 0.8,
        scale: 0.76,
        noiseSpeckles: 210,
        bgHex: '#E4DAC2',
        inkHex: '#433E34',
      },
    },
    {
      id: 'eval_24',
      owner: 'Degraded Holder Three',
      survey: 'SYN-240/C',
      khasra: 'SYN-24/6',
      khata: 'KH-2403',
      area: '150.00',
      areaText: '150.00 Sq. Meter',
      unit: 'Sq. Meter',
      village: 'Blurwadi',
      tehsil: 'Model Taluka',
      district: 'Mockpur',
      landType: 'Residential',
      ownership: 'Freehold Synthetic',
      mutation: 'MUT-SYN-240',
      reg: 'REG-SYN-2403',
      degradation: {
        skewDeg: -2.6,
        blurSigma: 1.25,
        brightness: 0.92,
        saturation: 0.75,
        scale: 0.72,
        noiseSpeckles: 260,
        bgHex: '#DED2B8',
        inkHex: '#4A443A',
      },
    },
    {
      id: 'eval_25',
      owner: 'Degraded Holder Four',
      survey: 'SYN-250/2',
      khasra: 'SYN-25/9',
      khata: 'KH-2504',
      area: '1.35',
      areaText: '1.35 Hectares',
      unit: 'Hectare',
      village: 'Noisygram',
      tehsil: 'East Tehsil',
      district: 'Samplezilla',
      landType: 'Unirrigated Agricultural',
      ownership: 'Leasehold Synthetic',
      mutation: 'MUT-SYN-250',
      reg: 'REG-SYN-2504',
      degradation: {
        skewDeg: 3.1,
        blurSigma: 0.85,
        brightness: 0.95,
        saturation: 0.82,
        scale: 0.78,
        noiseSpeckles: 380,
        bgHex: '#E6DCC6',
        inkHex: '#3C372F',
      },
    },
    {
      id: 'eval_26',
      owner: 'Degraded Holder Five',
      survey: 'SYN-260/5',
      khasra: null,
      khata: 'KH-2605',
      area: '3.00',
      areaText: '3.00 Bigha',
      unit: 'Bigha',
      village: 'Oldarchive',
      tehsil: 'South Block',
      district: 'Testnagar',
      landType: 'Barren / Wasteland',
      ownership: null,
      mutation: null,
      reg: 'REG-SYN-2605',
      degradation: {
        skewDeg: -1.4,
        blurSigma: 1.4,
        brightness: 0.91,
        saturation: 0.72,
        scale: 0.7,
        noiseSpeckles: 320,
        bgHex: '#DBD0B5',
        inkHex: '#504A3F',
      },
    },
  ];

  for (const d of engDegradedConfigs) {
    const lines = [
      `Owner Name: ${d.owner}`,
      `Survey Number: ${d.survey}`,
      ...(d.khasra ? [`Khasra Number: ${d.khasra}`] : []),
      `Khata Number: ${d.khata}`,
      `Total Area: ${d.areaText}`,
      `Village: ${d.village}`,
      `Tehsil: ${d.tehsil}`,
      `District: ${d.district}`,
      `Land Type: ${d.landType}`,
      ...(d.ownership ? [`Ownership Details: ${d.ownership}`] : []),
      ...(d.mutation ? [`Mutation Number: ${d.mutation}`] : []),
      `Registration Number: ${d.reg}`,
    ];
    specs.push({
      id: d.id,
      ext: 'png',
      documentType: 'scanned_image',
      languageHint: 'eng',
      script: 'latin',
      quality: 'degraded_scan',
      variant: 'standard',
      title: 'SYNTHETIC ARCHIVAL EXTRACT',
      subtitle: 'DEGRADED SCAN FIXTURE — NOT A REAL RECORD',
      lines,
      groundTruth: emptyFields({
        ownerName: d.owner,
        surveyNumber: d.survey,
        khasraNumber: d.khasra,
        khataNumber: d.khata,
        area: d.area,
        areaUnit: d.unit,
        village: d.village,
        tehsil: d.tehsil,
        district: d.district,
        landType: d.landType,
        ownershipDetails: d.ownership,
        mutationNumber: d.mutation,
        registrationNumber: d.reg,
      }),
      degradation: d.degradation,
      notes: `Degraded English scan (skew ${d.degradation.skewDeg}deg, blur ${d.degradation.blurSigma}, scale ${d.degradation.scale}, speckles ${d.degradation.noiseSpeckles}).`,
    });
  }

  // --- 7. Hindi/Devanagari Clean Scanned Images : eval_27..eval_31 ---
  const hiCleanData = [
    {
      id: 'eval_27',
      owner: 'नमूना धारक सत्ताईस',
      survey: '270/1',
      surveyText: '२७०/१',
      khasra: '27/1',
      khasraText: '२७/१',
      khata: '2701',
      khataText: '२७०१',
      area: '2.15',
      areaText: '२.१५ हेक्टेयर',
      unit: 'Hectare',
      village: 'नमूनाग्राम',
      tehsil: 'परीक्षण तहसील',
      district: 'नमूनानगर',
      landType: 'Irrigated Agricultural',
      landTypeText: 'सिंचित कृषि',
      ownership: 'संक्रमणीय भूमिधर',
      mutation: 'नाम-270',
      reg: 'निब-2701',
    },
    {
      id: 'eval_28',
      owner: 'उदाहरण किसान अट्ठाईस',
      survey: '280/2',
      surveyText: '२८०/२',
      khasra: '28/3',
      khasraText: '२८/३',
      khata: '2802',
      khataText: '२८०२',
      area: '4.50',
      areaText: '४.५० एकड़',
      unit: 'Acre',
      village: 'उदाहरणपुर',
      tehsil: 'मॉडल तालुका',
      district: 'टेस्टनगर',
      landType: 'Agricultural',
      landTypeText: 'कृषि',
      ownership: 'संयुक्त खातेदार',
      mutation: 'नाम-280',
      reg: 'निब-2802',
    },
    {
      id: 'eval_29',
      owner: 'डमी मालिक उनतीस',
      survey: '290/3',
      surveyText: '२९०/३',
      khasra: '29/4',
      khasraText: '२९/४',
      khata: '2903',
      khataText: '२९०३',
      area: '180.00',
      areaText: '१८०.०० वर्ग मीटर',
      unit: 'Sq. Meter',
      village: 'डमीवाडी',
      tehsil: 'पूर्व तहसील',
      district: 'नमूनाज़िला',
      landType: 'Residential',
      landTypeText: 'आवासीय',
      ownership: 'पूर्ण स्वामित्व',
      mutation: 'नाम-290',
      reg: 'निब-2903',
    },
    {
      id: 'eval_30',
      owner: 'सैंपल धारक तीस',
      survey: '300/1',
      surveyText: '३००/१',
      khasra: '30/2',
      khasraText: '३०/२',
      khata: '3004',
      khataText: '३००४',
      area: '3.00',
      areaText: '३.०० बीघा',
      unit: 'Bigha',
      village: 'सैंपलखेड़ा',
      tehsil: 'उत्तर प्रखंड',
      district: 'परीक्षणनगर',
      landType: 'Unirrigated Agricultural',
      landTypeText: 'असिंचित कृषि',
      ownership: 'स्थायी पट्टा',
      mutation: 'नाम-300',
      reg: 'निब-3004',
    },
    {
      id: 'eval_31',
      owner: 'परीक्षण स्वामी इकतीस',
      survey: '310/2',
      surveyText: '३१०/२',
      khasra: null,
      khasraText: null,
      khata: '3105',
      khataText: '३१०५',
      area: '1.25',
      areaText: '१.२५ हेक्टेयर',
      unit: 'Hectare',
      village: 'मोकमपुर',
      tehsil: 'दक्षिण तहसील',
      district: 'नमूनानगर',
      landType: 'Agricultural',
      landTypeText: 'कृषि',
      ownership: null,
      mutation: 'नाम-310',
      reg: null,
    },
  ];

  for (const d of hiCleanData) {
    const lines = [
      `भूमि स्वामी का नाम: ${d.owner}`,
      `सर्वे क्रमांक: ${d.surveyText}`,
      ...(d.khasraText ? [`खसरा संख्या: ${d.khasraText}`] : []),
      `खाता संख्या: ${d.khataText}`,
      `कुल क्षेत्रफल: ${d.areaText}`,
      `ग्राम: ${d.village}`,
      `तहसील: ${d.tehsil}`,
      `जिला: ${d.district}`,
      `भूमि का प्रकार: ${d.landTypeText}`,
      ...(d.ownership ? [`स्वामित्व विवरण: ${d.ownership}`] : []),
      `नामांतरण संख्या: ${d.mutation}`,
      ...(d.reg ? [`पंजीकरण संख्या: ${d.reg}`] : []),
    ];
    specs.push({
      id: d.id,
      ext: 'png',
      documentType: 'scanned_image',
      languageHint: 'hin',
      script: 'devanagari',
      quality: 'clean_scan',
      variant: d.khasra ? 'standard' : 'tricky',
      title: 'कृत्रिम भूमि अभिलेख नमूना',
      subtitle: 'स्वच्छ स्कैन परीक्षण — वास्तविक दस्तावेज़ नहीं',
      lines,
      groundTruth: emptyFields({
        ownerName: d.owner,
        surveyNumber: d.survey,
        khasraNumber: d.khasra,
        khataNumber: d.khata,
        area: d.area,
        areaUnit: d.unit,
        village: d.village,
        tehsil: d.tehsil,
        district: d.district,
        landType: d.landType,
        ownershipDetails: d.ownership,
        mutationNumber: d.mutation,
        registrationNumber: d.reg,
      }),
      notes: 'Clean Hindi/Devanagari PNG scan rendered with Noto Sans Devanagari.',
    });
  }

  // --- 8. Hindi/Devanagari Degraded Scanned Images : eval_32..eval_36 ---
  const hiDegradedConfigs = [
    {
      ...hiCleanData[0],
      id: 'eval_32',
      owner: 'धुंधला धारक बत्तीस',
      survey: '320/1',
      surveyText: '३२०/१',
      area: '2.80',
      areaText: '२.८० हेक्टेयर',
      mutation: 'नाम-320',
      reg: 'निब-3201',
      degradation: {
        skewDeg: -1.6,
        blurSigma: 0.7,
        brightness: 0.96,
        saturation: 0.85,
        scale: 0.84,
        noiseSpeckles: 130,
        bgHex: '#EAE2CE',
        inkHex: '#332F28',
      },
    },
    {
      ...hiCleanData[1],
      id: 'eval_33',
      owner: 'पुराना किसान तैंतीस',
      survey: '330/2',
      surveyText: '३३०/२',
      area: '5.25',
      areaText: '५.२५ एकड़',
      mutation: 'नाम-330',
      reg: 'निब-3302',
      degradation: {
        skewDeg: 2.1,
        blurSigma: 0.95,
        brightness: 0.94,
        saturation: 0.8,
        scale: 0.78,
        noiseSpeckles: 200,
        bgHex: '#E5DBC3',
        inkHex: '#413C33',
      },
    },
    {
      ...hiCleanData[2],
      id: 'eval_34',
      owner: 'मॉडल क्रेता चौंतीस',
      survey: '340/3',
      surveyText: '३४०/३',
      area: '165.00',
      areaText: '१६५.०० वर्ग मीटर',
      mutation: 'नाम-340',
      reg: 'निब-3403',
      degradation: {
        skewDeg: -2.4,
        blurSigma: 1.2,
        brightness: 0.93,
        saturation: 0.75,
        scale: 0.74,
        noiseSpeckles: 260,
        bgHex: '#DDD1B7',
        inkHex: '#49433A',
      },
    },
    {
      ...hiCleanData[3],
      id: 'eval_35',
      owner: 'नमूना स्वामी पैंतीस',
      survey: '350/1',
      surveyText: '३५०/१',
      area: '2.50',
      areaText: '२.५० बीघा',
      mutation: 'नाम-350',
      reg: 'निब-3504',
      degradation: {
        skewDeg: 2.8,
        blurSigma: 0.85,
        brightness: 0.95,
        saturation: 0.82,
        scale: 0.78,
        noiseSpeckles: 330,
        bgHex: '#E6DCC6',
        inkHex: '#3B362E',
      },
    },
    {
      ...hiCleanData[4],
      id: 'eval_36',
      owner: 'कृत्रिम धारक छत्तीस',
      survey: '360/4',
      surveyText: '३६०/४',
      area: '0.95',
      areaText: '०.९५ हेक्टेयर',
      mutation: 'नाम-360',
      reg: null,
      degradation: {
        skewDeg: -1.5,
        blurSigma: 1.35,
        brightness: 0.91,
        saturation: 0.72,
        scale: 0.72,
        noiseSpeckles: 310,
        bgHex: '#DBD0B5',
        inkHex: '#4F493E',
      },
    },
  ];

  for (const d of hiDegradedConfigs) {
    const lines = [
      `भूमि स्वामी का नाम: ${d.owner}`,
      `सर्वे क्रमांक: ${d.surveyText}`,
      ...(d.khasraText ? [`खसरा संख्या: ${d.khasraText}`] : []),
      `खाता संख्या: ${d.khataText}`,
      `कुल क्षेत्रफल: ${d.areaText}`,
      `ग्राम: ${d.village}`,
      `तहसील: ${d.tehsil}`,
      `जिला: ${d.district}`,
      `भूमि का प्रकार: ${d.landTypeText}`,
      ...(d.ownership ? [`स्वामित्व विवरण: ${d.ownership}`] : []),
      `नामांतरण संख्या: ${d.mutation}`,
      ...(d.reg ? [`पंजीकरण संख्या: ${d.reg}`] : []),
    ];
    specs.push({
      id: d.id,
      ext: 'png',
      documentType: 'scanned_image',
      languageHint: 'hin',
      script: 'devanagari',
      quality: 'degraded_scan',
      variant: d.khasra ? 'standard' : 'tricky',
      title: 'कृत्रिम पुराना भूमि अभिलेख',
      subtitle: 'क्षतिग्रस्त स्कैन परीक्षण — वास्तविक नहीं',
      lines,
      groundTruth: emptyFields({
        ownerName: d.owner,
        surveyNumber: d.survey,
        khasraNumber: d.khasra,
        khataNumber: d.khata,
        area: d.area,
        areaUnit: d.unit,
        village: d.village,
        tehsil: d.tehsil,
        district: d.district,
        landType: d.landType,
        ownershipDetails: d.ownership,
        mutationNumber: d.mutation,
        registrationNumber: d.reg,
      }),
      degradation: d.degradation,
      notes: `Degraded Hindi/Devanagari scan (skew ${d.degradation.skewDeg}deg, blur ${d.degradation.blurSigma}, scale ${d.degradation.scale}, speckles ${d.degradation.noiseSpeckles}).`,
    });
  }

  return specs;
}

async function main() {
  const rng = mulberry32(EVAL_SEED);
  await fs.mkdir(DOCS_DIR, { recursive: true });
  await fs.mkdir(GT_DIR, { recursive: true });

  const specs = buildSpecs();

  // Deterministic 2/3 eval, 1/3 holdout split assignment (fixed seed)
  const indices = specs.map((_, i) => i);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  const holdoutSet = new Set(indices.slice(0, Math.floor(specs.length / 3)));

  const manifestEntries = [];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const docFilename = `${spec.id}.${spec.ext}`;
    const docPath = path.join(DOCS_DIR, docFilename);
    const gtPath = path.join(GT_DIR, `${spec.id}.json`);
    const split = holdoutSet.has(i) ? 'holdout' : 'eval';

    if (spec.ext === 'txt') {
      await fs.writeFile(docPath, `${spec.lines.join('\n')}\n`, 'utf-8');
    } else {
      const pngBuffer = await renderScanPng(spec, rng);
      await fs.writeFile(docPath, pngBuffer);
    }

    const gtPayload = {
      id: spec.id,
      documentFile: `docs/${docFilename}`,
      documentType: spec.documentType,
      languageHint: spec.languageHint,
      script: spec.script,
      quality: spec.quality,
      variant: spec.variant,
      split,
      notes: spec.notes,
      fields: spec.groundTruth,
    };

    await fs.writeFile(gtPath, `${JSON.stringify(gtPayload, null, 2)}\n`, 'utf-8');
    manifestEntries.push({
      id: spec.id,
      documentFile: `docs/${docFilename}`,
      groundTruthFile: `ground-truth/${spec.id}.json`,
      documentType: spec.documentType,
      languageHint: spec.languageHint,
      script: spec.script,
      quality: spec.quality,
      variant: spec.variant,
      split,
    });
  }

  manifestEntries.sort((a, b) => a.id.localeCompare(b.id));
  await fs.writeFile(
    path.join(EVAL_ROOT, 'manifest.json'),
    `${JSON.stringify(
      {
        version: '1.0.0',
        seed: EVAL_SEED,
        syntheticOnly: true,
        totalDocuments: manifestEntries.length,
        fields: LAND_FIELD_ORDER,
        documents: manifestEntries,
      },
      null,
      2,
    )}\n`,
    'utf-8',
  );

  console.log(`Generated ${manifestEntries.length} synthetic evaluation documents in tests/eval/ (seed=${EVAL_SEED}).`);
}

main().catch((err) => {
  console.error('Failed to generate eval dataset:', err);
  process.exit(1);
});
