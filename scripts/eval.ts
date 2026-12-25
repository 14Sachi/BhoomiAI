import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assessConfidenceAndRoute } from '../src/pipeline/confidenceRouter.ts';
import {
  extractLandRecordFields,
  mergeWithLlmExtraction,
  mergeWithVisionExtraction,
  normalizeDevanagariNumerals,
} from '../src/pipeline/extractor.ts';
import {
  getConfiguredVisionModel,
  isGeminiVisionAvailable,
  validateGeminiVisionConfig,
} from '../src/pipeline/geminiVisionOcr.ts';
import {
  checkOllamaHealth,
  extractWithOllama,
  getConfiguredOllamaConfig,
} from '../src/pipeline/llmExtractor.ts';
import {
  checkLocalVlmHealth,
  getConfiguredSidecarUrl,
} from '../src/pipeline/localVlmClient.ts';
import { runOcrEngine } from '../src/pipeline/ocrEngine.ts';
import { preprocessDocumentBuffer } from '../src/pipeline/preprocessor.ts';
import { validateLandRecord } from '../src/pipeline/validator.ts';
import {
  DEFAULT_VALIDATION_SETTINGS,
  LAND_FIELD_ORDER,
  REQUIRED_LAND_FIELDS,
  SALE_DEED_REQUIRED_FIELDS,
  type ConfidenceTier,
  type DocumentKindHint,
  type DocumentType,
  type ExtractedFieldDTO,
  type LandFieldName,
  type OcrEngineTier,
  type OcrRoutingMode,
  type SystemValidationSettings,
} from '../src/types/bhoomi.ts';

type EvalModeId = 'tesseract' | 'local_vlm' | 'vision';

type EvalLayout =
  | 'standard_extract'
  | 'english_narrative_deed'
  | 'hindi_narrative_deed'
  | 'multi_label_line'
  | 'stamp_paper_noise';

interface ManifestEntry {
  id: string;
  documentFile: string;
  groundTruthFile: string;
  referenceTextFile?: string;
  documentType: DocumentType;
  documentKind?: DocumentKindHint;
  layout?: EvalLayout;
  languageHint: 'eng' | 'hin' | 'eng+hin';
  script: 'latin' | 'devanagari' | 'bilingual';
  quality: 'digital_text' | 'clean_scan' | 'degraded_scan';
  variant: 'standard' | 'tricky';
  split: 'eval' | 'holdout';
}

interface Manifest {
  version: string;
  seed: number;
  syntheticOnly: boolean;
  totalDocuments: number;
  fields: LandFieldName[];
  documents: ManifestEntry[];
}

interface GroundTruthDoc {
  id: string;
  documentFile: string;
  referenceTextFile?: string;
  documentType: DocumentType;
  documentKind?: DocumentKindHint;
  layout?: EvalLayout;
  languageHint: 'eng' | 'hin' | 'eng+hin';
  script: 'latin' | 'devanagari' | 'bilingual';
  quality: 'digital_text' | 'clean_scan' | 'degraded_scan';
  variant: 'standard' | 'tricky';
  split: 'eval' | 'holdout';
  notes: string;
  fields: Record<LandFieldName, string | null>;
  buyerName?: string | null;
  ownerRelation?: string | null;
}

interface FieldCounts {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  exactMatches: number;
  normMatches: number;
  labeledCount: number;
  totalSlots: number;
  exactAllSlots: number;
  normAllSlots: number;
}

type FieldResultMap = Record<
  LandFieldName,
  {
    gt: string | null;
    pred: string | null;
    exactMatch: boolean;
    normMatch: boolean;
    outcome: 'tp' | 'fp' | 'fn' | 'tn';
  }
>;

interface OcrTextError {
  charEdits: number;
  refChars: number;
  wordEdits: number;
  refWords: number;
}

interface DocEvalOutcome {
  entry: ManifestEntry;
  documentKind: DocumentKindHint;
  layout: EvalLayout;
  engine: string;
  engineTier: OcrEngineTier;
  routingTier: string;
  ocrProcessingMs: number;
  isOcrImage: boolean;
  localVlmFallback: boolean;
  ocrMeanConfidence: number;
  overallConfidence: number;
  confidenceTier: ConfidenceTier;
  validationStatus: string;
  ocrError: OcrTextError | null;
  oracleExactMatchesLabeled: number;
  oracleNormMatchesLabeled: number;
  oracleFieldResults: FieldResultMap | null;
  exactMatchesLabeled: number;
  normMatchesLabeled: number;
  labeledCount: number;
  fieldResults: FieldResultMap;
  buyerGt: string | null;
  buyerPred: string | null;
  ownerRelationGt: string | null;
  ownerRelationPred: string | null;
  rawText: string;
}

interface ModeReport {
  mode: EvalModeId;
  status: 'ran' | 'skipped';
  skipReason?: string;
  elapsedSeconds: number;
  outcomes: DocEvalOutcome[];
}

interface LlmSliceMetrics {
  slice: 'all' | 'sale_deed' | 'land_record_extract';
  label: string;
  docCount: number;
  rulesOnly: { precision: number; recall: number; f1: number };
  rulesPlusLlm: {
    precision: number;
    recall: number;
    f1: number;
    llmInvokedDocs: number;
    llmFilledDocs: number;
    proposedCount: number;
    groundingRejectedCount: number;
    rejectedShare: number;
  } | null;
}

interface LlmComparisonReport {
  status: 'ran' | 'skipped';
  skipReason?: string;
  model: string | null;
  elapsedSeconds: number;
  slices: LlmSliceMetrics[];
}

const EVAL_ROOT = path.resolve(process.cwd(), 'tests/eval');
const MANIFEST_PATH = path.join(EVAL_ROOT, 'manifest.json');
const OUTPUT_PATH = path.resolve(process.cwd(), 'docs/eval-results.md');

function createEmptyCounts(): FieldCounts {
  return {
    tp: 0,
    fp: 0,
    fn: 0,
    tn: 0,
    exactMatches: 0,
    normMatches: 0,
    labeledCount: 0,
    totalSlots: 0,
    exactAllSlots: 0,
    normAllSlots: 0,
  };
}

function normalizeForComparison(field: LandFieldName, raw: string | null): string | null {
  if (raw === null || raw === undefined) return null;
  let val = raw.normalize('NFC');
  val = normalizeDevanagariNumerals(val);
  val = val.toLowerCase().trim();
  val = val.replace(/\s+/g, ' ');
  val = val.replace(/^[\s:;,\-–—=]+|[\s:;,\-–—=.]+$/g, '').trim();
  if (val.length === 0) return null;

  if (field === 'area') {
    const num = Number.parseFloat(val.replace(/,/g, ''));
    if (Number.isFinite(num)) {
      return num.toFixed(2);
    }
  }
  return val;
}

function normalizeGenericText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const val = raw.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  return val.length > 0 ? val : null;
}

function exactTrimmed(raw: string | null): string | null {
  if (raw === null || raw === undefined) return null;
  const val = raw.trim();
  return val.length > 0 ? val : null;
}

function safeDiv(num: number, den: number): number {
  return den === 0 ? 0 : num / den;
}

function fmtPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function fmtNum(val: number, digits = 1): string {
  return val.toFixed(digits);
}

