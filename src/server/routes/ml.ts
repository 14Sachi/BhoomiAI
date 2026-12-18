import express, { type Router } from 'express';
import { requireAuth, requireRole, type AuthRequest } from '../authService.ts';
import {
  exportMlDatasetJsonl,
  getHybridMlStatus,
  retrainLocalMlModel,
} from '../services/mlService.ts';

export function createMlRouter(): Router {
  const router = express.Router();

  router.get('/ml/status', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const payload = await getHybridMlStatus();
      res.json(payload);
    } catch (error) {
      console.error('Failed to load Hybrid ML status:', error);
      res.status(500).json({ error: 'Failed to load Hybrid ML engine status.' });
    }
  });

  router.post(
    '/ml/retrain',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      try {
        const localClassifier = await retrainLocalMlModel({
          id: req.authUser!.id,
          fullName: req.authUser!.fullName,
        });
        res.json({ ok: true, localClassifier });
      } catch (error) {
        console.error('Local ML retraining failed:', error);
        res.status(500).json({ error: 'Failed to retrain local ML classifier.' });
      }
    },
  );

  router.get(
    '/ml/export-dataset',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      try {
        const verifiedOnly = req.query.scope === 'verified';
        const { count, ndjsonBody } = await exportMlDatasetJsonl({
          verifiedOnly,
          actor: { id: req.authUser!.id, fullName: req.authUser!.fullName },
        });

        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="bhoomiai-finetune-dataset.jsonl"',
        );
        res.setHeader('X-Export-Count', String(count));
        res.send(ndjsonBody);
      } catch (error) {
        console.error('Dataset export failed:', error);
        res.status(500).json({ error: 'Failed to export fine-tuning dataset.' });
      }
    },
  );

  return router;
}
