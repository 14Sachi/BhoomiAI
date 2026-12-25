# BhoomiAI Pipeline Evaluation Results

Generated deterministically by `npm run eval` (`scripts/eval.ts`). No timestamps or wall-clock runtimes are embedded so repeated runs produce byte-for-byte identical output.

## Dataset Summary

- **Total documents:** 54 synthetic documents (zero real personal data; fixed generator seed `20261220`, manifest v1.1.0).
- **Document kinds:** 41 `land_record_extract`, 13 `sale_deed`.
- **Layout mix:** 36 standard labeled extracts, 5 English narrative sale deeds, 5 Hindi narrative deeds, 4 multi-label-per-line sheets, 4 stamp-paper header noise pages.
- **Quality mix:** 26 digital text, 14 clean PNG scans, 14 degraded PNG scans (skew, blur, faded ink, speckles, JPEG artifacts, downscaling).
- **Script mix:** 28 English (Latin), 23 Hindi/Devanagari (incl. Devanagari numerals `०-९`), 3 bilingual English+Devanagari.
- **Split:** 36 `eval` / 18 `holdout` (assigned deterministically from fixed seeds).
- **Fields evaluated:** All 13 `LAND_FIELD_ORDER` fields (plus supplementary sale-deed `buyerName` / `ownerRelation` accuracy).

## Scoring Methodology

- **1. OCR Error Rate (CER / WER):** Levenshtein edit distance between `ocr.rawText` and the exact known `reference-text/<id>.txt` source string (Unicode NFC, collapsed whitespace, case- and numeral-preserving). Digital text files yield 0.0% CER/WER by construction.
- **2. Extraction Error Rate (Oracle / Perfect OCR):** Runs `extractLandRecordFields(referenceText, 100, { documentKind })` directly on the known source text to isolate rule-extraction errors from OCR errors. Field Error Rate = `1 − Normalized Labeled Accuracy`.
- **3. End-to-End Error Rate:** Runs the full pipeline (`preprocessDocumentBuffer` → `runOcrEngine` → `extractLandRecordFields` → `validateLandRecord` → `assessConfidenceAndRoute`, passing `documentKind`). The difference `End-to-End Field Error Rate − Oracle Extraction Field Error Rate` isolates OCR-induced error.
- **Exact match:** `pred.trim() === gt.trim()` (case-sensitive, Devanagari numerals not folded).
- **Normalized match:** Unicode NFC, Devanagari numerals folded to ASCII digits, lowercased, collapsed whitespace, stripped surrounding punctuation, and numeric `area` rounded to 2 decimal places.
- **Strict IE P/R/F1 (normalized match):** `GT=null & Pred=null` → TN; `GT!=null & Pred=null` → FN; `GT=null & Pred!=null` → FP; matching non-nulls → TP; **mismatching non-nulls → both FP and FN**.
- **Calibration:** Compares each routing tier's mean predicted `overallConfidence` (`assessConfidenceAndRoute`) against observed normalized field accuracy across labeled fields in that tier (overall and per `documentKind`).
- **Extractor integrity:** `src/pipeline/extractor.ts` was **not** edited for this evaluation.

## Mode Comparison Summary (`tesseract` vs. `local_vlm` vs. `vision`)

| Mode | Status | CER | WER | Oracle Extr. Err | E2E Err | OCR Drop | E2E Micro F1 | Macro F1 | Norm (Labeled) | Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `tesseract` | Ran | 5.9% | 11.9% | 4.6% | 17.7% | +13.1 pp | 86.1% | 85.7% | 82.3% | Local Tesseract.js / text path |
| `local_vlm` | Skipped | — | — | — | — | — | — | — | — | OCR_SIDECAR_URL is not set |
| `vision` | Skipped | — | — | — | — | — | — | — | — | GEMINI_VISION_MODEL is not set |

## Mode: `tesseract`

### Error Decomposition: OCR vs. Extraction (Perfect OCR) vs. End-to-End

| Stage | Error Metric | Value | Detail |
| --- | --- | ---: | --- |
| **1. OCR Error Rate** | Character Error Rate (CER) | 5.9% | 1135/19329 edits across 54 docs |
| **1. OCR Error Rate** | Word Error Rate (WER) | 11.9% | 325/2740 edits across 54 docs |
| **2. Extraction Error Rate** (Oracle / Perfect OCR) | Field Error Rate (1 − Norm Match) | 4.6% | Micro F1: 96.6% (560/587 labeled) |
| **3. End-to-End Error Rate** (OCR + Extraction) | Field Error Rate (1 − Norm Match) | 17.7% | Micro F1: 86.1% (483/587 labeled) |
| **OCR-Induced Drop** (End-to-End − Extraction) | Added Field Error Rate | +13.1 pp | Share of E2E error attributable to OCR noise |

