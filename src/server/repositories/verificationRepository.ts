import { and, asc, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  documents,
  extractedFields,
  landRecords,
  ocrResults,
  validationResults,
  verificationHistory,
} from '../../db/schema.ts';

export async function listVerificationQueueRows() {
  const rows = await db
    .select({
      record: landRecords,
      doc: documents,
      ocr: ocrResults,
    })
    .from(landRecords)
    .innerJoin(documents, eq(documents.id, landRecords.documentId))
    .leftJoin(ocrResults, eq(ocrResults.documentId, documents.id))
    .where(
      or(
        eq(landRecords.verificationStatus, 'pending_verification'),
        eq(landRecords.verificationStatus, 'in_review'),
        eq(landRecords.verificationStatus, 'auto_processed'),
      ),
    )
    .orderBy(
      desc(landRecords.hasDuplicateRisk),
      asc(landRecords.overallConfidence),
      desc(landRecords.createdAt),
    );

  const issueCountsRows = await db
    .select({
      landRecordId: validationResults.landRecordId,
      total: sql<number>`count(*)::int`,
      errors: sql<number>`count(*) filter (where ${validationResults.severity} = 'error')::int`,
    })
    .from(validationResults)
    .groupBy(validationResults.landRecordId);

  const recordIds = rows.map((r) => r.record.id);
  const extractionMetricsMap = new Map<
    number,
    { extractedFieldCount: number; extractionConfidence: number }
  >();
  const buyerNameMap = new Map<number, string | null>();

  if (recordIds.length > 0) {
    const [metricRows, buyerRows] = await Promise.all([
      db
        .select({
          landRecordId: extractedFields.landRecordId,
          extractedFieldCount: sql<number>`count(*) filter (where ${extractedFields.status} <> 'not_found' and coalesce(nullif(btrim(coalesce(${extractedFields.correctedValue}, ${extractedFields.extractedValue})), ''), '') <> '')::int`,
          extractionConfidence: sql<number>`coalesce(avg(${extractedFields.confidence}) filter (where ${extractedFields.status} <> 'not_found' and coalesce(nullif(btrim(coalesce(${extractedFields.correctedValue}, ${extractedFields.extractedValue})), ''), '') <> ''), 0)::double precision`,
        })
        .from(extractedFields)
        .where(
          and(
            inArray(extractedFields.landRecordId, recordIds),
            ne(extractedFields.fieldName, 'buyerName'),
          ),
        )
        .groupBy(extractedFields.landRecordId),
      db
        .select({
          landRecordId: extractedFields.landRecordId,
          extractedValue: extractedFields.extractedValue,
          correctedValue: extractedFields.correctedValue,
          status: extractedFields.status,
        })
        .from(extractedFields)
        .where(
          and(
            inArray(extractedFields.landRecordId, recordIds),
            eq(extractedFields.fieldName, 'buyerName'),
          ),
        ),
    ]);

    for (const m of metricRows) {
      extractionMetricsMap.set(m.landRecordId, {
        extractedFieldCount: m.extractedFieldCount,
        extractionConfidence: Number(Number(m.extractionConfidence ?? 0).toFixed(1)),
      });
    }
    for (const b of buyerRows) {
      const val = b.status === 'not_found' ? null : (b.correctedValue ?? b.extractedValue ?? null);
      buyerNameMap.set(b.landRecordId, val);
    }
  }

  return { rows, issueCountsRows, extractionMetricsMap, buyerNameMap };
}

export async function findLandRecordForVerification(id: number) {
  const [existing] = await db
    .select()
    .from(landRecords)
    .where(eq(landRecords.id, id))
    .limit(1);
  return existing ?? null;
}

export async function findDocumentMetaById(documentId: number) {
  const [doc] = await db
    .select({
      pipelineStages: documents.pipelineStages,
      preprocessingMeta: documents.preprocessingMeta,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  return doc ?? null;
}

export async function applyVerificationDecision(params: {
  id: number;
  decision: string;
  verifiedByUserId: number | null;
  verifiedAt: Date | null;
  reviewNotes: string | null;
  resolveIssues: boolean;
}): Promise<void> {
  await db
    .update(landRecords)
    .set({
      verificationStatus: params.decision,
      verifiedByUserId: params.verifiedByUserId,
      verifiedAt: params.verifiedAt,
      reviewNotes: params.reviewNotes,
      updatedAt: new Date(),
    })
    .where(eq(landRecords.id, params.id));

  if (params.resolveIssues) {
    await db
      .update(validationResults)
      .set({ resolved: true })
      .where(eq(validationResults.landRecordId, params.id));
  }
}

export async function insertVerificationDecisionHistory(entry: {
  landRecordId: number;
  actorUserId: number;
  actorName: string;
  action: string;
  previousStatus: string;
  newStatus: string;
  notes: string | null;
}): Promise<void> {
  await db.insert(verificationHistory).values(entry);
}
