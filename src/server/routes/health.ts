import express, { type Router } from 'express';
import { formatDbErrorMessage } from '../../db/connectionError.ts';
import { checkOllamaHealth } from '../../pipeline/llmExtractor.ts';
import { checkLocalVlmHealth } from '../../pipeline/localVlmClient.ts';
import { inspectTessdataStatus } from '../../pipeline/tessdataManager.ts';
import { checkDatabaseHealth } from '../repositories/authRepository.ts';

function formatPublicTessdataStatus(status: Awaited<ReturnType<typeof inspectTessdataStatus>>) {
  const languages: Record<string, { available: boolean; sizeBytes: number }> = {};
  for (const [lang, info] of Object.entries(status.languages)) {
    languages[lang] = {
      available: info.available,
      sizeBytes: info.sizeBytes,
    };
  }
  return {
    allAvailable: status.allAvailable,
    missing: status.missing,
    languages,
  };
}

export function createHealthRouter(): Router {
  const router = express.Router();

  router.get('/health', async (_req, res) => {
    const [tessdataStatus, ocrSidecar, ollama] = await Promise.all([
      inspectTessdataStatus(),
      checkLocalVlmHealth(),
      checkOllamaHealth(),
    ]);
    const tessdata = formatPublicTessdataStatus(tessdataStatus);
    try {
      await checkDatabaseHealth();
      res.json({
        status: tessdata.allAvailable ? 'connected' : 'degraded',
        database: 'postgresql',
        tessdata,
        ocrSidecar,
        ollama,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      console.error('Health check failed:', formatDbErrorMessage(error));
      res.status(503).json({
        status: 'degraded',
        database: 'unreachable',
        tessdata,
        ocrSidecar,
        ollama,
        timestamp: new Date().toISOString(),
      });
    }
  });

  return router;
}
