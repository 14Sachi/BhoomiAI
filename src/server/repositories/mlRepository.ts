import { desc, eq, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { documents, landRecords, ocrResults, systemSettings } from '../../db/schema.ts';
import type { SerializedMlClassifierState } from '../../pipeline/localMlEngine.ts';

export async function listOcrEngines() {
  return db.select({ engine: ocrResults.engine }).from(ocrResults);
}

export async function countVerifiedLandRecords(): Promise<number> {
  const verifiedCountRow = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(landRecords)
    .where(eq(landRecords.verificationStatus, 'verified'));
  return verifiedCountRow[0]?.count ?? 0;
}

export async function listTrainableRecordsWithOcr() {
  return db
    .select({
      recordId: landRecords.id,
      verificationStatus: landRecords.verificationStatus,
      ownerName: landRecords.ownerName,
      village: landRecords.village,
      district: landRecords.district,
      landType: landRecords.landType,
      ownershipDetails: landRecords.ownershipDetails,
      rawText: ocrResults.rawText,
    })
    .from(landRecords)
    .innerJoin(ocrResults, eq(ocrResults.documentId, landRecords.documentId))
    .where(
      or(
        eq(landRecords.verificationStatus, 'verified'),
        eq(landRecords.verificationStatus, 'auto_processed'),
      ),
    );
}

export async function saveMlModelState(
  trainedModel: SerializedMlClassifierState,
  updatedByUserId: number,
): Promise<void> {
  await db
    .insert(systemSettings)
    .values({
      key: 'local_ml_model_state',
      value: trainedModel,
      updatedByUserId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        value: trainedModel,
        updatedByUserId,
        updatedAt: new Date(),
      },
    });
}

export async function listDatasetExportRows(verifiedOnly: boolean) {
  const baseQuery = db
    .select({
      recordId: landRecords.id,
      documentId: landRecords.documentId,
      filename: documents.originalFilename,
      documentType: documents.documentType,
      verificationStatus: landRecords.verificationStatus,
      validationStatus: landRecords.validationStatus,
      overallConfidence: landRecords.overallConfidence,
      ownerName: landRecords.ownerName,
      surveyNumber: landRecords.surveyNumber,
      khasraNumber: landRecords.khasraNumber,
      khataNumber: landRecords.khataNumber,
      area: landRecords.area,
      areaUnit: landRecords.areaUnit,
      village: landRecords.village,
      tehsil: landRecords.tehsil,
      district: landRecords.district,
      landType: landRecords.landType,
      ownershipDetails: landRecords.ownershipDetails,
      mutationNumber: landRecords.mutationNumber,
      registrationNumber: landRecords.registrationNumber,
      verifiedAt: landRecords.verifiedAt,
      ocrEngine: ocrResults.engine,
      ocrText: ocrResults.rawText,
    })
    .from(landRecords)
    .innerJoin(documents, eq(documents.id, landRecords.documentId))
    .leftJoin(ocrResults, eq(ocrResults.documentId, landRecords.documentId));

  return verifiedOnly
    ? baseQuery
        .where(eq(landRecords.verificationStatus, 'verified'))
        .orderBy(desc(landRecords.id))
    : baseQuery.orderBy(desc(landRecords.id));
}
