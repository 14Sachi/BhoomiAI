import express, { type Router } from 'express';
import { requireAuth, requireRole } from '../authService.ts';
import { getOpenApiSpec } from '../openapi.ts';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderOpenApiHtml(spec: ReturnType<typeof getOpenApiSpec>): string {
  const rows: string[] = [];
  const paths = spec.paths ?? {};

  for (const [routePath, pathItem] of Object.entries(paths)) {
    if (!pathItem) continue;
    const methods = ['get', 'post', 'patch', 'put', 'delete'] as const;
    for (const method of methods) {
      const op = pathItem[method];
      if (!op) continue;
      const tags = (op.tags ?? []).join(', ');
      const auth = op.security && op.security.length > 0 ? 'Session / Bearer' : 'Public';
      rows.push(
        `<tr>
          <td><code>${escapeHtml(method.toUpperCase())}</code></td>
          <td><code>${escapeHtml(routePath)}</code></td>
          <td>${escapeHtml(tags)}</td>
          <td>${escapeHtml(auth)}</td>
          <td>${escapeHtml(op.summary ?? '')}</td>
        </tr>`,
      );
    }
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(spec.info.title)} — OpenAPI ${escapeHtml(spec.openapi)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0F1D2B; background: #F6F8F7; margin: 0; padding: 2rem; line-height: 1.5; }
    main { max-width: 1120px; margin: 0 auto; background: #FFFFFF; border: 1px solid #DCE3E0; border-radius: 8px; padding: 2rem; }
    h1 { margin: 0 0 0.5rem; font-size: 1.5rem; color: #14533C; }
    p { margin: 0 0 1.25rem; color: #4B5B6B; font-size: 0.95rem; }
    .meta { display: flex; gap: 1rem; flex-wrap: wrap; margin-bottom: 1.5rem; font-size: 0.85rem; }
    .meta a { color: #14533C; font-weight: 600; }
    table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
    th, td { text-align: left; padding: 0.65rem 0.75rem; border-bottom: 1px solid #E5EAE8; vertical-align: top; }
    th { background: #FAFBFB; color: #334155; font-weight: 600; }
    code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.82rem; background: #F1F5F9; padding: 0.12rem 0.35rem; border-radius: 4px; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(spec.info.title)}</h1>
    <p>${escapeHtml(spec.info.description ?? '')}</p>
    <div class="meta">
      <span>OpenAPI ${escapeHtml(spec.openapi)}</span>
      <span>Version ${escapeHtml(spec.info.version)}</span>
      <a href="/api/docs/openapi.json">Download Raw OpenAPI 3 JSON</a>
    </div>
    <table>
      <thead>
        <tr>
          <th>Method</th>
          <th>Path</th>
          <th>Tag</th>
          <th>Auth</th>
          <th>Summary</th>
        </tr>
      </thead>
      <tbody>
        ${rows.join('\n')}
      </tbody>
    </table>
  </main>
</body>
</html>`;
}

export function createDocsRouter(): Router {
  const router = express.Router();

  router.get(
    '/docs/openapi.json',
    requireAuth,
    requireRole('administrator'),
    (_req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(getOpenApiSpec());
    },
  );

  router.get(
    '/docs',
    requireAuth,
    requireRole('administrator'),
    (req, res) => {
      const spec = getOpenApiSpec();
      res.setHeader('Cache-Control', 'private, no-store');

      const wantsHtml =
        req.query.format === 'html' ||
        (req.query.format !== 'json' &&
          typeof req.headers.accept === 'string' &&
          req.headers.accept.includes('text/html') &&
          !req.headers.accept.includes('application/json'));

      if (wantsHtml) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(renderOpenApiHtml(spec));
        return;
      }

      res.json(spec);
    },
  );

  return router;
}
