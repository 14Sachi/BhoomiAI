import type { LandDocumentCategory, LocalMlClassificationResult } from '../types/bhoomi.ts';

export const LAND_CATEGORY_LABELS: Record<LandDocumentCategory, string> = {
  sale_deed: 'Sale Deed (दस्तावेज बैयनामा / विक्रय-पत्र)',
  khatauni: 'Khatauni (खतौनी उद्धरण)',
  form_7_12: 'Form 7/12 (सातबारा उद्धरण)',
  jamabandi: 'Jamabandi / Khasra Register (जमाबंदी)',
  mutation_register: 'Mutation Register (नामांतरण / दाखिल-खारिज)',
  general_land_record: 'General Land Record Extract',
};

export interface ClassifierTrainingSample {
  category: LandDocumentCategory;
  text: string;
}

export interface SerializedMlClassifierState {
  version: string;
  trainedAt: string;
  seedSampleCount: number;
  verifiedSampleCount: number;
  totalSamples: number;
  vocabularySize: number;
  classDocCounts: Record<LandDocumentCategory, number>;
  classTotalTokens: Record<LandDocumentCategory, number>;
  classTokenCounts: Record<LandDocumentCategory, Record<string, number>>;
}

const ALL_CATEGORIES: LandDocumentCategory[] = [
  'sale_deed',
  'khatauni',
  'form_7_12',
  'jamabandi',
  'mutation_register',
  'general_land_record',
];

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'are',
  'was',
  'have',
  'has',
  'not',
  'per',
  'of',
  'in',
  'to',
  'on',
  'at',
  'by',
  'is',
  'के',
  'का',
  'की',
  'को',
  'में',
  'से',
  'पर',
  'है',
  'हैं',
  'ने',
  'एवं',
  'तथा',
  'यह',
  'इस',
]);

/**
 * Bilingual (English + Hindi Devanagari) unigram + bigram tokenizer for Indian land records.
 */
export function tokenizeLandText(text: string): string[] {
  const normalized = text
    .toLowerCase()
    .replace(/[०-९]/g, (ch) => String('०१२३४५६७८९'.indexOf(ch)))
    .replace(/[^\p{L}\p{N}/.\-\s]/gu, ' ');

  const rawTokens = normalized
    .split(/\s+/)
    .map((t) => t.replace(/^[.\-/]+|[.\-/]+$/g, ''))
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));

  const features: string[] = [...rawTokens];
  // Add informative bigrams (capped so very long docs stay fast)
  const cap = Math.min(rawTokens.length - 1, 220);
  for (let i = 0; i < cap; i++) {
    features.push(`${rawTokens[i]}_${rawTokens[i + 1]}`);
  }
  return features;
}

/**
 * Domain-specific bilingual seed corpus covering major Indian land administration document types.
 * Retraining augments this baseline with verified officer records from PostgreSQL.
 */
