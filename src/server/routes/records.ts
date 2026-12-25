import '../zodSetup.ts';
import express, { type Router } from 'express';
import { sanitizeLogMessage } from '../../pipeline/piiRedaction.ts';
import { requireAuth, requireRole, type AuthRequest } from '../authService.ts';
import {
  applyRecordFieldCorrections,
  buildDashboardMetrics,
  getLandRecordDetails,
  listLandRecords,
} from '../services/recordService.ts';
import { z } from '../zodSetup.ts';

export const recordsQuerySchema = z.object({
  search: z.string().optional(),
  verificationStatus: z.string().optional(),
  validationStatus: z.string().optional(),
  confidenceTier: z.string().optional(),
  duplicateOnly: z.enum(['true', 'false']).optional(),
  sortBy: z.string().optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
});

export const patchRecordFieldsSchema = z.object({
  fields: z.record(z.string(), z.string().nullable()),
  notes: z.string().max(1000).optional(),
});

export function createRecordsRouter(): Router {
  const router = express.Router();

  router.get('/dashboard', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const metrics = await buildDashboardMetrics();
      res.json(metrics);
    } catch (error) {
      console.error('Dashboard aggregation failed:', sanitizeLogMessage(error));
      res.status(500).json({ error: 'Failed to load dashboard metrics.' });
    }
  });

  router.get('/records', requireAuth, async (req: AuthRequest, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const verificationStatus =
        typeof req.query.verificationStatus === 'string' ? req.query.verificationStatus : '';
      const validationStatus =
        typeof req.query.validationStatus === 'string' ? req.query.validationStatus : '';
      const confidenceTier =
        typeof req.query.confidenceTier === 'string' ? req.query.confidenceTier : '';
      const duplicateOnly = req.query.duplicateOnly === 'true';
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'createdAt';
      const sortDir = req.query.sortDir === 'asc' ? 'asc' : 'desc';
      const page = Math.max(1, Number(req.query.page) || 1);
      const pageSize = Math.min(50, Math.max(1, Number(req.query.pageSize) || 15));

      const result = await listLandRecords({
        search,
        verificationStatus,
        validationStatus,
        confidenceTier,
        duplicateOnly,
        sortBy,
        sortDir,
        page,
        pageSize,
      });

      res.json(result);
    } catch (error) {
      console.error('Failed to query land records:', sanitizeLogMessage(error));
      res.status(500).json({ error: 'Failed to retrieve land records.' });
    }
  });

  router.get('/records/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid record ID.' });
      return;
    }

    try {
      const record = await getLandRecordDetails(id);
      if (!record) {
        res.status(404).json({ error: 'Land record not found.' });
        return;
      }

      res.json({ record });
    } catch (error) {
      console.error('Failed to fetch record details:', sanitizeLogMessage(error));
      res.status(500).json({ error: 'Failed to retrieve land record details.' });
    }
  });

  router.patch(
    '/records/:id',
    requireAuth,
    requireRole('administrator', 'officer', 'reviewer'),
    async (req: AuthRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid record ID.' });
        return;
      }

      const parsed = patchRecordFieldsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid field correction payload.' });
        return;
      }

      try {
        const result = await applyRecordFieldCorrections({
          id,
          fields: parsed.data.fields,
          notes: parsed.data.notes,
          actor: {
            id: req.authUser!.id,
            fullName: req.authUser!.fullName,
            role: req.authUser!.role,
          },
        });

        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }

        res.json({ ok: true, modifiedFields: result.modifiedFields });
      } catch (error) {
        console.error('Failed to save corrections:', sanitizeLogMessage(error));
        res.status(500).json({ error: 'Failed to save record corrections.' });
      }
    },
  );

  return router;
}
