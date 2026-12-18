import '../zodSetup.ts';
import express, { type Router } from 'express';
import { requireAuth, requireRole, type AuthRequest } from '../authService.ts';
import {
  getVerificationQueue,
  submitVerificationDecision,
} from '../services/verificationService.ts';
import { z } from '../zodSetup.ts';

export const verifyRecordSchema = z.object({
  decision: z.enum(['verified', 'in_review', 'rejected', 'pending_verification']),
  notes: z.string().max(1000).optional(),
});

export function createVerificationRouter(): Router {
  const router = express.Router();

  router.get('/verification/queue', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const records = await getVerificationQueue();
      res.json({ records });
    } catch (error) {
      console.error('Failed to load verification queue:', error);
      res.status(500).json({ error: 'Failed to retrieve verification queue.' });
    }
  });

  router.post(
    '/records/:id/verify',
    requireAuth,
    requireRole('administrator', 'officer', 'reviewer'),
    async (req: AuthRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid record ID.' });
        return;
      }

      const parsed = verifyRecordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid verification decision.' });
        return;
      }

      try {
        const result = await submitVerificationDecision({
          id,
          decision: parsed.data.decision,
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

        res.json({ ok: true, verificationStatus: result.verificationStatus });
      } catch (error) {
        console.error('Verification decision failed:', error);
        res.status(500).json({ error: 'Failed to update verification status.' });
      }
    },
  );

  return router;
}
