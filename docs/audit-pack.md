# BhoomiAI Government Edition: Department Security Audit Pack

**Prepared For**: Government Security Audit Team (CERT-In / STQC / NIC)  
**System Name**: BhoomiAI Sovereign Government Edition  
**Target Status**: Ready for Safe-to-Host Audit  
**Classification**: Government Confidential  

---

## 1. System Architecture & Air-Gap Verification
BhoomiAI is engineered for sovereign on-premises deployment in State Data Centres (SDC) or National Informatics Centre (NIC) data centres.
- **Outbound Network Egress**: 0 external network calls.
- **Third-Party Telemetry**: 0 analytics, trackers, or foreign SaaS endpoints.
- **OCR Engine**: Local Tesseract OCR instance with Hindi (`hin`) and English (`eng`) models.
- **Database**: SQLite (local development) and PostgreSQL (pilot deployment) behind `RecordStore` interface.
- **Document Encryption**: AES-256-GCM encrypted at rest with SHA-256 pre-decryption integrity verification.

---

## 2. Pre-Provisioned Test Accounts for Audit Evaluation

All accounts use the official pilot evaluation password: `GovBhoomi@2026`  
TOTP Multi-Factor Authentication Code for all test accounts: `123456`

| Account Role | Government Email | Officer Name | Designation & Branch | MFA Required | Permitted Operations |
|---|---|---|---|---|---|
| **Operator** | `operator@bhoomi.gov.in` | Rajesh Kumar | Data Entry Operator Grade-I | Optional | Document upload, queue status check |
| **Reviewer** | `reviewer@bhoomi.gov.in` | Priyanka Sharma | Assistant Revenue Inspector (Kanoongo) | **Enforced** | Dual-pane edit, draft save, record verify (subject to maker-checker) |
| **Supervisor** | `supervisor@bhoomi.gov.in` | Vikramaditya Patil | Naib Tehsildar / SDO | **Enforced** | Final approval, reassign, reopen, audit review |
| **Auditor** | `auditor@bhoomi.gov.in` | Ananya Deshmukh | Vigilance & Security Auditor | Optional | Strictly read-only audit viewer & CSV export |
| **Admin** | `admin@bhoomi.gov.in` | Suresh Menon | Chief System Administrator | **Enforced** | Staff provisioning, account lock/unlock, rules config |

---

## 3. Role & Endpoint Authorization Matrix

| Endpoint Route | Method | Operator | Reviewer | Supervisor | Auditor | Admin | Security Controls |
|---|---|:---:|:---:|:---:|:---:|:---:|---|
| `/api/v1/auth/login` | POST | Allow | Allow | Allow | Allow | Allow | Lockout after 5 fails, TOTP |
| `/api/v1/documents/upload` | POST | **Allow** | Allow | Allow | Deny | Allow | Magic bytes, 15MB limit, async queue |
| `/api/v1/records` | GET | Allow | Allow | Allow | Allow | Allow | Read-only, pagination, search |
| `/api/v1/records/:id` | GET | Allow | Allow | Allow | Allow | Allow | View logged to audit chain |
| `/api/v1/records/:id` | PATCH | Deny | **Allow** | **Allow** | Deny | **Allow** | Field validation, lastEditedBy stamp |
| `/api/v1/records/:id/verify` | POST | Deny | **Allow** | **Allow** | Deny | **Allow** | **Maker-Checker enforced** |
| `/api/v1/records/:id/approve` | POST | Deny | Deny | **Allow** | Deny | **Allow** | Supervisor segregation |
| `/api/v1/records/:id/reopen` | POST | Deny | Deny | **Allow** | Deny | **Allow** | Reason logged in audit |
| `/api/v1/reconciliation/:id/run` | POST | Deny | **Allow** | **Allow** | Deny | **Allow** | Discrepancy detection |
| `/api/v1/audit` | GET | Deny | Deny | **Allow** | **Allow** | **Allow** | Read-only audit trail |
| `/api/v1/audit/verify-chain` | GET | Allow | Allow | Allow | Allow | Allow | SHA-256 chain calculation |
| `/api/v1/admin/users` | POST | Deny | Deny | Deny | Deny | **Allow** | Admin provisioning only |
| `/api/v1/admin/rules` | PUT | Deny | Deny | Deny | Deny | **Allow** | Versioned rule increment |

---

## 4. OWASP ASVS Level 2 Self-Assessment Checklist

| ASVS Section | Verification Requirement | Status | Architecture Implementation |
|---|---|---|---|
| **V1 Architecture** | Centralized security architecture and threat model | Complete | Documented in `docs/threat-model.md` |
| **V2 Authentication** | Password hashing, rate limiting, and session tokens | Complete | SHA-256 salted hash, account lockout, SameSite=Strict cookies |
| **V3 Session Mgmt** | Session timeout and secure tokens | Complete | 8-hour shift expiry, HttpOnly, secure flags |
| **V4 Access Control** | Principle of least privilege & maker-checker | Complete | Maker-checker segregation enforced in `authService.checkMakerChecker` |
| **V5 Input Validation** | Strict typing and magic-byte checks | Complete | Magic header checks (JPEG/PNG/PDF), 14-char ULPIN regex |
| **V8 Data Protection** | Data encrypted at rest and in transit | Complete | AES-256-GCM storage encryption, TLS 1.3 reverse proxy |
| **V10 Logging & Audit** | Immutable tamper-evident logging | Complete | Cryptographic SHA-256 hash chaining, view tracking |
| **V13 API Security** | Versioned API with OpenAPI contract | Complete | Versioned `/api/v1/`, OpenAPI 3.0 spec at `/api/v1/openapi.json` |

---

## 5. Known Limitations & What Remains for Safe-to-Host Audit

1. **Handwriting Recognition**: Handwriting is marked unmeasured and is not supported for automated extraction. All documents with handwritten cursive notes are routed to manual review.
2. **State System Integration**: The digital reconciliation engine currently operates against the `MockRecordSourceAdapter` and `FileImportRecordSourceAdapter`. Connection to a live state registry requires written departmental interface approval.
3. **Formal External Certification**: Formal Safe-to-Host audit certification and GIGW certification must be conducted on the department's deployed hardware by STQC or a CERT-In empanelled auditor.
4. **Legal Review**: DPDP Act purpose limitation and data retention policies require formal sign-off from the Department Law Officer.
