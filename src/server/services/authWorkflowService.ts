import crypto from 'node:crypto';
import { adminAuth } from '../../lib/firebase-admin.ts';
import { recordAuditLog } from '../../pipeline/orchestrator.ts';
import type { StorageProvider } from '../../storage/storageProvider.ts';
import type { AuthUser, UserRole } from '../../types/bhoomi.ts';
import {
  GoogleAuthError,
  hashPassword,
  PENDING_USER_ROLE,
  serializeUser,
  upsertGoogleUser,
  verifyPassword,
} from '../authService.ts';
import {
  bootstrapAdminInTransaction,
  bumpUserTokenVersion,
  countDocuments,
  createPendingAccessRequest,
  findUserByEmail,
  findUserById,
  getUserProvisioningCounts,
  updatePasswordAndBumpTokenVersion,
} from '../repositories/authRepository.ts';
import { processSampleDocumentBatch } from '../sampleBatch.ts';

function safeComparePasscode(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const providedDigest = crypto.createHash('sha256').update(provided).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

async function seedInitialSamplesIfEmpty(params: {
  userId: number;
  fullName: string;
  storage: StorageProvider;
}): Promise<void> {
  const docCount = await countDocuments();
  if (docCount === 0) {
    await processSampleDocumentBatch({
      userId: params.userId,
      actorLabel: `${params.fullName} (Initial Sample Intake)`,
      storage: params.storage,
    }).catch((err) => console.error('Initial sample intake warning:', err));
  }
}

export async function getAuthProvisioningStatus() {
  const { totalUsers, totalAdmins } = await getUserProvisioningCounts();
  return {
    hasUsers: totalUsers > 0,
    hasAdmin: totalAdmins > 0,
    ...(totalUsers === 0
      ? { envAdminPasscodeConfigured: Boolean(process.env['BHOOMI_ADMIN_PASSCODE']?.trim()) }
      : {}),
  };
}

export async function bootstrapAdminAccount(params: {
  email: string;
  fullName: string;
  password: string;
  department?: string;
  adminPasscode?: string;
  storage: StorageProvider;
}): Promise<
  | {
      ok: true;
      user: AuthUser;
      sessionPayload: { id: number; uid: string; role: UserRole; tokenVersion: number };
    }
  | { ok: false; status: 403 | 409; error: string }
> {
  const envPasscode = process.env['BHOOMI_ADMIN_PASSCODE']?.trim();
  if (!envPasscode) {
    return {
      ok: false,
      status: 403,
      error:
        'Administrator bootstrap is disabled because BHOOMI_ADMIN_PASSCODE is not configured on the server.',
    };
  }

  if (!safeComparePasscode(params.adminPasscode, envPasscode)) {
    return {
      ok: false,
      status: 403,
      error: 'Invalid server administrator passcode.',
    };
  }

  const email = params.email.toLowerCase();
  const passwordHash = await hashPassword(params.password);
  const txResult = await bootstrapAdminInTransaction({
    uid: `local_${crypto.randomUUID()}`,
    email,
    fullName: params.fullName,
    department: params.department || 'State Land Administration',
    passwordHash,
  });

  if (!txResult.ok) {
    return txResult;
  }

  const { created } = txResult;
  const authUser = serializeUser(created);

  await recordAuditLog({
    actorUserId: created.id,
    actorLabel: `${created.fullName} (Administrator)`,
    action: 'admin_bootstrapped',
    entityType: 'user',
    entityId: created.id,
    details: { email: created.email },
  });

  await seedInitialSamplesIfEmpty({
    userId: created.id,
    fullName: created.fullName,
    storage: params.storage,
  });

  return {
    ok: true,
    user: authUser,
    sessionPayload: {
      id: created.id,
      uid: created.uid,
      role: 'administrator',
      tokenVersion: created.tokenVersion,
    },
  };
}

export const ACCESS_REQUEST_NEUTRAL_MESSAGE =
  'If this email is eligible, your access request has been submitted for administrator approval.';

export async function submitAccessRequest(params: {
  name: string;
  email: string;
  department: string;
  password: string;
}): Promise<{ ok: true; message: string }> {
  const email = params.email.trim().toLowerCase();
  const fullName = params.name.trim();
  const department = params.department.trim();

  // Always hash the password so existing and new emails have comparable response timing.
  const passwordHash = await hashPassword(params.password);
  const created = await createPendingAccessRequest({
    uid: `local_${crypto.randomUUID()}`,
    email,
    fullName,
    department,
    passwordHash,
  });

  if (created) {
    await recordAuditLog({
      actorUserId: null,
      actorLabel: `${created.fullName} (Access Request)`,
      action: 'access_requested',
      entityType: 'user',
      entityId: created.id,
      details: { email: created.email, department: created.department },
    });
  }

  return { ok: true, message: ACCESS_REQUEST_NEUTRAL_MESSAGE };
}

export async function authenticateWithPassword(params: {
  email: string;
  password: string;
}): Promise<
  | {
      ok: true;
      user: AuthUser;
      sessionPayload: { id: number; uid: string; role: UserRole; tokenVersion: number };
    }
  | { ok: false; status: 401 | 403; error: string; code?: string }
> {
  const email = params.email.toLowerCase();
  const userRow = await findUserByEmail(email);

  // Always execute async scrypt verification so unknown emails and wrong passwords
  // return the same error message with similar timing.
  const passwordMatches = await verifyPassword(
    params.password,
    userRow ? userRow.passwordHash : null,
  );

  if (!userRow || !passwordMatches) {
    return { ok: false, status: 401, error: 'Invalid email or password.' };
  }

  if (userRow.role === PENDING_USER_ROLE) {
    return {
      ok: false,
      status: 403,
      code: 'PENDING_APPROVAL',
      error:
        'Your account request is pending administrator approval. Please wait for an administrator to approve your access.',
    };
  }

  if (!userRow.isActive) {
    return { ok: false, status: 403, error: 'This account has been deactivated.' };
  }

  await recordAuditLog({
    actorUserId: userRow.id,
    actorLabel: `${userRow.fullName} (${userRow.role})`,
    action: 'user_login',
    entityType: 'user',
    entityId: userRow.id,
    details: { method: 'password' },
  });

  return {
    ok: true,
    user: serializeUser(userRow),
    sessionPayload: {
      id: userRow.id,
      uid: userRow.uid,
      role: userRow.role as UserRole,
      tokenVersion: userRow.tokenVersion,
    },
  };
}

export async function authenticateWithGoogleToken(params: {
  idToken: string;
  storage: StorageProvider;
}): Promise<
  | {
      ok: true;
      user: AuthUser;
      sessionPayload: { id: number; uid: string; role: UserRole; tokenVersion: number };
    }
  | { ok: false; status: number; error: string; code?: string }
> {
  try {
    const decoded = await adminAuth.verifyIdToken(params.idToken);
    const { user: authUser, tokenVersion } = await upsertGoogleUser(decoded);
    if (!authUser.isActive) {
      return {
        ok: false,
        status: 403,
        error:
          'Your account is pending administrator approval. Please contact an administrator to activate your access.',
        code: 'PENDING_APPROVAL',
      };
    }

    await recordAuditLog({
      actorUserId: authUser.id,
      actorLabel: `${authUser.fullName} (${authUser.role})`,
      action: 'user_login',
      entityType: 'user',
      entityId: authUser.id,
      details: { method: 'google_firebase' },
    });

    await seedInitialSamplesIfEmpty({
      userId: authUser.id,
      fullName: authUser.fullName,
      storage: params.storage,
    });

    return {
      ok: true,
      user: authUser,
      sessionPayload: {
        id: authUser.id,
        uid: authUser.uid,
        role: authUser.role,
        tokenVersion,
      },
    };
  } catch (error) {
    if (error instanceof GoogleAuthError) {
      return {
        ok: false,
        status: error.statusCode,
        error: error.message,
        code: error.code,
      };
    }
    console.error(
      'Google auth verification failed:',
      error instanceof Error ? error.message : 'unknown',
    );
    return {
      ok: false,
      status: 401,
      error: 'Failed to verify Google Sign-In token.',
    };
  }
}

export async function changeLocalUserPassword(params: {
  userId: number;
  currentPassword: string;
  newPassword: string;
}): Promise<
  | {
      ok: true;
      sessionPayload: { id: number; uid: string; role: UserRole; tokenVersion: number };
    }
  | { ok: false; status: 400 | 401; error: string }
> {
  const userRow = await findUserById(params.userId);
  if (!userRow || userRow.authProvider !== 'local' || !userRow.passwordHash) {
    return {
      ok: false,
      status: 400,
      error: 'Password changes are only supported for local accounts.',
    };
  }

  const valid = await verifyPassword(params.currentPassword, userRow.passwordHash);
  if (!valid) {
    return { ok: false, status: 401, error: 'Current password is incorrect.' };
  }

  const newHash = await hashPassword(params.newPassword);
  const updated = await updatePasswordAndBumpTokenVersion(userRow.id, newHash);

  await recordAuditLog({
    actorUserId: updated.id,
    actorLabel: `${updated.fullName} (${updated.role})`,
    action: 'password_changed',
    entityType: 'user',
    entityId: updated.id,
  });

  return {
    ok: true,
    sessionPayload: {
      id: updated.id,
      uid: updated.uid,
      role: updated.role as UserRole,
      tokenVersion: updated.tokenVersion,
    },
  };
}

export async function resetLocalPasswordWithPasscode(params: {
  email: string;
  adminPasscode: string;
  newPassword: string;
}): Promise<{ ok: true } | { ok: false; status: 401 | 403; error: string }> {
  const envPasscode = process.env['BHOOMI_ADMIN_PASSCODE']?.trim();
  if (!envPasscode) {
    return {
      ok: false,
      status: 403,
      error:
        'Password recovery is disabled because BHOOMI_ADMIN_PASSCODE is not configured on the server.',
    };
  }

  const passcodeValid = safeComparePasscode(params.adminPasscode, envPasscode);
  const email = params.email.trim().toLowerCase();
  const userRow = passcodeValid ? await findUserByEmail(email) : null;

  if (!passcodeValid || !userRow || userRow.authProvider !== 'local' || !userRow.isActive) {
    // Perform dummy scrypt work to keep error timing uniform across invalid passcode / unknown email
    await verifyPassword(params.newPassword, null);
    return {
      ok: false,
      status: 401,
      error: 'Invalid email or recovery passcode.',
    };
  }

  const newHash = await hashPassword(params.newPassword);
  const updated = await updatePasswordAndBumpTokenVersion(userRow.id, newHash);

  await recordAuditLog({
    actorUserId: updated.id,
    actorLabel: `${updated.fullName} (${updated.role})`,
    action: 'password_reset',
    entityType: 'user',
    entityId: updated.id,
    details: { method: 'admin_passcode' },
  });

  return { ok: true };
}

export async function logoutUserSession(user: AuthUser): Promise<void> {
  await bumpUserTokenVersion(user.id);
  await recordAuditLog({
    actorUserId: user.id,
    actorLabel: `${user.fullName} (${user.role})`,
    action: 'user_logout',
    entityType: 'user',
    entityId: user.id,
  });
}
