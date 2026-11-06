/**
 * BhoomiAI - Reconciliation Engine & State Record Adapters
 * Compares verified physical document data with existing digital revenue records (RoR/Bhulekh).
 *
 * HARD RULE: The system never decides ownership or legal validity.
 * Highlights mismatches objectively for authorized revenue officers to decide.
 */

import {
  DigitalRecord,
  DiscrepancySeverity,
  FieldComparison,
  LandRecord,
  LandRecordFields,
  ReconciliationResult,
} from '../../types/index.ts';

export interface IRecordSourceAdapter {
  adapterName: string;
  sourceSystemCode: string;
  getDigitalRecord(identifier: {
    khasra_number?: string | null;
    khata_number?: string | null;
    village?: string | null;
    district?: string | null;
  }): Promise<DigitalRecord | null>;
}

/**
 * Mock State RoR Adapter (e.g. Bhulekh / Bhoomi / Dharani mock)
 */
export class MockRecordSourceAdapter implements IRecordSourceAdapter {
  public adapterName = 'State Land Records Portal (Mock RoR Adapter)';
  public sourceSystemCode = 'STATE_ROR_MOCK_V2';

  private mockDatabase: DigitalRecord[] = [
    {
      digitalRecordId: 'ROR-MAHA-NAG-74',
      khasra_number: '108/2',
      khata_number: '74',
      owner_name: 'गोपाल विठ्ठल देशमुख', // Minor spelling difference with document
      area: 1.65, // Discrepancy: Physical doc says 1.85, Digital says 1.65
      area_unit: 'Hectare',
      village: 'मौदा',
      tehsil: 'मौदा',
      district: 'नागपुर',
      land_type: 'Agricultural',
      ownership_type: 'Single',
      mutation_number: 'MUT-8841',
      registration_number: 'REG-2023-994',
      ulpin: '27042001080002',
      lastUpdatedInRoR: '2025-08-14T04:30:00.000Z',
    },
    {
      digitalRecordId: 'ROR-PUN-BAT-312',
      khasra_number: '19//14/2',
      khata_number: '312',
      owner_name: 'Sardar Gurpreet Singh Dhillon',
      area: 4.25,
      area_unit: 'Acre',
      village: 'Dharowali',
      tehsil: 'Batala',
      district: 'Gurdaspur',
      land_type: 'Agricultural',
      ownership_type: 'Joint',
      mutation_number: 'MUT-4421',
      registration_number: 'REG-1998-102',
      lastUpdatedInRoR: '2026-02-10T10:00:00.000Z',
    },
  ];

  public async getDigitalRecord(identifier: {
    khasra_number?: string | null;
    khata_number?: string | null;
    village?: string | null;
  }): Promise<DigitalRecord | null> {
    const kNo = identifier.khasra_number?.trim();
    const khNo = identifier.khata_number?.trim();

    return (
      this.mockDatabase.find((r) => {
        if (kNo && r.khasra_number === kNo) return true;
        if (khNo && r.khata_number === khNo) return true;
        return false;
      }) || null
    );
  }
}

/**
 * File Import Adapter: Loads state records exported as JSON or CSV
 */
export class FileImportRecordSourceAdapter implements IRecordSourceAdapter {
  public adapterName = 'Department CSV/JSON Export Adapter';
  public sourceSystemCode = 'FILE_IMPORT_BATCH_ADAPTER';
  private importedRecords: DigitalRecord[] = [];

  public loadRecords(records: DigitalRecord[]): void {
    this.importedRecords = records;
  }

  public async getDigitalRecord(identifier: {
    khasra_number?: string | null;
    khata_number?: string | null;
  }): Promise<DigitalRecord | null> {
    const kNo = identifier.khasra_number?.trim();
    const khNo = identifier.khata_number?.trim();

    return (
      this.importedRecords.find((r) => {
        if (kNo && r.khasra_number === kNo) return true;
        if (khNo && r.khata_number === khNo) return true;
        return false;
      }) || null
    );
  }
}

export class ReconciliationEngine {
  private defaultAdapter: IRecordSourceAdapter;

