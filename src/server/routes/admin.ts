import '../zodSetup.ts';
import express, { type Router } from 'express';
import { requireAuth, requireRole, type AuthRequest } from '../authService.ts';
import {
  approveAccessRequest,
  getScopedAuditLogs,
  listPendingRequests,
  listSerializedUsers,
  provisionLocalUser,
  rejectAccessRequest,
  updateManagedUser,
} from '../services/adminService.ts';
import { z } from '../zodSetup.ts';

export const auditLogsQuerySchema = z.object({
  action: z.string().optional(),
  search: z.string().optional(),
  sortBy: z.enum(['createdAt', 'action', 'actorLabel']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const adminCreateUserSchema = z.object({
  email: z.string().email().max(160),
  fullName: z.string().trim().min(2).max(120),
  password: z.string().min(8).max(128),
  role: z.enum(['administrator', 'officer', 'reviewer']),
  department: z.string().trim().min(2).max(120).default('Revenue & Land Records'),
});

export const adminUpdateUserSchema = z.object({
  role: z.enum(['administrator', 'officer', 'reviewer']).optional(),
  department: z.string().trim().min(2).max(120).optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(8).max(128).optional(),
});

export const approveAccessRequestSchema = z
  .object({
    role: z.enum(['officer', 'reviewer']),
  })
  .strict();

export function createAdminRouter(): Router {
  const router = express.Router();

  router.get('/audit-logs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actionFilter = typeof req.query.action === 'string' ? req.query.action.trim() : '';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'createdAt';
      const sortDir = req.query.sortDir === 'asc' ? 'asc' : 'desc';
      const page = Math.max(1, Number(req.query.page) || 1);
      const rawSize = Number(req.query.pageSize ?? req.query.limit) || 25;
      const pageSize = Math.min(200, Math.max(1, rawSize));

      const result = await getScopedAuditLogs({
        actionFilter,
        search,
        sortBy,
        sortDir,
        page,
        pageSize,
        role: req.authUser!.role,
      });

      res.json(result);
    } catch (error) {
      console.error('Failed to retrieve audit logs:', error);
      res.status(500).json({ error: 'Failed to load audit logs.' });
    }
  });

  router.get(
    '/users',
    requireAuth,
    requireRole('administrator'),
    async (_req: AuthRequest, res) => {
      try {
        const users = await listSerializedUsers();
        res.json({ users });
      } catch (error) {
        console.error('Failed to list users:', error);
        res.status(500).json({ error: 'Failed to load users.' });
      }
    },
  );

  router.post(
    '/users',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      const parsed = adminCreateUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid user details. Password must be at least 8 characters.' });
        return;
      }

      try {
        const result = await provisionLocalUser({
          ...parsed.data,
          actor: { id: req.authUser!.id, fullName: req.authUser!.fullName },
        });
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.status(201).json({ user: result.user });
      } catch (error) {
        console.error('Admin user creation failed:', error);
        res.status(500).json({ error: 'Failed to create user.' });
      }
    },
  );

  router.get(
    '/users/pending',
    requireAuth,
    requireRole('administrator'),
    async (_req: AuthRequest, res) => {
      try {
        const requests = await listPendingRequests();
        res.json({ requests });
      } catch (error) {
        console.error('Failed to list pending access requests:', error);
        res.status(500).json({ error: 'Failed to load pending access requests.' });
      }
    },
  );

  router.post(
    '/users/pending/:id/approve',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      const targetId = Number(req.params.id);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        res.status(400).json({ error: 'Invalid request ID.' });
        return;
      }

      const parsed = approveAccessRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Approval role must be either "officer" or "reviewer".',
        });
        return;
      }

      try {
        const result = await approveAccessRequest({
          targetId,
          role: parsed.data.role,
          actor: { id: req.authUser!.id, fullName: req.authUser!.fullName },
        });
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.json({ user: result.user });
      } catch (error) {
        console.error('Access request approval failed:', error);
        res.status(500).json({ error: 'Failed to approve access request.' });
      }
    },
  );

  router.delete(
    '/users/pending/:id',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      const targetId = Number(req.params.id);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        res.status(400).json({ error: 'Invalid request ID.' });
        return;
      }

      try {
        const result = await rejectAccessRequest({
          targetId,
          actor: { id: req.authUser!.id, fullName: req.authUser!.fullName },
        });
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.json({ ok: true, id: result.id });
      } catch (error) {
        console.error('Access request rejection failed:', error);
        res.status(500).json({ error: 'Failed to reject access request.' });
      }
    },
  );

  router.patch(
    '/users/:id',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      const targetId = Number(req.params.id);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        res.status(400).json({ error: 'Invalid user ID.' });
        return;
      }

      const parsed = adminUpdateUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid update payload.' });
        return;
      }

      try {
        const result = await updateManagedUser({
          targetId,
          ...parsed.data,
          actor: { id: req.authUser!.id, fullName: req.authUser!.fullName },
        });
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.json({ user: result.user });
      } catch (error) {
        console.error('User update failed:', error);
        res.status(500).json({ error: 'Failed to update user.' });
      }
    },
  );

  return router;
}
