# BhoomiAI — Land Record Digitization & Validation

[![CI](https://github.com/OWNER/REPO/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/REPO/actions/workflows/ci.yml)

BhoomiAI is a land-record digitization and human-in-the-loop verification platform designed for Indian revenue extracts (Khatauni, Jamabandi, Form 7/12, and registered sale deeds) arriving as degraded scans, multi-page PDFs, DOCX files, and mixed English/Devanagari documents. Rather than trusting raw OCR or unverified LLM guesses, it validates file binaries against magic-byte and zip-bomb limits, restores degraded images deterministically, runs a hybrid Tesseract.js / optional Gemini Vision OCR router, scores completeness honestly (never inflating confidence when required parcel fields are missing or validation fails), and routes ambiguous or duplicate-risk records to revenue officers for side-by-side inspection and audited sign-off.

## Screenshots

| Sign In & First-Run Setup | Operations Dashboard |
| --- | --- |
| ![Sign In and First-Run Administrator Setup](docs/screenshots/auth.png) | ![Administrative Operations Dashboard](docs/screenshots/dashboard.png) |

### Human Verification Workspace
![Human Verification Workspace with source preview and editable fields](docs/screenshots/verification-workspace.png)

## 7-Stage Pipeline Architecture

Every uploaded document moves sequentially through `src/pipeline/orchestrator.ts` across seven deterministic and auditable stages:

```mermaid
flowchart LR
    U["1. Upload & Validation<br/>fileValidator.ts<br/>Magic bytes (file-type),<br/>DOCX zip-bomb & PDF page caps"]
    P["2. Preprocessing<br/>preprocessor.ts<br/>Sharp grayscale & Otsu binarization,<br/>Laplacian quality score, Ghostscript -dSAFER"]
    O["3. Hybrid OCR<br/>ocrEngine.ts<br/>Tesseract.js (eng + hin)<br/>+ optional startup-validated Gemini Vision"]
    E["4. Extraction & ML<br/>extractor.ts + localMlEngine.ts<br/>Bilingual English/Devanagari parser,<br/>Devanagari numeral normalization, TF-IDF Naive Bayes"]
    V["5. Validation & Duplicates<br/>validator.ts<br/>Required fields, area unit/bounds,<br/>survey regex, cross-record duplicate scoring"]
    R["6. Confidence Routing<br/>confidenceRouter.ts<br/>Penalize missing fields; cap medium/low;<br/>Auto-Processed vs Human Queue (never auto-verified)"]
    S["7. Persistence<br/>orchestrator.ts + StorageProvider<br/>PostgreSQL (Drizzle ORM) +<br/>private Local/GCS object storage"]

    U --> P --> O --> E --> V --> R --> S
```

## Tech Stack & Rationale

| Layer | Technology | Rationale |
| --- | --- | --- |
| **Frontend** | React 19, Vite 8 (Rolldown), Tailwind CSS v4, React Router v7, Recharts | Route-level `React.lazy` splitting + dedicated `recharts` and `firebase` vendor chunks keep the initial JS bundle small (`~139 KB` gzipped) while supporting bilingual Noto Sans Devanagari typography and fast side-by-side verification. |
| **API Server** | Express 4, TypeScript (`tsx`), Zod, Multer, Helmet, `express-rate-limit` | Modular routers (`src/server/routes/*`) backed by service and repository layers enforce strict request validation, CSP/CORS, CSRF `Origin`/`Referer` checks, and IP+email login rate limiting. |
| **Database & ORM** | PostgreSQL 16 + Drizzle ORM (`pg`, `drizzle-kit`) | Relational integrity across 9 tables (`users`, `documents`, `ocr_results`, `land_records`, `extracted_fields`, `validation_results`, `verification_history`, `audit_logs`, `system_settings`) plus `pg_advisory_xact_lock` for safe first-admin bootstrap. |
| **OCR & File Processing** | `tesseract.js` (`eng` + `hin`), `sharp`, Ghostscript (`gs`), `pdfjs-dist`, `mammoth`, `jszip`, `file-type`, optional `@google/genai` | Runs fully offline by default using local Tesseract + deterministic image restoration, with optional startup-validated `GEMINI_VISION_MODEL` escalation for low-confidence/degraded scans. |
| **Auth & Storage** | HMAC-SHA256 `HttpOnly` cookies (`tokenVersion`), Firebase Auth (optional Google Sign-In), `@google-cloud/storage` / Local disk | Keeps credentials and document scans private behind authenticated routes (`/api/documents/:id/file`) with immediate server-side session revocation. |
| **Testing** | Node `--test`, `supertest`, `@electric-sql/pglite` | Runs full HTTP, RBAC, upload-validation, and advisory-lock integration suites against an embedded WebAssembly PostgreSQL instance in CI with zero external DB setup. |

## Prerequisites

- **Node.js 24.x** (`>=24.12.0 <25`) and **npm 10+**
- **PostgreSQL 16+** (or Docker / Cloud SQL PostgreSQL)
- **Ghostscript (`gs`)** *(optional for runtime, required for `npm test` and 300-DPI scanned PDF rasterization)*

## Local Setup

1. **Clone and install dependencies**
   ```bash
   git clone <your-repo-url>
   cd bhoomiai
   npm ci
   ```

2. **Configure environment variables**
   ```bash
   cp .env.example .env
   ```
   Edit `.env` to point `SQL_HOST`, `SQL_PORT`, `SQL_DB_NAME`, `SQL_USER`, and `SQL_PASSWORD` at your PostgreSQL instance, and set `BHOOMI_ADMIN_PASSCODE`. Generate a stable `SESSION_SECRET` (`>= 32` chars) to keep sessions valid across restarts and deployments:
   - **Bash / macOS / Linux**:
     ```bash
     echo "SESSION_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" >> .env
     ```
   - **PowerShell (Windows)**:
     ```powershell
     "SESSION_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" | Add-Content .env
     ```
   For production (`NODE_ENV=production`), `SESSION_SECRET`, `FIREBASE_PROJECT_ID` (or `VITE_FIREBASE_PROJECT_ID`), and `STORAGE_DRIVER=local` (or `gcs` with `GCS_BUCKET`) are required. See the [Environment Variables](#environment-variables) table below.

3. **Run database migrations and fetch OCR language data**
   Ensure the database user configured in `SQL_ADMIN_USER` (or `SQL_USER` if `SQL_ADMIN_USER` is omitted) has DDL/schema-creation privileges on `SQL_DB_NAME`, then run:
   ```bash
   npm run db:migrate
   npm run prepare-tessdata
   ```

4. **Start the application**
   - **Development** (Express API + Vite middleware on `http://localhost:3000`):
     ```bash
     npm run dev
     ```
   - **Production build & start**:
     ```bash
     npm run build
     NODE_ENV=production STORAGE_DRIVER=local FIREBASE_PROJECT_ID="your-project-id" SESSION_SECRET="replace-with-at-least-32-random-characters" npm start
     ```

5. **Claim the initial Administrator account**
   Open `http://localhost:3000` in your browser and complete **First-Run Administrator Setup** using the passcode configured in `BHOOMI_ADMIN_PASSCODE`. Once signed in, you can load starter bilingual records from the UI (`Upload Documents -> Load Sample Batch`) or upload PDF, DOCX, TXT, PNG, JPEG, TIFF, BMP, or WEBP land records.

## Docker Setup

The repository includes a multi-stage `Dockerfile` (`node:24-bookworm-slim` + `ghostscript`, `prepare-tessdata` at build time, non-root user `bhoomi`, `HEALTHCHECK` on `/api/health`, port `3000`):

```bash
docker build -t bhoomiai .
```

If using Firebase Google Sign-In in production builds, pass your public `VITE_FIREBASE_*` build arguments at build time:

```bash
docker build \
  --build-arg VITE_FIREBASE_API_KEY="..." \
  --build-arg VITE_FIREBASE_AUTH_DOMAIN="..." \
  --build-arg VITE_FIREBASE_PROJECT_ID="..." \
  --build-arg VITE_FIREBASE_APP_ID="..." \
  -t bhoomiai .
```

Run the container against an accessible PostgreSQL database (optionally enabling `BHOOMI_RUN_MIGRATIONS=true` on initial rollout):

```bash
docker run --rm -p 3000:3000 \
  -e NODE_ENV=production \
  -e APP_URL="http://localhost:3000" \
  -e SESSION_SECRET="replace-with-at-least-32-random-characters" \
  -e FIREBASE_PROJECT_ID="your-firebase-project-id" \
  -e STORAGE_DRIVER="local" \
  -e BHOOMI_ADMIN_PASSCODE="your-initial-setup-passcode" \
  -e BHOOMI_RUN_MIGRATIONS="true" \
  -e SQL_HOST="host.docker.internal" \
  -e SQL_PORT="5432" \
  -e SQL_DB_NAME="bhoomi" \
  -e SQL_USER="postgres" \
  -e SQL_PASSWORD="your-db-password" \
  bhoomiai
```

## Optional Local OCR Sidecar (`PaddleOCR-VL-1.6`)

Because OCR noise accounts for **74.0%** of end-to-end field errors on the 54-document synthetic corpus (77 of 104 errors), BhoomiAI supports an optional local FastAPI sidecar running `PaddlePaddle/PaddleOCR-VL-1.6` (`services/ocr-sidecar/`). **Tesseract stays the default first tier and universal fallback** — if the sidecar is unconfigured or stops, uploads complete via Tesseract and record `local_vlm_unavailable` in `ocrFailureReason`.

- **Windows (PowerShell):**
  ```powershell
  cd services/ocr-sidecar
  python -m venv .venv
  .\.venv\Scripts\Activate.ps1
  pip install -r requirements.txt
  uvicorn main:app --host 127.0.0.1 --port 8001
  ```
- **Docker (CPU or GPU):**
  ```bash
  docker build -t bhoomi-ocr-sidecar services/ocr-sidecar
  docker run --rm -p 8001:8001 bhoomi-ocr-sidecar          # CPU
  docker run --rm --gpus all -p 8001:8001 bhoomi-ocr-sidecar # NVIDIA GPU
  ```
- **Enable in BhoomiAI:** set `OCR_SIDECAR_URL=http://127.0.0.1:8001` (and optionally `OCR_TIER_ORDER=tesseract,local_vlm,vision`) in `.env`. Sidecar status is exposed under `ocrSidecar` in `GET /api/health`.
- **Measured seconds/page:** PyTorch, `transformers`, Docker, GPU hardware, and `PaddleOCR-VL-1.6` weights are **not** available in the build sandbox, so real-model seconds/page is not pre-filled here. Measure it on your host with:
  ```bash
  OCR_SIDECAR_URL=http://127.0.0.1:8001 npm run eval
  ```
See [services/ocr-sidecar/README.md](services/ocr-sidecar/README.md) for authentication, memory requirements, and API details.

## Verification & Test Commands

```bash
npm run lint                       # Type-check with tsc --noEmit
npm test                           # Run pipeline + supertest/PGlite RBAC integration suites
npm run build                      # Build production Vite bundle into dist/
npm run eval                       # Run deterministic 36-doc synthetic eval suite -> docs/eval-results.md
npm audit --omit=dev --audit-level=high  # Audit production dependencies
```

## Environment Variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SQL_HOST` | Yes (runtime) | — | PostgreSQL host used by `src/db/index.ts` and migrations. |
| `SQL_PORT` | No | `5432` | PostgreSQL port used by `src/db/migrate.ts`. |
| `SQL_DB_NAME` | Yes (runtime) | — | Target PostgreSQL database name. |
| `SQL_USER` | Yes (runtime) | — | Runtime database user (can be DML-only). |
| `SQL_PASSWORD` | Yes (runtime) | — | Runtime database password. |
| `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` | Migration only | Falls back to `SQL_USER` / `SQL_PASSWORD` | Elevated DDL credentials for `npm run db:migrate`. |
| `DATABASE_URL` | Optional (migrations) | — | Alternative Postgres connection URI accepted by `src/db/migrate.ts`. |
| `BHOOMI_RUN_MIGRATIONS` | No | `false` | Set `"true"` to run `./drizzle` migrations before server startup. |
| `SESSION_SECRET` | **Yes in production** | Persisted `.data/dev-session-secret` | HMAC-SHA256 signing key (`>= 32` chars); persisted locally in dev (mode `0600`) when unset; server refuses prod startup if missing/short. |
| `BHOOMI_ADMIN_PASSCODE` | For first-run admin setup | `""` | Shared secret required by `POST /api/auth/bootstrap-admin`. |
| `APP_URL` | Production recommended | `http://localhost:3000` | Allowed origin for CORS and CSRF `Origin`/`Referer` verification. |
| `PORT` | No | `3000` | HTTP listen port in `server.ts`. |
| `NODE_ENV` | No | `development` | Enables `production` static serving (`dist/`) and strict `SESSION_SECRET` enforcement. |
| `STORAGE_DRIVER` | No | `local` | Object storage backend: `local` or `gcs`. |
| `LOCAL_STORAGE_DIR` | No | `./uploads` | Root directory when `STORAGE_DRIVER=local`. |
| `GCS_BUCKET` | When `STORAGE_DRIVER=gcs` | — | Private Google Cloud Storage bucket name (fails closed if unset). |
| `GCS_KEY_PREFIX` | No | `""` | Optional key prefix inside `GCS_BUCKET`. |
| `GCP_PROJECT_ID` | No | `""` | Optional GCP project override for GCS client (`falls back to FIREBASE_PROJECT_ID`). |
| `FIREBASE_PROJECT_ID` | **Yes in production** (or `VITE_FIREBASE_PROJECT_ID`) | `""` | Firebase Admin SDK project ID validated on production startup in `src/lib/firebase-admin.ts`. |
| `VITE_FIREBASE_*` | Optional (Google Sign-In UI) | `""` | Firebase Web SDK config exposed to the Vite frontend bundle. |
| `GEMINI_API_KEY` | Optional | `""` | API key for Gemini Vision OCR escalation tier. |
| `GEMINI_VISION_MODEL` | Optional | `""` | Model ID (e.g. `gemini-2.5-flash`) validated at startup; falls back to local-only OCR on failure. |
| `OCR_SIDECAR_URL` | Optional | `""` | Base URL for the optional local PaddleOCR-VL-1.6 FastAPI sidecar (e.g. `http://127.0.0.1:8001`). When unset or unreachable, uploads fall back to Tesseract. |
| `OCR_TIER_ORDER` | No | `tesseract,local_vlm,vision` | Comma-separated OCR tier order used by `hybrid_tiered` routing. |
| `OCR_SIDECAR_TIMEOUT_MS` | No | `60000` | Per-request timeout (ms) when calling `POST /ocr` on the local VLM sidecar. |
| `OCR_SIDECAR_RETRIES` | No | `2` | Retry count with exponential backoff on transient sidecar failures (network / 5xx / 429). |
| `OCR_SIDECAR_API_KEY` | Optional | `""` | Shared secret sent as `X-Sidecar-Key` when the sidecar enables header authentication. |
| `DISABLE_HMR` | No | `false` | Disables Vite HMR/file watching in headless/proxied dev environments. |

## Role & Permission Matrix

| Capability / API Endpoint | Unauthenticated | `reviewer` | `officer` | `administrator` |
| --- | :---: | :---: | :---: | :---: |
| `GET /api/health`, `GET /api/auth/status` | Allow | Allow | Allow | Allow |
| `POST /api/auth/bootstrap-admin`, `/login`, `/google` | Allow* | Allow* | Allow* | Allow* |
| `GET /api/auth/me`, `POST /api/auth/change-password`, `/logout` | `401` | Allow | Allow | Allow |
| `GET /api/dashboard`, `/records`, `/records/:id`, `/documents`, `/documents/:id/file`, `/verification/queue`, `/settings`, `/ml/status` | `401` | Allow | Allow | Allow |
| `GET /api/audit-logs` | `401` | Scoped** | Scoped** | Full log |
| `PATCH /api/records/:id` (edit fields) & `POST /api/records/:id/verify` (verify/reject) | `401` | Allow | Allow | Allow |
| `POST /api/documents/upload` & `POST /api/documents/load-samples` | `401` | `403` | Allow | Allow |
| `GET/POST/PATCH /api/users` (user provisioning & deactivation) | `401` | `403` | `403` | Allow |
| `PATCH /api/settings`, `POST /api/ml/retrain`, `GET /api/ml/export-dataset` | `401` | `403` | `403` | Allow |

*\* Bootstrap is locked after the first administrator exists and requires `BHOOMI_ADMIN_PASSCODE`; Google Sign-In requires a pre-provisioned/verified active account.*  
*\*\* Non-administrators cannot read administrator-management audit events (user provisioning, role updates, settings/ML admin mutations).*

## Security Model

- **Session Cookies & Immediate Revocation**: Authentication issues HMAC-SHA256 tokens in `HttpOnly`, `SameSite=Strict` cookies (`bhoomi_session`), preventing JS token theft. The `Secure` attribute is always enabled in production and on HTTPS requests (honoring `trust proxy`), and omitted only for non-production plain HTTP requests. Middleware validates `users.isActive` and `users.tokenVersion` on every request; logging out, changing passwords, deactivating an account, or changing a role increments `tokenVersion`.
- **CSRF, CSP & Rate Limiting**: Mutating routes validate `Origin`/`Referer` headers when cookies are present, CORS rejects unallowlisted origins, `helmet` enforces strict CSP directives (`object-src 'none'`), and `/api/auth/login` limits brute-force attempts to 5 failed logins per 15 minutes per IP + email.
- **Upload & Parser Sandboxing**: Uploaded files undergo magic-byte inspection (`file-type`), ZIP entry/decompression/ratio checks for `.docx` (`word/document.xml` required, max 50 MB / 500 entries), a 25-page PDF ceiling, and argument-safe Ghostscript `-dSAFER` execution with timeouts and output byte limits.
- **Private Storage & Least-Privilege DB**: Original and processed images are never exposed statically; they stream exclusively through authenticated `/api/documents/:id/file` with `Cache-Control: private, no-store`. See [SECURITY.md](SECURITY.md) for reporting guidelines and full details.

## Evaluation Results

Full deterministic evaluation output is committed in [docs/eval-results.md](docs/eval-results.md) and regenerated via `npm run eval` (`scripts/eval.ts`). No timestamps or wall-clock runtimes are embedded in the report.

### Dataset Description (Synthetic Only)

- **Corpus:** **54 synthetic Indian land-record documents** in `tests/eval/` (fixed generator seed `20261220`, manifest `v1.1.0`, **synthetic data only — zero real personal data**). Exact source strings are stored in `tests/eval/reference-text/` to isolate OCR errors from extraction errors.
- **Document kinds:** 41 `land_record_extract`, 13 `sale_deed`.
- **Layout mix:** 36 standard labeled extracts, 5 English narrative sale deeds, 5 Hindi narrative deeds, 4 multi-label-per-line sheets (spaces/tabs), and 4 stamp-paper header noise pages.
- **Quality mix:** 26 digital text files, 14 clean PNG scans, and 14 degraded PNG scans (skew, blur, faded ink, speckles, JPEG compression artifacts, and downscaling).
- **Script mix:** 28 English (Latin), 23 Hindi/Devanagari (including Devanagari numerals `०-९`), and 3 bilingual English+Devanagari records.
- **Split:** 36 `eval` / 18 `holdout` (assigned deterministically from fixed seeds).
- **Fields:** All 13 `LAND_FIELD_ORDER` fields (`587` labeled non-null instances; `702` total slots), plus supplementary sale-deed `buyerName` / `ownerRelation` reporting.
- **Extractor integrity:** `src/pipeline/extractor.ts` was **not** modified for this evaluation.

### Separated Error Metrics (`tesseract`)

| Stage | Metric | Value | Detail |
| --- | --- | ---: | --- |
| **1. OCR Error Rate** | CER / WER | 5.9% / 11.9% | 1,135/19,329 char edits; 325/2,740 word edits |
| **2. Extraction Error Rate** (Oracle / Perfect OCR) | Field Err (`1 − Norm`) | 4.6% | Micro F1: 96.6% (560/587 labeled; 27 errors) |
| **3. End-to-End Error Rate** (OCR + Extraction) | Field Err (`1 − Norm`) | 17.7% | Micro F1: 86.1%, Macro F1: 85.7% (483/587 labeled; 104 errors) |
| **OCR-Induced Drop** (E2E − Extraction) | Added Field Err | +13.1 pp | **77 / 104 (74.0%)** of E2E errors are OCR-induced |

*(By document kind: `land_record_extract` `18.9%` E2E vs `3.4%` oracle (`+15.5 pp`); `sale_deed` `12.6%` E2E vs `9.9%` oracle (`+2.7 pp`). By quality: `degraded_scan` `49.1%` E2E vs `1.9%` oracle; `clean_scan` `3.1%` vs `1.9%`; `digital_text` `7.8%` vs `7.8%`. Full breakdowns and calibration tables are in [docs/eval-results.md](docs/eval-results.md).)*

### Synthetic Dataset Limitations

- **Synthetic vs. real-world documents:** All 54 evaluation documents are **synthetic** (generated with fake names, identifiers, and addresses; zero real personal data). PNG scans are rendered digitally with `sharp` + SVG (`DejaVu Sans` / `Noto Sans Devanagari`) and synthetic degradations. They do not capture handwriting, crumpled paper shadows, inked rubber-stamp overlays, multi-page PDF deeds, faded thermal receipts, skew > 3°, or real mobile-camera perspective distortion.
- **Optional tiers skipped when unconfigured:** `local_vlm` requires a running `OCR_SIDECAR_URL` reporting `ready`; `vision` requires both `GEMINI_API_KEY` and `GEMINI_VISION_MODEL` to be configured and validated.
- **Small sample size & duplicate context:** 54 documents (18 `holdout`) provide regression visibility and layout-level diagnostics rather than narrow confidence intervals, and `validateLandRecord` is invoked with no existing database records so duplicate detection is not evaluated here.

## Known Limitations

- **Ghostscript Dependency for Image-Only PDFs**: Text-layer PDFs extract via `pdfjs-dist`, whereas rasterizing scanned image-only PDFs at 300 DPI requires the external `gs` binary to be installed on `PATH` (included automatically in the Docker image and CI workflow).
- **Local Runtime DB Config**: Runtime database connections (`src/db/index.ts`) read `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME`; `DATABASE_URL` is currently used only by `src/db/migrate.ts`.
- **Single-Process Queue Worker**: By default, `pg-boss` background workers run inside the same Node.js process as the HTTP server (`QUEUE_CONCURRENCY`, default `2`, schema `pgboss`, 3 retries with exponential backoff). High-throughput deployments can run dedicated worker replicas against the same PostgreSQL queue schema.
- **CI Status Badge Slug**: Update `OWNER/REPO` in the CI badge URL at the top of this README to match your GitHub repository path.

## Troubleshooting

- **Signed out after restarting the server**:
  - In development without `SESSION_SECRET`, BhoomiAI persists a 32-byte key in `.data/dev-session-secret` (mode `0600`) so restarts keep existing sessions valid. If that file is deleted or recreated, previous cookies fail verification and the sign-in screen shows *"Your session has ended. Please sign in again."*
  - For a permanent key across machines or container rebuilds, set `SESSION_SECRET` (`>= 32` chars) in `.env` using the one-liner in [Local Setup](#local-setup).
  - Note: in production (`NODE_ENV=production`), the server refuses to start without `SESSION_SECRET` (`>= 32` chars).
- **`localhost` vs. LAN IP (e.g. `http://192.168.x.x:3000`)**:
  - Cookies are scoped per host, so signing in at `http://localhost:3000` does not sign you in at `http://127.0.0.1:3000` or your LAN IP.
  - In development, plain HTTP requests omit the `Secure` cookie attribute so both `localhost` and LAN IPs can store the session cookie while keeping `HttpOnly` and `SameSite=Strict`. Over HTTPS (or behind a trusted proxy forwarding `X-Forwarded-Proto: https`) and in production, `Secure` is always enabled.
  - Also ensure `APP_URL` matches the origin you open in the browser so CSRF `Origin`/`Referer` checks pass on `POST`/`PATCH`/`DELETE` requests.
- **What `GET /api/auth/status` returns in each state**:
  - **Fresh database (no users yet)**: `{ "hasUsers": false, "hasAdmin": false, "envAdminPasscodeConfigured": true|false }` — UI shows the **First-Run Administrator Setup** form.
  - **Users exist, no administrator**: `{ "hasUsers": true, "hasAdmin": false }` — UI allows first-run administrator setup only when `hasAdmin` is `false`.
  - **Administrator already exists (normal / signed-out after restart)**: `{ "hasUsers": true, "hasAdmin": true }` — UI hides the create-administrator form and shows the operator sign-in screen (with *"Your session has ended. Please sign in again."* if `/api/auth/me` returned `401`).
  - **Request failed / database unreachable**: `/api/auth/status` returns HTTP `500`; the UI does **not** assume an administrator is missing and keeps the create-administrator form hidden.

## Roadmap

- ~~Wire `pg-boss` background workers for asynchronous multi-file ingestion with live per-stage status polling on `/history`.~~ *(Implemented: `POST /api/documents/upload` returns `202`, `GET /api/documents/:id/status` reports per-stage progress, and `/upload` + `/history` poll with backoff.)*
- Split `pg-boss` workers into an optional standalone worker entrypoint for horizontal OCR scaling.
- Add page-by-page selector thumbnails for multi-page PDF records inside `VerificationWorkspacePage`.
- Expand CI with automated Playwright browser smoke tests against a live ephemeral server.
- Add CSV/GeoJSON export options alongside existing JSONL fine-tuning dataset exports.

## License

Released under the [MIT License](LICENSE).