  constructor(adapter: IRecordSourceAdapter = new MockRecordSourceAdapter()) {
    this.defaultAdapter = adapter;
  }

  public async reconcile(
    record: LandRecord,
    reconciledBy: string,
    customAdapter?: IRecordSourceAdapter
  ): Promise<ReconciliationResult> {
    const adapter = customAdapter || this.defaultAdapter;

    const digital = await adapter.getDigitalRecord({
      khasra_number: record.fields.khasra_number.value,
      khata_number: record.fields.khata_number.value,
      village: record.fields.village.value,
      district: record.fields.district.value,
    });

    const fieldKeys: { key: keyof LandRecordFields; label: string; severity: DiscrepancySeverity }[] = [
      { key: 'owner_name', label: 'Owner / Khatedar Name', severity: 'HIGH' },
      { key: 'khasra_number', label: 'Khasra Number', severity: 'HIGH' },
      { key: 'khata_number', label: 'Khata / Khatauni Number', severity: 'HIGH' },
      { key: 'area', label: 'Total Area', severity: 'HIGH' },
      { key: 'area_unit', label: 'Area Unit', severity: 'HIGH' },
      { key: 'survey_number', label: 'Survey Number', severity: 'MEDIUM' },
      { key: 'village', label: 'Village (Gram)', severity: 'MEDIUM' },
      { key: 'tehsil', label: 'Tehsil / Taluka', severity: 'MEDIUM' },
      { key: 'district', label: 'District (Zila)', severity: 'MEDIUM' },
      { key: 'land_type', label: 'Land Classification', severity: 'MEDIUM' },
      { key: 'ownership_type', label: 'Tenure / Ownership Type', severity: 'MEDIUM' },
      { key: 'mutation_number', label: 'Mutation Number', severity: 'HIGH' },
      { key: 'registration_number', label: 'Registration Number', severity: 'HIGH' },
    ];

    if (record.fields.ulpin?.value || digital?.ulpin) {
      fieldKeys.push({ key: 'ulpin', label: 'ULPIN (Bhu-Aadhaar)', severity: 'MEDIUM' });
    }

    const comparisons: FieldComparison[] = [];
    let matchCount = 0;
    let hasMismatches = false;

    for (const f of fieldKeys) {
      const physField = record.fields[f.key];
      const physVal = physField?.value ?? null;
      const digVal = digital ? (digital[f.key as keyof DigitalRecord] ?? null) : null;

      let status: FieldComparison['status'];

      if (physVal === null && digVal === null) {
        status = 'MATCH';
        matchCount++;
      } else if (physVal === null && digVal !== null) {
        status = 'MISSING_IN_PHYSICAL';
        hasMismatches = true;
      } else if (physVal !== null && digVal === null) {
        status = 'MISSING_IN_DIGITAL';
        hasMismatches = true;
      } else {
        // Normalize strings for comparison
        const normPhys = String(physVal).trim().toLowerCase().replace(/\s+/g, ' ');
        const normDig = String(digVal).trim().toLowerCase().replace(/\s+/g, ' ');

        if (normPhys === normDig) {
          status = 'MATCH';
          matchCount++;
        } else {
          status = 'MISMATCH';
          hasMismatches = true;
        }
      }

      comparisons.push({
        fieldKey: f.key,
        label: f.label,
        physicalValue: physVal,
        digitalValue: digVal,
        status,
        severity: status === 'MATCH' ? undefined : f.severity,
      });
    }

    const matchPercentage =
      comparisons.length > 0 ? Math.round((matchCount / comparisons.length) * 100) : 0;

    return {
      recordId: record.id,
      digitalRecordId: digital?.digitalRecordId,
      sourceSystemName: adapter.adapterName,
      reconciledAt: new Date().toISOString(),
      reconciledBy,
      hasMismatches,
      matchPercentage,
      fieldComparisons: comparisons,
      systemWarning:
        'Assistive tool. The system does not decide ownership or legal validity. All mismatches must be resolved by an authorized revenue officer according to state revenue code.',
    };
  }
}

export const reconciliationEngine = new ReconciliationEngine();
