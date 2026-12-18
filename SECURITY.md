# Security Policy

## Supported Versions

| Version / Branch | Security Updates |
| --- | --- |
| `main` (current release) | Supported |
| Older commits / tags | Upgrade to `main` |

## Reporting a Vulnerability

If you discover a security vulnerability in BhoomiAI, please **do not** open a public GitHub issue or publish exploit details before maintainers have had a chance to investigate and patch it.

1. Report privately to the repository maintainers using GitHub Private Vulnerability Reporting (**Security -> Advisories -> Report a vulnerability**) or your organization's designated security contact.
2. Include a clear description of the affected component, reproduction steps or proof of concept, potential impact, and any suggested remediation.
3. Maintainers aim to acknowledge receipt within **48 hours**, provide an initial triage assessment within **5 business days**, and coordinate a fix before public disclosure.

## Security Controls in BhoomiAI

BhoomiAI is built with defense-in-depth controls across authentication, document ingestion, rendering, and database access:

- **Revocable Sessions (`src/server/authService.ts`)**:
  - Production startup fails fast unless `SESSION_SECRET` is configured with at least 32 characters.
  - Sessions are HMAC-SHA256 signed tokens stored exclusively in `HttpOnly`, `Secure`, `SameSite=Strict` cookies (`bhoomi_session`) — never exposed to browser JavaScript.
  - Every authenticated request checks `users.isActive` and `users.tokenVersion` against PostgreSQL. Logout, password changes, user deactivation, and role updates immediately increment `tokenVersion` to invalidate outstanding cookies.
- **CSRF, CORS & Rate Limiting (`src/server/services/httpSecurity.ts`, `server.ts`)**:
  - State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) enforce `Origin`/`Referer` matching against the request host or `APP_URL`.
  - `/api/auth/login` enforces a per-IP + normalized-email failed-attempt limiter (5 failures per 15 minutes), alongside a global API limiter and `helmet` CSP headers.
- **Password & Bootstrap Protection (`src/server/services/authWorkflowService.ts`)**:
  - Local credentials use per-user 16-byte random salts with `crypto.scrypt` (`64`-byte key) and `crypto.timingSafeEqual`.
  - First-run administrator provisioning (`POST /api/auth/bootstrap-admin`) requires `BHOOMI_ADMIN_PASSCODE` and serializes concurrent requests with PostgreSQL `pg_advisory_xact_lock`.
- **Untrusted File Ingestion & OCR Sandboxing (`src/pipeline/fileValidator.ts`, `src/pipeline/preprocessor.ts`)**:
  - Uploaded files are capped at 15 MB and validated via magic-byte inspection (`file-type`); extension/MIME mismatches (e.g., renamed executables) are rejected.
  - DOCX uploads verify the presence of `word/document.xml` and enforce decompressed byte (50 MB), entry count (500), and compression-ratio zip-bomb guards.
  - PDF uploads enforce a 25-page maximum, and Ghostscript rasterization executes without shell interpolation using `-dSAFER`, execution timeouts, and output size limits.
- **Private Document Storage & Least-Privilege DB Access**:
  - Uploaded originals and processed PNGs are stored outside public web roots and streamed strictly through `requireAuth`-protected `GET /api/documents/:id/file` (`Cache-Control: private, no-store`).
  - Database schema migrations (`npm run db:migrate`) are separated from runtime queries (`BHOOMI_RUN_MIGRATIONS=false` by default) so the runtime role (`SQL_USER`) can run with DML-only privileges while DDL uses `SQL_ADMIN_USER`.
