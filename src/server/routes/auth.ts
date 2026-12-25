import '../zodSetup.ts';
import express, { type Router } from 'express';
import type { StorageProvider } from '../../storage/storageProvider.ts';
import {
  clearSessionCookie,
  requireAuth,
  setSessionCookie,
  type AuthRequest,
} from '../authService.ts';
import {
  authenticateWithGoogleToken,
  authenticateWithPassword,
  bootstrapAdminAccount,
  changeLocalUserPassword,
  getAuthProvisioningStatus,
  logoutUserSession,
  resetLocalPasswordWithPasscode,
  submitAccessRequest,
} from '../services/authWorkflowService.ts';
import {
  createAccessRequestRateLimiter,
  createLoginRateLimiter,
} from '../services/httpSecurity.ts';
import { z } from '../zodSetup.ts';

export const bootstrapAdminSchema = z.object({
  email: z.string().email().max(160),
  fullName: z.string().trim().min(2).max(120),
  password: z.string().min(8).max(128),
  department: z.string().trim().min(2).max(120).optional(),
  adminPasscode: z.string().optional(),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128),
});

export const resetPasswordSchema = z.object({
  email: z.string().email().max(160),
  adminPasscode: z.string().min(1),
  newPassword: z.string().min(8).max(128),
});

export const requestAccessSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(160),
    department: z.string().trim().min(2).max(120),
    password: z.string().min(8).max(128),
  })
  .strict();

export function createAuthRouter(options: { storage: StorageProvider }): Router {
  const router = express.Router();
  const loginRateLimiter = createLoginRateLimiter();
  const accessRequestRateLimiter = createAccessRequestRateLimiter();

  router.get('/auth/status', async (_req, res) => {
    try {
      const statusPayload = await getAuthProvisioningStatus();
      res.json(statusPayload);
    } catch (error) {
      console.error('Auth status check failed:', error);
      res.status(500).json({ error: 'Unable to check authentication status.' });
    }
  });

  router.post('/auth/bootstrap-admin', async (req, res) => {
    const parsed = bootstrapAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid administrator registration details. Password must be at least 8 characters.',
      });
      return;
    }

    try {
      const result = await bootstrapAdminAccount({
        ...parsed.data,
        storage: options.storage,
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }

      setSessionCookie(res, result.sessionPayload, req);
      res.status(201).json({ user: result.user });
    } catch (error) {
      console.error('Bootstrap admin failed:', error);
      res.status(500).json({ error: 'Failed to create administrator account.' });
    }
  });

  router.post('/auth/request-access', accessRequestRateLimiter, async (req, res) => {
    if (req.body && typeof req.body === 'object' && 'role' in req.body) {
      res.status(400).json({ error: 'Role cannot be specified when requesting access.' });
      return;
    }

    const parsed = requestAccessSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error:
          'Valid name, email, department, and password (at least 8 characters) are required.',
      });
      return;
    }

    try {
      const result = await submitAccessRequest(parsed.data);
      res.status(202).json({ ok: true, message: result.message });
    } catch (error) {
      console.error('Access request failed:', error);
      res.status(500).json({ error: 'Unable to submit access request.' });
    }
  });

  router.post('/auth/login', loginRateLimiter, async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email and password are required.' });
      return;
    }

    try {
      const result = await authenticateWithPassword(parsed.data);
      if (!result.ok) {
        res.status(result.status).json({
          error: result.error,
          ...(result.code ? { code: result.code } : {}),
        });
        return;
      }

      setSessionCookie(res, result.sessionPayload, req);
      res.json({ user: result.user });
    } catch (error) {
      console.error('Login failed:', error);
      res.status(500).json({ error: 'Authentication failed.' });
    }
  });

  router.post('/auth/google', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing Firebase ID token.' });
      return;
    }
    const idToken = authHeader.slice('Bearer '.length).trim();

    const result = await authenticateWithGoogleToken({
      idToken,
      storage: options.storage,
    });
    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {}),
      });
      return;
    }

    setSessionCookie(res, result.sessionPayload, req);
    res.json({ user: result.user });
  });

  router.get('/auth/me', requireAuth, (req: AuthRequest, res) => {
    res.json({ user: req.authUser });
  });

  router.post('/auth/change-password', requireAuth, async (req: AuthRequest, res) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Current password and a new password of at least 8 characters are required.',
      });
      return;
    }

    try {
      const result = await changeLocalUserPassword({
        userId: req.authUser!.id,
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }

      setSessionCookie(res, result.sessionPayload, req);
      res.json({ ok: true });
    } catch (error) {
      console.error('Password change failed:', error);
      res.status(500).json({ error: 'Failed to update password.' });
    }
  });

  router.post('/auth/reset-password', loginRateLimiter, async (req, res) => {
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Valid email, recovery passcode, and a new password of at least 8 characters are required.',
      });
      return;
    }

    try {
      const result = await resetLocalPasswordWithPasscode(parsed.data);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }

      clearSessionCookie(res, req);
      res.json({ ok: true });
    } catch (error) {
      console.error('Password reset failed:', error);
      res.status(500).json({ error: 'Failed to reset password.' });
    }
  });

  router.post('/auth/logout', requireAuth, async (req: AuthRequest, res) => {
    await logoutUserSession(req.authUser!);
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  return router;
}
