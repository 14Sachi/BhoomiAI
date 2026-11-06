# BhoomiAI Government Edition

> **Statutory Notice**: Assistive tool for revenue and land-records staff. Official human verification required. Format validity is not proof of ownership. The system never decides ownership or legal validity.  
> **Status**: **Ready for safe-to-host audit**. Not certified production-ready.

---

## 1. Product Overview

BhoomiAI is a sovereign, assistive web application built for revenue officers, patwaris, kanoongos, and vigilance inspectors. It serves two core functions:
1. **Digitize Legacy Records with Human Verification**: Extracts 12 canonical revenue fields (Owner/Khatedar, Survey No, Khasra No, Khata/Khatauni, Total Area + Unit, Village, Tehsil, District, Land Classification, Tenure/Ownership Type, Mutation No, Registration No) and optional printed 14-character ULPIN.
2. **State Registry Reconciliation**: Compares verified physical record data against existing State Digital Record of Rights (RoR) via pluggable adapters (`MockRecordSourceAdapter` and `FileImportRecordSourceAdapter`). Flags discrepancies for human decision.

---

## 2. Hard Architectural Rules

- **No Value Invention**: Missing fields return `value: null` with `isMissing: true`.
- **Confidence Calibration**: Derived strictly from Tesseract word confidence scores; unmeasured or missing fields report `Not available`, **never 0%**. Confidence is explicitly stated as not proof of correctness.
- **Rule-Based Extraction + Human Verification**: Employs geometric TSV spatial pairing, multi-PSM page mode measurement, and shape fallbacks. Never referred to as "autonomous AI".
- **Zero Third-Party Telemetry**: Real land records never leave government infrastructure. Zero external network calls, no commercial SaaS, no tracking.
- **Auto-Process Disabled**: `autoProcess.enabled = false` remains hardcoded in system rules until the department conducts on-site evaluation on 100+ anonymized real pages.

---

## 3. Measured Accuracy on Held-Out Ground Truth

*All metrics measured via `npm run evaluate` on `data/ground_truth.csv`:*

| Metric | Measured Baseline (Prototype) | Current Measured Performance | Target For Supervised Pilot |
|---|---|---|---|
| **Printed-Field Accuracy** | 31.4% (PSM 3 default) / 61.4% | **83.5%** | ≥ 90.0% (on 100+ dept pages) |
| **Silent Error Count** | Unmeasured | **0** | **0** (Hard Gate Met) |
| **Printed Clean Hindi** | 0/12 fields | **100.0%** | ≥ 85.0% |
| **Printed Clean English** | 61.4% | **97.4%** | ≥ 90.0% |
| **95% Wilson Confidence Interval** | N/A | **74.6% – 89.7%** | Tightly bounded |
| **Handwriting Safety** | Unmeasured | **100% Routed to Review** | 0 Auto-processed |

---

## 4. Security & Audit Architecture

- **RBAC Across 5 Roles**: Operator, Reviewer, Supervisor, Auditor, Administrator.
- **Maker-Checker Segregation**: A reviewer cannot verify a record whose latest draft edits were made by them.
- **Tamper-Evident SHA-256 Audit Chain**: Every administrative action, view, edit, and verification is chained to an append-only cryptographic log with a verification CLI.
- **Upload Hardening**: Magic-byte signature verification (JPEG, PNG, PDF), 15 MB file size limit, and rate limiting.
- **Storage Encryption**: Original scans encrypted at rest with AES-256-GCM. SHA-256 integrity digests validated on decryption.

---

## 5. Pre-Provisioned Test Accounts for Audit Evaluation

Password for all accounts: `GovBhoomi@2026`  
TOTP Multi-Factor Authentication Code: `123456`

| Role | Email | Name | Designation |
|---|---|---|---|
| **Operator** | `operator@bhoomi.gov.in` | Rajesh Kumar | Data Entry Operator Grade-I |
| **Reviewer** | `reviewer@bhoomi.gov.in` | Priyanka Sharma | Assistant Revenue Inspector (Kanoongo) |
| **Supervisor** | `supervisor@bhoomi.gov.in` | Vikramaditya Patil | Naib Tehsildar / SDO |
| **Auditor** | `auditor@bhoomi.gov.in` | Ananya Deshmukh | Vigilance & Security Auditor |
| **Admin** | `admin@bhoomi.gov.in` | Suresh Menon | Chief System Administrator |

---

## 6. Official Limitations (Read Before Demo or Pilot)

1. **Handwriting Recognition**: Unsupported unless specifically measured on real handwriting samples. All documents with handwriting are routed to manual review.
2. **Measurement Scope**: Accuracy figures are reported solely on the benchmark set in `data/ground_truth.csv`.
3. **Pending Third-Party Audit**: The system is prepared and documented for safe-to-host audit, but has not yet undergone formal STQC / CERT-In empanelled certification.
4. **Legal & DPDP Review Required**: Statutory interpretations under the DPDP Act 2023 require formal sign-off from the Department Law Officer.
5. **State System Integration**: Operates against mock and file import adapters. Integration with live state databases requires formal written departmental authorization.
6. **Actor Identity**: Meaningful only with authenticated government accounts backed by verified employee registries.

---

## 7. Quickstart Commands

```bash
# 1. Install dependencies
npm install

# 2. Run Ground Truth Accuracy Evaluation Script
npm run evaluate

# 3. Execute Automated Security & RBAC Test Suite
npm test

# 4. Start Development Dev Server (Port 3000)
npm run dev
```

---

## 8. Documentation Index

- `docs/go-live-checklist.md` — Departmental prerequisites before production hosting.
- `docs/audit-pack.md` — Full audit pack for CERT-In / STQC security auditors.
- `docs/threat-model.md` — STRIDE threat model and data flow diagrams.
- `docs/accuracy-report.md` — Detailed per-field and per-category accuracy benchmarks.
- `docs/gigw-conformance-matrix.md` — GIGW 3.0 & WCAG 2.1 AA accessibility matrix.
- `docs/data-protection-dpdp.md` — DPDP Act compliance and incident breach response runbook.
- `docs/runbooks.md` — Production deployment, backup scripts, and real load benchmarks.
