import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { createServer as createViteServer } from 'vite';
import { isStartupMigrationsEnabled, runDatabaseMigrations } from './src/db/migrate.ts';
import { validateGeminiVisionConfig } from './src/pipeline/geminiVisionOcr.ts';
import { ensureTessdataDownloaded } from './src/pipeline/tessdataManager.ts';
import { resolveSessionSecret } from './src/server/authService.ts';
import { createApiRouter } from './src/server/routes.ts';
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
        // Relaxation: allow embedding inside Google AI Studio preview frame while blocking arbitrary origins
        frameAncestors: ["'self'", 'https://aistudio.google.com', 'https://*.googleusercontent.com'],
      },
    },
    // Relaxation: required so Firebase signInWithPopup can communicate back via window.opener
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    // Relaxation: disabled so Google Fonts and Firebase assets load without CORP headers
    crossOriginEmbedderPolicy: false,
    // Relaxation: delegated to CSP frame-ancestors above so AI Studio preview iframe works
    frameguard: false,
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
  app.use('/api', createApiRouter({ storage }));

  // Structured JSON error handler for API routes
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled API error:', err);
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
    const distDir = path.resolve(__dirname, 'dist');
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

  // Download tessdata at startup into gitignored uploads/tessdata cache
  void ensureTessdataDownloaded().catch((err) => {
    console.warn(
      '[BhoomiAI] Warning: Unable to prefetch Tesseract tessdata at startup:',
      err instanceof Error ? err.message : 'unknown error',
    );
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`BhoomiAI server running on http://0.0.0.0:${PORT} (${isProduction ? 'production' : 'development'})`);
  });
}

const isDirectRun = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  startServer().catch((error) => {
    console.error('Failed to start BhoomiAI server:', error);
    process.exit(1);
  });
}
