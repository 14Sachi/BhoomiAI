# BhoomiAI Pipeline Evaluation Results

Generated deterministically by `npm run eval` (`scripts/eval.ts`). No timestamps or wall-clock runtimes are embedded so repeated runs produce byte-for-byte identical output.

## Dataset Summary

- **Total documents:** 36 synthetic documents (zero real personal data; fixed generator seed `20261220`).
- **Quality mix:** 16 digital text, 10 clean PNG scans, 10 degraded PNG scans (skew, blur, faded ink, speckles, JPEG artifacts, downscaling).
- **Script mix:** 18 English (Latin), 16 Hindi/Devanagari (incl. Devanagari numerals `०-९`), 2 bilingual English+Devanagari.
- **Split:** 24 `eval` / 12 `holdout` (assigned deterministically from seed `20261220`).
- **Fields evaluated:** All 13 `LAND_FIELD_ORDER` fields.

## Scoring Methodology

- **Exact match:** `pred.trim() === gt.trim()` (case-sensitive, Devanagari numerals not folded).
- **Normalized match:** Unicode NFC, Devanagari numerals folded to ASCII digits, lowercased, collapsed whitespace, stripped surrounding punctuation, and numeric `area` rounded to 2 decimal places.
- **Strict IE P/R/F1 (normalized match):** `GT=null & Pred=null` → TN; `GT!=null & Pred=null` → FN; `GT=null & Pred!=null` → FP; matching non-nulls → TP; **mismatching non-nulls → both FP and FN**.
- **Calibration:** Compares each routing tier's mean predicted `overallConfidence` (`assessConfidenceAndRoute`) against observed normalized field accuracy across labeled fields in that tier.
- **Extractor integrity:** `src/pipeline/extractor.ts` was **not** tuned to this evaluation set.

## Mode Comparison Summary

| Mode | Status | Micro P | Micro R | Micro F1 | Macro F1 | Exact (Labeled) | Norm (Labeled) | Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `local_only` | Ran | 89.7% | 80.3% | 84.8% | 84.7% | 79.4% | 80.3% | Local Tesseract/text path |
| `hybrid_tiered` | Ran | 89.7% | 80.3% | 84.8% | 84.7% | 79.4% | 80.3% | No vision model active; ran local path |
| `vision_first` | Skipped | — | — | — | — | — | — | GEMINI_VISION_MODEL is not set |

## Mode: `local_only`

### Headline Metrics

| Metric | Value |
| --- | ---: |
| Documents evaluated | 36 |
| Labeled non-null field instances | 422 |
| Total field slots (36 × 13) | 468 |
| Micro Precision (normalized) | 89.7% |
| Micro Recall (normalized) | 80.3% |
| Micro F1 (normalized) | 84.8% |
| Macro Precision (normalized) | 89.7% |
| Macro Recall (normalized) | 80.3% |
| Macro F1 (normalized) | 84.7% |
| Exact-match accuracy (labeled fields) | 79.4% (335/422) |
| Normalized-match accuracy (labeled fields) | 80.3% (339/422) |
| Exact-match accuracy (all slots incl. nulls) | 81.4% (381/468) |
| Normalized-match accuracy (all slots incl. nulls) | 82.3% (385/468) |

### Per-Field Extraction Performance

