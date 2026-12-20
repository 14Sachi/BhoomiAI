import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { documents, extractedFields, landRecords, ocrResults, users } from '../../db/schema.ts';

export async function getDocumentById(docId: number) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, docId)).limit(1);
  return doc ?? null;
}

export async function getOcrResultByDocumentId(docId: number) {
  const [ocrRow] = await db
    .select()
    .from(ocrResults)
    .where(eq(ocrResults.documentId, docId))
    .limit(1);
  return ocrRow ?? null;
}

export async function getLandRecordById(recordId: number) {
  const [recordRow] = await db
    .select()
    .from(landRecords)
    .where(eq(landRecords.id, recordId))
    .limit(1);
  return recordRow ?? null;
}

export async function getExtractionMetricsForRecordIds(recordIds: number[]) {
  const map = new Map<number, { extractedFieldCount: number; extractionConfidence: number }>();
  if (recordIds.length === 0) return map;

  const rows = await db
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
    .groupBy(extractedFields.landRecordId);

  for (const r of rows) {
    map.set(r.landRecordId, {
      extractedFieldCount: r.extractedFieldCount,
      extractionConfidence: Number(Number(r.extractionConfidence ?? 0).toFixed(1)),
    });
  }
  return map;
}

export async function listDocumentHistory(limit: number = 100) {
  return db
    .select({
      document: documents,
      ocr: ocrResults,
      record: landRecords,
      uploaderName: users.fullName,
    })
    .from(documents)
    .leftJoin(ocrResults, eq(ocrResults.documentId, documents.id))
    .leftJoin(landRecords, eq(landRecords.documentId, documents.id))
    .leftJoin(users, eq(users.id, documents.uploadedByUserId))
    .orderBy(desc(documents.createdAt))
    .limit(limit);
}

export async function queryDocumentHistoryPage(params: {
  search: string;
  status: string;
  documentType: string;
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
        ilike(documents.originalFilename, pattern),
        ilike(documents.documentType, pattern),
        ilike(users.fullName, pattern),
        ilike(ocrResults.engine, pattern),
      ),
    );
  }

  if (params.status && params.status !== 'all') {
    conditions.push(eq(documents.processingStatus, params.status));
  }

  if (params.documentType && params.documentType !== 'all') {
    conditions.push(eq(documents.documentType, params.documentType));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const sortColumnMap = {
    createdAt: documents.createdAt,
    originalFilename: documents.originalFilename,
    fileSizeBytes: documents.fileSizeBytes,
  };
  const sortCol =
    sortColumnMap[params.sortBy as keyof typeof sortColumnMap] ?? documents.createdAt;
  const orderExpr = params.sortDir === 'asc' ? asc(sortCol) : desc(sortCol);

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(documents)
    .leftJoin(ocrResults, eq(ocrResults.documentId, documents.id))
    .leftJoin(users, eq(users.id, documents.uploadedByUserId))
    .where(whereClause);

  const rows = await db
    .select({
      document: documents,
      ocr: ocrResults,
      record: landRecords,
      uploaderName: users.fullName,
    })
    .from(documents)
    .leftJoin(ocrResults, eq(ocrResults.documentId, documents.id))
    .leftJoin(landRecords, eq(landRecords.documentId, documents.id))
    .leftJoin(users, eq(users.id, documents.uploadedByUserId))
    .where(whereClause)
    .orderBy(orderExpr, desc(documents.id))
    .limit(params.pageSize)
    .offset((params.page - 1) * params.pageSize);

  const recordIds = rows
    .map((r) => r.record?.id)
    .filter((id): id is number => typeof id === 'number');
  const extractionMetricsMap = await getExtractionMetricsForRecordIds(recordIds);

  return { total, rows, extractionMetricsMap };
}
