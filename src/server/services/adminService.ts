import crypto from 'node:crypto';
import { recordAuditLog } from '../../pipeline/orchestrator.ts';
import type { UserRole } from '../../types/bhoomi.ts';
import { hashPassword, PENDING_USER_ROLE, serializeUser } from '../authService.ts';
import {
  approvePendingAccessRequest,
  createLocalUser,
  deletePendingAccessRequest,
  findAdminUserByEmail,
  findAdminUserById,
  listPendingAccessRequests,
  listUsersOrderedById,
  queryAuditLogsPage,
  updateUserById,
} from '../repositories/adminRepository.ts';

export async function getScopedAuditLogs(params: {
  actionFilter: string;
  search?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
  role: UserRole;
}) {
  const isAdmin = params.role === 'administrator';
  const page = Math.max(1, Math.trunc(params.page || 1));
  const pageSize = Math.min(200, Math.max(1, Math.trunc(params.pageSize || 25)));
  const search = params.search?.trim() ?? '';
  const sortBy = params.sortBy ?? 'createdAt';
  const sortDir = params.sortDir === 'asc' ? 'asc' : 'desc';

  const { total, rows } = await queryAuditLogsPage({
    actionFilter: params.actionFilter,
    search,
    operationalOnly: !isAdmin,
    sortBy,
    sortDir,
    page,
    pageSize,
  });

  return {
    scope: isAdmin ? 'system_wide' : 'record_operations',
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    logs: rows.map((l) => ({
      id: l.id,
      actorUserId: l.actorUserId,
      actorLabel: l.actorLabel,
      action: l.action,
      entityType: l.entityType,
      entityId: l.entityId,
      details: (l.details as Record<string, unknown> | null) ?? null,
      createdAt: l.createdAt.toISOString(),
    })),
  };
}

export async function listSerializedUsers() {
  const rows = await listUsersOrderedById();
  return rows.map(serializeUser);
}

export async function listPendingRequests() {
  const rows = await listPendingAccessRequests();
  return rows.map((row) => ({
    id: row.id,
    fullName: row.fullName,
    email: row.email,
    department: row.department,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function approveAccessRequest(params: {
  targetId: number;
  role: 'officer' | 'reviewer';
  actor: { id: number; fullName: string };
}) {
  const updated = await approvePendingAccessRequest(params.targetId, params.role);
  if (!updated) {
    return {
      ok: false as const,
      status: 404 as const,
      error: 'Pending access request not found.',
    };
  }

  await recordAuditLog({
    actorUserId: params.actor.id,
    actorLabel: `${params.actor.fullName} (administrator)`,
    action: 'access_request_approved',
    entityType: 'user',
    entityId: updated.id,
    details: {
      email: updated.email,
      assignedRole: updated.role,
      department: updated.department,
    },
  });

  return { ok: true as const, user: serializeUser(updated) };
}

export async function rejectAccessRequest(params: {
  targetId: number;
  actor: { id: number; fullName: string };
}) {
  const deleted = await deletePendingAccessRequest(params.targetId);
  if (!deleted) {
    return {
      ok: false as const,
      status: 404 as const,
      error: 'Pending access request not found.',
    };
  }

  await recordAuditLog({
    actorUserId: params.actor.id,
    actorLabel: `${params.actor.fullName} (administrator)`,
    action: 'access_request_rejected',
    entityType: 'user',
    entityId: deleted.id,
    details: {
      email: deleted.email,
      fullName: deleted.fullName,
      department: deleted.department,
    },
  });

  return { ok: true as const, id: deleted.id };
}

export async function provisionLocalUser(params: {
  email: string;
  fullName: string;
  password: string;
  role: UserRole;
  department: string;
  actor: { id: number; fullName: string };
}) {
  const email = params.email.toLowerCase();
  const existing = await findAdminUserByEmail(email);
  if (existing) {
    return { ok: false as const, status: 409 as const, error: 'User with this email already exists.' };
  }

  const passwordHash = await hashPassword(params.password);
  const created = await createLocalUser({
    uid: `local_${crypto.randomUUID()}`,
    email,
    fullName: params.fullName,
    role: params.role,
    department: params.department,
    passwordHash,
  });

  await recordAuditLog({
    actorUserId: params.actor.id,
    actorLabel: `${params.actor.fullName} (administrator)`,
    action: 'user_provisioned',
    entityType: 'user',
    entityId: created.id,
    details: { email: created.email, role: created.role },
  });

  return { ok: true as const, user: serializeUser(created) };
}

export async function updateManagedUser(params: {
  targetId: number;
  role?: UserRole;
  department?: string;
  isActive?: boolean;
  password?: string;
  actor: { id: number; fullName: string };
}) {
  if (params.targetId === params.actor.id && params.isActive === false) {
    return {
      ok: false as const,
      status: 400 as const,
      error: 'Administrators cannot deactivate their own active account.',
    };
  }

  const existing = await findAdminUserById(params.targetId);
  if (!existing) {
    return { ok: false as const, status: 404 as const, error: 'User not found.' };
  }
  if (existing.role === PENDING_USER_ROLE) {
    return {
      ok: false as const,
      status: 400 as const,
      error: 'Pending access requests must be approved or rejected from the Pending requests list.',
    };
  }

  const revokeTokens = params.isActive === false || params.password !== undefined;
  const passwordHash = params.password ? await hashPassword(params.password) : undefined;

  if (params.password !== undefined && existing.authProvider !== 'local') {
    return {
      ok: false as const,
      status: 400 as const,
      error: 'Password resets are only supported for local accounts.',
    };
  }

  const updated = await updateUserById(params.targetId, {
    role: params.role,
    department: params.department,
    isActive: params.isActive,
    passwordHash,
    revokeTokens,
  });

  if (!updated) {
    return { ok: false as const, status: 404 as const, error: 'User not found.' };
  }

  await recordAuditLog({
    actorUserId: params.actor.id,
    actorLabel: `${params.actor.fullName} (administrator)`,
    action: 'user_updated',
    entityType: 'user',
    entityId: updated.id,
    details: {
      ...(params.role ? { role: params.role } : {}),
      ...(params.department ? { department: params.department } : {}),
      ...(params.isActive !== undefined ? { isActive: params.isActive } : {}),
      ...(params.password !== undefined ? { passwordReset: true } : {}),
    },
  });

  return { ok: true as const, user: serializeUser(updated) };
}
