import '../zodSetup.ts';
import express, { type Router } from 'express';
import { requireAuth, requireRole, type AuthRequest } from '../authService.ts';
import {
  loadSystemValidationSettings,
  updateSystemValidationSettings,
} from '../services/settingsService.ts';
import { z } from '../zodSetup.ts';

export const settingsSchema = z.object({
  highConfidenceThreshold: z.number().min(50).max(99),
  mediumConfidenceThreshold: z.number().min(20).max(95),
  surveyNumberPattern: z.string().min(2).max(200),
  maxAreaHectares: z.number().min(1).max(100000),
  defaultOcrLanguage: z.enum(['eng', 'hin', 'eng+hin']),
  enableAutoProcessing: z.boolean(),
  ocrMode: z.enum(['hybrid_tiered', 'local_only', 'vision_first']).default('hybrid_tiered'),
  localEscalationConfidenceThreshold: z.number().min(40).max(95).default(78),
});

export function createSettingsRouter(): Router {
  const router = express.Router();

  router.get('/settings', requireAuth, async (_req: AuthRequest, res) => {
    const settings = await loadSystemValidationSettings();
    res.json({ settings });
  });

  router.patch(
    '/settings',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      const parsed = settingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid settings values provided.' });
        return;
      }

      try {
        const result = await updateSystemValidationSettings({
          settings: parsed.data,
          actor: { id: req.authUser!.id, fullName: req.authUser!.fullName },
        });
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.json({ settings: result.settings });
      } catch (error) {
        console.error('Settings update failed:', error);
        res.status(500).json({ error: 'Failed to update system settings.' });
      }
    },
  );

  return router;
}
