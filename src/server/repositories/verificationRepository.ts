import { asc, desc, eq, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  documents,
  landRecords,
  validationResults,
  verificationHistory,
} from '../../db/schema.ts';

export async function listVerificationQueueRows() {
  const rows = await db
    .select({
      record: landRecords,
      doc: documents,
    })
    .from(landRecords)
    .innerJoin(documents, eq(documents.id, landRecords.documentId))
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

  return { rows, issueCountsRows };
}

export async function findLandRecordForVerification(id: number) {
  const [existing] = await db
    .select()
    .from(landRecords)
    .where(eq(landRecords.id, id))
    .limit(1);
  return existing ?? null;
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
