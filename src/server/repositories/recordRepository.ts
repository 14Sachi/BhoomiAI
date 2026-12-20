import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  documents,
  extractedFields,
  landRecords,
  ocrResults,
  users,
  validationResults,
  verificationHistory,
} from '../../db/schema.ts';

export async function getDashboardSnapshots() {
  const [allDocs, allRecords, allOcr, allValidation, recentLogs] = await Promise.all([
    db.select().from(documents).orderBy(desc(documents.createdAt)),
    db.select().from(landRecords).orderBy(desc(landRecords.createdAt)),
    db.select().from(ocrResults),
    db.select().from(validationResults),
    db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(15),
  ]);
  return { allDocs, allRecords, allOcr, allValidation, recentLogs };
}

export async function queryLandRecordsPage(params: {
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
  const conditions = [];
  if (params.search) {
    const pattern = `%${params.search}%`;
    conditions.push(
      or(
        ilike(landRecords.ownerName, pattern),
        ilike(landRecords.surveyNumber, pattern),
        ilike(landRecords.khasraNumber, pattern),
        ilike(landRecords.khataNumber, pattern),
        ilike(landRecords.village, pattern),
        ilike(landRecords.tehsil, pattern),
        ilike(landRecords.district, pattern),
        ilike(documents.originalFilename, pattern),
      ),
    );
  }
  if (params.verificationStatus && params.verificationStatus !== 'all') {
    conditions.push(eq(landRecords.verificationStatus, params.verificationStatus));
  }
  if (params.validationStatus && params.validationStatus !== 'all') {
    conditions.push(eq(landRecords.validationStatus, params.validationStatus));
  }
  if (params.confidenceTier && params.confidenceTier !== 'all') {
    conditions.push(eq(landRecords.confidenceTier, params.confidenceTier));
  }
  if (params.duplicateOnly) {
    conditions.push(eq(landRecords.hasDuplicateRisk, true));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const sortColumnMap = {
    createdAt: landRecords.createdAt,
    ownerName: landRecords.ownerName,
    surveyNumber: landRecords.surveyNumber,
    village: landRecords.village,
    area: landRecords.area,
    overallConfidence: landRecords.overallConfidence,
  };
  const sortCol =
    sortColumnMap[params.sortBy as keyof typeof sortColumnMap] ?? landRecords.createdAt;
  const orderExpr = params.sortDir === 'asc' ? asc(sortCol) : desc(sortCol);

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(landRecords)
    .innerJoin(documents, eq(documents.id, landRecords.documentId))
    .where(whereClause);

  const rows = await db
    .select({
      record: landRecords,
      doc: documents,
      ocr: ocrResults,
      verifierName: users.fullName,
    })
    .from(landRecords)
    .innerJoin(documents, eq(documents.id, landRecords.documentId))
    .leftJoin(ocrResults, eq(ocrResults.documentId, documents.id))
    .leftJoin(users, eq(users.id, landRecords.verifiedByUserId))
    .where(whereClause)
    .orderBy(orderExpr)
    .limit(params.pageSize)
    .offset((params.page - 1) * params.pageSize);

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

  return { total, rows, issueCountsRows, extractionMetricsMap, buyerNameMap };
}

export async function getLandRecordDetailGraph(id: number) {
  const [row] = await db
    .select({
      record: landRecords,
      doc: documents,
      uploaderName: users.fullName,
    })
    .from(landRecords)
    .innerJoin(documents, eq(documents.id, landRecords.documentId))
    .leftJoin(users, eq(users.id, documents.uploadedByUserId))
    .where(eq(landRecords.id, id))
    .limit(1);

  if (!row) return null;

  const [ocrRow, fieldRows, issueRows, historyRows, auditRows, verifierRows] = await Promise.all([
    db.select().from(ocrResults).where(eq(ocrResults.documentId, row.doc.id)).limit(1),
    db.select().from(extractedFields).where(eq(extractedFields.landRecordId, id)),
    db.select().from(validationResults).where(eq(validationResults.landRecordId, id)),
    db
      .select()
      .from(verificationHistory)
      .where(eq(verificationHistory.landRecordId, id))
      .orderBy(desc(verificationHistory.createdAt)),
    db
      .select()
      .from(auditLogs)
      .where(
        or(
          and(eq(auditLogs.entityType, 'land_record'), eq(auditLogs.entityId, id)),
          and(eq(auditLogs.entityType, 'document'), eq(auditLogs.entityId, row.doc.id)),
        ),
      )
      .orderBy(desc(auditLogs.createdAt)),
    row.record.verifiedByUserId
      ? db
          .select({ fullName: users.fullName })
          .from(users)
          .where(eq(users.id, row.record.verifiedByUserId))
          .limit(1)
      : Promise.resolve([]),
  ]);

  return {
    row,
    ocr: ocrRow[0] ?? null,
    fieldRows,
    issueRows,
    historyRows,
    auditRows,
    verifierName: verifierRows[0]?.fullName ?? null,
  };
}

export async function findLandRecordById(id: number) {
  const [existing] = await db
    .select()
    .from(landRecords)
    .where(eq(landRecords.id, id))
    .limit(1);
  return existing ?? null;
}

export async function findBuyerNameByRecordId(recordId: number): Promise<string | null> {
  const [row] = await db
    .select({
      extractedValue: extractedFields.extractedValue,
      correctedValue: extractedFields.correctedValue,
      status: extractedFields.status,
    })
    .from(extractedFields)
    .where(
      and(
        eq(extractedFields.landRecordId, recordId),
        eq(extractedFields.fieldName, 'buyerName'),
      ),
    )
    .limit(1);
  if (!row || row.status === 'not_found') return null;
  return row.correctedValue ?? row.extractedValue ?? null;
}

export async function upsertCorrectedExtractedField(
  recordId: number,
  fieldName: string,
  cleaned: string | null,
): Promise<void> {
  const existingFieldRows = await db
    .select()
    .from(extractedFields)
    .where(
      and(
        eq(extractedFields.landRecordId, recordId),
        eq(extractedFields.fieldName, fieldName),
      ),
    )
    .limit(1);

  if (existingFieldRows.length > 0) {
    await db
      .update(extractedFields)
      .set({
        correctedValue: cleaned,
        status: cleaned ? 'corrected' : 'not_found',
        confidence: cleaned ? 100 : 0,
        updatedAt: new Date(),
      })
      .where(eq(extractedFields.id, existingFieldRows[0].id));
  } else {
    await db.insert(extractedFields).values({
      landRecordId: recordId,
      fieldName,
      extractedValue: null,
      correctedValue: cleaned,
      status: cleaned ? 'corrected' : 'not_found',
      confidence: cleaned ? 100 : 0,
      extractionMethod: 'manual_officer_entry',
    });
  }
}

export async function updateLandRecordById(
  id: number,
  updates: Record<string, unknown>,
): Promise<void> {
  await db.update(landRecords).set(updates).where(eq(landRecords.id, id));
}

export async function insertVerificationHistoryEntry(entry: {
  landRecordId: number;
  actorUserId: number;
  actorName: string;
  action: string;
  previousStatus: string;
  newStatus: string;
  changes?: Record<string, { before: string | null; after: string | null }>;
  notes: string | null;
}): Promise<void> {
  await db.insert(verificationHistory).values(entry);
}
