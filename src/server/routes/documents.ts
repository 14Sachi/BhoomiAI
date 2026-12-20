import '../zodSetup.ts';
import express, { type Router } from 'express';
import multer from 'multer';
import { MAX_UPLOAD_SIZE_BYTES } from '../../pipeline/fileValidator.ts';
import { normalizeDocumentKindHint } from '../../pipeline/documentKind.ts';
import type { StorageProvider } from '../../storage/storageProvider.ts';
import { requireAuth, requireRole, type AuthRequest } from '../authService.ts';
import type { DocumentQueueLike } from '../queue/index.ts';
import {
  getDocumentStatus,
  getFormattedDocumentHistory,
  openProtectedDocumentStream,
  processUploadedDocumentBatch,
  rerunFailedDocumentOcr,
  runSampleDocumentIntake,
} from '../services/documentService.ts';
import { z } from '../zodSetup.ts';

export const documentsQuerySchema = z.object({
  search: z.string().optional(),
  status: z.string().optional(),
  documentType: z.string().optional(),
  sortBy: z.enum(['createdAt', 'originalFilename', 'fileSizeBytes']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_SIZE_BYTES,
    files: 5,
  },
});

export function createDocumentsRouter(options: {
  storage: StorageProvider;
  queue?: DocumentQueueLike;
}): Router {
  const router = express.Router();

  router.post(
    '/documents/upload',
    requireAuth,
    requireRole('administrator', 'officer'),
    (req, res, next) => {
      upload.array('files', 5)(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err.message || 'File upload failed.' });
          return;
        }
        next();
      });
    },
    async (req: AuthRequest, res) => {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Please select at least one supported document to upload.' });
        return;
      }

      const rawLang = typeof req.body?.languageHint === 'string' ? req.body.languageHint : 'eng+hin';
      const languageHint: 'eng' | 'hin' | 'eng+hin' =
        rawLang === 'eng' || rawLang === 'hin' || rawLang === 'eng+hin' ? rawLang : 'eng+hin';
      const documentKindHint = normalizeDocumentKindHint(req.body?.documentKind);

      const { anyAccepted, firstError, documentIds, results } = await processUploadedDocumentBatch({
        files,
        languageHint,
        documentKindHint,
        userId: req.authUser!.id,
        actorLabel: `${req.authUser!.fullName} (${req.authUser!.role})`,
        storage: options.storage,
        queue: options.queue,
      });

      res.status(anyAccepted ? 202 : 400).json({
        ...(anyAccepted ? { documentIds } : { error: firstError || 'Uploaded file failed validation.' }),
        results,
      });
    },
  );

  router.post(
    '/documents/load-samples',
    requireAuth,
    requireRole('administrator', 'officer'),
    async (req: AuthRequest, res) => {
      try {
        const processed = await runSampleDocumentIntake({
          userId: req.authUser!.id,
          actorLabel: `${req.authUser!.fullName} (${req.authUser!.role})`,
          storage: options.storage,
        });
        res.status(201).json({
          count: processed.length,
          results: processed,
        });
      } catch (error) {
        console.error('Sample batch processing failed:', error);
        res.status(500).json({ error: 'Failed to process sample land-record batch.' });
      }
    },
  );

  router.get('/documents', requireAuth, async (req: AuthRequest, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
      const documentType =
        typeof req.query.documentType === 'string' ? req.query.documentType.trim() : 'all';
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'createdAt';
      const sortDir = req.query.sortDir === 'asc' ? 'asc' : 'desc';
      const page = Math.max(1, Number(req.query.page) || 1);
      const pageSize = Math.min(50, Math.max(1, Number(req.query.pageSize) || 20));

      const result = await getFormattedDocumentHistory({
        search,
        status,
        documentType,
        sortBy,
        sortDir,
        page,
        pageSize,
      });
      res.json(result);
    } catch (error) {
      console.error('Failed to list documents:', error);
      res.status(500).json({ error: 'Failed to retrieve processing history.' });
    }
  });

  router.post(
    '/documents/:id/rerun-ocr',
    requireAuth,
    requireRole('administrator', 'officer'),
    async (req: AuthRequest, res) => {
      const docId = Number(req.params.id);
      if (!Number.isInteger(docId) || docId <= 0) {
        res.status(400).json({ error: 'Invalid document ID.' });
        return;
      }

      try {
        const outcome = await rerunFailedDocumentOcr({
          docId,
          userId: req.authUser!.id,
          actorLabel: `${req.authUser!.fullName} (${req.authUser!.role})`,
          storage: options.storage,
        });

        if (!outcome.ok) {
          res.status(outcome.status).json({ error: outcome.error });
          return;
        }

        res.json(outcome.result);
      } catch (error) {
        console.error('Failed to re-run OCR:', error);
        res.status(500).json({ error: 'Failed to re-run OCR for this document.' });
      }
    },
  );

  router.get('/documents/:id/status', requireAuth, async (req: AuthRequest, res) => {
    const docId = Number(req.params.id);
    if (!Number.isInteger(docId) || docId <= 0) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }

    try {
      const status = await getDocumentStatus(docId);
      if (!status) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      res.json(status);
    } catch (error) {
      console.error('Failed to fetch document status:', error);
      res.status(500).json({ error: 'Failed to retrieve document processing status.' });
    }
  });

  // Protected document file viewer (never publicly exposed)
  router.get('/documents/:id/file', requireAuth, async (req: AuthRequest, res) => {
    const docId = Number(req.params.id);
    if (!Number.isInteger(docId) || docId <= 0) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }

    const variant = req.query.variant === 'processed' ? 'processed' : 'original';
    try {
      const result = await openProtectedDocumentStream({
        docId,
        variant,
        storage: options.storage,
      });

      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }

      const { stream, contentType, originalFilename } = result;
      res.setHeader('Content-Type', contentType);
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${encodeURIComponent(originalFilename)}"`,
      );
      res.setHeader('Cache-Control', 'private, no-store');

      stream.on('error', (streamError) => {
        console.error('Error streaming stored document:', streamError);
        if (!res.headersSent) {
          res.status(404).json({ error: 'Stored document file could not be read.' });
        } else if (!res.writableEnded) {
          res.destroy(streamError);
        }
      });

      res.on('close', () => {
        if (!stream.destroyed) {
          stream.destroy();
        }
      });

      stream.pipe(res);
    } catch (error) {
      console.error('Failed to stream document file:', error);
      if (!res.headersSent) {
        res.status(404).json({ error: 'Stored document file could not be read.' });
      }
    }
  });

  return router;
}
