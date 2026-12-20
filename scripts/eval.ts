import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assessConfidenceAndRoute } from '../src/pipeline/confidenceRouter.ts';
import {
  extractLandRecordFields,
  mergeWithVisionExtraction,
  normalizeDevanagariNumerals,
} from '../src/pipeline/extractor.ts';
import {
  getConfiguredVisionModel,
  isGeminiVisionAvailable,
  validateGeminiVisionConfig,
} from '../src/pipeline/geminiVisionOcr.ts';
import { runOcrEngine } from '../src/pipeline/ocrEngine.ts';
import { preprocessDocumentBuffer } from '../src/pipeline/preprocessor.ts';
import { validateLandRecord } from '../src/pipeline/validator.ts';
import {
  DEFAULT_VALIDATION_SETTINGS,
  LAND_FIELD_ORDER,
  type ConfidenceTier,
  type DocumentType,
  type LandFieldName,
  type OcrRoutingMode,
  type SystemValidationSettings,
} from '../src/types/bhoomi.ts';

interface ManifestEntry {
  id: string;
  documentFile: string;
  groundTruthFile: string;
  documentType: DocumentType;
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
  documentType: DocumentType;
  languageHint: 'eng' | 'hin' | 'eng+hin';
  script: 'latin' | 'devanagari' | 'bilingual';
  quality: 'digital_text' | 'clean_scan' | 'degraded_scan';
  variant: 'standard' | 'tricky';
  split: 'eval' | 'holdout';
  notes: string;
  fields: Record<LandFieldName, string | null>;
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

interface DocEvalOutcome {
  entry: ManifestEntry;
  engine: string;
  engineTier: 'local' | 'vision';
  routingTier: string;
  ocrMeanConfidence: number;
  overallConfidence: number;
  confidenceTier: ConfidenceTier;
  validationStatus: string;
  exactMatchesLabeled: number;
  normMatchesLabeled: number;
  labeledCount: number;
  fieldResults: Record<
    LandFieldName,
    {
      gt: string | null;
      pred: string | null;
      exactMatch: boolean;
      normMatch: boolean;
      outcome: 'tp' | 'fp' | 'fn' | 'tn';
    }
  >;
}

interface ModeReport {
  mode: OcrRoutingMode;
  status: 'ran' | 'skipped';
  skipReason?: string;
  outcomes: DocEvalOutcome[];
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
  mode: OcrRoutingMode,
  entries: ManifestEntry[],
  gtById: Map<string, GroundTruthDoc>,
  concurrency = 2,
): Promise<ModeReport> {
  const settings: SystemValidationSettings = {
    ...DEFAULT_VALIDATION_SETTINGS,
    ocrMode: mode,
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
      ocrMode: mode,
      preferLocalOcrOnly: mode === 'local_only',
      escalationThreshold: settings.localEscalationConfidenceThreshold,
    });

    const deterministic = extractLandRecordFields(ocr.rawText, ocr.meanConfidence);
    const merged = ocr.aiExtractedFields
      ? mergeWithVisionExtraction(deterministic, ocr.aiExtractedFields)
      : deterministic;

    const validation = validateLandRecord(merged.structured, merged.fields, [], settings);
    const routing = assessConfidenceAndRoute(
      ocr.meanConfidence,
      merged.fields,
      validation.validationStatus,
      validation.hasDuplicateRisk,
      settings,
    );

    const predMap = new Map<LandFieldName, string | null>();
    for (const f of merged.fields) {
      if (f.fieldName === 'buyerName') continue;
      predMap.set(f.fieldName, f.status === 'not_found' ? null : (f.extractedValue ?? null));
    }

    const fieldResults = {} as DocEvalOutcome['fieldResults'];
    let exactMatchesLabeled = 0;
    let normMatchesLabeled = 0;
    let labeledCount = 0;

