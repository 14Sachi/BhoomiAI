import { and, asc, desc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { auditLogs, users } from '../../db/schema.ts';
import type { UserRole } from '../../types/bhoomi.ts';
import { PENDING_USER_ROLE } from '../authService.ts';

export async function listAuditLogs(params: {
  actionFilter: string;
  operationalOnly: boolean;
  limit: number;
}) {
  const conditions = [];
  if (params.actionFilter && params.actionFilter !== 'all') {
    conditions.push(eq(auditLogs.action, params.actionFilter));
  }
  if (params.operationalOnly) {
    conditions.push(
      or(eq(auditLogs.entityType, 'land_record'), eq(auditLogs.entityType, 'document')),
    );
  }

  return db
    .select()
    .from(auditLogs)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(auditLogs.createdAt))
    .limit(params.limit);
}

export async function queryAuditLogsPage(params: {
  actionFilter: string;
  search: string;
  operationalOnly: boolean;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}) {
  const conditions = [];

  if (params.actionFilter && params.actionFilter !== 'all') {
    conditions.push(eq(auditLogs.action, params.actionFilter));
  }

  if (params.search) {
    const pattern = `%${params.search}%`;
    conditions.push(
      or(
        ilike(auditLogs.action, pattern),
        ilike(auditLogs.actorLabel, pattern),
        ilike(auditLogs.entityType, pattern),
      ),
    );
  }

  if (params.operationalOnly) {
    conditions.push(
      or(eq(auditLogs.entityType, 'land_record'), eq(auditLogs.entityType, 'document')),
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const sortColumnMap = {
    createdAt: auditLogs.createdAt,
    action: auditLogs.action,
    actorLabel: auditLogs.actorLabel,
  };
  const sortCol =
    sortColumnMap[params.sortBy as keyof typeof sortColumnMap] ?? auditLogs.createdAt;
  const orderExpr = params.sortDir === 'asc' ? asc(sortCol) : desc(sortCol);

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(auditLogs)
    .where(whereClause);

  const rows = await db
    .select()
    .from(auditLogs)
    .where(whereClause)
    .orderBy(orderExpr, desc(auditLogs.id))
    .limit(params.pageSize)
    .offset((params.page - 1) * params.pageSize);

  return { total, rows };
}

export async function listUsersOrderedById() {
  return db
    .select()
    .from(users)
    .where(ne(users.role, PENDING_USER_ROLE))
    .orderBy(asc(users.id));
}

export async function listPendingAccessRequests() {
  return db
    .select({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      department: users.department,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(and(eq(users.isActive, false), eq(users.role, PENDING_USER_ROLE)))
    .orderBy(asc(users.createdAt), asc(users.id));
}

export async function approvePendingAccessRequest(
  targetId: number,
  role: 'officer' | 'reviewer',
) {
  const [updated] = await db
    .update(users)
    .set({
      role,
      isActive: true,
      tokenVersion: sql`${users.tokenVersion} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(users.id, targetId),
        eq(users.isActive, false),
        eq(users.role, PENDING_USER_ROLE),
      ),
    )
    .returning();
  return updated ?? null;
}

export async function deletePendingAccessRequest(targetId: number) {
  const [deleted] = await db
    .delete(users)
    .where(
      and(
        eq(users.id, targetId),
        eq(users.isActive, false),
        eq(users.role, PENDING_USER_ROLE),
      ),
    )
    .returning({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      department: users.department,
    });
  return deleted ?? null;
}

export async function findAdminUserByEmail(email: string) {
  const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return existing[0] ?? null;
}

export async function findAdminUserById(targetId: number) {
  const existing = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
  return existing[0] ?? null;
}

export async function createLocalUser(params: {
  uid: string;
  email: string;
  fullName: string;
  role: UserRole;
  department: string;
  passwordHash: string;
}) {
  const [created] = await db
    .insert(users)
    .values({
      uid: params.uid,
      email: params.email,
      fullName: params.fullName,
      role: params.role,
      department: params.department,
      passwordHash: params.passwordHash,
      authProvider: 'local',
      isActive: true,
    })
    .returning();
  return created;
}

export async function updateUserById(
  targetId: number,
  params: {
    role?: UserRole;
    department?: string;
    isActive?: boolean;
    passwordHash?: string;
    revokeTokens: boolean;
  },
) {
  const [updated] = await db
    .update(users)
    .set({
      ...(params.role ? { role: params.role } : {}),
      ...(params.department ? { department: params.department } : {}),
      ...(params.isActive !== undefined ? { isActive: params.isActive } : {}),
      ...(params.passwordHash ? { passwordHash: params.passwordHash } : {}),
      ...(params.revokeTokens ? { tokenVersion: sql`${users.tokenVersion} + 1` } : {}),
      updatedAt: new Date(),
    })
    .where(eq(users.id, targetId))
    .returning();
  return updated ?? null;
}
