import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { formatDbConnectionError } from './src/db/connectionError.ts';
import { pool } from './src/db/index.ts';
import { isStartupMigrationsEnabled, runDatabaseMigrations } from './src/db/migrate.ts';
import { validateGeminiVisionConfig } from './src/pipeline/geminiVisionOcr.ts';
import {
  ensureTessdataDownloaded,
  getConfiguredTessdataLanguages,
  inspectTessdataStatus,
  resolveTessdataDir,
} from './src/pipeline/tessdataManager.ts';
import { resolveSessionSecret } from './src/server/authService.ts';
import {
  isQueuePermissionError,
  startDocumentQueue,
  stopDocumentQueue,
  TableDocumentQueue,
  type DocumentQueueLike,
} from './src/server/queue/index.ts';
import { createApiRouter } from './src/server/routes.ts';
import { shutdownRateLimitStores } from './src/server/services/postgresRateLimitStore.ts';
import { getStorageProvider } from './src/storage/storageProvider.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isProduction = process.env['NODE_ENV'] === 'production';
const PORT = Number(process.env['PORT'] || 3000);

export function createHelmetMiddleware(prodMode: boolean) {
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
          "'self'",
          // Firebase Auth Google Sign-In popup helper scripts
          'https://apis.google.com',
          'https://accounts.google.com',
          'https://www.gstatic.com',
          // Dev-only relaxation: Vite dev HTML/React preamble may inject inline module scripts
          ...(!prodMode ? ["'unsafe-inline'"] : []),
        ],
        styleSrc: [
          "'self'",
          // Relaxation: required for Vite dev CSS injection (<style data-vite-dev-id>),
          // Tailwind/Recharts computed inline styles, and React style attributes
          "'unsafe-inline'",
          // Google Fonts stylesheets (IBM Plex Mono, Noto Sans Devanagari, Plus Jakarta Sans, Public Sans)
          'https://fonts.googleapis.com',
        ],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: [
          "'self'",
          'data:',
          // Relaxation: blob: URLs are used for authenticated document scan/processed image previews
          'blob:',
          'https://*.googleusercontent.com',
        ],
        connectSrc: [
          "'self'",
          // Firebase Auth & Google Sign-In token/identity endpoints
          'https://identitytoolkit.googleapis.com',
          'https://securetoken.googleapis.com',
          'https://apis.google.com',
          'https://www.googleapis.com',
          'https://*.firebaseapp.com',
          'https://*.googleapis.com',
        ],
        frameSrc: [
          "'self'",
          // Relaxation: blob: URLs are used for authenticated PDF previews in VerificationWorkspace
          'blob:',
          // Firebase Auth popup & Google Sign-In iframe endpoints
          'https://*.firebaseapp.com',
          'https://accounts.google.com',
        ],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        // Development only: allow embedding inside the Google AI Studio preview iframe.
        // Production blocks all framing with frame-ancestors 'none' and X-Frame-Options: DENY.
        frameAncestors: prodMode
          ? ["'none'"]
          : ["'self'", 'https://aistudio.google.com', 'https://*.googleusercontent.com'],
      },
    },
    // Relaxation: required so Firebase signInWithPopup can communicate back via window.opener
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    // Relaxation: disabled so Google Fonts and Firebase assets load without CORP headers
    crossOriginEmbedderPolicy: false,
    // Production: enforce X-Frame-Options: DENY. Development delegates to CSP frame-ancestors for the AI Studio preview iframe.
    frameguard: prodMode ? { action: 'deny' } : false,
  });
}