    for (const field of LAND_FIELD_ORDER) {
      const gtRaw = gtDoc.fields[field] ?? null;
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
        // Non-null mismatch counts as a wrong extraction against both precision and recall.
        // We track that distinctly below during aggregation using both FP and FN increments.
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

    outcomes[i] = {
      entry,
      engine: ocr.engine,
      engineTier: ocr.engineTier,
      routingTier: ocr.routingTier ?? (mode === 'local_only' ? 'local_only_mode' : 'local_fast_path'),
      ocrMeanConfidence: ocr.meanConfidence,
      overallConfidence: routing.overallConfidence,
      confidenceTier: routing.confidenceTier,
      validationStatus: validation.validationStatus,
      exactMatchesLabeled,
      normMatchesLabeled,
      labeledCount,
      fieldResults,
    };

    completed += 1;
    if (completed % 6 === 0 || completed === entries.length) {
      console.log(
        `  [${mode}] ${completed}/${entries.length} done (last: ${entry.id}, ocr=${ocr.meanConfidence.toFixed(1)}%, norm=${normMatchesLabeled}/${labeledCount})`,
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

  console.log(`[eval] Finished mode ${mode} in ${((Date.now() - modeStart) / 1000).toFixed(1)}s`);
  return { mode, status: 'ran', outcomes };
}

/**
 * Re-aggregates strict IE TP/FP/FN/TN where a non-null prediction that disagrees
 * with a non-null ground truth counts as BOTH a false positive and a false negative.
 */
function aggregateStrictCounts(
  outcomes: DocEvalOutcome[],
): { perField: Record<LandFieldName, FieldCounts>; micro: FieldCounts } {
  const perField = Object.fromEntries(
    LAND_FIELD_ORDER.map((f) => [f, createEmptyCounts()]),
  ) as Record<LandFieldName, FieldCounts>;
  const micro = createEmptyCounts();

  for (const outcome of outcomes) {
    for (const field of LAND_FIELD_ORDER) {
      const r = outcome.fieldResults[field];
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

function renderModeSection(report: ModeReport): string[] {
  const lines: string[] = [];
  lines.push(`## Mode: \`${report.mode}\``);
  lines.push('');

  if (report.status === 'skipped') {
    lines.push(`**Status:** Skipped — ${report.skipReason ?? 'not configured'}.`);
    lines.push('');
    return lines;
  }

  const { perField, micro } = aggregateStrictCounts(report.outcomes);
  const microPrf = computePrf(micro);
  const macroPrf = computeMacroPrf(perField);

  lines.push('### Headline Metrics');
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
  lines.push(`| Exact-match accuracy (labeled fields) | ${fmtPct(safeDiv(micro.exactMatches, micro.labeledCount))} (${micro.exactMatches}/${micro.labeledCount}) |`);
  lines.push(`| Normalized-match accuracy (labeled fields) | ${fmtPct(safeDiv(micro.normMatches, micro.labeledCount))} (${micro.normMatches}/${micro.labeledCount}) |`);
  lines.push(`| Exact-match accuracy (all slots incl. nulls) | ${fmtPct(safeDiv(micro.exactAllSlots, micro.totalSlots))} (${micro.exactAllSlots}/${micro.totalSlots}) |`);
  lines.push(`| Normalized-match accuracy (all slots incl. nulls) | ${fmtPct(safeDiv(micro.normAllSlots, micro.totalSlots))} (${micro.normAllSlots}/${micro.totalSlots}) |`);
  lines.push('');

  // Per-field table
  lines.push('### Per-Field Extraction Performance');
  lines.push('');
  lines.push('| Field | TP | FP | FN | TN | Precision | Recall | F1 | Exact Match | Norm Match |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');

  for (const field of LAND_FIELD_ORDER) {
    const fc = perField[field];
    const prf = computePrf(fc);
    const exactAcc = safeDiv(fc.exactMatches, fc.labeledCount);
    const normAcc = safeDiv(fc.normMatches, fc.labeledCount);
    lines.push(
      `| \`${field}\` | ${fc.tp} | ${fc.fp} | ${fc.fn} | ${fc.tn} | ${fmtPct(prf.precision)} | ${fmtPct(prf.recall)} | ${fmtPct(prf.f1)} | ${fmtPct(exactAcc)} | ${fmtPct(normAcc)} |`,
    );
  }
  lines.push(
    `| **Micro Total** | **${micro.tp}** | **${micro.fp}** | **${micro.fn}** | **${micro.tn}** | **${fmtPct(microPrf.precision)}** | **${fmtPct(microPrf.recall)}** | **${fmtPct(microPrf.f1)}** | **${fmtPct(safeDiv(micro.exactMatches, micro.labeledCount))}** | **${fmtPct(safeDiv(micro.normMatches, micro.labeledCount))}** |`,
  );
  lines.push(
    `| **Macro Average** | — | — | — | — | **${fmtPct(macroPrf.precision)}** | **${fmtPct(macroPrf.recall)}** | **${fmtPct(macroPrf.f1)}** | **${fmtPct(macroPrf.exactAcc)}** | **${fmtPct(macroPrf.normAcc)}** |`,
  );
  lines.push('');

  // Slice breakdown
  const slices: Array<{ group: string; key: string; items: DocEvalOutcome[] }> = [
    { group: 'Quality', key: 'digital_text', items: report.outcomes.filter((o) => o.entry.quality === 'digital_text') },
    { group: 'Quality', key: 'clean_scan', items: report.outcomes.filter((o) => o.entry.quality === 'clean_scan') },
    { group: 'Quality', key: 'degraded_scan', items: report.outcomes.filter((o) => o.entry.quality === 'degraded_scan') },
    { group: 'Script', key: 'latin', items: report.outcomes.filter((o) => o.entry.script === 'latin') },
    { group: 'Script', key: 'devanagari', items: report.outcomes.filter((o) => o.entry.script === 'devanagari') },
    { group: 'Script', key: 'bilingual', items: report.outcomes.filter((o) => o.entry.script === 'bilingual') },
    { group: 'Split', key: 'eval', items: report.outcomes.filter((o) => o.entry.split === 'eval') },
    { group: 'Split', key: 'holdout', items: report.outcomes.filter((o) => o.entry.split === 'holdout') },
  ];

  lines.push('### Breakdown by Slice (Quality, Script, Split)');
  lines.push('');
  lines.push('| Group | Slice | Docs | Mean OCR Conf | Micro P | Micro R | Micro F1 | Exact Match | Norm Match |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');

  for (const s of slices) {
    if (s.items.length === 0) continue;
    const { micro: sm } = aggregateStrictCounts(s.items);
    const sp = computePrf(sm);
    const meanOcr =
      s.items.reduce((acc, o) => acc + o.ocrMeanConfidence, 0) / s.items.length;
    lines.push(
      `| ${s.group} | \`${s.key}\` | ${s.items.length} | ${fmtNum(meanOcr)}% | ${fmtPct(sp.precision)} | ${fmtPct(sp.recall)} | ${fmtPct(sp.f1)} | ${fmtPct(safeDiv(sm.exactMatches, sm.labeledCount))} | ${fmtPct(safeDiv(sm.normMatches, sm.labeledCount))} |`,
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
  lines.push('| Engine | Docs | Mean OCR Conf | Median OCR Conf | Min | Max |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');

  for (const [engine, items] of sortedEngines) {
    const vals = items.map((o) => o.ocrMeanConfidence);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const med = median(vals);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    lines.push(
      `| \`${engine}\` | ${items.length} | ${fmtNum(mean)}% | ${fmtNum(med)}% | ${fmtNum(min)}% | ${fmtNum(max)}% |`,
    );
  }
  lines.push('');

  // Calibration table
  const tiers: ConfidenceTier[] = ['high', 'medium', 'low'];
  let ece = 0;
  lines.push('### Confidence Calibration (by Routing Tier)');
  lines.push('');
  lines.push('| Tier | Docs | Mean Predicted Conf | Observed Norm Acc (Labeled) | Observed Exact Acc (Labeled) | Gap (Pred − Obs Norm) |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');

  for (const tier of tiers) {
    const items = report.outcomes.filter((o) => o.confidenceTier === tier);
    if (items.length === 0) {
      lines.push(`| \`${tier}\` | 0 | — | — | — | — |`);
      continue;
    }
    const meanPred =
      items.reduce((acc, o) => acc + o.overallConfidence, 0) / items.length;
    const { micro: tm } = aggregateStrictCounts(items);
    const obsNorm = safeDiv(tm.normMatches, tm.labeledCount) * 100;
    const obsExact = safeDiv(tm.exactMatches, tm.labeledCount) * 100;
    const gap = meanPred - obsNorm;
    ece += (items.length / report.outcomes.length) * Math.abs(gap);

    lines.push(
      `| \`${tier}\` | ${items.length} | ${fmtNum(meanPred)}% | ${fmtNum(obsNorm)}% | ${fmtNum(obsExact)}% | ${gap >= 0 ? '+' : ''}${fmtNum(gap)} pp |`,
    );
  }
  lines.push('');
  lines.push(`**Weighted Calibration Error (ECE across tiers, normalized accuracy):** ${fmtNum(ece)} percentage points.`);
  lines.push('');

  // Lowest-scoring documents (diagnostic transparency)
  const lowest = [...report.outcomes]
    .sort((a, b) => {
      const accA = safeDiv(a.normMatchesLabeled, a.labeledCount);
      const accB = safeDiv(b.normMatchesLabeled, b.labeledCount);
      if (accA !== accB) return accA - accB;
      return a.entry.id.localeCompare(b.entry.id);
    })
    .slice(0, 8);

  lines.push('### Lowest-Scoring Documents (Normalized Labeled Accuracy)');
  lines.push('');
  lines.push('| ID | Quality | Script | Variant | Split | OCR Conf | Tier | Exact | Norm |');
  lines.push('| --- | --- | --- | --- | --- | ---: | --- | ---: | ---: |');
  for (const o of lowest) {
    lines.push(
      `| \`${o.entry.id}\` | \`${o.entry.quality}\` | \`${o.entry.script}\` | \`${o.entry.variant}\` | \`${o.entry.split}\` | ${fmtNum(o.ocrMeanConfidence)}% | \`${o.confidenceTier}\` | ${o.exactMatchesLabeled}/${o.labeledCount} | ${o.normMatchesLabeled}/${o.labeledCount} |`,
    );
  }
  lines.push('');

  return lines;
}

function buildMarkdownReport(manifest: Manifest, reports: ModeReport[]): string {
  const lines: string[] = [];
  const counts = {
    digital: manifest.documents.filter((d) => d.quality === 'digital_text').length,
    cleanScan: manifest.documents.filter((d) => d.quality === 'clean_scan').length,
    degradedScan: manifest.documents.filter((d) => d.quality === 'degraded_scan').length,
    latin: manifest.documents.filter((d) => d.script === 'latin').length,
    devanagari: manifest.documents.filter((d) => d.script === 'devanagari').length,
    bilingual: manifest.documents.filter((d) => d.script === 'bilingual').length,
    evalSplit: manifest.documents.filter((d) => d.split === 'eval').length,
    holdoutSplit: manifest.documents.filter((d) => d.split === 'holdout').length,
  };

  lines.push('# BhoomiAI Pipeline Evaluation Results');
  lines.push('');
  lines.push('Generated deterministically by `npm run eval` (`scripts/eval.ts`). No timestamps or wall-clock runtimes are embedded so repeated runs produce byte-for-byte identical output.');
  lines.push('');
  lines.push('## Dataset Summary');
  lines.push('');
  lines.push(`- **Total documents:** ${manifest.totalDocuments} synthetic documents (zero real personal data; fixed generator seed \`${manifest.seed}\`).`);
  lines.push(`- **Quality mix:** ${counts.digital} digital text, ${counts.cleanScan} clean PNG scans, ${counts.degradedScan} degraded PNG scans (skew, blur, faded ink, speckles, JPEG artifacts, downscaling).`);
  lines.push(`- **Script mix:** ${counts.latin} English (Latin), ${counts.devanagari} Hindi/Devanagari (incl. Devanagari numerals \`०-९\`), ${counts.bilingual} bilingual English+Devanagari.`);
  lines.push(`- **Split:** ${counts.evalSplit} \`eval\` / ${counts.holdoutSplit} \`holdout\` (assigned deterministically from seed \`${manifest.seed}\`).`);
  lines.push(`- **Fields evaluated:** All ${LAND_FIELD_ORDER.length} \`LAND_FIELD_ORDER\` fields.`);
  lines.push('');
  lines.push('## Scoring Methodology');
  lines.push('');
  lines.push('- **Exact match:** `pred.trim() === gt.trim()` (case-sensitive, Devanagari numerals not folded).');
  lines.push('- **Normalized match:** Unicode NFC, Devanagari numerals folded to ASCII digits, lowercased, collapsed whitespace, stripped surrounding punctuation, and numeric `area` rounded to 2 decimal places.');
  lines.push('- **Strict IE P/R/F1 (normalized match):** `GT=null & Pred=null` → TN; `GT!=null & Pred=null` → FN; `GT=null & Pred!=null` → FP; matching non-nulls → TP; **mismatching non-nulls → both FP and FN**.');
  lines.push('- **Calibration:** Compares each routing tier\'s mean predicted `overallConfidence` (`assessConfidenceAndRoute`) against observed normalized field accuracy across labeled fields in that tier.');
  lines.push('- **Extractor integrity:** `src/pipeline/extractor.ts` was **not** tuned to this evaluation set.');
  lines.push('');
  lines.push('## Mode Comparison Summary');
  lines.push('');
  lines.push('| Mode | Status | Micro P | Micro R | Micro F1 | Macro F1 | Exact (Labeled) | Norm (Labeled) | Notes |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |');

  for (const r of reports) {
    if (r.status === 'skipped') {
      lines.push(`| \`${r.mode}\` | Skipped | — | — | — | — | — | — | ${r.skipReason ?? 'not configured'} |`);
      continue;
    }
    const { micro, perField } = aggregateStrictCounts(r.outcomes);
    const microPrf = computePrf(micro);
    const macroPrf = computeMacroPrf(perField);
    const note =
      r.mode === 'hybrid_tiered' && !r.outcomes.some((o) => o.engineTier === 'vision')
        ? 'No vision model active; ran local path'
        : r.outcomes.some((o) => o.engineTier === 'vision')
          ? 'Vision tier active'
          : 'Local Tesseract/text path';
    lines.push(
      `| \`${r.mode}\` | Ran | ${fmtPct(microPrf.precision)} | ${fmtPct(microPrf.recall)} | ${fmtPct(microPrf.f1)} | ${fmtPct(macroPrf.f1)} | ${fmtPct(safeDiv(micro.exactMatches, micro.labeledCount))} | ${fmtPct(safeDiv(micro.normMatches, micro.labeledCount))} | ${note} |`,
    );
  }
  lines.push('');

  for (const r of reports) {
    lines.push(...renderModeSection(r));
  }

  lines.push('## Limitations');
  lines.push('');
  lines.push('- **Synthetic vs. real scans:** PNG scans are rendered digitally via `sharp` + SVG (`DejaVu Sans` / `Noto Sans Devanagari`) with synthetic degradations. They do not capture handwriting, crumpled paper shadows, rubber-stamp overlays, multi-page sale deeds, or real mobile-camera perspective distortion.');
  lines.push('- **Vision tier availability:** `vision_first` (and vision escalation inside `hybrid_tiered`) only runs when both `GEMINI_API_KEY` and `GEMINI_VISION_MODEL` are configured and pass validation. Without a vision model, `hybrid_tiered` behaves equivalently to `local_only`.');
  lines.push('- **Small sample size:** 36 documents (12 in `holdout`) yield useful regression signals and calibration visibility, not statistically narrow confidence intervals.');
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
  for (const entry of entries) {
    const gtRaw = await fs.readFile(path.join(EVAL_ROOT, entry.groundTruthFile), 'utf-8');
    const gtDoc = JSON.parse(gtRaw) as GroundTruthDoc;
    gtById.set(entry.id, gtDoc);
  }

  const hasApiKey = Boolean(process.env['GEMINI_API_KEY']?.trim() && process.env['GEMINI_API_KEY']?.trim() !== 'MY_GEMINI_API_KEY');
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

  console.log(
    `[eval] Loaded ${entries.length} documents (seed=${manifest.seed}). Vision tier: ${visionEnabled ? `enabled (${configuredModel})` : `disabled (${visionSkipReason})`}`,
  );

  const parsedConc = Number.parseInt(process.env['EVAL_CONCURRENCY'] ?? '3', 10);
  const concurrency = Number.isFinite(parsedConc) ? Math.max(1, Math.min(4, parsedConc)) : 3;

  const reports: ModeReport[] = [];
  reports.push(await runModeEvaluation('local_only', entries, gtById, concurrency));
  reports.push(await runModeEvaluation('hybrid_tiered', entries, gtById, concurrency));

  if (visionEnabled) {
    reports.push(await runModeEvaluation('vision_first', entries, gtById, concurrency));
  } else {
    console.log(`[eval] Skipping mode: vision_first (${visionSkipReason})`);
    reports.push({
      mode: 'vision_first',
      status: 'skipped',
      skipReason: visionSkipReason,
      outcomes: [],
    });
  }

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  const markdown = buildMarkdownReport(manifest, reports);
  await fs.writeFile(OUTPUT_PATH, markdown, 'utf-8');

  console.log(`[eval] Wrote ${path.relative(process.cwd(), OUTPUT_PATH)}`);
  for (const r of reports) {
    if (r.status === 'skipped') {
      console.log(`  - ${r.mode}: SKIPPED (${r.skipReason})`);
      continue;
    }
    const { micro, perField } = aggregateStrictCounts(r.outcomes);
    const mp = computePrf(micro);
    const macro = computeMacroPrf(perField);
    console.log(
      `  - ${r.mode}: Micro P=${fmtPct(mp.precision)} R=${fmtPct(mp.recall)} F1=${fmtPct(mp.f1)} | Macro F1=${fmtPct(macro.f1)} | Exact=${fmtPct(safeDiv(micro.exactMatches, micro.labeledCount))} | Norm=${fmtPct(safeDiv(micro.normMatches, micro.labeledCount))}`,
    );
  }
  console.log(`[eval] Total elapsed: ${((Date.now() - totalStart) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
  console.error('[eval] Fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
