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

- **Node.js 22.x** (`>=22.0.0 <23`) and **npm 10+**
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

The repository includes a multi-stage `Dockerfile` (`node:22-bookworm-slim` + `ghostscript`, running as non-root user `bhoomi` on port `3000`):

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

### Dataset Description

- **Corpus:** 36 synthetic Indian land-record documents in `tests/eval/` (fixed generator seed `20261220`, zero real personal data).
- **Quality mix:** 16 digital text files, 10 clean PNG scans, and 10 degraded PNG scans (skew, blur, faded ink, speckles, JPEG compression artifacts, and downscaling).
- **Script mix:** 18 English (Latin), 16 Hindi/Devanagari (including Devanagari numerals `०-९`), and 2 bilingual English+Devanagari records.
- **Split:** 24 `eval` / 12 `holdout` (deterministic split from seed `20261220`).
- **Fields:** All 13 `LAND_FIELD_ORDER` fields (`422` labeled non-null instances; `468` total slots).
- **Extractor integrity:** `src/pipeline/extractor.ts` was **not** tuned to this evaluation set.

### Mode Comparison

| Mode | Status | Micro P | Micro R | Micro F1 | Macro F1 | Exact (Labeled) | Norm (Labeled) | Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `local_only` | Ran | 89.7% | 80.3% | 84.8% | 84.7% | 79.4% | 80.3% | Local Tesseract/text path |
| `hybrid_tiered` | Ran | 89.7% | 80.3% | 84.8% | 84.7% | 79.4% | 80.3% | No vision model active; ran local path |
| `vision_first` | Skipped | — | — | — | — | — | — | `GEMINI_VISION_MODEL` is not set |

### Per-Field Performance (`local_only` & `hybrid_tiered`)

| Field | TP | FP | FN | TN | Precision | Recall | F1 | Exact Match | Norm Match |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ownerName` | 29 | 4 | 7 | 0 | 87.9% | 80.6% | 84.1% | 77.8% | 80.6% |
| `surveyNumber` | 27 | 4 | 8 | 1 | 87.1% | 77.1% | 81.8% | 77.1% | 77.1% |
| `khasraNumber` | 23 | 1 | 5 | 8 | 95.8% | 82.1% | 88.5% | 78.6% | 82.1% |
| `khataNumber` | 24 | 3 | 6 | 6 | 88.9% | 80.0% | 84.2% | 80.0% | 80.0% |
| `area` | 31 | 2 | 5 | 0 | 93.9% | 86.1% | 89.9% | 86.1% | 86.1% |
| `areaUnit` | 32 | 0 | 4 | 0 | 100.0% | 88.9% | 94.1% | 88.9% | 88.9% |
| `village` | 27 | 3 | 8 | 1 | 90.0% | 77.1% | 83.1% | 74.3% | 77.1% |
| `tehsil` | 25 | 4 | 8 | 3 | 86.2% | 75.8% | 80.6% | 75.8% | 75.8% |
| `district` | 30 | 3 | 6 | 0 | 90.9% | 83.3% | 87.0% | 83.3% | 83.3% |
| `landType` | 24 | 7 | 10 | 2 | 77.4% | 70.6% | 73.8% | 70.6% | 70.6% |
| `ownershipDetails` | 21 | 4 | 5 | 10 | 84.0% | 80.8% | 82.4% | 76.9% | 80.8% |
| `mutationNumber` | 24 | 1 | 5 | 7 | 96.0% | 82.8% | 88.9% | 82.8% | 82.8% |
| `registrationNumber` | 22 | 3 | 6 | 8 | 88.0% | 78.6% | 83.0% | 78.6% | 78.6% |
| **Micro Total** | **339** | **39** | **83** | **46** | **89.7%** | **80.3%** | **84.8%** | **79.4%** | **80.3%** |
| **Macro Average** | — | — | — | — | **89.7%** | **80.3%** | **84.7%** | **79.3%** | **80.3%** |

### Slice & Calibration Summary (`local_only`)

| Group | Slice | Docs | Mean OCR Conf | Micro F1 | Norm Match |
| --- | --- | ---: | ---: | ---: | ---: |
| Quality | `digital_text` | 16 | 96.0% | 96.2% | 93.7% |
| Quality | `clean_scan` | 10 | 92.4% | 96.8% | 96.8% |
| Quality | `degraded_scan` | 10 | 62.6% | 52.6% | 45.2% |
| Script | `latin` | 18 | 86.9% | 87.1% | 82.2% |
| Script | `devanagari` | 16 | 83.1% | 80.6% | 76.5% |
| Script | `bilingual` | 2 | 96.0% | 97.7% | 95.5% |
| Split | `eval` / `holdout` | 24 / 12 | 84.0% / 89.1% | 82.1% / 89.9% | 76.8% / 87.3% |

**Calibration (weighted ECE: 4.9 pp):** `high` tier (25 docs, mean pred `93.4%` vs observed `97.3%`, `-3.9 pp`); `medium` tier (4 docs, `77.5%` vs `69.2%`, `+8.3 pp`); `low` tier (7 docs, `24.6%` vs `18.1%`, `+6.6 pp`).

### Evaluation Limitations

- **Synthetic scans vs. real deeds:** PNG scans are rendered digitally with `sharp` + SVG (`DejaVu Sans` / `Noto Sans Devanagari`) and synthetic degradations; they do not model handwriting, crumpled shadows, rubber-stamp overlays, multi-page sale deeds, or real phone-camera distortion.
- **Vision tier skipped:** `vision_first` (and vision escalation inside `hybrid_tiered`) requires both `GEMINI_API_KEY` and `GEMINI_VISION_MODEL` to be configured and validated; without a vision model, `hybrid_tiered` falls back to the same local path as `local_only`.
- **Small sample size & duplicate context:** 36 documents (12 `holdout`) provide regression visibility rather than tight confidence intervals, and `validateLandRecord` is invoked with no existing database records so duplicate detection is not evaluated here.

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