| Field | TP | FP | FN | TN | Precision | Recall | F1 | Exact Match | Norm Match |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ownerName` | 29 | 4 | 7 | 0 | 87.9% | 80.6% | 84.1% | 77.8% | 80.6% |
| `surveyNumber` | 27 | 4 | 8 | 1 | 87.1% | 77.1% | 81.8% | 77.1% | 77.1% |
| `khasraNumber` | 23 | 1 | 5 | 8 | 95.8% | 82.1% | 88.5% | 78.6% | 82.1% |
| `khataNumber` | 24 | 3 | 6 | 6 | 88.9% | 80.0% | 84.2% | 80.0% | 80.0% |
| `area` | 31 | 2 | 5 | 0 | 93.9% | 86.1% | 89.9% | 86.1% | 86.1% |
| `areaUnit` | 32 | 0 | 4 | 0 | 100.0% | 88.9% | 94.1% | 88.9% | 88.9% |
| `village` | 27 | 3 | 8 | 1 | 90.0% | 77.1% | 83.1% | 74.3% | 77.1% |
| `tehsil` | 25 | 4 | 8 | 3 | 86.2% | 75.8% | 80.6% | 75.8% | 75.8% |
| `district` | 30 | 3 | 6 | 0 | 90.9% | 83.3% | 87.0% | 83.3% | 83.3% |
| `landType` | 24 | 7 | 10 | 2 | 77.4% | 70.6% | 73.8% | 70.6% | 70.6% |
| `ownershipDetails` | 21 | 4 | 5 | 10 | 84.0% | 80.8% | 82.4% | 76.9% | 80.8% |
| `mutationNumber` | 24 | 1 | 5 | 7 | 96.0% | 82.8% | 88.9% | 82.8% | 82.8% |
| `registrationNumber` | 22 | 3 | 6 | 8 | 88.0% | 78.6% | 83.0% | 78.6% | 78.6% |
| **Micro Total** | **339** | **39** | **83** | **46** | **89.7%** | **80.3%** | **84.8%** | **79.4%** | **80.3%** |
| **Macro Average** | — | — | — | — | **89.7%** | **80.3%** | **84.7%** | **79.3%** | **80.3%** |

### Breakdown by Slice (Quality, Script, Split)

| Group | Slice | Docs | Mean OCR Conf | Micro P | Micro R | Micro F1 | Exact Match | Norm Match |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Quality | `digital_text` | 16 | 96.0% | 98.8% | 93.7% | 96.2% | 93.7% | 93.7% |
| Quality | `clean_scan` | 10 | 92.4% | 96.8% | 96.8% | 96.8% | 96.8% | 96.8% |
| Quality | `degraded_scan` | 10 | 62.6% | 62.9% | 45.2% | 52.6% | 41.9% | 45.2% |
| Script | `latin` | 18 | 86.9% | 92.6% | 82.2% | 87.1% | 80.8% | 82.2% |
| Script | `devanagari` | 16 | 83.1% | 85.1% | 76.5% | 80.6% | 75.9% | 76.5% |
| Script | `bilingual` | 2 | 96.0% | 100.0% | 95.5% | 97.7% | 95.5% | 95.5% |
| Split | `eval` | 24 | 84.0% | 88.1% | 76.8% | 82.1% | 75.7% | 76.8% |
| Split | `holdout` | 12 | 89.1% | 92.5% | 87.3% | 89.9% | 86.6% | 87.3% |

### Mean OCR Confidence by Engine

| Engine | Docs | Mean OCR Conf | Median OCR Conf | Min | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| `tesseract.js-wasm (local-only, 2-pass, enhanced_grayscale)` | 18 | 80.4% | 90.5% | 31.0% | 94.0% |
| `tesseract.js-wasm (local-only, 2-pass, otsu_binarized)` | 2 | 51.5% | 51.5% | 38.0% | 65.0% |
| `utf8-text-reader` | 16 | 96.0% | 96.0% | 96.0% | 96.0% |

### Confidence Calibration (by Routing Tier)

| Tier | Docs | Mean Predicted Conf | Observed Norm Acc (Labeled) | Observed Exact Acc (Labeled) | Gap (Pred − Obs Norm) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `high` | 25 | 93.4% | 97.3% | 97.0% | -3.9 pp |
| `medium` | 4 | 77.5% | 69.2% | 63.5% | +8.3 pp |
| `low` | 7 | 24.6% | 18.1% | 18.1% | +6.6 pp |

**Weighted Calibration Error (ECE across tiers, normalized accuracy):** 4.9 percentage points.

### Lowest-Scoring Documents (Normalized Labeled Accuracy)

| ID | Quality | Script | Variant | Split | OCR Conf | Tier | Exact | Norm |
| --- | --- | --- | --- | --- | ---: | --- | ---: | ---: |
| `eval_26` | `degraded_scan` | `latin` | `standard` | `eval` | 31.0% | `low` | 0/10 | 0/10 |
| `eval_36` | `degraded_scan` | `devanagari` | `tricky` | `eval` | 38.0% | `low` | 0/10 | 0/10 |
| `eval_24` | `degraded_scan` | `latin` | `standard` | `eval` | 42.0% | `low` | 1/13 | 1/13 |
| `eval_07` | `digital_text` | `latin` | `tricky` | `eval` | 96.0% | `low` | 1/8 | 1/8 |
| `eval_34` | `degraded_scan` | `devanagari` | `standard` | `holdout` | 46.0% | `low` | 2/13 | 2/13 |
| `eval_33` | `degraded_scan` | `devanagari` | `standard` | `eval` | 66.0% | `medium` | 4/13 | 4/13 |
| `eval_35` | `degraded_scan` | `devanagari` | `standard` | `eval` | 65.0% | `low` | 4/13 | 4/13 |
| `eval_23` | `degraded_scan` | `latin` | `standard` | `eval` | 80.0% | `medium` | 8/13 | 10/13 |

## Mode: `hybrid_tiered`

### Headline Metrics

| Metric | Value |
| --- | ---: |
| Documents evaluated | 36 |
| Labeled non-null field instances | 422 |
| Total field slots (36 × 13) | 468 |
| Micro Precision (normalized) | 89.7% |
| Micro Recall (normalized) | 80.3% |
| Micro F1 (normalized) | 84.8% |
| Macro Precision (normalized) | 89.7% |
| Macro Recall (normalized) | 80.3% |
| Macro F1 (normalized) | 84.7% |
| Exact-match accuracy (labeled fields) | 79.4% (335/422) |
| Normalized-match accuracy (labeled fields) | 80.3% (339/422) |
| Exact-match accuracy (all slots incl. nulls) | 81.4% (381/468) |
| Normalized-match accuracy (all slots incl. nulls) | 82.3% (385/468) |

### Per-Field Extraction Performance

| Field | TP | FP | FN | TN | Precision | Recall | F1 | Exact Match | Norm Match |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ownerName` | 29 | 4 | 7 | 0 | 87.9% | 80.6% | 84.1% | 77.8% | 80.6% |
| `surveyNumber` | 27 | 4 | 8 | 1 | 87.1% | 77.1% | 81.8% | 77.1% | 77.1% |
| `khasraNumber` | 23 | 1 | 5 | 8 | 95.8% | 82.1% | 88.5% | 78.6% | 82.1% |
| `khataNumber` | 24 | 3 | 6 | 6 | 88.9% | 80.0% | 84.2% | 80.0% | 80.0% |
| `area` | 31 | 2 | 5 | 0 | 93.9% | 86.1% | 89.9% | 86.1% | 86.1% |
| `areaUnit` | 32 | 0 | 4 | 0 | 100.0% | 88.9% | 94.1% | 88.9% | 88.9% |
| `village` | 27 | 3 | 8 | 1 | 90.0% | 77.1% | 83.1% | 74.3% | 77.1% |
| `tehsil` | 25 | 4 | 8 | 3 | 86.2% | 75.8% | 80.6% | 75.8% | 75.8% |
| `district` | 30 | 3 | 6 | 0 | 90.9% | 83.3% | 87.0% | 83.3% | 83.3% |
| `landType` | 24 | 7 | 10 | 2 | 77.4% | 70.6% | 73.8% | 70.6% | 70.6% |
| `ownershipDetails` | 21 | 4 | 5 | 10 | 84.0% | 80.8% | 82.4% | 76.9% | 80.8% |
| `mutationNumber` | 24 | 1 | 5 | 7 | 96.0% | 82.8% | 88.9% | 82.8% | 82.8% |
| `registrationNumber` | 22 | 3 | 6 | 8 | 88.0% | 78.6% | 83.0% | 78.6% | 78.6% |
| **Micro Total** | **339** | **39** | **83** | **46** | **89.7%** | **80.3%** | **84.8%** | **79.4%** | **80.3%** |
| **Macro Average** | — | — | — | — | **89.7%** | **80.3%** | **84.7%** | **79.3%** | **80.3%** |