function computePrf(counts: FieldCounts): { precision: number; recall: number; f1: number } {
  const precision = safeDiv(counts.tp, counts.tp + counts.fp);
  const recall = safeDiv(counts.tp, counts.tp + counts.fn);
  const f1 = safeDiv(2 * precision * recall, precision + recall);
  return { precision, recall, f1 };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function levenshteinDistance<T>(a: readonly T[], b: readonly T[]): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  if (a.length < b.length) return levenshteinDistance(b, a);

  let prev = new Uint32Array(b.length + 1);
  let curr = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ai = a[i - 1];
    for (let j = 1; j <= b.length; j++) {
      const cost = ai === b[j - 1] ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[b.length];
}

function normalizeForOcrMetrics(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

function computeOcrTextError(referenceText: string, hypothesisText: string): OcrTextError {
  const refNorm = normalizeForOcrMetrics(referenceText);
  const hypNorm = normalizeForOcrMetrics(hypothesisText);
  const refChars = Array.from(refNorm);
  const hypChars = Array.from(hypNorm);
  const refWords = refNorm.length > 0 ? refNorm.split(' ') : [];
  const hypWords = hypNorm.length > 0 ? hypNorm.split(' ') : [];

  return {
    charEdits: levenshteinDistance(refChars, hypChars),
    refChars: refChars.length,
    wordEdits: levenshteinDistance(refWords, hypWords),
    refWords: refWords.length,
  };
}

function aggregateOcrErrors(outcomes: DocEvalOutcome[]): {
  charEdits: number;
  refChars: number;
  wordEdits: number;
  refWords: number;
  cer: number;
  wer: number;
  docsWithRef: number;
} {
  let charEdits = 0;
  let refChars = 0;
  let wordEdits = 0;
  let refWords = 0;
  let docsWithRef = 0;

  for (const o of outcomes) {
    if (!o.ocrError) continue;
    docsWithRef += 1;
    charEdits += o.ocrError.charEdits;
    refChars += o.ocrError.refChars;
    wordEdits += o.ocrError.wordEdits;
    refWords += o.ocrError.refWords;
  }

  return {
    charEdits,
    refChars,
    wordEdits,
    refWords,
    cer: safeDiv(charEdits, refChars),
    wer: safeDiv(wordEdits, refWords),
    docsWithRef,
  };
}

function scoreFieldsAgainstGroundTruth(
  gtFields: Record<LandFieldName, string | null>,
  extractedFields: ExtractedFieldDTO[],
): {
  fieldResults: FieldResultMap;
  exactMatchesLabeled: number;
  normMatchesLabeled: number;
  labeledCount: number;
} {
  const predMap = new Map<LandFieldName, string | null>();
  for (const f of extractedFields) {
    if (f.fieldName === 'buyerName') continue;
    predMap.set(f.fieldName, f.status === 'not_found' ? null : (f.extractedValue ?? null));
  }

  const fieldResults = {} as FieldResultMap;
  let exactMatchesLabeled = 0;
  let normMatchesLabeled = 0;
  let labeledCount = 0;

  for (const field of LAND_FIELD_ORDER) {
    const gtRaw = gtFields[field] ?? null;
    const predRaw = predMap.get(field) ?? null;

    const gtExact = exactTrimmed(gtRaw);
    const predExact = exactTrimmed(predRaw);
    const gtNorm = normalizeForComparison(field, gtRaw);
    const predNorm = normalizeForComparison(field, predRaw);

    const exactMatch =
      gtExact === null && predExact === null
        ? true
        : gtExact !== null && predExact !== null && gtExact === predExact;
    const normMatch =
      gtNorm === null && predNorm === null
        ? true
        : gtNorm !== null && predNorm !== null && gtNorm === predNorm;

    let outcome: 'tp' | 'fp' | 'fn' | 'tn';
    if (gtNorm === null && predNorm === null) {
      outcome = 'tn';
    } else if (gtNorm !== null && predNorm === null) {
      outcome = 'fn';
    } else if (gtNorm === null && predNorm !== null) {
      outcome = 'fp';
    } else if (normMatch) {
      outcome = 'tp';
    } else {
      outcome = 'fn';
    }

    if (gtNorm !== null) {
      labeledCount += 1;
      if (exactMatch) exactMatchesLabeled += 1;
      if (normMatch) normMatchesLabeled += 1;
    }

    fieldResults[field] = {
      gt: gtRaw,
      pred: predRaw,
      exactMatch,
      normMatch,
      outcome,
    };
  }

  return { fieldResults, exactMatchesLabeled, normMatchesLabeled, labeledCount };
}

function computeMacroPrf(
  perField: Record<LandFieldName, FieldCounts>,
): { precision: number; recall: number; f1: number; exactAcc: number; normAcc: number } {
  let pSum = 0;
  let rSum = 0;
  let f1Sum = 0;
  let exactSum = 0;
  let normSum = 0;
  let nPrf = 0;
  let nLabeled = 0;

  for (const field of LAND_FIELD_ORDER) {
    const fc = perField[field];
    if (fc.tp + fc.fp + fc.fn > 0) {
      const { precision, recall, f1 } = computePrf(fc);
      pSum += precision;
      rSum += recall;
      f1Sum += f1;
      nPrf += 1;
    }
    if (fc.labeledCount > 0) {
      exactSum += safeDiv(fc.exactMatches, fc.labeledCount);
      normSum += safeDiv(fc.normMatches, fc.labeledCount);
      nLabeled += 1;
    }
  }

  return {
    precision: safeDiv(pSum, nPrf),
    recall: safeDiv(rSum, nPrf),
    f1: safeDiv(f1Sum, nPrf),
    exactAcc: safeDiv(exactSum, nLabeled),
    normAcc: safeDiv(normSum, nLabeled),
  };
}

function normalizeMimeType(documentFile: string, documentType: DocumentType): string {
  const ext = path.extname(documentFile).toLowerCase();
  if (documentType === 'plain_text') return 'text/plain';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

async function runModeEvaluation(
  mode: EvalModeId,
  entries: ManifestEntry[],
  gtById: Map<string, GroundTruthDoc>,
  refTextById: Map<string, string>,
  concurrency = 2,
): Promise<ModeReport> {
  const ocrMode: OcrRoutingMode =
    mode === 'tesseract' ? 'local_only' : mode === 'vision' ? 'vision_first' : 'hybrid_tiered';
  const settings: SystemValidationSettings = {
    ...DEFAULT_VALIDATION_SETTINGS,
    ocrMode,
  };
  const outcomes: DocEvalOutcome[] = new Array(entries.length);
  const safeConcurrency = Math.max(1, Math.min(4, Math.floor(concurrency)));

  console.log(
    `[eval] Running mode: ${mode} (${entries.length} documents, concurrency=${safeConcurrency})`,
  );
  const modeStart = Date.now();
  let nextIndex = 0;
  let completed = 0;

  const evaluateOne = async (i: number): Promise<void> => {
    const entry = entries[i];
    const gtDoc = gtById.get(entry.id);
    if (!gtDoc) {
      throw new Error(`Missing ground truth for ${entry.id}`);
    }
    const documentKind: DocumentKindHint =
      entry.documentKind ?? gtDoc.documentKind ?? 'land_record_extract';
    const layout: EvalLayout = entry.layout ?? gtDoc.layout ?? 'standard_extract';
    const referenceText = refTextById.get(entry.id) ?? null;

    const docPath = path.join(EVAL_ROOT, entry.documentFile);
    const fileBuffer = await fs.readFile(docPath);
    const mimeType = normalizeMimeType(entry.documentFile, entry.documentType);

    const prep = await preprocessDocumentBuffer(
      fileBuffer,
      entry.documentType,
      entry.id,
      null,
    );

    const ocr = await runOcrEngine(docPath, entry.documentType, entry.languageHint, {
      originalFilePath: docPath,
      fileBuffer,
      originalMimeType: mimeType,
      restoredBuffer: prep.processedBuffer ?? null,
      secondaryBinarizedPath: prep.secondaryBinarizedPath ?? null,
      secondaryBinarizedBuffer: prep.secondaryBinarizedBuffer ?? null,
      qualityAssessment: prep.metadata.qualityAssessment ?? 'clear',
      ocrMode,
      preferLocalOcrOnly: mode === 'tesseract',
      forceLocalVlm: mode === 'local_vlm',
      escalationThreshold: settings.localEscalationConfidenceThreshold,
    });

    // 1. OCR error rate against known reference source text
    const ocrError = referenceText !== null ? computeOcrTextError(referenceText, ocr.rawText) : null;

    // 2. Extraction error rate (oracle: deterministic extractor on perfect reference text)
    const oracleScored =
      referenceText !== null
        ? scoreFieldsAgainstGroundTruth(
            gtDoc.fields,
            extractLandRecordFields(referenceText, 100, { documentKind }).fields,
          )
        : null;

    // 3. End-to-end extraction on actual OCR output
    const deterministic = extractLandRecordFields(ocr.rawText, ocr.meanConfidence, {
      documentKind,
    });
    const merged = ocr.aiExtractedFields
      ? mergeWithVisionExtraction(deterministic, ocr.aiExtractedFields)
      : deterministic;

    const validation = validateLandRecord(merged.structured, merged.fields, [], settings, {
      documentKind,
    });
    const routing = assessConfidenceAndRoute(
      ocr.meanConfidence,
      merged.fields,
      validation.validationStatus,
      validation.hasDuplicateRisk,
      settings,
      { documentKind },
    );

    const e2eScored = scoreFieldsAgainstGroundTruth(gtDoc.fields, merged.fields);

    const buyerPred =
      merged.structured.buyerName ??
      (merged.buyerField && merged.buyerField.status !== 'not_found'
        ? (merged.buyerField.extractedValue ?? null)
        : null);

    outcomes[i] = {
      entry,
      documentKind,
      layout,
      engine: ocr.engine,
      engineTier: ocr.engineTier,
      routingTier: ocr.routingTier ?? (mode === 'tesseract' ? 'local_only_mode' : 'local_fast_path'),
      ocrProcessingMs: ocr.processingTimeMs,
      isOcrImage: entry.documentType !== 'plain_text',
      localVlmFallback: ocr.failureReason === 'local_vlm_unavailable',
      ocrMeanConfidence: ocr.meanConfidence,
      overallConfidence: routing.overallConfidence,
      confidenceTier: routing.confidenceTier,
      validationStatus: validation.validationStatus,
      ocrError,
      oracleExactMatchesLabeled: oracleScored?.exactMatchesLabeled ?? 0,
      oracleNormMatchesLabeled: oracleScored?.normMatchesLabeled ?? 0,
      oracleFieldResults: oracleScored?.fieldResults ?? null,
      exactMatchesLabeled: e2eScored.exactMatchesLabeled,
      normMatchesLabeled: e2eScored.normMatchesLabeled,
      labeledCount: e2eScored.labeledCount,
      fieldResults: e2eScored.fieldResults,
      buyerGt: gtDoc.buyerName ?? null,
      buyerPred,
      ownerRelationGt: gtDoc.ownerRelation ?? null,
      ownerRelationPred: merged.structured.ownerRelation ?? null,
      rawText: ocr.rawText,
    };

    completed += 1;
    if (completed % 9 === 0 || completed === entries.length) {
      console.log(
        `  [${mode}] ${completed}/${entries.length} done (last: ${entry.id}, kind=${documentKind}, ocr=${ocr.meanConfidence.toFixed(1)}%, norm=${e2eScored.normMatchesLabeled}/${e2eScored.labeledCount})`,
      );
    }
  };

  const workers = Array.from({ length: Math.min(safeConcurrency, entries.length) }, async () => {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= entries.length) break;
      await evaluateOne(idx);
    }
  });
  await Promise.all(workers);

  const elapsedSeconds = (Date.now() - modeStart) / 1000;
  console.log(`[eval] Finished mode ${mode} in ${elapsedSeconds.toFixed(1)}s`);
  return { mode, status: 'ran', elapsedSeconds, outcomes };
}

/**
 * Re-aggregates strict IE TP/FP/FN/TN where a non-null prediction that disagrees
 * with a non-null ground truth counts as BOTH a false positive and a false negative.
 */
function aggregateStrictCountsFromResults(
  resultsList: FieldResultMap[],
): { perField: Record<LandFieldName, FieldCounts>; micro: FieldCounts } {
  const perField = Object.fromEntries(
    LAND_FIELD_ORDER.map((f) => [f, createEmptyCounts()]),
  ) as Record<LandFieldName, FieldCounts>;
  const micro = createEmptyCounts();

  for (const fieldResults of resultsList) {
    for (const field of LAND_FIELD_ORDER) {
      const r = fieldResults[field];
      const fc = perField[field];
      const gtNorm = normalizeForComparison(field, r.gt);
      const predNorm = normalizeForComparison(field, r.pred);

      fc.totalSlots += 1;
      micro.totalSlots += 1;

      if (r.exactMatch) {
        fc.exactAllSlots += 1;
        micro.exactAllSlots += 1;
      }
      if (r.normMatch) {
        fc.normAllSlots += 1;
        micro.normAllSlots += 1;
      }

      if (gtNorm !== null) {
        fc.labeledCount += 1;
        micro.labeledCount += 1;
        if (r.exactMatch) {
          fc.exactMatches += 1;
          micro.exactMatches += 1;
        }
        if (r.normMatch) {
          fc.normMatches += 1;
          micro.normMatches += 1;
        }
      }

      if (gtNorm === null && predNorm === null) {
        fc.tn += 1;
        micro.tn += 1;
      } else if (gtNorm !== null && predNorm === null) {
        fc.fn += 1;
        micro.fn += 1;
      } else if (gtNorm === null && predNorm !== null) {
        fc.fp += 1;
        micro.fp += 1;
      } else if (r.normMatch) {
        fc.tp += 1;
        micro.tp += 1;
      } else {
        fc.fp += 1;
        fc.fn += 1;
        micro.fp += 1;
        micro.fn += 1;
      }
    }
  }

  return { perField, micro };
}

function aggregateStrictCounts(outcomes: DocEvalOutcome[]) {
  return aggregateStrictCountsFromResults(outcomes.map((o) => o.fieldResults));
}

function aggregateOracleCounts(outcomes: DocEvalOutcome[]) {
  const oracleResults = outcomes
    .map((o) => o.oracleFieldResults)
    .filter((r): r is FieldResultMap => r !== null);
  return aggregateStrictCountsFromResults(oracleResults);
}

function renderCalibrationTable(outcomes: DocEvalOutcome[], heading?: string): string[] {
  const lines: string[] = [];
  if (heading) {
    lines.push(heading);
    lines.push('');
  }
  const tiers: ConfidenceTier[] = ['high', 'medium', 'low'];
  let ece = 0;
  lines.push('| Tier | Docs | Mean Predicted Conf | Observed Norm Acc (Labeled) | Observed Exact Acc (Labeled) | Gap (Pred − Obs Norm) |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');

  for (const tier of tiers) {
    const items = outcomes.filter((o) => o.confidenceTier === tier);
    if (items.length === 0) {
      lines.push(`| \`${tier}\` | 0 | — | — | — | — |`);
      continue;
    }
    const meanPred = items.reduce((acc, o) => acc + o.overallConfidence, 0) / items.length;
    const { micro: tm } = aggregateStrictCounts(items);
    const obsNorm = safeDiv(tm.normMatches, tm.labeledCount) * 100;
    const obsExact = safeDiv(tm.exactMatches, tm.labeledCount) * 100;
    const gap = meanPred - obsNorm;
    ece += (items.length / outcomes.length) * Math.abs(gap);

    lines.push(
      `| \`${tier}\` | ${items.length} | ${fmtNum(meanPred)}% | ${fmtNum(obsNorm)}% | ${fmtNum(obsExact)}% | ${gap >= 0 ? '+' : ''}${fmtNum(gap)} pp |`,
    );
  }
  lines.push('');
  lines.push(`**Weighted Calibration Error (ECE across tiers, normalized accuracy):** ${fmtNum(ece)} percentage points.`);
  lines.push('');
  return lines;
}

function renderModeSection(report: ModeReport): string[] {
  const lines: string[] = [];
  lines.push(`## Mode: \`${report.mode}\``);
  lines.push('');

  if (report.status === 'skipped') {
    lines.push(`**Status:** Skipped — ${report.skipReason ?? 'not configured'}.`);
    lines.push('');
    return lines;
  }

  const ocrAll = aggregateOcrErrors(report.outcomes);
  const { perField: oraclePerField, micro: oracleMicro } = aggregateOracleCounts(report.outcomes);
  const oracleMicroPrf = computePrf(oracleMicro);
  const oracleMacroPrf = computeMacroPrf(oraclePerField);
  const { perField, micro } = aggregateStrictCounts(report.outcomes);
  const microPrf = computePrf(micro);
  const macroPrf = computeMacroPrf(perField);

  const oracleFieldErr = 1 - safeDiv(oracleMicro.normMatches, oracleMicro.labeledCount);
  const e2eFieldErr = 1 - safeDiv(micro.normMatches, micro.labeledCount);
  const ocrInducedDeltaPp = (e2eFieldErr - oracleFieldErr) * 100;

  // --- Separated 3-stage Error Decomposition ---
  lines.push('### Error Decomposition: OCR vs. Extraction (Perfect OCR) vs. End-to-End');
  lines.push('');
  lines.push('| Stage | Error Metric | Value | Detail |');
  lines.push('| --- | --- | ---: | --- |');
  lines.push(`| **1. OCR Error Rate** | Character Error Rate (CER) | ${fmtPct(ocrAll.cer)} | ${ocrAll.charEdits}/${ocrAll.refChars} edits across ${ocrAll.docsWithRef} docs |`);
  lines.push(`| **1. OCR Error Rate** | Word Error Rate (WER) | ${fmtPct(ocrAll.wer)} | ${ocrAll.wordEdits}/${ocrAll.refWords} edits across ${ocrAll.docsWithRef} docs |`);
  lines.push(`| **2. Extraction Error Rate** (Oracle / Perfect OCR) | Field Error Rate (1 − Norm Match) | ${fmtPct(oracleFieldErr)} | Micro F1: ${fmtPct(oracleMicroPrf.f1)} (${oracleMicro.normMatches}/${oracleMicro.labeledCount} labeled) |`);
  lines.push(`| **3. End-to-End Error Rate** (OCR + Extraction) | Field Error Rate (1 − Norm Match) | ${fmtPct(e2eFieldErr)} | Micro F1: ${fmtPct(microPrf.f1)} (${micro.normMatches}/${micro.labeledCount} labeled) |`);
  lines.push(`| **OCR-Induced Drop** (End-to-End − Extraction) | Added Field Error Rate | ${ocrInducedDeltaPp >= 0 ? '+' : ''}${fmtNum(ocrInducedDeltaPp)} pp | Share of E2E error attributable to OCR noise |`);
  lines.push('');

  // --- Per-Document-Kind Metrics ---
  const kinds: DocumentKindHint[] = ['land_record_extract', 'sale_deed'];
  lines.push('### Breakdown by Document Kind (`land_record_extract` vs. `sale_deed`)');
  lines.push('');
  lines.push('| Document Kind | Docs | Mean OCR Conf | CER | WER | Extraction Err (Oracle) | Oracle Micro F1 | E2E Err | E2E Micro F1 | OCR Drop | Exact Match | Norm Match |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const kind of kinds) {
    const items = report.outcomes.filter((o) => o.documentKind === kind);
    if (items.length === 0) continue;
    const ko = aggregateOcrErrors(items);
    const { micro: om } = aggregateOracleCounts(items);
    const op = computePrf(om);
    const { micro: em } = aggregateStrictCounts(items);
    const ep = computePrf(em);
    const meanOcr = items.reduce((acc, o) => acc + o.ocrMeanConfidence, 0) / items.length;
    const oErr = 1 - safeDiv(om.normMatches, om.labeledCount);
    const eErr = 1 - safeDiv(em.normMatches, em.labeledCount);
    const dropPp = (eErr - oErr) * 100;
    lines.push(
      `| \`${kind}\` | ${items.length} | ${fmtNum(meanOcr)}% | ${fmtPct(ko.cer)} | ${fmtPct(ko.wer)} | ${fmtPct(oErr)} | ${fmtPct(op.f1)} | ${fmtPct(eErr)} | ${fmtPct(ep.f1)} | ${dropPp >= 0 ? '+' : ''}${fmtNum(dropPp)} pp | ${fmtPct(safeDiv(em.exactMatches, em.labeledCount))} | ${fmtPct(safeDiv(em.normMatches, em.labeledCount))} |`,
    );
  }
  lines.push('');

  // --- Headline End-to-End Metrics ---
  lines.push('### Headline End-to-End Metrics');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | ---: |');
  lines.push(`| Documents evaluated | ${report.outcomes.length} |`);
  lines.push(`| Labeled non-null field instances | ${micro.labeledCount} |`);
  lines.push(`| Total field slots (${report.outcomes.length} × ${LAND_FIELD_ORDER.length}) | ${micro.totalSlots} |`);
  lines.push(`| Micro Precision (normalized) | ${fmtPct(microPrf.precision)} |`);
  lines.push(`| Micro Recall (normalized) | ${fmtPct(microPrf.recall)} |`);
  lines.push(`| Micro F1 (normalized) | ${fmtPct(microPrf.f1)} |`);
  lines.push(`| Macro Precision (normalized) | ${fmtPct(macroPrf.precision)} |`);
  lines.push(`| Macro Recall (normalized) | ${fmtPct(macroPrf.recall)} |`);
  lines.push(`| Macro F1 (normalized) | ${fmtPct(macroPrf.f1)} |`);
  lines.push(`| Oracle Macro F1 (perfect OCR) | ${fmtPct(oracleMacroPrf.f1)} |`);
  lines.push(`| Exact-match accuracy (labeled fields) | ${fmtPct(safeDiv(micro.exactMatches, micro.labeledCount))} (${micro.exactMatches}/${micro.labeledCount}) |`);
  lines.push(`| Normalized-match accuracy (labeled fields) | ${fmtPct(safeDiv(micro.normMatches, micro.labeledCount))} (${micro.normMatches}/${micro.labeledCount}) |`);
  lines.push(`| Exact-match accuracy (all slots incl. nulls) | ${fmtPct(safeDiv(micro.exactAllSlots, micro.totalSlots))} (${micro.exactAllSlots}/${micro.totalSlots}) |`);
  lines.push(`| Normalized-match accuracy (all slots incl. nulls) | ${fmtPct(safeDiv(micro.normAllSlots, micro.totalSlots))} (${micro.normAllSlots}/${micro.totalSlots}) |`);
  lines.push('');

  // Per-field table (End-to-End with Oracle F1 side-by-side)
  lines.push('### Per-Field Performance (Oracle Extraction vs. End-to-End)');
  lines.push('');
  lines.push('| Field | TP | FP | FN | TN | Oracle F1 | E2E Precision | E2E Recall | E2E F1 | Exact Match | Norm Match |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');

  for (const field of LAND_FIELD_ORDER) {
    const ofc = oraclePerField[field];
    const oprf = computePrf(ofc);
    const fc = perField[field];
    const prf = computePrf(fc);
    const exactAcc = safeDiv(fc.exactMatches, fc.labeledCount);
    const normAcc = safeDiv(fc.normMatches, fc.labeledCount);
    lines.push(
      `| \`${field}\` | ${fc.tp} | ${fc.fp} | ${fc.fn} | ${fc.tn} | ${fmtPct(oprf.f1)} | ${fmtPct(prf.precision)} | ${fmtPct(prf.recall)} | ${fmtPct(prf.f1)} | ${fmtPct(exactAcc)} | ${fmtPct(normAcc)} |`,
    );
  }
  lines.push(
    `| **Micro Total** | **${micro.tp}** | **${micro.fp}** | **${micro.fn}** | **${micro.tn}** | **${fmtPct(oracleMicroPrf.f1)}** | **${fmtPct(microPrf.precision)}** | **${fmtPct(microPrf.recall)}** | **${fmtPct(microPrf.f1)}** | **${fmtPct(safeDiv(micro.exactMatches, micro.labeledCount))}** | **${fmtPct(safeDiv(micro.normMatches, micro.labeledCount))}** |`,
  );
  lines.push(
    `| **Macro Average** | — | — | — | — | **${fmtPct(oracleMacroPrf.f1)}** | **${fmtPct(macroPrf.precision)}** | **${fmtPct(macroPrf.recall)}** | **${fmtPct(macroPrf.f1)}** | **${fmtPct(macroPrf.exactAcc)}** | **${fmtPct(macroPrf.normAcc)}** |`,
  );
  lines.push('');

  // Sale deed supplementary fields (buyerName & ownerRelation)
  const deedWithBuyer = report.outcomes.filter((o) => o.buyerGt !== null);
  const deedWithRel = report.outcomes.filter((o) => o.ownerRelationGt !== null);
  if (deedWithBuyer.length > 0 || deedWithRel.length > 0) {
    const buyerMatched = deedWithBuyer.filter(
      (o) => normalizeGenericText(o.buyerGt) === normalizeGenericText(o.buyerPred),
    ).length;
    const relMatched = deedWithRel.filter(
      (o) => normalizeGenericText(o.ownerRelationGt) === normalizeGenericText(o.ownerRelationPred),
    ).length;
    lines.push('### Sale Deed Supplementary Fields (Outside 13 Core Slots)');
    lines.push('');
    lines.push('| Field | Labeled Docs | Matched (Normalized) | Accuracy |');
    lines.push('| --- | ---: | ---: | ---: |');
    if (deedWithBuyer.length > 0) {
      lines.push(`| \`buyerName\` | ${deedWithBuyer.length} | ${buyerMatched}/${deedWithBuyer.length} | ${fmtPct(safeDiv(buyerMatched, deedWithBuyer.length))} |`);
    }
    if (deedWithRel.length > 0) {
      lines.push(`| \`ownerRelation\` | ${deedWithRel.length} | ${relMatched}/${deedWithRel.length} | ${fmtPct(safeDiv(relMatched, deedWithRel.length))} |`);
    }
    lines.push('');
  }

  // Slice breakdown (Quality, Script, Layout, Split)
  const slices: Array<{ group: string; key: string; items: DocEvalOutcome[] }> = [
    { group: 'Quality', key: 'digital_text', items: report.outcomes.filter((o) => o.entry.quality === 'digital_text') },
    { group: 'Quality', key: 'clean_scan', items: report.outcomes.filter((o) => o.entry.quality === 'clean_scan') },
    { group: 'Quality', key: 'degraded_scan', items: report.outcomes.filter((o) => o.entry.quality === 'degraded_scan') },
    { group: 'Script', key: 'latin', items: report.outcomes.filter((o) => o.entry.script === 'latin') },
    { group: 'Script', key: 'devanagari', items: report.outcomes.filter((o) => o.entry.script === 'devanagari') },
    { group: 'Script', key: 'bilingual', items: report.outcomes.filter((o) => o.entry.script === 'bilingual') },
    { group: 'Layout', key: 'standard_extract', items: report.outcomes.filter((o) => o.layout === 'standard_extract') },
    { group: 'Layout', key: 'english_narrative_deed', items: report.outcomes.filter((o) => o.layout === 'english_narrative_deed') },
    { group: 'Layout', key: 'hindi_narrative_deed', items: report.outcomes.filter((o) => o.layout === 'hindi_narrative_deed') },
    { group: 'Layout', key: 'multi_label_line', items: report.outcomes.filter((o) => o.layout === 'multi_label_line') },
    { group: 'Layout', key: 'stamp_paper_noise', items: report.outcomes.filter((o) => o.layout === 'stamp_paper_noise') },
    { group: 'Split', key: 'eval', items: report.outcomes.filter((o) => o.entry.split === 'eval') },
    { group: 'Split', key: 'holdout', items: report.outcomes.filter((o) => o.entry.split === 'holdout') },
  ];

  lines.push('### Breakdown by Slice (Quality, Script, Layout, Split)');
  lines.push('');
  lines.push('| Group | Slice | Docs | Mean OCR Conf | CER | WER | Oracle Err | E2E Err | E2E Micro F1 | Norm Match |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');

  for (const s of slices) {
    if (s.items.length === 0) continue;
    const so = aggregateOcrErrors(s.items);
    const { micro: om } = aggregateOracleCounts(s.items);
    const { micro: sm } = aggregateStrictCounts(s.items);
    const sp = computePrf(sm);
    const meanOcr = s.items.reduce((acc, o) => acc + o.ocrMeanConfidence, 0) / s.items.length;
    const oErr = 1 - safeDiv(om.normMatches, om.labeledCount);
    const eErr = 1 - safeDiv(sm.normMatches, sm.labeledCount);
    lines.push(
      `| ${s.group} | \`${s.key}\` | ${s.items.length} | ${fmtNum(meanOcr)}% | ${fmtPct(so.cer)} | ${fmtPct(so.wer)} | ${fmtPct(oErr)} | ${fmtPct(eErr)} | ${fmtPct(sp.f1)} | ${fmtPct(safeDiv(sm.normMatches, sm.labeledCount))} |`,
    );
  }
  lines.push('');

  // Engine confidence table
  const byEngine = new Map<string, DocEvalOutcome[]>();
  for (const o of report.outcomes) {
    const list = byEngine.get(o.engine) ?? [];
    list.push(o);
    byEngine.set(o.engine, list);
  }
  const sortedEngines = [...byEngine.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  lines.push('### Mean OCR Confidence by Engine');
  lines.push('');
  lines.push('| Engine | Docs | Mean OCR Conf | Median OCR Conf | Min | Max | CER | WER |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');

  for (const [engine, items] of sortedEngines) {
    const vals = items.map((o) => o.ocrMeanConfidence);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const med = median(vals);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const eo = aggregateOcrErrors(items);
    lines.push(
      `| \`${engine}\` | ${items.length} | ${fmtNum(mean)}% | ${fmtNum(med)}% | ${fmtNum(min)}% | ${fmtNum(max)}% | ${fmtPct(eo.cer)} | ${fmtPct(eo.wer)} |`,
    );
  }
  lines.push('');

  // Overall Calibration + Per-Document-Kind Calibration
  lines.push(...renderCalibrationTable(report.outcomes, '### Confidence Calibration (by Routing Tier — Overall)'));
  for (const kind of kinds) {
    const items = report.outcomes.filter((o) => o.documentKind === kind);
    if (items.length === 0) continue;
    lines.push(...renderCalibrationTable(items, `#### Calibration: \`${kind}\``));
  }

  // Lowest-scoring documents (diagnostic transparency)
  const lowest = [...report.outcomes]
    .sort((a, b) => {
      const accA = safeDiv(a.normMatchesLabeled, a.labeledCount);
      const accB = safeDiv(b.normMatchesLabeled, b.labeledCount);
      if (accA !== accB) return accA - accB;
      return a.entry.id.localeCompare(b.entry.id);
    })
    .slice(0, 12);

  lines.push('### Lowest-Scoring Documents (Normalized Labeled Accuracy)');
  lines.push('');
  lines.push('| ID | Kind | Layout | Quality | Script | CER | WER | OCR Conf | Tier | Oracle Norm | E2E Norm |');
  lines.push('| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- | ---: | ---: |');
  for (const o of lowest) {
    const cerStr = o.ocrError ? fmtPct(safeDiv(o.ocrError.charEdits, o.ocrError.refChars)) : '—';
    const werStr = o.ocrError ? fmtPct(safeDiv(o.ocrError.wordEdits, o.ocrError.refWords)) : '—';
    lines.push(
      `| \`${o.entry.id}\` | \`${o.documentKind}\` | \`${o.layout}\` | \`${o.entry.quality}\` | \`${o.entry.script}\` | ${cerStr} | ${werStr} | ${fmtNum(o.ocrMeanConfidence)}% | \`${o.confidenceTier}\` | ${o.oracleNormMatchesLabeled}/${o.labeledCount} | ${o.normMatchesLabeled}/${o.labeledCount} |`,
    );
  }
  lines.push('');

  return lines;
}

function hasMissingRequiredField(
  documentKind: DocumentKindHint,
  fields: ExtractedFieldDTO[],
): boolean {
  const required =
    documentKind === 'sale_deed' ? SALE_DEED_REQUIRED_FIELDS : REQUIRED_LAND_FIELDS;
  const byName = new Map(fields.map((f) => [f.fieldName, f]));
  return required.some((name) => {
    const f = byName.get(name);
    return !f || f.status === 'not_found' || !f.extractedValue?.trim();
  });
}

async function runLlmComparison(
  baseOutcomes: DocEvalOutcome[],
  gtById: Map<string, GroundTruthDoc>,
): Promise<LlmComparisonReport> {
  const cfg = getConfiguredOllamaConfig();
  const health = await checkOllamaHealth();
  const sliceDefs: Array<{ slice: LlmSliceMetrics['slice']; label: string }> = [
    { slice: 'all', label: 'All documents' },
    { slice: 'sale_deed', label: 'Narrative deeds (sale_deed)' },
    { slice: 'land_record_extract', label: 'Labeled land records (land_record_extract)' },
  ];

  const computeRulesOnlySlice = (items: DocEvalOutcome[]) => {
    const { micro } = aggregateStrictCounts(items);
    return computePrf(micro);
  };

  if (health.status !== 'ready' || !cfg.url) {
    const skipReason = !cfg.rawUrl
      ? 'OLLAMA_URL is not set'
      : cfg.blockedRemote
        ? (cfg.error ?? 'OLLAMA_URL blocked (must target localhost)')
        : `Ollama at ${cfg.url ?? cfg.rawUrl} is ${health.status}${health.error ? ` (${health.error})` : ''}`;
    return {
      status: 'skipped',
      skipReason,
      model: health.model,
      elapsedSeconds: 0,
      slices: sliceDefs.map((d) => {
        const items =
          d.slice === 'all'
            ? baseOutcomes
            : baseOutcomes.filter((o) => o.documentKind === d.slice);
        return {
          slice: d.slice,
          label: d.label,
          docCount: items.length,
          rulesOnly: computeRulesOnlySlice(items),
          rulesPlusLlm: null,
        };
      }),
    };
  }

  console.log(`[eval] Running rules+LLM comparison against Ollama (${cfg.model})`);
  const start = Date.now();
  const llmResults = new Map<
    string,
    {
      fieldResults: FieldResultMap;
      invoked: boolean;
      filled: boolean;
      proposed: number;
      rejected: number;
    }
  >();

  for (let i = 0; i < baseOutcomes.length; i += 1) {
    const outcome = baseOutcomes[i];
    const gtDoc = gtById.get(outcome.entry.id);
    if (!gtDoc) continue;

    const deterministic = extractLandRecordFields(outcome.rawText, outcome.ocrMeanConfidence, {
      documentKind: outcome.documentKind,
    });
    const needsLlm =
      outcome.rawText.trim().length > 0 &&
      hasMissingRequiredField(outcome.documentKind, deterministic.fields);

    if (!needsLlm) {
      llmResults.set(outcome.entry.id, {
        fieldResults: outcome.fieldResults,
        invoked: false,
        filled: false,
        proposed: 0,
        rejected: 0,
      });
      continue;
    }

    const llmRes = await extractWithOllama(outcome.rawText, {
      baseUrl: cfg.url,
      model: cfg.model,
      documentKindHint: outcome.documentKind,
    });
    const merged = llmRes.ok ? mergeWithLlmExtraction(deterministic, llmRes) : deterministic;
    const scored = scoreFieldsAgainstGroundTruth(gtDoc.fields, merged.fields);

    llmResults.set(outcome.entry.id, {
      fieldResults: scored.fieldResults,
      invoked: true,
      filled: Boolean(merged.usedLlm),
      proposed: llmRes.proposedCount,
      rejected: llmRes.groundingRejectedCount,
    });

    if ((i + 1) % 9 === 0 || i + 1 === baseOutcomes.length) {
      console.log(`  [rules+llm] ${i + 1}/${baseOutcomes.length} done (last: ${outcome.entry.id})`);
    }
  }

  const slices: LlmSliceMetrics[] = sliceDefs.map((d) => {
    const items =
      d.slice === 'all' ? baseOutcomes : baseOutcomes.filter((o) => o.documentKind === d.slice);
    const rulesOnly = computeRulesOnlySlice(items);
    const perDoc = items
      .map((o) => llmResults.get(o.entry.id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    const { micro: llmMicro } = aggregateStrictCountsFromResults(
      perDoc.map((r) => r.fieldResults),
    );
    const llmPrf = computePrf(llmMicro);
    const llmInvokedDocs = perDoc.filter((r) => r.invoked).length;
    const llmFilledDocs = perDoc.filter((r) => r.filled).length;
    const proposedCount = perDoc.reduce((acc, r) => acc + r.proposed, 0);
    const groundingRejectedCount = perDoc.reduce((acc, r) => acc + r.rejected, 0);

    return {
      slice: d.slice,
      label: d.label,
      docCount: items.length,
      rulesOnly,
      rulesPlusLlm: {
        precision: llmPrf.precision,
        recall: llmPrf.recall,
        f1: llmPrf.f1,
        llmInvokedDocs,
        llmFilledDocs,
        proposedCount,
        groundingRejectedCount,
        rejectedShare: safeDiv(groundingRejectedCount, proposedCount),
      },
    };
  });

  const elapsedSeconds = (Date.now() - start) / 1000;
  console.log(`[eval] Finished rules+LLM comparison in ${elapsedSeconds.toFixed(1)}s`);
  return {
    status: 'ran',
    model: health.model,
    elapsedSeconds,
    slices,
  };
}

function renderLlmComparisonSection(llmReport: LlmComparisonReport): string[] {
  const lines: string[] = [];
  lines.push('## Extraction Comparison: Rules-Only vs. Rules+LLM (Ollama)');
  lines.push('');
  lines.push(
    'Runs the local Ollama fallback only when deterministic extraction misses a required field (`ownerName`/`surveyNumber`/`area`/`village` for land records, or `ownerName`/`village` for sale deeds). Every LLM-proposed value is kept only if verified verbatim in the OCR text after whitespace and Devanagari-numeral normalization; rule-based values always win on conflict.',
  );
  lines.push('');

  if (llmReport.status === 'skipped') {
    lines.push(`**Rules+LLM Status:** Skipped — ${llmReport.skipReason ?? 'Ollama not available'}.`);
    lines.push('');
    lines.push('| Slice | Docs | Rules-Only Precision | Rules-Only Recall | Rules-Only F1 | Rules+LLM Precision | Rules+LLM Recall | Rules+LLM F1 | Grounding Rejected |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const s of llmReport.slices) {
      lines.push(
        `| ${s.label} | ${s.docCount} | ${fmtPct(s.rulesOnly.precision)} | ${fmtPct(s.rulesOnly.recall)} | ${fmtPct(s.rulesOnly.f1)} | — | — | — | SKIPPED |`,
      );
    }
    lines.push('');
    return lines;
  }

  lines.push(`**Model:** \`${llmReport.model ?? 'configured'}\` (temperature \`0\`, localhost-only).`);
  lines.push('');
  lines.push('| Slice | Docs | Invoked / Filled | Rules-Only P | Rules-Only R | Rules-Only F1 | Rules+LLM P | Rules+LLM R | Rules+LLM F1 | Grounding Rejected (count / %) |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const s of llmReport.slices) {
    const l = s.rulesPlusLlm!;
    const rejText =
      l.proposedCount > 0
        ? `${l.groundingRejectedCount}/${l.proposedCount} (${fmtPct(l.rejectedShare)})`
        : '0/0 (0.0%)';
    lines.push(
      `| ${s.label} | ${s.docCount} | ${l.llmInvokedDocs}/${l.llmFilledDocs} | ${fmtPct(s.rulesOnly.precision)} | ${fmtPct(s.rulesOnly.recall)} | ${fmtPct(s.rulesOnly.f1)} | ${fmtPct(l.precision)} | ${fmtPct(l.recall)} | ${fmtPct(l.f1)} | ${rejText} |`,
    );
  }
  lines.push('');
  return lines;
}

function buildMarkdownReport(
  manifest: Manifest,
  reports: ModeReport[],
  llmReport: LlmComparisonReport,
): string {
  const lines: string[] = [];
  const counts = {
    digital: manifest.documents.filter((d) => d.quality === 'digital_text').length,
    cleanScan: manifest.documents.filter((d) => d.quality === 'clean_scan').length,
    degradedScan: manifest.documents.filter((d) => d.quality === 'degraded_scan').length,
    latin: manifest.documents.filter((d) => d.script === 'latin').length,
    devanagari: manifest.documents.filter((d) => d.script === 'devanagari').length,
    bilingual: manifest.documents.filter((d) => d.script === 'bilingual').length,
    extracts: manifest.documents.filter((d) => (d.documentKind ?? 'land_record_extract') === 'land_record_extract').length,
    saleDeeds: manifest.documents.filter((d) => d.documentKind === 'sale_deed').length,
    stdLayout: manifest.documents.filter((d) => (d.layout ?? 'standard_extract') === 'standard_extract').length,
    enDeed: manifest.documents.filter((d) => d.layout === 'english_narrative_deed').length,
    hiDeed: manifest.documents.filter((d) => d.layout === 'hindi_narrative_deed').length,
    multiLabel: manifest.documents.filter((d) => d.layout === 'multi_label_line').length,
    stampNoise: manifest.documents.filter((d) => d.layout === 'stamp_paper_noise').length,
    evalSplit: manifest.documents.filter((d) => d.split === 'eval').length,
    holdoutSplit: manifest.documents.filter((d) => d.split === 'holdout').length,
  };

  lines.push('# BhoomiAI Pipeline Evaluation Results');
  lines.push('');
  lines.push('Generated deterministically by `npm run eval` (`scripts/eval.ts`). No timestamps or wall-clock runtimes are embedded so repeated runs produce byte-for-byte identical output.');
  lines.push('');
  lines.push('## Dataset Summary');
  lines.push('');
  lines.push(`- **Total documents:** ${manifest.totalDocuments} synthetic documents (zero real personal data; fixed generator seed \`${manifest.seed}\`, manifest v${manifest.version}).`);
  lines.push(`- **Document kinds:** ${counts.extracts} \`land_record_extract\`, ${counts.saleDeeds} \`sale_deed\`.`);
  lines.push(`- **Layout mix:** ${counts.stdLayout} standard labeled extracts, ${counts.enDeed} English narrative sale deeds, ${counts.hiDeed} Hindi narrative deeds, ${counts.multiLabel} multi-label-per-line sheets, ${counts.stampNoise} stamp-paper header noise pages.`);
  lines.push(`- **Quality mix:** ${counts.digital} digital text, ${counts.cleanScan} clean PNG scans, ${counts.degradedScan} degraded PNG scans (skew, blur, faded ink, speckles, JPEG artifacts, downscaling).`);
  lines.push(`- **Script mix:** ${counts.latin} English (Latin), ${counts.devanagari} Hindi/Devanagari (incl. Devanagari numerals \`०-९\`), ${counts.bilingual} bilingual English+Devanagari.`);
  lines.push(`- **Split:** ${counts.evalSplit} \`eval\` / ${counts.holdoutSplit} \`holdout\` (assigned deterministically from fixed seeds).`);
  lines.push(`- **Fields evaluated:** All ${LAND_FIELD_ORDER.length} \`LAND_FIELD_ORDER\` fields (plus supplementary sale-deed \`buyerName\` / \`ownerRelation\` accuracy).`);
  lines.push('');
  lines.push('## Scoring Methodology');
  lines.push('');
  lines.push('- **1. OCR Error Rate (CER / WER):** Levenshtein edit distance between `ocr.rawText` and the exact known `reference-text/<id>.txt` source string (Unicode NFC, collapsed whitespace, case- and numeral-preserving). Digital text files yield 0.0% CER/WER by construction.');
  lines.push('- **2. Extraction Error Rate (Oracle / Perfect OCR):** Runs `extractLandRecordFields(referenceText, 100, { documentKind })` directly on the known source text to isolate rule-extraction errors from OCR errors. Field Error Rate = `1 − Normalized Labeled Accuracy`.');
  lines.push('- **3. End-to-End Error Rate:** Runs the full pipeline (`preprocessDocumentBuffer` → `runOcrEngine` → `extractLandRecordFields` → `validateLandRecord` → `assessConfidenceAndRoute`, passing `documentKind`). The difference `End-to-End Field Error Rate − Oracle Extraction Field Error Rate` isolates OCR-induced error.');
  lines.push('- **Exact match:** `pred.trim() === gt.trim()` (case-sensitive, Devanagari numerals not folded).');
  lines.push('- **Normalized match:** Unicode NFC, Devanagari numerals folded to ASCII digits, lowercased, collapsed whitespace, stripped surrounding punctuation, and numeric `area` rounded to 2 decimal places.');
  lines.push('- **Strict IE P/R/F1 (normalized match):** `GT=null & Pred=null` → TN; `GT!=null & Pred=null` → FN; `GT=null & Pred!=null` → FP; matching non-nulls → TP; **mismatching non-nulls → both FP and FN**.');
  lines.push('- **Calibration:** Compares each routing tier\'s mean predicted `overallConfidence` (`assessConfidenceAndRoute`) against observed normalized field accuracy across labeled fields in that tier (overall and per `documentKind`).');
  lines.push('- **Extractor integrity:** `src/pipeline/extractor.ts` was **not** edited for this evaluation.');
  lines.push('');
  lines.push('## Mode Comparison Summary (`tesseract` vs. `local_vlm` vs. `vision`)');
  lines.push('');
  lines.push('| Mode | Status | CER | WER | Oracle Extr. Err | E2E Err | OCR Drop | E2E Micro F1 | Macro F1 | Norm (Labeled) | Notes |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');

  for (const r of reports) {
    if (r.status === 'skipped') {
      lines.push(`| \`${r.mode}\` | Skipped | — | — | — | — | — | — | — | — | ${r.skipReason ?? 'not configured'} |`);
      continue;
    }
    const ocrAll = aggregateOcrErrors(r.outcomes);
    const { micro: oracleMicro } = aggregateOracleCounts(r.outcomes);
    const { micro, perField } = aggregateStrictCounts(r.outcomes);
    const microPrf = computePrf(micro);
    const macroPrf = computeMacroPrf(perField);
    const oracleErr = 1 - safeDiv(oracleMicro.normMatches, oracleMicro.labeledCount);
    const e2eErr = 1 - safeDiv(micro.normMatches, micro.labeledCount);
    const dropPp = (e2eErr - oracleErr) * 100;
    const vlmFallbacks = r.outcomes.filter((o) => o.localVlmFallback).length;
    const note =
      r.mode === 'vision' && r.outcomes.some((o) => o.engineTier === 'vision')
        ? 'Gemini Vision tier active'
        : r.mode === 'local_vlm'
          ? vlmFallbacks > 0
            ? `PaddleOCR-VL sidecar active (${vlmFallbacks} fallback to Tesseract)`
            : 'PaddleOCR-VL sidecar active'
          : 'Local Tesseract.js / text path';
    lines.push(
      `| \`${r.mode}\` | Ran | ${fmtPct(ocrAll.cer)} | ${fmtPct(ocrAll.wer)} | ${fmtPct(oracleErr)} | ${fmtPct(e2eErr)} | ${dropPp >= 0 ? '+' : ''}${fmtNum(dropPp)} pp | ${fmtPct(microPrf.f1)} | ${fmtPct(macroPrf.f1)} | ${fmtPct(safeDiv(micro.normMatches, micro.labeledCount))} | ${note} |`,
    );
  }
  lines.push('');

  for (const r of reports) {
    lines.push(...renderModeSection(r));
  }

  lines.push(...renderLlmComparisonSection(llmReport));

  lines.push('## Limitations');
  lines.push('');
  lines.push('- **Synthetic dataset only:** All 54 documents contain synthetic names, identifiers, and addresses (no real personal data). PNG scans are rendered digitally via `sharp` + SVG (`DejaVu Sans` / `Noto Sans Devanagari`) with synthetic degradations.');
  lines.push('- **Gaps vs. real-world documents:** Does not capture handwriting, crumpled paper shadows, inked rubber-stamp overlays, multi-page PDF deeds, faded thermal receipts, skew > 3°, or real mobile-camera perspective distortion.');
  lines.push('- **Local VLM sidecar availability:** `local_vlm` only runs when `OCR_SIDECAR_URL` is set and its `GET /health` reports `ready`. Per-page latency (`sec/page`) is printed on stdout during `npm run eval` and omitted from this committed file to keep it deterministic.');
  lines.push('- **Local LLM tier availability:** `rules+llm` only runs when `OLLAMA_URL` targets localhost and Ollama reports the configured `OLLAMA_MODEL` installed.');
  lines.push('- **Vision tier availability:** `vision` only runs when both `GEMINI_API_KEY` and `GEMINI_VISION_MODEL` are configured and pass validation.');
  lines.push(`- **Sample size:** ${manifest.totalDocuments} documents (${counts.holdoutSplit} in \`holdout\`) provide regression signals and layout-level diagnostics rather than narrow statistical confidence intervals.`);
  lines.push('- **Single-document duplicate context:** Evaluation invokes `validateLandRecord` with an empty existing-records list, so duplicate-detection precision/recall is not measured here.');
  lines.push('');

  return lines.join('\n');
}

async function main(): Promise<void> {
  const totalStart = Date.now();
  const manifestRaw = await fs.readFile(MANIFEST_PATH, 'utf-8');
  const manifest = JSON.parse(manifestRaw) as Manifest;

  // Deterministic ordering by document ID
  const entries = [...manifest.documents].sort((a, b) => a.id.localeCompare(b.id));
  const gtById = new Map<string, GroundTruthDoc>();
  const refTextById = new Map<string, string>();
  for (const entry of entries) {
    const gtRaw = await fs.readFile(path.join(EVAL_ROOT, entry.groundTruthFile), 'utf-8');
    const gtDoc = JSON.parse(gtRaw) as GroundTruthDoc;
    gtById.set(entry.id, gtDoc);

    const refRel = entry.referenceTextFile ?? gtDoc.referenceTextFile;
    if (refRel) {
      const refRaw = await fs.readFile(path.join(EVAL_ROOT, refRel), 'utf-8');
      refTextById.set(entry.id, refRaw.replace(/\r\n/g, '\n').trimEnd());
    } else if (entry.documentType === 'plain_text') {
      const docRaw = await fs.readFile(path.join(EVAL_ROOT, entry.documentFile), 'utf-8');
      refTextById.set(entry.id, docRaw.replace(/\r\n/g, '\n').trimEnd());
    }
  }

  const hasApiKey = Boolean(
    process.env['GEMINI_API_KEY']?.trim() &&
      process.env['GEMINI_API_KEY']?.trim() !== 'MY_GEMINI_API_KEY',
  );
  const configuredModel = getConfiguredVisionModel();
  let visionEnabled = false;
  let visionSkipReason = 'GEMINI_API_KEY and GEMINI_VISION_MODEL are not set';

  if (hasApiKey && configuredModel) {
    const check = await validateGeminiVisionConfig({
      warn: (msg) => console.warn(msg),
    });
    visionEnabled = check.enabled && isGeminiVisionAvailable();
    if (!visionEnabled) {
      visionSkipReason = `Gemini Vision validation failed (${check.reason ?? 'unavailable'})`;
    }
  } else if (!hasApiKey && configuredModel) {
    visionSkipReason = 'GEMINI_API_KEY is not set';
  } else if (hasApiKey && !configuredModel) {
    visionSkipReason = 'GEMINI_VISION_MODEL is not set';
  }

  const sidecarUrl = getConfiguredSidecarUrl();
  const sidecarHealth = await checkLocalVlmHealth();
  const localVlmEnabled = sidecarHealth.status === 'ready';
  const localVlmSkipReason = !sidecarUrl
    ? 'OCR_SIDECAR_URL is not set'
    : `OCR sidecar at ${sidecarUrl} is ${sidecarHealth.status}${sidecarHealth.error ? ` (${sidecarHealth.error})` : ''}`;

  console.log(
    `[eval] Loaded ${entries.length} documents (seed=${manifest.seed}, referenceText=${refTextById.size}/${entries.length}). Local VLM: ${localVlmEnabled ? `enabled (${sidecarHealth.model ?? sidecarUrl})` : `disabled (${localVlmSkipReason})`}. Vision tier: ${visionEnabled ? `enabled (${configuredModel})` : `disabled (${visionSkipReason})`}`,
  );

  const parsedConc = Number.parseInt(process.env['EVAL_CONCURRENCY'] ?? '3', 10);
  const concurrency = Number.isFinite(parsedConc) ? Math.max(1, Math.min(4, parsedConc)) : 3;

  const reports: ModeReport[] = [];
  reports.push(await runModeEvaluation('tesseract', entries, gtById, refTextById, concurrency));

  if (localVlmEnabled) {
    reports.push(await runModeEvaluation('local_vlm', entries, gtById, refTextById, concurrency));
  } else {
    console.log(`[eval] Skipping mode: local_vlm (${localVlmSkipReason})`);
    reports.push({
      mode: 'local_vlm',
      status: 'skipped',
      skipReason: localVlmSkipReason,
      elapsedSeconds: 0,
      outcomes: [],
    });
  }

  if (visionEnabled) {
    reports.push(await runModeEvaluation('vision', entries, gtById, refTextById, concurrency));
  } else {
    console.log(`[eval] Skipping mode: vision (${visionSkipReason})`);
    reports.push({
      mode: 'vision',
      status: 'skipped',
      skipReason: visionSkipReason,
      elapsedSeconds: 0,
      outcomes: [],
    });
  }

  const tesseractReport = reports[0];
  const llmReport = await runLlmComparison(tesseractReport.outcomes, gtById);
  if (llmReport.status === 'skipped') {
    console.log(`[eval] Skipping rules+LLM comparison (${llmReport.skipReason})`);
  }

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  const markdown = buildMarkdownReport(manifest, reports, llmReport);
  await fs.writeFile(OUTPUT_PATH, markdown, 'utf-8');

  console.log(`[eval] Wrote ${path.relative(process.cwd(), OUTPUT_PATH)}`);
  console.log('');
  console.log('Three-Way OCR Comparison Summary:');
  console.log('| Mode      | Status  | CER   | WER   | OracleErr | E2EErr | Micro F1 | Macro F1 | sec/page | Notes |');
  console.log('| --------- | ------- | ----- | ----- | --------- | ------ | -------- | -------- | -------- | ----- |');
  for (const r of reports) {
    if (r.status === 'skipped') {
      console.log(
        `| ${r.mode.padEnd(9)} | SKIPPED | —     | —     | —         | —      | —        | —        | —        | ${r.skipReason ?? 'not configured'} |`,
      );
      continue;
    }
    const ocrAll = aggregateOcrErrors(r.outcomes);
    const { micro: oracleMicro } = aggregateOracleCounts(r.outcomes);
    const { micro, perField } = aggregateStrictCounts(r.outcomes);
    const mp = computePrf(micro);
    const macro = computeMacroPrf(perField);
    const oracleErr = 1 - safeDiv(oracleMicro.normMatches, oracleMicro.labeledCount);
    const e2eErr = 1 - safeDiv(micro.normMatches, micro.labeledCount);
    const imgDocs = r.outcomes.filter((o) => o.isOcrImage);
    const totalImgMs = imgDocs.reduce((sum, o) => sum + o.ocrProcessingMs, 0);
    const secPerPage = imgDocs.length > 0 ? (totalImgMs / 1000 / imgDocs.length).toFixed(2) : '0.00';
    const vlmFallbacks = r.outcomes.filter((o) => o.localVlmFallback).length;
    const note =
      r.mode === 'local_vlm'
        ? vlmFallbacks > 0
          ? `${vlmFallbacks} fallback(s) to Tesseract`
          : `${r.elapsedSeconds.toFixed(1)}s wall (${imgDocs.length} images)`
        : `${r.elapsedSeconds.toFixed(1)}s wall (${imgDocs.length} images)`;
    console.log(
      `| ${r.mode.padEnd(9)} | RAN     | ${fmtPct(ocrAll.cer).padEnd(5)} | ${fmtPct(ocrAll.wer).padEnd(5)} | ${fmtPct(oracleErr).padEnd(9)} | ${fmtPct(e2eErr).padEnd(6)} | ${fmtPct(mp.f1).padEnd(8)} | ${fmtPct(macro.f1).padEnd(8)} | ${secPerPage.padEnd(8)} | ${note} |`,
    );
  }
  console.log('');
  console.log('Rules-Only vs. Rules+LLM Comparison:');
  console.log('| Slice                                      | Docs | Rules P | Rules R | Rules F1 | +LLM P | +LLM R | +LLM F1 | Grounding Rejected |');
  console.log('| ------------------------------------------ | ---- | ------- | ------- | -------- | ------ | ------ | ------- | ------------------ |');
  for (const s of llmReport.slices) {
    if (!s.rulesPlusLlm) {
      console.log(
        `| ${s.label.padEnd(42)} | ${String(s.docCount).padStart(4)} | ${fmtPct(s.rulesOnly.precision).padStart(7)} | ${fmtPct(s.rulesOnly.recall).padStart(7)} | ${fmtPct(s.rulesOnly.f1).padStart(8)} | —      | —      | —       | SKIPPED            |`,
      );
      continue;
    }
    const l = s.rulesPlusLlm;
    const rej =
      l.proposedCount > 0
        ? `${l.groundingRejectedCount}/${l.proposedCount} (${fmtPct(l.rejectedShare)})`
        : '0/0 (0.0%)';
    console.log(
      `| ${s.label.padEnd(42)} | ${String(s.docCount).padStart(4)} | ${fmtPct(s.rulesOnly.precision).padStart(7)} | ${fmtPct(s.rulesOnly.recall).padStart(7)} | ${fmtPct(s.rulesOnly.f1).padStart(8)} | ${fmtPct(l.precision).padStart(6)} | ${fmtPct(l.recall).padStart(6)} | ${fmtPct(l.f1).padStart(7)} | ${rej.padStart(18)} |`,
    );
  }
  console.log('');
  console.log(`[eval] Total elapsed: ${((Date.now() - totalStart) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
  console.error('[eval] Fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