async function startServer() {
  if (isStartupMigrationsEnabled()) {
    console.log('[BhoomiAI] Applying database migrations on startup (BHOOMI_RUN_MIGRATIONS=true)...');
    await runDatabaseMigrations();
    console.log('[BhoomiAI] Database migrations applied.');
  }

  // Validate SESSION_SECRET in production (refuses startup if missing or < 32 chars)
  resolveSessionSecret();

  // Validate and initialize document object storage driver (local | gcs) — fails closed if misconfigured
  const storage = getStorageProvider();

  // Validate optional Gemini Vision model ID on startup; warns and disables vision tier on failure
  await validateGeminiVisionConfig();

  // Start pg-boss background document processing queue (primary).
  // When a least-privilege runtime DB user lacks CREATE privilege on the database (e.g. Cloud SQL
  // dev/managed roles), fall back cleanly to the Drizzle-managed public.document_jobs table queue.
  let queue: DocumentQueueLike | undefined;
  let tableQueue: TableDocumentQueue | null = null;
  try {
    const pgBossQueue = await startDocumentQueue({ storage });
    queue = pgBossQueue;
    console.log(
      `[BhoomiAI] Started pg-boss queue "${pgBossQueue.queueName}" (schema="${pgBossQueue.schema}", concurrency=${pgBossQueue.concurrency}, retryLimit=${pgBossQueue.retryLimit}).`,
    );
  } catch (err) {
    const detail = formatDbConnectionError(err) ?? (err instanceof Error ? err.message : String(err));
    if (isQueuePermissionError(err)) {
      try {
        tableQueue = new TableDocumentQueue({ storage });
        await tableQueue.start({ startWorker: true });
        queue = tableQueue;
        console.log(
          `[BhoomiAI] Started PostgreSQL table queue "${tableQueue.queueName}" (schema="${tableQueue.schema}.document_jobs", concurrency=${tableQueue.concurrency}, retryLimit=${tableQueue.retryLimit}) because SQL_USER cannot create schema "pgboss".`,
        );
      } catch (fallbackErr) {
        const fallbackDetail =
          formatDbConnectionError(fallbackErr) ??
          (fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr));
        if (isProduction) {
          throw new Error(
            `Failed to initialize background document queue in production (pg-boss: ${detail}; document_jobs fallback: ${fallbackDetail}).`,
          );
        }
        console.warn(
          `[BhoomiAI] Warning: Neither pg-boss (${detail}) nor document_jobs fallback (${fallbackDetail}) could start.`,
        );
      }
    } else if (isProduction) {
      throw new Error(
        `Failed to initialize pg-boss queue in production (${detail}). Ensure schema "pgboss" exists and SQL_USER has required privileges.`,
      );
    } else {
      console.warn(
        `[BhoomiAI] Warning: pg-boss queue failed to start (${detail}). Background upload jobs will fail until schema "pgboss" is created with DDL privileges and granted to SQL_USER.`,
      );
    }
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use(createHelmetMiddleware(isProduction));

  const allowedOrigins = new Set<string>([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);
  if (process.env['APP_URL']) {
    allowedOrigins.add(process.env['APP_URL'].replace(/\/$/, ''));
  }

  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow same-origin requests (no Origin header) or explicitly allowlisted origins
        if (!origin || allowedOrigins.has(origin.replace(/\/$/, ''))) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: false,
      allowedHeaders: ['Content-Type', 'Authorization'],
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    }),
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false }));

  // Mount REST API routes before Vite / static frontend
  app.use('/api', createApiRouter({ storage, queue }));

  // Structured JSON error handler for API routes
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const dbError = formatDbConnectionError(err);
    if (dbError) {
      console.error('Unhandled API database error:', dbError);
    } else {
      console.error('Unhandled API error:', err);
    }
    res.status(500).json({ error: 'An internal server error occurred.' });
  });

  if (!isProduction) {
    // HMR and dev WebSockets are intentionally disabled behind the managed reverse proxy.
    // Serve a lightweight /@vite/client shim before Vite middlewares so CSS injection works
    // without opening unreachable WebSocket connections or throwing unhandled rejections.
    const noWsViteClient = `
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return \`\${pathname}?\${queryToInject}\${search ? '&' + search.slice(1) : ''}\${hash || ''}\`;
}
export class ErrorOverlay extends HTMLElement {}
`.trim();

    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(noWsViteClient);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir =
      path.basename(__dirname) === 'dist-server'
        ? path.resolve(__dirname, '..', 'dist')
        : path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  if (!process.env['BHOOMI_ADMIN_PASSCODE']?.trim()) {
    console.warn(
      '[BhoomiAI] Warning: BHOOMI_ADMIN_PASSCODE is not set. First-run administrator bootstrap (POST /api/auth/bootstrap-admin) is disabled and will return 403 until configured.',
    );
  }

  // Resolve and verify Tesseract tessdata directory before accepting traffic
  const tessdataDir = resolveTessdataDir();
  const requiredLangs = getConfiguredTessdataLanguages();
  console.log(`[BhoomiAI] Tesseract tessdata directory: ${tessdataDir}`);
  try {
    await ensureTessdataDownloaded(requiredLangs, tessdataDir);
  } catch (err) {
    console.warn(
      '[BhoomiAI] Warning: Unable to prefetch Tesseract tessdata at startup:',
      err instanceof Error ? err.message : 'unknown error',
    );
  }
  const tessdataStatus = await inspectTessdataStatus(requiredLangs, tessdataDir);
  const langSummary = Object.entries(tessdataStatus.languages)
    .map(([lang, info]) => (info.available ? `${lang}=ok(${info.sizeBytes}B)` : `${lang}=MISSING`))
    .join(', ');
  if (tessdataStatus.allAvailable) {
    console.log(`[BhoomiAI] Tessdata ready: ${langSummary}`);
  } else {
    const message = `Missing Tesseract language data in ${tessdataDir}: ${tessdataStatus.missing.join(', ')} (${langSummary})`;
    if (isProduction) {
      throw new Error(message);
    }
    console.warn(`[BhoomiAI] Warning: ${message}`);
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`BhoomiAI server running on http://localhost:${PORT} (bound to 0.0.0.0:${PORT}, ${isProduction ? 'production' : 'development'})`);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[BhoomiAI] Received ${signal}; shutting down gracefully...`);
    try {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
      shutdownRateLimitStores();
      if (tableQueue) {
        await tableQueue.stop(10000);
      }
      await stopDocumentQueue(10000);
      await pool.end();
      console.log('[BhoomiAI] Shutdown complete.');
      process.exit(0);
    } catch (err) {
      const dbError = formatDbConnectionError(err);
      console.error('[BhoomiAI] Error during graceful shutdown:', dbError ?? err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

const isDirectRun = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  startServer().catch((error) => {
    console.error('Failed to start BhoomiAI server:', error);
    process.exit(1);
  });
}