### Breakdown by Slice (Quality, Script, Split)

| Group | Slice | Docs | Mean OCR Conf | Micro P | Micro R | Micro F1 | Exact Match | Norm Match |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Quality | `digital_text` | 16 | 96.0% | 98.8% | 93.7% | 96.2% | 93.7% | 93.7% |
| Quality | `clean_scan` | 10 | 92.4% | 96.8% | 96.8% | 96.8% | 96.8% | 96.8% |
| Quality | `degraded_scan` | 10 | 62.6% | 62.9% | 45.2% | 52.6% | 41.9% | 45.2% |
| Script | `latin` | 18 | 86.9% | 92.6% | 82.2% | 87.1% | 80.8% | 82.2% |
| Script | `devanagari` | 16 | 83.1% | 85.1% | 76.5% | 80.6% | 75.9% | 76.5% |
| Script | `bilingual` | 2 | 96.0% | 100.0% | 95.5% | 97.7% | 95.5% | 95.5% |
| Split | `eval` | 24 | 84.0% | 88.1% | 76.8% | 82.1% | 75.7% | 76.8% |
| Split | `holdout` | 12 | 89.1% | 92.5% | 87.3% | 89.9% | 86.6% | 87.3% |

### Mean OCR Confidence by Engine

| Engine | Docs | Mean OCR Conf | Median OCR Conf | Min | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| `tesseract.js-wasm (fallback, 2-pass, enhanced_grayscale)` | 18 | 80.4% | 90.5% | 31.0% | 94.0% |
| `tesseract.js-wasm (fallback, 2-pass, otsu_binarized)` | 2 | 51.5% | 51.5% | 38.0% | 65.0% |
| `utf8-text-reader` | 16 | 96.0% | 96.0% | 96.0% | 96.0% |