### Breakdown by Document Kind (`land_record_extract` vs. `sale_deed`)

| Document Kind | Docs | Mean OCR Conf | CER | WER | Extraction Err (Oracle) | Oracle Micro F1 | E2E Err | E2E Micro F1 | OCR Drop | Exact Match | Norm Match |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `land_record_extract` | 41 | 87.0% | 7.6% | 14.8% | 3.4% | 97.6% | 18.9% | 85.2% | +15.5 pp | 80.5% | 81.1% |
| `sale_deed` | 13 | 92.2% | 1.5% | 5.1% | 9.9% | 92.6% | 12.6% | 89.8% | +2.7 pp | 85.6% | 87.4% |

### Headline End-to-End Metrics

| Metric | Value |
| --- | ---: |
| Documents evaluated | 54 |
| Labeled non-null field instances | 587 |
| Total field slots (54 × 13) | 702 |
| Micro Precision (normalized) | 90.3% |
| Micro Recall (normalized) | 82.3% |
| Micro F1 (normalized) | 86.1% |
| Macro Precision (normalized) | 90.0% |
| Macro Recall (normalized) | 81.9% |
| Macro F1 (normalized) | 85.7% |
| Oracle Macro F1 (perfect OCR) | 96.6% |
| Exact-match accuracy (labeled fields) | 81.4% (478/587) |
| Normalized-match accuracy (labeled fields) | 82.3% (483/587) |
| Exact-match accuracy (all slots incl. nulls) | 84.2% (591/702) |
| Normalized-match accuracy (all slots incl. nulls) | 84.9% (596/702) |

### Per-Field Performance (Oracle Extraction vs. End-to-End)

