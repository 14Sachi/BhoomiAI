import { EventEmitter } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import type { Pool, PoolClient, QueryConfig, QueryResult } from 'pg';

interface PendingWaiter {
  resolve: () => void;
}

class AsyncMutex {
  private locked = false;
  private waiters: PendingWaiter[] = [];

  async acquire(): Promise<void> {
    if (!this.locked) {
      this.locked = true;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push({ resolve });
    });
  }

  release(): void {
    const next = this.waiters.shift();
    if (next) {
      next.resolve();
    } else {
      this.locked = false;
    }
  }
}

function normalizeQueryArgs(
  textOrConfig: string | QueryConfig,
  valuesArg?: unknown[],
): { text: string; values: unknown[]; rowMode?: 'array' } {
  if (typeof textOrConfig === 'string') {
    return {
      text: textOrConfig,
      values: valuesArg ?? [],
    };
  }
  return {
    text: textOrConfig.text,
    values: valuesArg ?? textOrConfig.values ?? [],
    rowMode:
      (textOrConfig as QueryConfig & { rowMode?: string }).rowMode === 'array'
        ? 'array'
        : undefined,
  };
}

/**
 * Wraps an in-process PGlite (real compiled PostgreSQL WASM) instance with a
 * `pg.Pool`-compatible interface so Drizzle (`drizzle-orm/node-postgres`) and
 * `runDatabaseMigrations` execute against real PostgreSQL with zero Docker or
 * external server setup, while serializing checked-out clients via a mutex so
 * concurrent transactions and advisory locks never interleave on PGlite's session.
 */
export class PGlitePoolAdapter extends EventEmitter {
  readonly pglite: PGlite;
  private readonly mutex = new AsyncMutex();
  private closed = false;

  constructor(pglite?: PGlite) {
    super();
    this.pglite = pglite ?? new PGlite();
  }

  private async execQuery(
    textOrConfig: string | QueryConfig,
    valuesArg?: unknown[],
  ): Promise<QueryResult> {
    const { text, values, rowMode } = normalizeQueryArgs(textOrConfig, valuesArg);
    const result = await this.pglite.query(text, values, rowMode ? { rowMode } : undefined);
    return {
      rows: result.rows as Record<string, unknown>[],
      rowCount: result.affectedRows ?? result.rows.length,
      command: '',
      oid: 0,
      fields: result.fields.map((f) => ({
        name: f.name,
        tableID: 0,
        columnID: 0,
        dataTypeID: f.dataTypeID,
        dataTypeSize: -1,
        dataTypeModifier: -1,
        format: 'text',
      })),
    };
  }

  async query(textOrConfig: string | QueryConfig, valuesArg?: unknown[]): Promise<QueryResult> {
    if (this.closed) {
      throw new Error('Cannot query a closed PGlite pool.');
    }
    await this.mutex.acquire();
    try {
      return await this.execQuery(textOrConfig, valuesArg);
    } finally {
      this.mutex.release();
    }
  }

  async connect(): Promise<PoolClient> {
    if (this.closed) {
      throw new Error('Cannot connect to a closed PGlite pool.');
    }
    await this.mutex.acquire();
    let released = false;

    const client = {
      query: (textOrConfig: string | QueryConfig, valuesArg?: unknown[]) => {
        if (released) {
          return Promise.reject(new Error('Client has already been released.'));
        }
        return this.execQuery(textOrConfig, valuesArg);
      },
      release: () => {
        if (!released) {
          released = true;
          this.mutex.release();
        }
      },
    };

    return client as unknown as PoolClient;
  }

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.closed) {
      throw new Error('Cannot execute on a closed PGlite pool.');
    }
    await this.mutex.acquire();
    try {
      return await fn();
    } finally {
      this.mutex.release();
    }
  }

  async end(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pglite.close();
  }
}

export async function createMigratedPGlitePool(): Promise<PGlitePoolAdapter> {
  const adapter = new PGlitePoolAdapter();
  await adapter.pglite.waitReady;
  global._postgresPool = adapter as unknown as Pool;
  const { runDatabaseMigrations } = await import('../db/migrate.ts');
  await runDatabaseMigrations({ pool: adapter as unknown as Pool });
  return adapter;
}

/**
 * Truncates all user tables in the public schema (preserving migration metadata)
 * so a single migrated PGlite instance can be reused across tests in a file.
 */
export async function resetPGliteTables(pool: PGlitePoolAdapter): Promise<void> {
  const { rows } = await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '__drizzle_migrations' ORDER BY tablename`,
  );
  if (rows.length === 0) return;
  const quoted = rows.map((row) => `"${String(row['tablename']).replace(/"/g, '""')}"`).join(', ');
  await pool.query(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
}
