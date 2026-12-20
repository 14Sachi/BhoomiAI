import { createHash } from 'node:crypto';
import type { ClientRateLimitInfo, IncrementResponse, Options, Store } from 'express-rate-limit';
import type { Pool } from 'pg';
import { formatDbConnectionError, pool as defaultPool } from '../../db/index.ts';

export const DEFAULT_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

export interface RateLimitPoolLike {
  query: Pool['query'];
}

export interface PostgresRateLimitStoreOptions {
  /** Logical namespace isolating limiter buckets inside the shared rate_limits table. */
  prefix: string;
  /** Database pool to query (defaults to the application's shared PostgreSQL pool). */
  pool?: RateLimitPoolLike;
  /** Fallback window duration (ms) when init() has not yet been invoked. */
  windowMs?: number;
  /** Periodic expired-row sweep interval (ms). Set <= 0 to disable the background timer. */
  cleanupIntervalMs?: number;
}

const activeStores = new Set<PostgresRateLimitStore>();

function hashBucketKey(prefix: string, rawKey: string): string {
  // Store a deterministic SHA-256 digest instead of raw IPs or email addresses.
  const digest = createHash('sha256').update(rawKey, 'utf8').digest('hex');
  return `${prefix}:${digest}`;
}

/**
 * PostgreSQL-backed `express-rate-limit` Store for multi-instance deployments.
 * Uses an atomic `INSERT ... ON CONFLICT DO UPDATE` statement so concurrent
 * instances share exact counters and survive process restarts without Redis.
 */
export class PostgresRateLimitStore implements Store {
  readonly prefix: string;
  readonly localKeys = false;

  private readonly pool: RateLimitPoolLike;
  private windowMs: number;
  private readonly cleanupIntervalMs: number;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private cleanupInFlight: Promise<number> | null = null;

  constructor(options: PostgresRateLimitStoreOptions) {
    if (!options.prefix || !options.prefix.trim()) {
      throw new Error('PostgresRateLimitStore requires a non-empty prefix.');
    }
    this.prefix = options.prefix.trim();
    this.pool = options.pool ?? defaultPool;
    this.windowMs = options.windowMs ?? 15 * 60 * 1000;
    this.cleanupIntervalMs = options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
    activeStores.add(this);
    this.startCleanupTimer();
  }

  init(options: Options): void {
    if (Number.isFinite(options.windowMs) && options.windowMs > 0) {
      this.windowMs = options.windowMs;
    }
  }

  private startCleanupTimer(): void {
    if (this.cleanupTimer || !Number.isFinite(this.cleanupIntervalMs) || this.cleanupIntervalMs <= 0) {
      return;
    }
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpired().catch((err) => {
        const detail =
          formatDbConnectionError(err) ?? (err instanceof Error ? err.message : String(err));
        console.warn(`[BhoomiAI] Rate limit cleanup warning (${this.prefix}): ${detail}`);
      });
    }, this.cleanupIntervalMs);
    this.cleanupTimer.unref();
  }

  async cleanupExpired(): Promise<number> {
    if (this.cleanupInFlight) {
      return this.cleanupInFlight;
    }
    const run = (async () => {
      const result = await this.pool.query('DELETE FROM rate_limits WHERE reset_at <= NOW()');
      return result.rowCount ?? 0;
    })();
    this.cleanupInFlight = run;
    try {
      return await run;
    } finally {
      this.cleanupInFlight = null;
    }
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const dbKey = hashBucketKey(this.prefix, key);
    const result = await this.pool.query<{ hits: number | string; reset_at: Date | string }>(
      'SELECT hits, reset_at FROM rate_limits WHERE key = $1 AND reset_at > NOW()',
      [dbKey],
    );
    const row = result.rows[0];
    if (!row) {
      return undefined;
    }
    return {
      totalHits: Number(row.hits),
      resetTime: row.reset_at instanceof Date ? row.reset_at : new Date(row.reset_at),
    };
  }

  async increment(key: string): Promise<IncrementResponse> {
    const dbKey = hashBucketKey(this.prefix, key);
    const result = await this.pool.query<{ hits: number | string; reset_at: Date | string }>(
      `INSERT INTO rate_limits (key, hits, reset_at)
       VALUES ($1, 1, NOW() + ($2::double precision * INTERVAL '1 millisecond'))
       ON CONFLICT (key) DO UPDATE
       SET
         hits = CASE
           WHEN rate_limits.reset_at <= NOW() THEN 1
           ELSE rate_limits.hits + 1
         END,
         reset_at = CASE
           WHEN rate_limits.reset_at <= NOW() THEN NOW() + ($2::double precision * INTERVAL '1 millisecond')
           ELSE rate_limits.reset_at
         END
       RETURNING hits, reset_at`,
      [dbKey, this.windowMs],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('PostgreSQL rate limit increment returned no row.');
    }
    return {
      totalHits: Number(row.hits),
      resetTime: row.reset_at instanceof Date ? row.reset_at : new Date(row.reset_at),
    };
  }

  async decrement(key: string): Promise<void> {
    const dbKey = hashBucketKey(this.prefix, key);
    await this.pool.query(
      `UPDATE rate_limits
       SET hits = GREATEST(0, hits - 1)
       WHERE key = $1 AND reset_at > NOW()`,
      [dbKey],
    );
  }

  async resetKey(key: string): Promise<void> {
    const dbKey = hashBucketKey(this.prefix, key);
    await this.pool.query('DELETE FROM rate_limits WHERE key = $1', [dbKey]);
  }

  async resetAll(): Promise<void> {
    await this.pool.query('DELETE FROM rate_limits WHERE key LIKE $1', [`${this.prefix}:%`]);
  }

  shutdown(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    activeStores.delete(this);
  }
}

export function shutdownRateLimitStores(): void {
  for (const store of Array.from(activeStores)) {
    store.shutdown();
  }
}
