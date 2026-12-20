import { eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import {
  db,
  formatDbConnectionError,
  isDbConnectionError,
  pool as defaultPool,
} from '../../db/index.ts';
import { documents } from '../../db/schema.ts';
import { processQueuedDocument } from '../../pipeline/orchestrator.ts';
import { getStorageProvider, type StorageProvider } from '../../storage/storageProvider.ts';
import {
  DEFAULT_POLLING_INTERVAL_SECONDS,
  DEFAULT_RETRY_DELAY_SECONDS,
  DEFAULT_RETRY_LIMIT,
  getQueueConcurrency,
  PROCESS_DOCUMENT_QUEUE,
  type DocumentJobProcessor,
  type DocumentQueueLike,
  type ProcessDocumentJobPayload,
} from './documentQueue.ts';

export interface TableDocumentQueuePoolLike {
  query: Pool['query'];
}

export interface TableDocumentQueueOptions {
  pool?: TableDocumentQueuePoolLike;
  storage?: StorageProvider;
  concurrency?: number;
  retryLimit?: number;
  retryDelay?: number;
  retryBackoff?: boolean;
  pollingIntervalSeconds?: number;
  maxPollBackoffMs?: number;
  processor?: DocumentJobProcessor;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

interface ClaimedJobRow {
  id: number;
  document_id: number;
  actor_label: string;
  uploaded_by_user_id: number | null;
  attempts: number;
  max_attempts: number;
}

/**
 * Returns true when PostgreSQL rejected DDL/schema initialization due to insufficient privileges
 * (for example, Cloud SQL least-privilege runtime users without CREATE on the database).
 */
export function isQueuePermissionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown; cause?: unknown };
  if (candidate.code === '42501') return true;
  if (typeof candidate.message === 'string' && /permission denied/i.test(candidate.message)) {
    return true;
  }
  if (candidate.cause) {
    return isQueuePermissionError(candidate.cause);
  }
  return false;
}

function sanitizeError(error: unknown): string {
  const dbError = formatDbConnectionError(error);
  if (dbError) return dbError;
  if (error instanceof Error) return error.message;
  return 'Unknown queue error';
}

/**
 * PostgreSQL `public.document_jobs` queue driver used automatically when the runtime DB user
 * lacks permission to create the `pgboss` schema. Uses atomic `FOR UPDATE SKIP LOCKED` claims
 * so multiple server instances share work safely with retries and backoff.
 */
export class TableDocumentQueue implements DocumentQueueLike {
  readonly queueName = PROCESS_DOCUMENT_QUEUE;
  readonly schema = 'public';
  readonly concurrency: number;
  readonly retryLimit: number;
  readonly retryDelay: number;
  readonly retryBackoff: boolean;
  readonly pollingIntervalSeconds: number;

  private readonly pool: TableDocumentQueuePoolLike;
  private readonly storage: StorageProvider;
  private readonly processor?: DocumentJobProcessor;
  private readonly logger: Pick<Console, 'info' | 'warn' | 'error'>;
  private readonly maxPollBackoffMs: number;
  private started = false;
  private stopping = false;
  private workerActive = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private pollingInFlight = false;
  private consecutivePollFailures = 0;
  private lastPollErrorMessage: string | null = null;
  private readonly activeJobs = new Set<Promise<void>>();

  constructor(options: TableDocumentQueueOptions = {}) {
    this.pool = options.pool ?? defaultPool;
    this.storage = options.storage ?? getStorageProvider();
    this.concurrency = Math.max(1, Math.trunc(options.concurrency ?? getQueueConcurrency()));
    this.retryLimit = Math.max(0, Math.trunc(options.retryLimit ?? DEFAULT_RETRY_LIMIT));
    this.retryDelay = Math.max(0, Math.trunc(options.retryDelay ?? DEFAULT_RETRY_DELAY_SECONDS));
    this.retryBackoff = options.retryBackoff ?? true;
    this.pollingIntervalSeconds = Math.max(
      0.25,
      options.pollingIntervalSeconds ?? DEFAULT_POLLING_INTERVAL_SECONDS,
    );
    this.maxPollBackoffMs = Math.max(
      Math.round(this.pollingIntervalSeconds * 1000),
      options.maxPollBackoffMs ?? 30_000,
    );
    this.processor = options.processor;
    this.logger = options.logger ?? console;
  }

