import { resolveDocumentKindHint } from '../../pipeline/documentKind.ts';
import { parseOcrFailureReason, stripOcrFailureTag } from '../../pipeline/ocrFailure.ts';
import { recordAuditLog, revalidateStoredLandRecord } from '../../pipeline/orchestrator.ts';
import {
  applyVerificationDecision,
  findDocumentMetaById,
  findLandRecordForVerification,
  insertVerificationDecisionHistory,
  listVerificationQueueRows,
} from '../repositories/verificationRepository.ts';

export async function getVerificationQueue() {
  const { rows, issueCountsRows, extractionMetricsMap, buyerNameMap } =
    await listVerificationQueueRows();
  const issueMap = new Map(issueCountsRows.map((i) => [i.landRecordId, i]));

  return rows.map(({ record, doc, ocr }) => {
    const ic = issueMap.get(record.id);
    const metrics = extractionMetricsMap.get(record.id);
    const documentKindHint = resolveDocumentKindHint(doc.pipelineStages, doc.preprocessingMeta);
    return {
      id: record.id,
      documentId: record.documentId,
      originalFilename: doc.originalFilename,
      documentType: doc.documentType,
      documentKindHint,
      mimeType: doc.mimeType,
      ownerName: record.ownerName,
      ownerRelation: record.ownerRelation ?? null,
      buyerName: record.buyerName ?? buyerNameMap.get(record.id) ?? null,
      surveyNumber: record.surveyNumber,
      khasraNumber: record.khasraNumber,
      khataNumber: record.khataNumber,
      area: record.area,
      areaRaw: record.areaRaw,
      areaUnit: record.areaUnit,
      village: record.village,
      tehsil: record.tehsil,
      district: record.district,
      landType: record.landType,
      ownershipDetails: record.ownershipDetails,
      mutationNumber: record.mutationNumber,
      registrationNumber: record.registrationNumber,
      overallConfidence: record.overallConfidence,
      ocrConfidence: ocr?.meanConfidence ?? null,
      extractionConfidence: metrics?.extractionConfidence ?? 0,
      extractedFieldCount: metrics?.extractedFieldCount ?? 0,
      confidenceTier: record.confidenceTier,
      validationStatus: record.validationStatus,
      verificationStatus: record.verificationStatus,
      hasDuplicateRisk: record.hasDuplicateRisk,
      issueCount: ic?.total ?? 0,
      errorCount: ic?.errors ?? 0,
      reviewNotes: stripOcrFailureTag(record.reviewNotes),
      documentProcessingStatus: doc.processingStatus,
      ocrStatus: ocr?.processingStatus ?? null,
      ocrFailureReason: parseOcrFailureReason(ocr?.errorInfo ?? doc.errorMessage, ocr?.processingStatus),
      ocrErrorInfo: stripOcrFailureTag(ocr?.errorInfo ?? doc.errorMessage),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  });
}

export async function submitVerificationDecision(params: {
  id: number;
  decision: 'verified' | 'in_review' | 'rejected' | 'pending_verification';
  notes?: string;
  actor: { id: number; fullName: string; role: string };
}): Promise<
  { ok: true; verificationStatus: string } | { ok: false; status: 400 | 404; error: string }
> {
  await revalidateStoredLandRecord(params.id);
  const existing = await findLandRecordForVerification(params.id);
  if (!existing) {
    return { ok: false, status: 404, error: 'Land record not found.' };
  }

  if (params.decision === 'verified') {
    const docMeta = await findDocumentMetaById(existing.documentId);
    const documentKindHint = resolveDocumentKindHint(
      docMeta?.pipelineStages,
      docMeta?.preprocessingMeta,
    );
    const isSaleDeed = documentKindHint === 'sale_deed';
    const invalidAreaIfPresent =
      existing.area !== null && existing.area <= 0;

    if (
      !existing.ownerName ||
      !existing.village ||
      invalidAreaIfPresent ||
      (!isSaleDeed && (!existing.surveyNumber || existing.area === null))
    ) {
      return {
        ok: false,
        status: 400,
        error: isSaleDeed
          ? 'Cannot verify sale deed while required fields (Owner / Seller Name, Village) are missing or area is invalid.'
          : 'Cannot verify record while required fields (Owner Name, Survey Number, Positive Area, Village) are missing or invalid. Please correct and save fields first.',
      };
    }
  }

  const isVerified = params.decision === 'verified';
  await applyVerificationDecision({
    id: params.id,
    decision: params.decision,
    verifiedByUserId: isVerified ? params.actor.id : null,
    verifiedAt: isVerified ? new Date() : null,
    reviewNotes: params.notes?.trim() || existing.reviewNotes,
    resolveIssues: isVerified,
  });

  await insertVerificationDecisionHistory({
    landRecordId: params.id,
    actorUserId: params.actor.id,
    actorName: params.actor.fullName,
    action: params.decision,
    previousStatus: existing.verificationStatus,
    newStatus: params.decision,
    notes: params.notes?.trim() || null,
  });

  await recordAuditLog({
    actorUserId: params.actor.id,
    actorLabel: `${params.actor.fullName} (${params.actor.role})`,
    action: `record_${params.decision}`,
    entityType: 'land_record',
    entityId: params.id,
    details: {
      previousStatus: existing.verificationStatus,
      newStatus: params.decision,
      notes: params.notes?.trim() || null,
    },
  });

  return { ok: true, verificationStatus: params.decision };
}
