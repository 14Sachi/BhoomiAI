import { eq, sql } from 'drizzle-orm';
import { db, pool } from '../../db/index.ts';
import { documents, users } from '../../db/schema.ts';

const BOOTSTRAP_ADVISORY_LOCK_KEY = 26018001;

export async function checkDatabaseHealth(): Promise<void> {
  await pool.query('SELECT 1');
}

export async function getUserProvisioningCounts(): Promise<{
  totalUsers: number;
  totalAdmins: number;
}> {
  const [{ totalUsers }] = await db
    .select({ totalUsers: sql<number>`count(*)::int` })
    .from(users);
  const [{ totalAdmins }] = await db
    .select({ totalAdmins: sql<number>`count(*)::int` })
    .from(users)
    .where(eq(users.role, 'administrator'));
  return { totalUsers, totalAdmins };
}

export async function bootstrapAdminInTransaction(params: {
  uid: string;
  email: string;
  fullName: string;
  department: string;
  passwordHash: string;
}) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${BOOTSTRAP_ADVISORY_LOCK_KEY})`);

    const [{ totalAdmins }] = await tx
      .select({ totalAdmins: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.role, 'administrator'));

    // Permanently lock bootstrap once an administrator exists (no passcode override)
    if (totalAdmins > 0) {
      return {
        ok: false as const,
        status: 403 as const,
        error:
          'An administrator account is already provisioned. Please sign in or ask an administrator to create your account.',
      };
    }

    const existing = await tx.select().from(users).where(eq(users.email, params.email)).limit(1);
    if (existing.length > 0) {
      return {
        ok: false as const,
        status: 409 as const,
        error: 'An account with this email already exists.',
      };
    }

    const [created] = await tx
      .insert(users)
      .values({
        uid: params.uid,
        email: params.email,
        fullName: params.fullName,
        role: 'administrator',
        department: params.department,
        passwordHash: params.passwordHash,
        authProvider: 'local',
        isActive: true,
      })
      .returning();

    return { ok: true as const, created };
  });
}

export async function findUserByEmail(email: string) {
  const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return rows[0] ?? null;
}

export async function findUserById(id: number) {
  const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function updatePasswordAndBumpTokenVersion(userId: number, passwordHash: string) {
  const [updated] = await db
    .update(users)
    .set({
      passwordHash,
      tokenVersion: sql`${users.tokenVersion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId))
    .returning();
  return updated;
}

export async function bumpUserTokenVersion(userId: number): Promise<void> {
  await db
    .update(users)
    .set({
      tokenVersion: sql`${users.tokenVersion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

export async function countDocuments(): Promise<number> {
  const [{ docCount }] = await db
    .select({ docCount: sql<number>`count(*)::int` })
    .from(documents);
  return docCount;
}

export async function createPendingAccessRequest(params: {
  uid: string;
  email: string;
  fullName: string;
  department: string;
  passwordHash: string;
}) {
  // Always insert inactive with no usable role; never overwrite an existing email row.
  const [created] = await db
    .insert(users)
    .values({
      uid: params.uid,
      email: params.email,
      fullName: params.fullName,
      role: 'pending',
      department: params.department,
      passwordHash: params.passwordHash,
      authProvider: 'local',
      isActive: false,
    })
    .onConflictDoNothing({ target: users.email })
    .returning();
  return created ?? null;
}