  async start(opts?: { startWorker?: boolean }): Promise<void> {
    if (!this.started) {
      // Fail fast if public.document_jobs has not been pushed/migrated yet
      await this.pool.query('SELECT id FROM document_jobs LIMIT 1');
      this.started = true;
      this.stopping = false;
    }
    if (opts?.startWorker !== false && !this.workerActive) {
      this.startWorkerLoop();
    }
  }

  private getNextPollDelayMs(): number {
    const baseMs = Math.round(this.pollingIntervalSeconds * 1000);
    if (this.consecutivePollFailures === 0) {
      return baseMs;
    }
    const exponent = Math.min(this.consecutivePollFailures, 6);
    return Math.min(this.maxPollBackoffMs, baseMs * 2 ** exponent);
  }

  private scheduleNextPoll(): void {
    if (this.stopping || !this.workerActive) return;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    const delayMs = this.getNextPollDelayMs();
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.drainAvailable().finally(() => {
        this.scheduleNextPoll();
      });
    }, delayMs);
    this.pollTimer.unref();
  }

  private startWorkerLoop(): void {
    this.workerActive = true;
    void this.drainAvailable().finally(() => {
      this.scheduleNextPoll();
    });
  }

  async enqueueDocument(payload: ProcessDocumentJobPayload): Promise<string | null> {
    if (!this.started) {
      await this.start({ startWorker: false });
    }
    const maxAttempts = this.retryLimit + 1;
    const result = await this.pool.query<{ id: number }>(
      `INSERT INTO document_jobs (document_id, actor_label, uploaded_by_user_id, status, attempts, max_attempts, available_at)
       VALUES ($1, $2, $3, 'queued', 0, $4, NOW())
       ON CONFLICT (document_id) DO NOTHING
       RETURNING id`,
      [payload.documentId, payload.actorLabel, payload.uploadedByUserId, maxAttempts],
    );

    const insertedId = result.rows[0]?.id;
    if (this.workerActive && insertedId !== undefined) {
      void this.drainAvailable();
    }
    return insertedId !== undefined ? String(insertedId) : null;
  }

  private async claimNextJob(): Promise<ClaimedJobRow | null> {
    const result = await this.pool.query<ClaimedJobRow>(
      `WITH candidate AS (
         SELECT id
         FROM document_jobs
         WHERE status = 'queued' AND available_at <= NOW()
         ORDER BY id ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE document_jobs j
       SET
         status = 'processing',
         attempts = j.attempts + 1,
         updated_at = NOW()
       FROM candidate
       WHERE j.id = candidate.id
       RETURNING j.id, j.document_id, j.actor_label, j.uploaded_by_user_id, j.attempts, j.max_attempts`,
    );
    return result.rows[0] ?? null;
  }

  async drainAvailable(): Promise<void> {
    if (this.stopping || this.pollingInFlight) return;
    this.pollingInFlight = true;
    try {
      while (!this.stopping && this.activeJobs.size < this.concurrency) {
        const job = await this.claimNextJob();
        if (!job) break;
        const jobPromise = this.runJob(job).finally(() => {
          this.activeJobs.delete(jobPromise);
          if (!this.stopping && this.workerActive) {
            void this.drainAvailable();
          }
        });
        this.activeJobs.add(jobPromise);
      }

      if (this.consecutivePollFailures > 0) {
        const failedCount = this.consecutivePollFailures;
        this.consecutivePollFailures = 0;
        this.lastPollErrorMessage = null;
        this.logger.info(
          `[BhoomiAI][Queue] document_jobs polling recovered after ${failedCount} transient error(s).`,
        );
      }
    } catch (err) {
      const detail = sanitizeError(err);
      this.consecutivePollFailures += 1;
      const isTransientConn = isDbConnectionError(err);

      if (isTransientConn) {
        if (this.lastPollErrorMessage !== detail) {
          this.lastPollErrorMessage = detail;
          const retrySec = Math.round(this.getNextPollDelayMs() / 100) / 10;
          this.logger.warn(
            `[BhoomiAI][Queue] document_jobs poll waiting for database reconnection (next retry in ${retrySec}s): ${detail}`,
          );
        }
      } else {
        this.lastPollErrorMessage = detail;
        this.logger.error(`[BhoomiAI][Queue] document_jobs poll error: ${detail}`);
      }
    } finally {
      this.pollingInFlight = false;
    }
  }

  private async runJob(job: ClaimedJobRow): Promise<void> {
    const retryCount = Math.max(0, job.attempts - 1);
    const retryLimit = Math.max(0, job.max_attempts - 1);
    const isFinalAttempt = job.attempts >= job.max_attempts;
    const payload: ProcessDocumentJobPayload = {
      documentId: job.document_id,
      actorLabel: job.actor_label,
      uploadedByUserId: job.uploaded_by_user_id,
    };

    try {
      if (this.processor) {
        await this.processor(payload, {
          storage: this.storage,
          actorLabel: payload.actorLabel,
          retryCount,
          retryLimit,
          isFinalAttempt,
        });
      } else {
        await processQueuedDocument(payload.documentId, {
          storage: this.storage,
          actorLabel: payload.actorLabel,
          isFinalAttempt,
          throwOnError: true,
        });
      }

      await this.pool.query(
        `UPDATE document_jobs
         SET status = 'completed', last_error = NULL, updated_at = NOW()
         WHERE id = $1`,
        [job.id],
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected processing error.';
      if (isFinalAttempt) {
        await this.pool
          .query(
            `UPDATE document_jobs
             SET status = 'failed', last_error = $2, updated_at = NOW()
             WHERE id = $1`,
            [job.id, message],
          )
          .catch((dbErr) => {
            console.error(
              `[BhoomiAI][Queue] Failed to mark document_jobs #${job.id} failed: ${sanitizeError(dbErr)}`,
            );
          });

        try {
          await db
            .update(documents)
            .set({
              processingStatus: 'failed',
              errorMessage: message,
              updatedAt: new Date(),
            })
            .where(eq(documents.id, payload.documentId));
        } catch (dbErr) {
          console.error(
            `[BhoomiAI][Queue] Failed to record terminal failure for document #${payload.documentId}: ${sanitizeError(dbErr)}`,
          );
        }
        return;
      }

      const delaySeconds = this.retryBackoff
        ? this.retryDelay * 2 ** Math.max(0, job.attempts - 1)
        : this.retryDelay;
      await this.pool
        .query(
          `UPDATE document_jobs
           SET
             status = 'queued',
             last_error = $2,
             available_at = NOW() + ($3::double precision * INTERVAL '1 second'),
             updated_at = NOW()
           WHERE id = $1`,
          [job.id, message, delaySeconds],
        )
        .catch((dbErr) => {
          console.error(
            `[BhoomiAI][Queue] Failed to requeue document_jobs #${job.id}: ${sanitizeError(dbErr)}`,
          );
        });
    }
  }

  async stop(timeoutMs = 10000): Promise<void> {
    if (!this.started) return;
    this.stopping = true;
    this.started = false;
    this.workerActive = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.activeJobs.size === 0) return;
    await Promise.race([
      Promise.allSettled(Array.from(this.activeJobs)),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        timer.unref();
      }),
    ]);
  }
}
