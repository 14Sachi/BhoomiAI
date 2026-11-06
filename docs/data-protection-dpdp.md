# BhoomiAI Government Edition: Data Protection & DPDP Act Architecture

**Applicable Legislation**: Digital Personal Data Protection Act, 2023 (DPDP Act) & DPDP Rules  
**Legal Disclaimer**: This document specifies technical architecture for data protection and does NOT constitute legal advice or legal conclusions. All statutory interpretations must be reviewed by the Department Law Officer.

---

## 1. Principles of Data Protection & Technical Implementation

### A. Purpose Limitation & Data Minimization
- **Purpose**: Strictly limited to the digitization, human verification, and reconciliation of official land records for revenue administration and title dispute prevention.
- **Minimization**: Only 12 canonical revenue fields and printed ULPIN are extracted. Citizen mobile numbers, personal Aadhaar numbers, biometric data, or unrelated demographic data are **never** extracted, requested, or stored.

### B. Access Control by Role & Maker-Checker Segregation
- Role-Based Access Control (RBAC) ensures operators can only upload, reviewers can only verify, supervisors approve, and auditors possess read-only access.
- **Maker-Checker Segregation**: A reviewer cannot verify records they edited.

### C. Encryption in Transit & At Rest
- **At Rest**: Original scanned documents are encrypted using AES-256-GCM. SHA-256 hash digests verify integrity before any decryption.
- **In Transit**: Enforced TLS 1.3 with Strict-Transport-Security (HSTS). Zero unencrypted HTTP traffic.

### D. Zero Cloud Egress & Air-Gap Assurance
- Real citizen land records **never leave government-approved hosting infrastructure**.
- No external third-party OCR APIs, SaaS platforms, or foreign cloud endpoints.
- Development and testing environments use 100% synthetic data.

---

## 2. Statutory Exemptions Analysis *(For Legal Review)*

| Clause | Description | Potential Government Application | Action Required |
|---|---|---|---|
| **Section 17(1)(b)** | Processing in the interest of prevention, detection, investigation or prosecution of any offence | Land fraud prevention, detection of forged title deeds or bogus khasra numbers | **Marked for Legal Review** by State Law Department |
| **Section 17(2)(a)** | Processing necessary for any function of the State or any instrumentality of the State authorized by law | Administration of State Land Revenue Code and statutory record-keeping | **Marked for Legal Review** by State Law Department |
| **Section 4(1)** | Processing based on consent vs lawful purposes under law | Land records are public records governed by State Public Records Acts | **Marked for Legal Review** by State Law Department |

---

## 3. Statutory Document Retention Schedule

1. **Active Scans**: Retained in AES-256 encrypted storage for the statutory retention duration configured in system rules (default: 2,555 days / 7 years, or permanent archival under State Land Records Preservation Code).
2. **Purge Workflow**: Automated soft-deletion with permanent secure shredding executed only upon authorized supervisory sanction.
3. **Audit Log Invariance**: Audit records in `audit_events` are append-only and cannot be purged or updated, preserving accountability for 20+ years.

---

## 4. Data Breach Incident Response Runbook (SOP)

```
[Phase 1: Detection] -> [Phase 2: Isolation] -> [Phase 3: Forensic Audit] -> [Phase 4: Statutory Notice]
```

1. **Step 1: Immediate Containment (T+0 to T+1 Hour)**:
   - Isolate affected server node from the local government subnet.
   - Rotate master `STORAGE_ENCRYPTION_KEY` and session signing secrets.
   - Lock compromised user accounts immediately via the Admin Console.
2. **Step 2: Tamper Evidence & Chain Verification (T+1 to T+4 Hours)**:
   - Run `auditChainService.verifyChain()` to identify exact point of breach and modified event numbers.
   - Export forensic CSV/JSON audit trails for internal vigilance inspection.
3. **Step 3: Statutory Reporting to Data Protection Board (T+6 to T+24 Hours)**:
   - Pursuant to DPDP Act Section 8(6), notify the Data Protection Board of India and affected data principals according to statutory rules.
