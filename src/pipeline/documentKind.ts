import type { DocumentKindHint, PipelineStageRecord } from '../types/bhoomi.ts';

export const DEFAULT_DOCUMENT_KIND_HINT: DocumentKindHint = 'land_record_extract';

export function normalizeDocumentKindHint(raw: unknown): DocumentKindHint {
  return raw === 'sale_deed' ? 'sale_deed' : 'land_record_extract';
}

export function resolveDocumentKindHint(
  pipelineStages: unknown,
  preprocessingMeta?: unknown,
): DocumentKindHint {
  if (Array.isArray(pipelineStages)) {
    const uploadStage = pipelineStages.find(
      (s): s is PipelineStageRecord =>
        Boolean(s) && typeof s === 'object' && (s as { stage?: string }).stage === 'upload',
    );
    if (uploadStage?.documentKindHint === 'sale_deed') {
      return 'sale_deed';
    }
    if (uploadStage?.documentKindHint === 'land_record_extract') {
      return 'land_record_extract';
    }
  }
  if (
    preprocessingMeta &&
    typeof preprocessingMeta === 'object' &&
    (preprocessingMeta as { documentKindHint?: unknown }).documentKindHint === 'sale_deed'
  ) {
    return 'sale_deed';
  }
  return DEFAULT_DOCUMENT_KIND_HINT;
}

export function attachDocumentKindHintToStages(
  stages: PipelineStageRecord[],
  documentKindHint: DocumentKindHint,
): PipelineStageRecord[] {
  const idx = stages.findIndex((s) => s.stage === 'upload');
  if (idx >= 0) {
    return stages.map((s, i) => (i === idx ? { ...s, documentKindHint } : s));
  }
  return [
    {
      stage: 'upload',
      label: 'Document Upload & File Validation',
      status: 'completed',
      durationMs: 1,
      summary: `Document type hint: ${documentKindHint}.`,
      documentKindHint,
    },
    ...stages,
  ];
}
