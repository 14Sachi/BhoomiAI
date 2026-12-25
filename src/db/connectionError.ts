import { maskSensitiveIds } from '../pipeline/piiRedaction.ts';

const DB_CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNRESET',
  'EPIPE',
  '28P01', // invalid_password
  '3D000', // invalid_catalog_name (database does not exist)
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
]);

const DB_CONNECTION_MESSAGE_PATTERN =
  /connection refused|connection terminated unexpectedly|server closed the connection unexpectedly|getaddrinfo|timeout expired|connect ECONNREFUSED|connect ENOENT.*\.s\.PGSQL|no pg_hba\.conf entry/i;

const REQUIRED_RUNTIME_ENV_KEYS = ['SQL_HOST', 'SQL_DB_NAME', 'SQL_USER', 'SQL_PASSWORD'] as const;

interface ErrorCandidate {
  code?: unknown;
  message?: unknown;
  cause?: unknown;
  errors?: unknown;
}

function unwrapRootCandidate(err: unknown): { code: string | null; message: string } {
  let current: unknown = err;
  let depth = 0;

  while (current && typeof current === 'object' && depth < 6) {
    const candidate = current as ErrorCandidate;

    if (candidate.cause && typeof candidate.cause === 'object') {
      current = candidate.cause;
      depth += 1;
      continue;
    }

    if (Array.isArray(candidate.errors) && candidate.errors.length > 0) {
      current = candidate.errors[0];
      depth += 1;
      continue;
    }

    break;
  }

  if (!current || typeof current !== 'object') {
    return { code: null, message: String(current ?? 'unknown database error') };
  }

  const leaf = current as ErrorCandidate;
  const code = typeof leaf.code === 'string' && leaf.code ? leaf.code : null;
  const message =
    typeof leaf.message === 'string' && leaf.message
      ? leaf.message
      : code
        ? `connection error (${code})`
        : 'unknown database error';

  return { code, message };
}

export function isDbConnectionError(err: unknown): boolean {
  const { code, message } = unwrapRootCandidate(err);
  if (code && DB_CONNECTION_ERROR_CODES.has(code)) {
    return true;
  }
  return DB_CONNECTION_MESSAGE_PATTERN.test(message);
}

/**
 * Produces an explicit, secret-free diagnostic when a Drizzle/pg failure is
 * caused by an unreachable or unconfigured PostgreSQL instance instead of
 * surfacing Drizzle's opaque "Failed query: ..." wrapper.
 */
export function formatDbConnectionError(
  err: unknown,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!isDbConnectionError(err)) {
    return null;
  }

  const { code, message } = unwrapRootCandidate(err);
  const detail = code && !message.includes(code) ? `${code}: ${message}` : message;

  const missingEnv = env['DATABASE_URL']?.trim()
    ? []
    : REQUIRED_RUNTIME_ENV_KEYS.filter((key) => !env[key]?.trim());

  if (missingEnv.length > 0) {
    return (
      `Database connection failed (${detail}). ` +
      `Missing required environment variable(s): ${missingEnv.join(', ')}. ` +
      `Ensure PostgreSQL is running and configured before running queries.`
    );
  }

  return (
    `Database connection failed (${detail}). ` +
    `Check that PostgreSQL is running and reachable with the configured ` +
    `SQL_HOST, SQL_PORT, SQL_DB_NAME, SQL_USER, and SQL_PASSWORD (or DATABASE_URL).`
  );
}

export function formatDbErrorMessage(
  err: unknown,
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = formatDbConnectionError(err, env);
  if (explicit) return maskSensitiveIds(explicit);
  return maskSensitiveIds(err instanceof Error ? err.message : 'unknown database error');
}

export function createExplicitDbError(
  err: unknown,
  env: Record<string, string | undefined> = process.env,
): Error {
  const explicit = formatDbConnectionError(err, env);
  if (explicit) {
    return new Error(explicit, { cause: err });
  }
  return err instanceof Error ? err : new Error(String(err));
}