| Field | TP | FP | FN | TN | Oracle F1 | E2E Precision | E2E Recall | E2E F1 | Exact Match | Norm Match |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ownerName` | 42 | 5 | 12 | 0 | 92.3% | 89.4% | 77.8% | 83.2% | 75.9% | 77.8% |
| `surveyNumber` | 41 | 5 | 9 | 4 | 99.0% | 89.1% | 82.0% | 85.4% | 82.0% | 82.0% |
| `khasraNumber` | 28 | 2 | 8 | 18 | 97.1% | 93.3% | 77.8% | 84.8% | 77.8% | 77.8% |
| `khataNumber` | 29 | 4 | 7 | 18 | 100.0% | 87.9% | 80.6% | 84.1% | 80.6% | 80.6% |
| `area` | 48 | 2 | 5 | 1 | 98.1% | 96.0% | 90.6% | 93.2% | 90.6% | 90.6% |
| `areaUnit` | 48 | 0 | 5 | 1 | 98.1% | 100.0% | 90.6% | 95.0% | 90.6% | 90.6% |
| `village` | 41 | 4 | 11 | 2 | 98.0% | 91.1% | 78.8% | 84.5% | 75.0% | 78.8% |
| `tehsil` | 38 | 7 | 10 | 6 | 98.9% | 84.4% | 79.2% | 81.7% | 77.1% | 79.2% |
| `district` | 45 | 4 | 8 | 1 | 99.0% | 91.8% | 84.9% | 88.2% | 84.9% | 84.9% |
| `landType` | 34 | 9 | 11 | 9 | 80.9% | 79.1% | 75.6% | 77.3% | 75.6% | 75.6% |
| `ownershipDetails` | 22 | 6 | 7 | 23 | 94.9% | 78.6% | 75.9% | 77.2% | 75.9% | 75.9% |
| `mutationNumber` | 28 | 1 | 5 | 21 | 100.0% | 96.6% | 84.8% | 90.3% | 84.8% | 84.8% |
| `registrationNumber` | 39 | 3 | 6 | 9 | 100.0% | 92.9% | 86.7% | 89.7% | 84.4% | 86.7% |
| **Micro Total** | **483** | **52** | **104** | **113** | **96.6%** | **90.3%** | **82.3%** | **86.1%** | **81.4%** | **82.3%** |
| **Macro Average** | — | — | — | — | **96.6%** | **90.0%** | **81.9%** | **85.7%** | **81.2%** | **81.9%** |

### Sale Deed Supplementary Fields (Outside 13 Core Slots)

| Field | Labeled Docs | Matched (Normalized) | Accuracy |
| --- | ---: | ---: | ---: |
| `buyerName` | 7 | 4/7 | 57.1% |
| `ownerRelation` | 7 | 7/7 | 100.0% |

### Breakdown by Slice (Quality, Script, Layout, Split)

| Group | Slice | Docs | Mean OCR Conf | CER | WER | Oracle Err | E2E Err | E2E Micro F1 | Norm Match |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Quality | `digital_text` | 26 | 96.0% | 0.0% | 0.0% | 7.8% | 7.8% | 94.7% | 92.2% |
| Quality | `clean_scan` | 14 | 92.7% | 0.3% | 1.1% | 1.9% | 3.1% | 96.9% | 96.9% |
| Quality | `degraded_scan` | 14 | 69.4% | 21.9% | 43.6% | 1.9% | 49.1% | 57.9% | 50.9% |
| Script | `latin` | 28 | 89.4% | 4.3% | 9.2% | 3.7% | 13.4% | 90.7% | 86.6% |
| Script | `devanagari` | 23 | 85.8% | 8.9% | 16.9% | 5.5% | 24.2% | 79.5% | 75.8% |
| Script | `bilingual` | 3 | 96.0% | 0.0% | 0.0% | 6.1% | 6.1% | 95.4% | 93.9% |
| Layout | `standard_extract` | 36 | 86.3% | 8.5% | 16.1% | 3.6% | 20.1% | 84.5% | 79.9% |
| Layout | `english_narrative_deed` | 5 | 93.6% | 0.7% | 2.1% | 0.0% | 0.0% | 100.0% | 100.0% |
| Layout | `hindi_narrative_deed` | 5 | 90.6% | 2.7% | 9.0% | 23.4% | 29.8% | 75.0% | 70.2% |
| Layout | `multi_label_line` | 4 | 95.3% | 0.0% | 0.0% | 2.1% | 2.1% | 97.9% | 97.9% |
| Layout | `stamp_paper_noise` | 4 | 89.0% | 3.0% | 9.6% | 0.0% | 11.4% | 88.6% | 88.6% |
| Split | `eval` | 36 | 87.8% | 6.2% | 12.0% | 3.6% | 18.0% | 86.4% | 82.0% |
| Split | `holdout` | 18 | 89.2% | 5.2% | 11.6% | 6.5% | 17.1% | 85.5% | 82.9% |

### Mean OCR Confidence by Engine

| Engine | Docs | Mean OCR Conf | Median OCR Conf | Min | Max | CER | WER |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `tesseract.js-wasm (local-only, 2-pass, enhanced_grayscale)` | 26 | 82.8% | 90.0% | 39.0% | 94.0% | 10.1% | 19.5% |
| `tesseract.js-wasm (local-only, 2-pass, otsu_binarized)` | 2 | 58.5% | 58.5% | 39.0% | 78.0% | 24.0% | 58.9% |
| `utf8-text-reader` | 26 | 96.0% | 96.0% | 96.0% | 96.0% | 0.0% | 0.0% |

### Confidence Calibration (by Routing Tier — Overall)

| Tier | Docs | Mean Predicted Conf | Observed Norm Acc (Labeled) | Observed Exact Acc (Labeled) | Gap (Pred − Obs Norm) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `high` | 38 | 93.3% | 96.9% | 96.4% | -3.7 pp |
| `medium` | 5 | 77.3% | 66.1% | 61.3% | +11.2 pp |
| `low` | 11 | 38.3% | 32.0% | 32.0% | +6.2 pp |

**Weighted Calibration Error (ECE across tiers, normalized accuracy):** 4.9 percentage points.

#### Calibration: `land_record_extract`

| Tier | Docs | Mean Predicted Conf | Observed Norm Acc (Labeled) | Observed Exact Acc (Labeled) | Gap (Pred − Obs Norm) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `high` | 29 | 93.5% | 97.1% | 97.1% | -3.6 pp |
| `medium` | 5 | 77.3% | 66.1% | 61.3% | +11.2 pp |
| `low` | 7 | 21.5% | 18.1% | 18.1% | +3.4 pp |

**Weighted Calibration Error (ECE across tiers, normalized accuracy):** 4.5 percentage points.

#### Calibration: `sale_deed`

| Tier | Docs | Mean Predicted Conf | Observed Norm Acc (Labeled) | Observed Exact Acc (Labeled) | Gap (Pred − Obs Norm) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `high` | 9 | 92.5% | 96.3% | 93.8% | -3.7 pp |
| `medium` | 0 | — | — | — | — |
| `low` | 4 | 67.6% | 64.5% | 64.5% | +3.1 pp |

**Weighted Calibration Error (ECE across tiers, normalized accuracy):** 3.5 percentage points.

### Lowest-Scoring Documents (Normalized Labeled Accuracy)

| ID | Kind | Layout | Quality | Script | CER | WER | OCR Conf | Tier | Oracle Norm | E2E Norm |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- | ---: | ---: |
| `eval_24` | `land_record_extract` | `standard_extract` | `degraded_scan` | `latin` | 40.5% | 102.0% | 39.0% | `low` | 13/13 | 0/13 |
| `eval_26` | `land_record_extract` | `standard_extract` | `degraded_scan` | `latin` | 72.2% | 90.2% | 39.0% | `low` | 10/10 | 1/10 |
| `eval_36` | `land_record_extract` | `standard_extract` | `degraded_scan` | `devanagari` | 58.8% | 70.7% | 51.0% | `low` | 10/10 | 1/10 |
| `eval_07` | `land_record_extract` | `standard_extract` | `digital_text` | `latin` | 0.0% | 0.0% | 96.0% | `low` | 1/8 | 1/8 |
| `eval_34` | `land_record_extract` | `standard_extract` | `degraded_scan` | `devanagari` | 55.5% | 78.8% | 52.0% | `low` | 13/13 | 2/13 |
| `eval_35` | `land_record_extract` | `standard_extract` | `degraded_scan` | `devanagari` | 32.5% | 61.5% | 64.0% | `low` | 12/13 | 3/13 |
| `eval_44` | `sale_deed` | `hindi_narrative_deed` | `digital_text` | `devanagari` | 0.0% | 0.0% | 96.0% | `low` | 3/9 | 3/9 |
| `eval_33` | `land_record_extract` | `standard_extract` | `degraded_scan` | `devanagari` | 20.3% | 54.9% | 66.0% | `medium` | 13/13 | 5/13 |
| `eval_46` | `sale_deed` | `hindi_narrative_deed` | `degraded_scan` | `devanagari` | 15.8% | 52.4% | 73.0% | `low` | 8/9 | 5/9 |
| `eval_54` | `land_record_extract` | `stamp_paper_noise` | `degraded_scan` | `devanagari` | 8.9% | 24.2% | 78.0% | `medium` | 10/10 | 6/10 |
| `eval_23` | `land_record_extract` | `standard_extract` | `degraded_scan` | `latin` | 5.9% | 22.0% | 81.0% | `medium` | 13/13 | 9/13 |
| `eval_25` | `land_record_extract` | `standard_extract` | `degraded_scan` | `latin` | 8.6% | 30.0% | 82.0% | `medium` | 12/13 | 10/13 |

## Mode: `local_vlm`

**Status:** Skipped — OCR_SIDECAR_URL is not set.

## Mode: `vision`

**Status:** Skipped — GEMINI_VISION_MODEL is not set.

## Extraction Comparison: Rules-Only vs. Rules+LLM (Ollama)

Runs the local Ollama fallback only when deterministic extraction misses a required field (`ownerName`/`surveyNumber`/`area`/`village` for land records, or `ownerName`/`village` for sale deeds). Every LLM-proposed value is kept only if verified verbatim in the OCR text after whitespace and Devanagari-numeral normalization; rule-based values always win on conflict.

**Rules+LLM Status:** Skipped — OLLAMA_URL is not set.

| Slice | Docs | Rules-Only Precision | Rules-Only Recall | Rules-Only F1 | Rules+LLM Precision | Rules+LLM Recall | Rules+LLM F1 | Grounding Rejected |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| All documents | 54 | 90.3% | 82.3% | 86.1% | — | — | — | SKIPPED |
| Narrative deeds (sale_deed) | 13 | 92.4% | 87.4% | 89.8% | — | — | — | SKIPPED |
| Labeled land records (land_record_extract) | 41 | 89.8% | 81.1% | 85.2% | — | — | — | SKIPPED |

## Limitations

- **Synthetic dataset only:** All 54 documents contain synthetic names, identifiers, and addresses (no real personal data). PNG scans are rendered digitally via `sharp` + SVG (`DejaVu Sans` / `Noto Sans Devanagari`) with synthetic degradations.
- **Gaps vs. real-world documents:** Does not capture handwriting, crumpled paper shadows, inked rubber-stamp overlays, multi-page PDF deeds, faded thermal receipts, skew > 3°, or real mobile-camera perspective distortion.
- **Local VLM sidecar availability:** `local_vlm` only runs when `OCR_SIDECAR_URL` is set and its `GET /health` reports `ready`. Per-page latency (`sec/page`) is printed on stdout during `npm run eval` and omitted from this committed file to keep it deterministic.
- **Local LLM tier availability:** `rules+llm` only runs when `OLLAMA_URL` targets localhost and Ollama reports the configured `OLLAMA_MODEL` installed.
- **Vision tier availability:** `vision` only runs when both `GEMINI_API_KEY` and `GEMINI_VISION_MODEL` are configured and pass validation.
- **Sample size:** 54 documents (18 in `holdout`) provide regression signals and layout-level diagnostics rather than narrow statistical confidence intervals.
- **Single-document duplicate context:** Evaluation invokes `validateLandRecord` with an empty existing-records list, so duplicate-detection precision/recall is not measured here.
