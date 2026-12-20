import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { createHelmetMiddleware } from '../../server.ts';
import { APP_USER_AGENT } from '../pipeline/geminiVisionOcr.ts';

function getCspDirective(cspHeader: string | null, directiveName: string): string | null {
  if (!cspHeader) return null;
  const parts = cspHeader.split(';').map((part) => part.trim());
  return parts.find((part) => part === directiveName || part.startsWith(`${directiveName} `)) ?? null;
}

async function fetchHeadersForMode(prodMode: boolean): Promise<Headers> {
  const app = express();
  app.use(createHelmetMiddleware(prodMode));
  app.get('/ping', (_req, res) => {
    res.json({ ok: true });
  });

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${addr.port}/ping`);
    assert.equal(res.status, 200);
    return res.headers;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('createHelmetMiddleware sets frame-ancestors none and X-Frame-Options DENY in production', async () => {
  const headers = await fetchHeadersForMode(true);
  const frameAncestors = getCspDirective(headers.get('content-security-policy'), 'frame-ancestors');
  assert.equal(frameAncestors, "frame-ancestors 'none'");
  assert.equal(headers.get('x-frame-options'), 'DENY');
});

test('createHelmetMiddleware allows AI Studio preview embedding only in development', async () => {
  const headers = await fetchHeadersForMode(false);
  const frameAncestors = getCspDirective(headers.get('content-security-policy'), 'frame-ancestors');
  assert.equal(
    frameAncestors,
    "frame-ancestors 'self' https://aistudio.google.com https://*.googleusercontent.com",
  );
  assert.equal(headers.get('x-frame-options'), null);
});

test('Gemini Vision client uses neutral bhoomiai/<version> User-Agent header', () => {
  assert.match(APP_USER_AGENT, /^bhoomiai\/\d+\.\d+\.\d+/);
  assert.doesNotMatch(APP_USER_AGENT, /aistudio/i);
});