const SEED_TRAINING_CORPUS: ClassifierTrainingSample[] = [
  // Sale Deed (Bainama / Vikray-Patra / Stamp Paper Conveyance)
  {
    category: 'sale_deed',
    text: 'भारतीय गैर न्यायिक INDIA NON JUDICIAL stamp paper दस्तावेज बैयनामा विक्रय पत्र मालयती स्टाम्प सरचार्ज प्रथम पक्षकार विक्रेता बहक द्वितीय पक्षकार क्रेता तहरीर तकमील हस्ताक्षर अंगूठा रजिस्ट्री',
  },
  {
    category: 'sale_deed',
    text: 'sale deed conveyance non judicial stamp paper vendor purchaser consideration amount stamp duty surcharge execution registration sub registrar transferor transferee',
  },
  {
    category: 'sale_deed',
    text: 'दस्तावेज विक्रय-पत्र बैनामा राजस्थान मुद्रांक नियम रुपये पन्द्रह हजार स्टाम्प विक्रेता क्रेता के पक्ष में पंजीकरण',
  },
  // Khatauni (UP / MP / Bihar / North India ROR)
  {
    category: 'khatauni',
    text: 'उत्तर प्रदेश राजस्व परिषद खतौनी उद्धरण खतौनी की नकल खाता संख्या खसरा संख्या भूमि स्वामी का नाम संक्रमणीय भूमिधर कुल क्षेत्रफल हेक्टेयर ग्राम तहसील जिला फसली वर्ष',
  },
  {
    category: 'khatauni',
    text: 'khatauni extract khata number khasra number bhumidhar transferable rights fasli year tehsil village district agricultural land revenue council',
  },
  {
    category: 'khatauni',
    text: 'खतौनी खाता संख्या गाटा संख्या काश्तकार का नाम क्षेत्रफल हेक्टेयर राजस्व ग्राम परगना तहसील जनपद',
  },
  // Form 7/12 (Maharashtra / Gujarat Satbara / Village Form VII-XII)
  {
    category: 'form_7_12',
    text: 'state revenue department land record extract 7/12 satbara village form vii xii survey number gat number holder name area hectare guntha taluka district occupancy class',
  },
  {
    category: 'form_7_12',
    text: 'गांव नमुना 7/12 सातबारा उतारा गट क्रमांक सर्वे क्रमांक खातेदाराचे नाव क्षेत्र हेक्टर आर तालुका जिल्हा पीक पाहणी',
  },
  {
    category: 'form_7_12',
    text: 'form 7/12 extract survey no gat no khata number irrigated agricultural owner name village tehsil taluka pune maharashtra mutation ferfar',
  },
  // Jamabandi / Khasra Register (Rajasthan / Punjab / Haryana / HP)
  {
    category: 'jamabandi',
    text: 'जमाबंदी नकल खेवट संख्या खतौनी संख्या खसरा गिरदावरी काश्तकार भूमिधर रकबा बीघा बिस्वा ग्राम पटवार हल्का तहसील जिला राजस्थान',
  },
  {
    category: 'jamabandi',
    text: 'jamabandi nakal khewat number khasra girdawari patwar halka bigha biswa cultivator khatedar record of rights rajasthan haryana punjab',
  },
  {
    category: 'jamabandi',
    text: 'जमाबंदी खाता खसरा किस्म जमीन बारानी सिंचित लगान पटवारी हल्का',
  },
  // Mutation Register (Namantaran / Dakhil-Kharij / Ferfar)
  {
    category: 'mutation_register',
    text: 'mutation register entry mutation number dakhil kharij ferfar order tehsildar succession inheritance sale transfer previous owner new owner approval date',
  },
  {
    category: 'mutation_register',
    text: 'नामांतरण पंजी दाखिल खारिज आदेश संख्या तहसीलदार वारिसान उत्तराधिकार हस्तांतरण पूर्व स्वामी नवीन स्वामी फेरफार क्रमांक',
  },
  {
    category: 'mutation_register',
    text: 'dakhil kharij mutation order number transfer of ownership khatauni amendment revenue court order',
  },
  // General Land Record Extract
  {
    category: 'general_land_record',
    text: 'land record extract owner name survey number plot area village tehsil district land type ownership details agricultural residential',
  },
  {
    category: 'general_land_record',
    text: 'भूमि अभिलेख विवरण स्वामी का नाम सर्वे क्रमांक क्षेत्रफल ग्राम तहसील जिला भूमि का प्रकार स्वामित्व विवरण',
  },
];

let cachedDefaultModel: SerializedMlClassifierState | null = null;

/**
 * Trains a Multinomial Naive Bayes document classifier from the seed Indian land-record corpus
 * plus any verified officer samples loaded from PostgreSQL.
 */
export function trainDocumentClassifier(
  verifiedSamples: ClassifierTrainingSample[] = [],
): SerializedMlClassifierState {
  const classDocCounts = {} as Record<LandDocumentCategory, number>;
  const classTotalTokens = {} as Record<LandDocumentCategory, number>;
  const classTokenCounts = {} as Record<LandDocumentCategory, Record<string, number>>;
  const vocab = new Set<string>();

  for (const cat of ALL_CATEGORIES) {
    classDocCounts[cat] = 0;
    classTotalTokens[cat] = 0;
    classTokenCounts[cat] = {};
  }

  const allSamples: Array<{ sample: ClassifierTrainingSample; weight: number }> = [
    ...SEED_TRAINING_CORPUS.map((sample) => ({ sample, weight: 1 })),
    // Officer-verified real records get 2x weight during active-learning retraining
    ...verifiedSamples.map((sample) => ({ sample, weight: 2 })),
  ];

  for (const { sample, weight } of allSamples) {
    const tokens = tokenizeLandText(sample.text);
    if (tokens.length === 0) continue;
    classDocCounts[sample.category] += weight;
    const tokenMap = classTokenCounts[sample.category];
    for (const token of tokens) {
      vocab.add(token);
      tokenMap[token] = (tokenMap[token] ?? 0) + weight;
      classTotalTokens[sample.category] += weight;
    }
  }

  return {
    version: verifiedSamples.length > 0 ? `nb-bilingual-v1+${verifiedSamples.length}verified` : 'nb-bilingual-v1-seed',
    trainedAt: new Date().toISOString(),
    seedSampleCount: SEED_TRAINING_CORPUS.length,
    verifiedSampleCount: verifiedSamples.length,
    totalSamples: SEED_TRAINING_CORPUS.length + verifiedSamples.length,
    vocabularySize: vocab.size,
    classDocCounts,
    classTotalTokens,
    classTokenCounts,
  };
}

