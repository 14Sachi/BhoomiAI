import { isGeminiVisionAvailable } from '../../pipeline/geminiVisionOcr.ts';
import {
  classifyLandDocument,
  inferCategoryFromText,
  trainDocumentClassifier,
  type ClassifierTrainingSample,
} from '../../pipeline/localMlEngine.ts';
import {
  getLocalMlModelState,
  getSystemSettings,
  recordAuditLog,
} from '../../pipeline/orchestrator.ts';
import type { HybridMlStatus } from '../../types/bhoomi.ts';
import {
  countVerifiedLandRecords,
  listDatasetExportRows,
  listOcrEngines,
  listTrainableRecordsWithOcr,
  saveMlModelState,
} from '../repositories/mlRepository.ts';

export async function getHybridMlStatus(): Promise<HybridMlStatus> {
  const [settings, mlModel, ocrRows, verifiedCount] = await Promise.all([
    getSystemSettings(),
    getLocalMlModelState(),
    listOcrEngines(),
    countVerifiedLandRecords(),
  ]);

  let localFastPathCount = 0;
  let escalatedToVisionCount = 0;
  let visionDirectCount = 0;

  for (const row of ocrRows) {
    const eng = (row.engine || '').toLowerCase();
    if (eng.includes('hybrid escalated')) {
      escalatedToVisionCount++;
    } else if (eng.includes('gemini-vision')) {
      visionDirectCount++;
    } else {
      localFastPathCount++;
    }
  }

  const totalProcessedOcr = ocrRows.length;
  const localHandledPercent =
    totalProcessedOcr > 0
      ? Number(((localFastPathCount / totalProcessedOcr) * 100).toFixed(1))
      : 0;

  return {
    ocrMode: settings.ocrMode,
    localEscalationConfidenceThreshold: settings.localEscalationConfidenceThreshold,
    visionApiConfigured: isGeminiVisionAvailable(),
    routingMetrics: {
      totalProcessedOcr,
      localFastPathCount,
      escalatedToVisionCount,
      visionDirectCount,
      localHandledPercent,
    },
    localClassifier: {
      version: mlModel.version,
      trainedAt: mlModel.trainedAt,
      seedSampleCount: mlModel.seedSampleCount,
      verifiedSampleCount: mlModel.verifiedSampleCount,
      totalSamples: mlModel.totalSamples,
      vocabularySize: mlModel.vocabularySize,
    },
    verifiedRecordsAvailableForTraining: verifiedCount,
  };
}

export async function retrainLocalMlModel(actor: { id: number; fullName: string }) {
  const rows = await listTrainableRecordsWithOcr();

  const samples: ClassifierTrainingSample[] = [];
  for (const row of rows) {
    const combinedText = [row.rawText || '', row.landType || '', row.ownershipDetails || '']
      .join(' ')
      .trim();
    if (combinedText.length < 12) continue;
    samples.push({
      category: inferCategoryFromText(combinedText),
      text: combinedText,
    });
  }

  const trainedModel = trainDocumentClassifier(samples);
  await saveMlModelState(trainedModel, actor.id);

  await recordAuditLog({
    actorUserId: actor.id,
    actorLabel: `${actor.fullName} (administrator)`,
    action: 'ml_model_retrained',
    entityType: 'system_settings',
    entityId: null,
    details: {
      version: trainedModel.version,
      seedSampleCount: trainedModel.seedSampleCount,
      verifiedSampleCount: trainedModel.verifiedSampleCount,
      vocabularySize: trainedModel.vocabularySize,
    },
  });

  return {
    version: trainedModel.version,
    trainedAt: trainedModel.trainedAt,
    seedSampleCount: trainedModel.seedSampleCount,
    verifiedSampleCount: trainedModel.verifiedSampleCount,
    totalSamples: trainedModel.totalSamples,
    vocabularySize: trainedModel.vocabularySize,
  };
}

export async function exportMlDatasetJsonl(params: {
  verifiedOnly: boolean;
  actor: { id: number; fullName: string };
}) {
  const mlModel = await getLocalMlModelState();
  const rows = await listDatasetExportRows(params.verifiedOnly);

  const lines = rows.map((row) => {
    const textForCls = row.ocrText || '';
    const classification = classifyLandDocument(textForCls, mlModel);
    return JSON.stringify({
      recordId: row.recordId,
      documentId: row.documentId,
      filename: row.filename,
      documentType: row.documentType,
      mlCategory: classification.category,
      mlCategoryLabel: classification.label,
      mlCategoryConfidence: classification.confidence,
      verificationStatus: row.verificationStatus,
      validationStatus: row.validationStatus,
      overallConfidence: row.overallConfidence,
      ocrEngine: row.ocrEngine,
      ocrText: row.ocrText || '',
      structuredFields: {
        ownerName: row.ownerName,
        surveyNumber: row.surveyNumber,
        khasraNumber: row.khasraNumber,
        khataNumber: row.khataNumber,
        area: row.area,
        areaUnit: row.areaUnit,
        village: row.village,
        tehsil: row.tehsil,
        district: row.district,
        landType: row.landType,
        ownershipDetails: row.ownershipDetails,
        mutationNumber: row.mutationNumber,
        registrationNumber: row.registrationNumber,
      },
      verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    });
  });

  await recordAuditLog({
    actorUserId: params.actor.id,
    actorLabel: `${params.actor.fullName} (administrator)`,
    action: 'ml_dataset_exported',
    entityType: 'system_settings',
    entityId: null,
    details: {
      format: 'jsonl',
      scope: params.verifiedOnly ? 'verified' : 'all',
      recordCount: lines.length,
    },
  });

  return {
    count: lines.length,
    ndjsonBody: `${lines.join('\n')}${lines.length > 0 ? '\n' : ''}`,
  };
}
