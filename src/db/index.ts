import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';
export {
  createExplicitDbError,
  formatDbConnectionError,
  formatDbErrorMessage,
  isDbConnectionError,
} from './connectionError.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

const TRANSIENT_DISCONNECT_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
]);

const TRANSIENT_DISCONNECT_PATTERN =
  /connection terminated unexpectedly|server closed the connection unexpectedly|connect ENOENT.*\.s\.PGSQL/i;

export function isTransientIdleDisconnect(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { code?: unknown; message?: unknown };
  if (typeof candidate.code === 'string' && TRANSIENT_DISCONNECT_CODES.has(candidate.code)) {
    return true;
  }
  return (
    typeof candidate.message === 'string' && TRANSIENT_DISCONNECT_PATTERN.test(candidate.message)
  );
}

export function formatPoolErrorDetail(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err);
  const candidate = err as { code?: unknown; message?: unknown };
  const code = typeof candidate.code === 'string' && candidate.code ? candidate.code : null;
  const message =
    typeof candidate.message === 'string' && candidate.message
      ? candidate.message
      : 'unknown pool error';
  return code ? `${code}: ${message}` : message;
}

export function handleIdlePoolError(
  err: unknown,
  logger: Pick<Console, 'warn' | 'error'> = console,
): void {
  const detail = formatPoolErrorDetail(err);
  if (isTransientIdleDisconnect(err)) {
    logger.warn(
      `[BhoomiAI] Idle PostgreSQL client disconnected (${detail}); pool will reconnect on next query.`,
    );
    return;
  }
  logger.error(`[BhoomiAI] Unexpected error on idle SQL pool client: ${detail}`);
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max: 10,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
    });

    global._postgresPool.on('error', (err) => {
      handleIdlePoolError(err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
export { pool };