### Confidence Calibration (by Routing Tier)

| Tier | Docs | Mean Predicted Conf | Observed Norm Acc (Labeled) | Observed Exact Acc (Labeled) | Gap (Pred − Obs Norm) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `high` | 25 | 93.4% | 97.3% | 97.0% | -3.9 pp |
| `medium` | 4 | 77.5% | 69.2% | 63.5% | +8.3 pp |
| `low` | 7 | 24.6% | 18.1% | 18.1% | +6.6 pp |

**Weighted Calibration Error (ECE across tiers, normalized accuracy):** 4.9 percentage points.

### Lowest-Scoring Documents (Normalized Labeled Accuracy)

| ID | Quality | Script | Variant | Split | OCR Conf | Tier | Exact | Norm |
| --- | --- | --- | --- | --- | ---: | --- | ---: | ---: |
| `eval_26` | `degraded_scan` | `latin` | `standard` | `eval` | 31.0% | `low` | 0/10 | 0/10 |
| `eval_36` | `degraded_scan` | `devanagari` | `tricky` | `eval` | 38.0% | `low` | 0/10 | 0/10 |
| `eval_24` | `degraded_scan` | `latin` | `standard` | `eval` | 42.0% | `low` | 1/13 | 1/13 |
| `eval_07` | `digital_text` | `latin` | `tricky` | `eval` | 96.0% | `low` | 1/8 | 1/8 |
| `eval_34` | `degraded_scan` | `devanagari` | `standard` | `holdout` | 46.0% | `low` | 2/13 | 2/13 |
| `eval_33` | `degraded_scan` | `devanagari` | `standard` | `eval` | 66.0% | `medium` | 4/13 | 4/13 |
| `eval_35` | `degraded_scan` | `devanagari` | `standard` | `eval` | 65.0% | `low` | 4/13 | 4/13 |
| `eval_23` | `degraded_scan` | `latin` | `standard` | `eval` | 80.0% | `medium` | 8/13 | 10/13 |

## Mode: `vision_first`

**Status:** Skipped — GEMINI_VISION_MODEL is not set.

## Limitations

- **Synthetic vs. real scans:** PNG scans are rendered digitally via `sharp` + SVG (`DejaVu Sans` / `Noto Sans Devanagari`) with synthetic degradations. They do not capture handwriting, crumpled paper shadows, rubber-stamp overlays, multi-page sale deeds, or real mobile-camera perspective distortion.
- **Vision tier availability:** `vision_first` (and vision escalation inside `hybrid_tiered`) only runs when both `GEMINI_API_KEY` and `GEMINI_VISION_MODEL` are configured and pass validation. Without a vision model, `hybrid_tiered` behaves equivalently to `local_only`.
- **Small sample size:** 36 documents (12 in `holdout`) yield useful regression signals and calibration visibility, not statistically narrow confidence intervals.
- **Single-document duplicate context:** Evaluation invokes `validateLandRecord` with an empty existing-records list, so duplicate-detection precision/recall is not measured here.
