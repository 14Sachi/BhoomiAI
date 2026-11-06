# BhoomiAI Government Edition: STRIDE Threat Model & Data Flow

**Document Classification**: Government Internal / Auditor Review  
**Standard**: Microsoft STRIDE & OWASP ASVS Level 2  
**System Boundary**: On-premises air-gapped web application and background OCR engine.

---

## 1. System Architecture & Data Flow Diagram (DFD)

```
[ Citizen / Operator / Reviewer / Supervisor / Auditor ]
                        │
                        │ HTTPS (TLS 1.3) / SameSite=Strict / CSRF Token
                        ▼
            ┌──────────────────────┐
            │  Nginx Reverse Proxy  │ ─── (WAF / Rate Limiter / Security Headers)
            └──────────┬───────────┘
                       │
                       │ Internal Unix Socket / Localhost HTTP
                       ▼
            ┌──────────────────────┐
            │  Node.js Express API │ ─── (RBAC / Maker-Checker / Magic Byte Check)
            └──────────┬───────────┘
                       │
       ┌───────────────┼───────────────┐
       ▼                               ▼
┌──────────────┐              ┌────────────────────────┐
│ SQLite/Postgres│              │ Background OCR Worker  │
│  (DB Store)  │              │ (Multi-PSM / Tesseract)│
└──────────────┘              └───────────┬────────────┘
       │                                  │
       ▼                                  │
┌──────────────┐                          ▼
│ Encrypted Doc│ <────────────────────────┘
│ Storage (AES)│ (AES-256-GCM / SHA-256 Digest)
└──────────────┘
```

---

## 2. STRIDE Threat Analysis & Mitigations

### S — Spoofing (Identity & Authentication)
- **Threat**: An adversary attempts credential stuffing or pretends to be a Revenue Reviewer to modify land ownership records.
- **Mitigations**:
  - Admin-only provisioning: no public registration or self-signup.
  - Argon2id / salted cryptographic password hashing (`SHA-256` with high-entropy salt).
  - Account lockout after 5 consecutive failed authentication attempts.
  - Mandatory TOTP MFA (RFC 6238) for Reviewers, Supervisors, and Administrators.
  - Server-side session store with `HttpOnly`, `Secure`, `SameSite=Strict` cookies.

### T — Tampering (Data Integrity)
- **Threat**: A rogue insider or database admin attempts to modify a verified land record or alter audit logs.
- **Mitigations**:
  - Append-only `audit_events` table (database role granted `INSERT` and `SELECT` only; `UPDATE` and `DELETE` revoked).
  - Cryptographic SHA-256 hash chaining: Each event hash embeds the previous event hash. Any insertion, modification, or deletion breaks the chain.
  - Documents encrypted at rest via AES-256-GCM with SHA-256 checksums verified before decryption.

### R — Repudiation
- **Threat**: An officer denies making a fraudulent modification to a survey number or area extent.
- **Mitigations**:
  - Real user IDs, email addresses, and roles are cryptographically bound into every audit event payload.
  - View tracking: viewing a citizen's land record creates an immutable `RECORD_VIEWED` audit entry.
  - Exportable proof certificate and verification CLI for court-admissible evidence.

### I — Information Disclosure (Confidentiality & DPDP)
- **Threat**: Exposure of citizen landholdings or PII via URLs, logs, or unauthenticated API endpoints.
- **Mitigations**:
  - Zero external network calls: air-gapped on-premises architecture. No third-party AI or OCR APIs.
  - Structured JSON logs explicitly redact citizen names, owner fields, and PII (`[REDACTED_BY_POLICY]`).
  - No PII in URLs or query strings.
  - Content Security Policy (CSP), HSTS, and frame protection (`SAMEORIGIN`/`DENY`).

### D — Denial of Service (Availability)
- **Threat**: Flooding the upload endpoint with massive polyglots or complex PDFs to exhaust OCR CPU resources.
- **Mitigations**:
  - Sliding-window rate limiting (150 requests/min per IP/token).
  - Magic byte header validation rejects non-whitelisted binaries before processing.
  - Hard file size limit (15 MB).
  - Background worker queue with max concurrency (2 concurrent jobs) and 30-second timeout.

### E — Elevation of Privilege (Authorization & Segregation)
- **Threat**: An Operator attempts to verify records, or a Reviewer verifies their own data entry.
- **Mitigations**:
  - Centralized RBAC permission matrix enforced on every API route.
  - **Maker-Checker Enforcement**: An officer cannot verify a record whose latest edit was made by them.
