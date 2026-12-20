import express, { type Router } from 'express';
import { getStorageProvider, type StorageProvider } from '../storage/storageProvider.ts';
import type { DocumentQueueLike } from './queue/index.ts';
import { createAdminRouter } from './routes/admin.ts';
import { createAuthRouter } from './routes/auth.ts';
import { createDocsRouter } from './routes/docs.ts';
import { createDocumentsRouter } from './routes/documents.ts';
import { createHealthRouter } from './routes/health.ts';
import { createMlRouter } from './routes/ml.ts';
import { createRecordsRouter } from './routes/records.ts';
import { createSettingsRouter } from './routes/settings.ts';
import { createVerificationRouter } from './routes/verification.ts';
import {
  createApiGlobalRateLimiter,
  createCsrfOriginMiddleware,
} from './services/httpSecurity.ts';

export function createApiRouter(options?: {
  storage?: StorageProvider;
  queue?: DocumentQueueLike;
}): Router {
  const storage = options?.storage ?? getStorageProvider();
  const router = express.Router();

  router.use(createCsrfOriginMiddleware());
  router.use(createApiGlobalRateLimiter());

  router.use(createHealthRouter());
  router.use(createAuthRouter({ storage }));
  router.use(createDocumentsRouter({ storage, queue: options?.queue }));
  router.use(createRecordsRouter());
  router.use(createVerificationRouter());
  router.use(createAdminRouter());
  router.use(createSettingsRouter());
  router.use(createMlRouter());
  router.use(createDocsRouter());

  return router;
}
