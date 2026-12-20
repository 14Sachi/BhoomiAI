import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool, type PoolConfig } from 'pg';
import { createExplicitDbError, formatDbErrorMessage } from './connectionError.ts';

export const MIGRATIONS_DIR = path.resolve(process.cwd(), 'drizzle');

export function isStartupMigrationsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env['BHOOMI_RUN_MIGRATIONS'] === 'true';
}

export function resolveMigrationDbConfig(
  env: Record<string, string | undefined> = process.env,
): PoolConfig {
  const connectionString = env['DATABASE_URL']?.trim();
  if (connectionString) {
    return {
      connectionString,
      max: 1,
      connectionTimeoutMillis: 15000,
    };
  }

  const host = env['SQL_HOST']?.trim();
  const database = env['SQL_DB_NAME']?.trim();
  const user = (env['SQL_ADMIN_USER'] || env['SQL_USER'] || '').trim();
  const password = env['SQL_ADMIN_PASSWORD'] || env['SQL_PASSWORD'] || '';
  const portRaw = env['SQL_PORT']?.trim();
  const port = portRaw ? Number(portRaw) : undefined;

  if (!host) throw new Error('SQL_HOST (or DATABASE_URL) must be set to run database migrations.');
  if (!database) {
    throw new Error('SQL_DB_NAME (or DATABASE_URL) must be set to run database migrations.');
  }
  if (!user) {
    throw new Error(
      'SQL_ADMIN_USER or SQL_USER (or DATABASE_URL) must be set to run database migrations.',
    );
  }
  if (!password) {
    throw new Error(
      'SQL_ADMIN_PASSWORD or SQL_PASSWORD (or DATABASE_URL) must be set to run database migrations.',
    );
  }
  if (port !== undefined && (!Number.isInteger(port) || port <= 0)) {
    throw new Error('SQL_PORT must be a positive integer when set.');
  }

  return {
    host,
    database,
    user,
    password,
    ...(port !== undefined ? { port } : {}),
    max: 1,
    connectionTimeoutMillis: 15000,
  };
}

export async function runDatabaseMigrations(options?: {
  migrationsFolder?: string;
  env?: Record<string, string | undefined>;
  pool?: Pool;
  migrateFn?: typeof migrate;
}): Promise<void> {
  const migrationsFolder = options?.migrationsFolder ?? MIGRATIONS_DIR;
  const runMigrate = options?.migrateFn ?? migrate;
  const ownPool = !options?.pool;
  const targetPool = options?.pool ?? new Pool(resolveMigrationDbConfig(options?.env));

  try {
    const migrationDb = drizzle(targetPool);
    await runMigrate(migrationDb, { migrationsFolder });
  } catch (err) {
    throw createExplicitDbError(err, options?.env);
  } finally {
    if (ownPool) {
      await targetPool.end().catch(() => {});
    }
  }
}

const __filename = fileURLToPath(import.meta.url);
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const isDirectRun =
  invokedPath === __filename && /^migrate\.(?:ts|js|mjs|cjs)$/.test(path.basename(invokedPath));
if (isDirectRun) {
  runDatabaseMigrations()
    .then(() => {
      console.log('[BhoomiAI] Database migrations applied successfully.');
      process.exit(0);
    })
    .catch((err) => {
      console.error(
        '[BhoomiAI] Database migration failed:',
        formatDbErrorMessage(err),
      );
      process.exit(1);
    });
}