export function getDefaultClassifierState(): SerializedMlClassifierState {
  if (!cachedDefaultModel) {
    cachedDefaultModel = trainDocumentClassifier([]);
  }
  return cachedDefaultModel;
}

/**
 * Classifies extracted OCR text into an Indian land-record category using Multinomial Naive Bayes
 * with Laplace smoothing, returning calibrated softmax confidence and top explainable tokens.
 */
export function classifyLandDocument(
  rawText: string,
  modelState?: SerializedMlClassifierState | null,
): LocalMlClassificationResult {
  const model = modelState ?? getDefaultClassifierState();
  const tokens = tokenizeLandText(rawText);

  if (tokens.length === 0) {
    return {
      category: 'general_land_record',
      label: LAND_CATEGORY_LABELS.general_land_record,
      confidence: 0,
      topFeatures: [],
      modelVersion: model.version,
    };
  }

  const totalDocs = Object.values(model.classDocCounts).reduce((a, b) => a + b, 0) || 1;
  const vocabSize = Math.max(1, model.vocabularySize);
  const alpha = 1.0;

  const logScores = new Map<LandDocumentCategory, number>();
  const featureContrib = new Map<LandDocumentCategory, Array<{ token: string; score: number }>>();

  // Deduplicate repeated tokens with sublinear tf (1 + log(count)) so long headers don't overwhelm softmax
  const tf = new Map<string, number>();
  for (const t of tokens) {
    tf.set(t, (tf.get(t) ?? 0) + 1);
  }

  for (const cat of ALL_CATEGORIES) {
    const prior = Math.log((model.classDocCounts[cat] + 1) / (totalDocs + ALL_CATEGORIES.length));
    let logLik = prior;
    const denom = model.classTotalTokens[cat] + alpha * vocabSize;
    const tokenMap = model.classTokenCounts[cat];
    const contribs: Array<{ token: string; score: number }> = [];

    for (const [token, count] of tf.entries()) {
      const hitCount = tokenMap[token] ?? 0;
      const weight = 1 + Math.log(count);
      const prob = (hitCount + alpha) / denom;
      logLik += weight * Math.log(prob);
      if (hitCount > 0) {
        contribs.push({ token, score: hitCount * weight });
      }
    }

    logScores.set(cat, logLik);
    contribs.sort((a, b) => b.score - a.score);
    featureContrib.set(cat, contribs);
  }

  // Temperature-scaled softmax for calibrated probability
  const entries = Array.from(logScores.entries()).sort((a, b) => b[1] - a[1]);
  const bestCat = entries[0][0];
  const maxLog = entries[0][1];
  const temperature = 2.5;
  const exps = entries.map(([cat, score]) => ({
    cat,
    val: Math.exp((score - maxLog) / temperature),
  }));
  const expSum = exps.reduce((acc, e) => acc + e.val, 0) || 1;
  const bestProb = (exps[0].val / expSum) * 100;

  const topFeatures = (featureContrib.get(bestCat) ?? [])
    .slice(0, 5)
    .map((f) => f.token.replace(/_/g, ' '));

  return {
    category: bestCat,
    label: LAND_CATEGORY_LABELS[bestCat],
    confidence: Number(Math.max(15, Math.min(99, bestProb)).toFixed(1)),
    topFeatures,
    modelVersion: model.version,
  };
}

/**
 * Infers canonical LandDocumentCategory from an existing record's metadata/text for retraining & dataset export.
 */
export function inferCategoryFromText(text: string): LandDocumentCategory {
  return classifyLandDocument(text).category;
}

/**
 * Feature-weighted logistic duplicate probability scorer (0-100%) complementing deterministic rules.
 */
export function computeMlDuplicateProbability(features: {
  surveyExactMatch: boolean;
  khasraExactMatch: boolean;
  villageSimilarity: number; // 0..1
  ownerSimilarity: number; // 0..1
  areaCloseness: number; // 0..1 (1 = identical)
}): number {
  const z =
    -3.2 +
    (features.surveyExactMatch ? 3.1 : 0) +
    (features.khasraExactMatch ? 2.4 : 0) +
    features.villageSimilarity * 2.0 +
    features.ownerSimilarity * 1.6 +
    features.areaCloseness * 1.1;
  const prob = 1 / (1 + Math.exp(-z));
  return Number((prob * 100).toFixed(1));
}
