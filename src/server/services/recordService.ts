import { computeExtractionMetrics } from '../../pipeline/confidenceDisplay.ts';
import { resolveDocumentKindHint } from '../../pipeline/documentKind.ts';
import { parseOcrFailureReason, stripOcrFailureTag } from '../../pipeline/ocrFailure.ts';
import { recordAuditLog, revalidateStoredLandRecord } from '../../pipeline/orchestrator.ts';
import { stripSensitiveIds } from '../../pipeline/piiRedaction.ts';
import { LAND_FIELD_ORDER, type LandFieldName } from '../../types/bhoomi.ts';
import {
  findBuyerNameByRecordId,
  findLandRecordById,
  getDashboardSnapshots,
  getLandRecordDetailGraph,
  insertVerificationHistoryEntry,
  queryLandRecordsPage,
  updateLandRecordById,
  upsertCorrectedExtractedField,
} from '../repositories/recordRepository.ts';

export async function buildDashboardMetrics() {
  const { allDocs, allRecords, allOcr, allValidation, recentLogs } =
    await getDashboardSnapshots();

  const totalDocuments = allDocs.length;
  const totalLandRecords = allRecords.length;
  const pendingVerification = allRecords.filter(
    (r) => r.verificationStatus === 'pending_verification' || r.verificationStatus === 'in_review',
  ).length;
  const verifiedRecords = allRecords.filter((r) => r.verificationStatus === 'verified').length;
  const autoProcessedRecords = allRecords.filter(
    (r) => r.verificationStatus === 'auto_processed',
  ).length;
  const recordsWithValidationIssues = allRecords.filter(
    (r) => r.validationStatus === 'failed' || r.validationStatus === 'warnings',
  ).length;
  const duplicateRiskRecords = allRecords.filter((r) => r.hasDuplicateRisk).length;
  const failedDocuments = allDocs.filter((d) => d.processingStatus === 'failed').length;
  const averageConfidence =
    totalLandRecords > 0
      ? Number(
          (
            allRecords.reduce((acc, r) => acc + (r.overallConfidence || 0), 0) /
            totalLandRecords
          ).toFixed(1),
        )
      : 0;

  // Records over time grouped by YYYY-MM-DD
  const dateBuckets = new Map<string, { processed: number; verified: number }>();
  for (const r of allRecords) {
    const day = r.createdAt.toISOString().slice(0, 10);
    const cur = dateBuckets.get(day) ?? { processed: 0, verified: 0 };
    cur.processed += 1;
    if (r.verificationStatus === 'verified') cur.verified += 1;
    dateBuckets.set(day, cur);
  }
  const recordsOverTime = Array.from(dateBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-14)
    .map(([date, counts]) => ({ date, ...counts }));

  const verificationStatusLabels: Record<string, string> = {
    verified: 'Verified',
    auto_processed: 'Auto-Processed',
    pending_verification: 'Pending Verification',
    in_review: 'In Review',
    rejected: 'Rejected',
  };
  const verificationDistribution = Object.entries(verificationStatusLabels).map(
    ([status, label]) => ({
      status,
      label,
      count: allRecords.filter((r) => r.verificationStatus === status).length,
    }),
  );

  const docTypeLabels: Record<string, string> = {
    scanned_image: 'Scanned Image',
    pdf_document: 'PDF Document',
    docx_document: 'Word Document (DOCX)',
    plain_text: 'Text Extract',
  };
  const documentTypeDistribution = Object.entries(docTypeLabels).map(([type, label]) => ({
    type,
    label,
    count: allDocs.filter((d) => d.documentType === type).length,
  }));

  const ocrStatusDistribution = [
    {
      status: 'completed',
      label: 'Completed',
      count: allOcr.filter((o) => o.processingStatus === 'completed').length,
    },
    {
      status: 'partial',
      label: 'Partial / Low Quality',
      count: allOcr.filter((o) => o.processingStatus === 'partial').length,
    },
    {
      status: 'failed',
      label: 'OCR Failed',
      count: allOcr.filter((o) => o.processingStatus === 'failed').length,
    },
  ];

  const issueGroupMap = new Map<string, { count: number; severity: 'error' | 'warning' | 'info' }>();
  for (const issue of allValidation) {
    if (issue.resolved) continue;
    const label = issue.ruleCode
      .toLowerCase()
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
    const prev = issueGroupMap.get(label);
    issueGroupMap.set(label, {
      count: (prev?.count ?? 0) + 1,
      severity: issue.severity as 'error' | 'warning' | 'info',
    });
  }
  const validationIssueBreakdown = Array.from(issueGroupMap.entries())
    .map(([category, info]) => ({ category, ...info }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const pipelineOverview = [
    { stage: 'upload', label: 'Upload', completedCount: totalDocuments },
    {
      stage: 'preprocessing',
      label: 'Preprocess',
      completedCount: allDocs.filter((d) => d.processedFilename !== null).length,
    },
    { stage: 'ocr', label: 'OCR', completedCount: allOcr.length },
    { stage: 'extraction', label: 'Extraction', completedCount: totalLandRecords },
    { stage: 'validation', label: 'Validation', completedCount: totalLandRecords },
    { stage: 'verification', label: 'Verified', completedCount: verifiedRecords },
    { stage: 'storage', label: 'Stored', completedCount: totalLandRecords },
  ];

  return {
    totals: {
      totalDocuments,
      totalLandRecords,
      pendingVerification,
      verifiedRecords,
      autoProcessedRecords,
      recordsWithValidationIssues,
      duplicateRiskRecords,
      failedDocuments,
      averageConfidence,
    },
    recordsOverTime,
    verificationDistribution,
    documentTypeDistribution,
    ocrStatusDistribution,
    validationIssueBreakdown,
    pipelineOverview,
    recentActivity: recentLogs.map((l) => ({
      id: l.id,
      actorUserId: l.actorUserId,
      actorLabel: l.actorLabel,
      action: l.action,
      entityType: l.entityType,
      entityId: l.entityId,
      details: (l.details as Record<string, unknown> | null) ?? null,
      createdAt: l.createdAt.toISOString(),
    })),
  };
}

export async function listLandRecords(params: {
  search: string;
  verificationStatus: string;
  validationStatus: string;
  confidenceTier: string;
  duplicateOnly: boolean;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}) {
  const { total, rows, issueCountsRows, extractionMetricsMap, buyerNameMap } =
    await queryLandRecordsPage(params);
  const issueMap = new Map(issueCountsRows.map((i) => [i.landRecordId, i]));

  return {
    page: params.page,
    pageSize: params.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    records: rows.map(({ record, doc, ocr, verifierName }) => {
      const ic = issueMap.get(record.id);
      const metrics = extractionMetricsMap.get(record.id);
      const documentKindHint = resolveDocumentKindHint(doc.pipelineStages, doc.preprocessingMeta);
      const ocrFailureReason = parseOcrFailureReason(ocr?.errorInfo ?? doc.errorMessage, ocr?.processingStatus);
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
        verifiedByName: verifierName ?? null,
        verifiedAt: record.verifiedAt ? record.verifiedAt.toISOString() : null,
        reviewNotes: stripOcrFailureTag(record.reviewNotes),
        documentProcessingStatus: doc.processingStatus,
        ocrStatus: ocr?.processingStatus ?? null,
        ocrFailureReason,
        ocrErrorInfo: stripOcrFailureTag(ocr?.errorInfo ?? doc.errorMessage),
        createdAt: record.createdAt.toISOString(),
        updatedAt: record.updatedAt.toISOString(),
      };
    }),
  };
}

export async function getLandRecordDetails(id: number) {
  const graph = await getLandRecordDetailGraph(id);
  if (!graph) return null;

  const { row, ocr, fieldRows, issueRows, historyRows, auditRows, verifierName } = graph;
  const documentKindHint = resolveDocumentKindHint(
    row.doc.pipelineStages,
    row.doc.preprocessingMeta,
  );
  const orderedFields = LAND_FIELD_ORDER.map((name) => {
    const match = fieldRows.find((f) => f.fieldName === name);
    return (
      match ?? {
        id: 0,
        fieldName: name,
        extractedValue: null,
        correctedValue: null,
        status: 'not_found',
        confidence: 0,
        sourceSnippet: null,
        extractionMethod: 'not_found',
        extractionSource: null,
        evidenceStart: null,
        evidenceEnd: null,
      }
    );
  });
  const metrics = computeExtractionMetrics(orderedFields);
  const buyerRow = fieldRows.find((f) => f.fieldName === 'buyerName') ?? null;
  const buyerName =
    buyerRow && buyerRow.status !== 'not_found'
      ? (buyerRow.correctedValue ?? buyerRow.extractedValue ?? null)
      : null;

  return {
    id: row.record.id,
    documentId: row.record.documentId,
    originalFilename: row.doc.originalFilename,
    documentType: row.doc.documentType,
    documentKindHint,
    mimeType: row.doc.mimeType,
    ownerName: row.record.ownerName,
    ownerRelation: row.record.ownerRelation ?? null,
    buyerName: row.record.buyerName ?? buyerName,
    surveyNumber: row.record.surveyNumber,
    khasraNumber: row.record.khasraNumber,
    khataNumber: row.record.khataNumber,
    area: row.record.area,
    areaRaw: row.record.areaRaw,
    areaUnit: row.record.areaUnit,
    village: row.record.village,
    tehsil: row.record.tehsil,
    district: row.record.district,
    landType: row.record.landType,
    ownershipDetails: row.record.ownershipDetails,
    mutationNumber: row.record.mutationNumber,
    registrationNumber: row.record.registrationNumber,
    overallConfidence: row.record.overallConfidence,
    ocrConfidence: ocr?.meanConfidence ?? null,
    extractionConfidence: metrics.extractionConfidence,
    extractedFieldCount: metrics.extractedFieldCount,
    confidenceTier: row.record.confidenceTier,
    validationStatus: row.record.validationStatus,
    verificationStatus: row.record.verificationStatus,
    hasDuplicateRisk: row.record.hasDuplicateRisk,
    issueCount: issueRows.length,
    errorCount: issueRows.filter((i) => i.severity === 'error').length,
    verifiedByName: verifierName,
    verifiedAt: row.record.verifiedAt ? row.record.verifiedAt.toISOString() : null,
    reviewNotes: stripOcrFailureTag(row.record.reviewNotes),
    documentProcessingStatus: row.doc.processingStatus,
    ocrStatus: ocr?.processingStatus ?? null,
    ocrFailureReason: parseOcrFailureReason(ocr?.errorInfo ?? row.doc.errorMessage, ocr?.processingStatus),
    ocrErrorInfo: stripOcrFailureTag(ocr?.errorInfo ?? row.doc.errorMessage),
    createdAt: row.record.createdAt.toISOString(),
    updatedAt: row.record.updatedAt.toISOString(),
    document: {
      id: row.doc.id,
      originalFilename: row.doc.originalFilename,
      mimeType: row.doc.mimeType,
      fileSizeBytes: row.doc.fileSizeBytes,
      documentType: row.doc.documentType,
      documentKindHint,
      languageHint: row.doc.languageHint,
      processingStatus: row.doc.processingStatus,
      currentStage: row.doc.currentStage,
      hasProcessedImage: Boolean(row.doc.processedFilename),
      preprocessingMeta: row.doc.preprocessingMeta ?? null,
      pipelineStages: row.doc.pipelineStages ?? null,
      errorMessage: stripOcrFailureTag(row.doc.errorMessage),
      uploadedByName: row.uploaderName ?? 'System',
      createdAt: row.doc.createdAt.toISOString(),
    },
    buyerField: buyerRow
      ? {
          id: buyerRow.id,
          fieldName: 'buyerName' as const,
          extractedValue: buyerRow.extractedValue,
          correctedValue: buyerRow.correctedValue,
          status: buyerRow.status,
          confidence: buyerRow.confidence,
          sourceSnippet: buyerRow.sourceSnippet,
          extractionMethod: buyerRow.extractionMethod,
          source:
            buyerRow.extractionSource === 'rules' ||
            buyerRow.extractionSource === 'llm' ||
            buyerRow.extractionSource === 'vision'
              ? buyerRow.extractionSource
              : null,
          evidenceStart: buyerRow.evidenceStart,
          evidenceEnd: buyerRow.evidenceEnd,
        }
      : null,
    ocr: ocr
      ? {
          id: ocr.id,
          engine: ocr.engine,
          languageUsed: ocr.languageUsed,
          rawText: ocr.rawText,
          meanConfidence: ocr.meanConfidence,
          wordCount: ocr.wordCount,
          lineCount: ocr.lineCount,
          processingStatus: ocr.processingStatus,
          processingTimeMs: ocr.processingTimeMs,
          errorInfo: stripOcrFailureTag(ocr.errorInfo),
          failureReason: parseOcrFailureReason(ocr.errorInfo, ocr.processingStatus),
        }
      : null,
    extractedFields: orderedFields.map((f) => ({
      id: f.id,
      fieldName: f.fieldName,
      extractedValue: f.extractedValue,
      correctedValue: f.correctedValue,
      status: f.status,
      confidence: f.confidence,
      sourceSnippet: f.sourceSnippet,
      extractionMethod: f.extractionMethod,
      source:
        f.extractionSource === 'rules' ||
        f.extractionSource === 'llm' ||
        f.extractionSource === 'vision'
          ? f.extractionSource
          : null,
      evidenceStart: f.evidenceStart,
      evidenceEnd: f.evidenceEnd,
    })),
    validationIssues: issueRows.map((i) => ({
      id: i.id,
      fieldName: i.fieldName,
      ruleCode: i.ruleCode,
      severity: i.severity,
      description: i.description,
      suggestedCorrection: i.suggestedCorrection,
      duplicateRecordId: i.duplicateRecordId,
      duplicateType: i.duplicateType,
      resolved: i.resolved,
    })),
    verificationHistory: historyRows.map((h) => ({
      id: h.id,
      landRecordId: h.landRecordId,
      actorUserId: h.actorUserId,
      actorName: h.actorName,
      action: h.action,
      previousStatus: h.previousStatus,
      newStatus: h.newStatus,
      changes: h.changes ?? null,
      notes: h.notes,
      createdAt: h.createdAt.toISOString(),
    })),
    auditHistory: auditRows.map((a) => ({
      id: a.id,
      actorUserId: a.actorUserId,
      actorLabel: a.actorLabel,
      action: a.action,
      entityType: a.entityType,
      entityId: a.entityId,
      details: (a.details as Record<string, unknown> | null) ?? null,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}

export async function applyRecordFieldCorrections(params: {
  id: number;
  fields: Record<string, string | null>;
  notes?: string;
  actor: { id: number; fullName: string; role: string };
}): Promise<{ ok: true; modifiedFields: string[] } | { ok: false; status: 404; error: string }> {
  const existing = await findLandRecordById(params.id);
  if (!existing) {
    return { ok: false, status: 404, error: 'Land record not found.' };
  }

  const changes: Record<string, { before: string | null; after: string | null }> = {};
  const updates: Record<string, unknown> = { updatedAt: new Date() };

  const allowedFields = new Set<string>(LAND_FIELD_ORDER);
  for (const [key, rawVal] of Object.entries(params.fields)) {
    if (key === 'ownerRelation') {
      const cleanedRel = rawVal !== null ? stripSensitiveIds(rawVal) : null;
      const beforeRel = existing.ownerRelation ?? null;
      if (beforeRel !== cleanedRel) {
        updates.ownerRelation = cleanedRel;
        changes.ownerRelation = { before: beforeRel, after: cleanedRel };
      }
      continue;
    }
    if (key === 'buyerName') {
      const cleanedBuyer = rawVal !== null ? stripSensitiveIds(rawVal) : null;
      const beforeBuyer = existing.buyerName ?? (await findBuyerNameByRecordId(params.id));
      if (beforeBuyer !== cleanedBuyer) {
        updates.buyerName = cleanedBuyer;
        await upsertCorrectedExtractedField(params.id, 'buyerName', cleanedBuyer);
        changes.buyerName = { before: beforeBuyer, after: cleanedBuyer };
      }
      continue;
    }
    if (!allowedFields.has(key)) continue;
    const fieldName = key as LandFieldName;
    const cleaned = rawVal !== null && rawVal.trim() !== '' ? rawVal.trim() : null;

    if (fieldName === 'area') {
      const beforeStr =
        existing.areaRaw ?? (existing.area !== null ? String(existing.area) : null);
      if (beforeStr !== cleaned) {
        changes['area'] = { before: beforeStr, after: cleaned };
        updates.areaRaw = cleaned;
        if (cleaned === null) {
          updates.area = null;
        } else if (/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) {
          updates.area = Number(cleaned);
        } else {
          updates.area = null;
        }
      }
    } else {
      const beforeVal = (existing as Record<string, unknown>)[fieldName] as string | null;
      if (beforeVal !== cleaned) {
        changes[fieldName] = { before: beforeVal ?? null, after: cleaned };
        updates[fieldName] = cleaned;
      }
    }

    if (changes[fieldName]) {
      await upsertCorrectedExtractedField(params.id, fieldName, cleaned);
    }
  }

  if (params.notes !== undefined) {
    updates.reviewNotes = params.notes.trim() || null;
  }
  if (
    existing.verificationStatus === 'pending_verification' &&
    Object.keys(changes).length > 0
  ) {
    updates.verificationStatus = 'in_review';
  }

  await updateLandRecordById(params.id, updates);
  await revalidateStoredLandRecord(params.id);

  if (Object.keys(changes).length > 0 || params.notes) {
    await insertVerificationHistoryEntry({
      landRecordId: params.id,
      actorUserId: params.actor.id,
      actorName: params.actor.fullName,
      action: 'correction_saved',
      previousStatus: existing.verificationStatus,
      newStatus:
        (updates.verificationStatus as string | undefined) ?? existing.verificationStatus,
      changes,
      notes: params.notes?.trim() || null,
    });

    await recordAuditLog({
      actorUserId: params.actor.id,
      actorLabel: `${params.actor.fullName} (${params.actor.role})`,
      action: 'manual_correction_saved',
      entityType: 'land_record',
      entityId: params.id,
      details: {
        modifiedFields: Object.keys(changes),
        notes: params.notes?.trim() || null,
      },
    });
  }

  return { ok: true, modifiedFields: Object.keys(changes) };
}
