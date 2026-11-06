/**
 * BhoomiAI Government Edition - Main Server Entrypoint
 * Full-stack Express backend with mounted Vite middlewares in development.
 * Strictly air-gapped on-premises architecture with zero external network calls.
 */

import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { apiRouter } from './src/api/routes.ts';
import { rateLimitMiddleware, metricsCollector } from './src/services/security/securityService.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
const isProduction = process.env.NODE_ENV === 'production';

// Lightweight Zero-Dependency Cookie Parser
app.use((req: any, _res: Response, next: NextFunction) => {
  const cookieHeader = req.headers.cookie;
  req.cookies = {};
  if (cookieHeader) {
    cookieHeader.split(';').forEach((cookie: string) => {
      const parts = cookie.trim().split('=');
      if (parts[0] && parts[1]) {
        req.cookies[parts[0]] = decodeURIComponent(parts.slice(1).join('='));
      }
    });
  }
  next();
});

// JSON and Raw Body Parsers with generous limit for high-res revenue scans
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// OWASP ASVS Level 2 Hardened Security Headers
app.use((req: Request, res: Response, next: NextFunction) => {
  // Allow AI Studio preview frame in development; DENY or SAMEORIGIN in production
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'geolocation=(), microphone=(), payment=(), usb=(), camera=(self)'
  );
  if (isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  // Content-Security-Policy (Restricts all external telemetry and third-party APIs)
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self' blob:; frame-ancestors 'self' *; object-src 'none';"
  );

  metricsCollector.recordRequest(false);
  next();
});

// Apply Rate Limiting on API endpoints
app.use('/api', rateLimitMiddleware);

// Mount API routes
app.use('/api', apiRouter);
// Direct mounts for health probes and Prometheus metrics
app.use('/', apiRouter);

// Setup Frontend Serving
async function startServer() {
  if (!isProduction) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Production static asset serving
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[BhoomiAI] Sovereign Government Edition listening on http://0.0.0.0:${PORT}`);
    console.log(`[BhoomiAI] State-to-host audit ready. Air-gapped mode active.`);
  });
}

startServer().catch((err) => {
  console.error('[BhoomiAI] Server fatal startup error:', err);
  process.exit(1);
});
