import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import type { Pool, QueryResult } from 'pg';
import { fromPglite, PgBoss, type ConstructorOptions, type JobWithMetadata } from 'pg-boss';
import { db, formatDbConnectionError, pool as defaultPool } from '../../db/index.ts';
import { documents } from '../../db/schema.ts';
import { processQueuedDocument } from '../../pipeline/orchestrator.ts';
import { maskSensitiveIds } from '../../pipeline/piiRedaction.ts';
import { getStorageProvider, type StorageProvider } from '../../storage/storageProvider.ts';

type QueueDatabase = NonNullable<ConstructorOptions['db']>;

export const PROCESS_DOCUMENT_QUEUE = 'process-document';
export const PG_BOSS_SCHEMA = 'pgboss';
export const DEFAULT_QUEUE_CONCURRENCY = 2;
export const DEFAULT_RETRY_LIMIT = 3;
export const DEFAULT_RETRY_DELAY_SECONDS = 2;
export const DEFAULT_POLLING_INTERVAL_SECONDS = 1;

export interface ProcessDocumentJobPayload {
  documentId: number;
  actorLabel: string;
  uploadedByUserId: number | null;
}

export interface DocumentQueueLike {
  enqueueDocument(payload: ProcessDocumentJobPayload): Promise<string | null>;
}

export interface DocumentQueueProcessorContext {
  storage: StorageProvider;
  actorLabel: string;
  retryCount: number;
  retryLimit: number;
  isFinalAttempt: boolean;
}

export type DocumentJobProcessor = (
  payload: ProcessDocumentJobPayload,
  context: DocumentQueueProcessorContext,
) => Promise<void>;

export interface CreateDocumentQueueOptions {
  pool?: Pool;
  pglite?: PGlite;
  runExclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
  storage?: StorageProvider;
  schema?: string;
  concurrency?: number;
  retryLimit?: number;
  retryDelay?: number;
  retryBackoff?: boolean;
  retryDelayMax?: number;
  pollingIntervalSeconds?: number;
  supervise?: boolean;
  processor?: DocumentJobProcessor;
}

export function getQueueConcurrency(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['QUEUE_CONCURRENCY'] ?? env['PG_BOSS_CONCURRENCY'];
  if (!raw) return DEFAULT_QUEUE_CONCURRENCY;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_QUEUE_CONCURRENCY;
  }
  return Math.min(parsed, 32);
}

export function createPoolDbAdapter(pgPool: Pool): QueueDatabase {
  return {
    async executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }> {
      const result = (
        values && values.length > 0 ? await pgPool.query(text, values) : await pgPool.query(text)
      ) as QueryResult | QueryResult[];
      if (Array.isArray(result)) {
        return { rows: result.flatMap((entry) => entry.rows ?? []) };
      }
      return { rows: result.rows ?? [] };
    },
  };
}

function createMutexWrappedPgliteDb(
  pglite: PGlite,
  runExclusive?: <T>(fn: () => Promise<T>) => Promise<T>,
): QueueDatabase {
  const baseDb = fromPglite(pglite);
  if (!runExclusive) return baseDb;

  const wrapped: QueueDatabase = {
    executeSql(text: string, values?: unknown[]) {
      return runExclusive(() => baseDb.executeSql(text, values));
    },
  };
  if (baseDb.setSessionStatements) {
    wrapped.setSessionStatements = (statements: string[]) =>
      runExclusive(() => baseDb.setSessionStatements!(statements));
  }
  return wrapped;
}

function sanitizeQueueError(error: unknown): string {
  const dbError = formatDbConnectionError(error);
  if (dbError) return maskSensitiveIds(dbError);
  if (error instanceof Error) return maskSensitiveIds(error.message);
  return 'Unknown queue error';
}

export class DocumentQueue {
  readonly boss: PgBoss;
  readonly queueName = PROCESS_DOCUMENT_QUEUE;
  readonly schema: string;
  readonly concurrency: number;
  readonly retryLimit: number;
  readonly retryDelay: number;
  readonly retryBackoff: boolean;
  readonly retryDelayMax?: number;
  readonly pollingIntervalSeconds: number;
  private readonly storage: StorageProvider;
  private readonly processor?: DocumentJobProcessor;
  private started = false;
  private workerId: string | null = null;

  constructor(options: CreateDocumentQueueOptions = {}) {
    this.schema = options.schema ?? PG_BOSS_SCHEMA;
    this.concurrency = Math.max(1, Math.trunc(options.concurrency ?? getQueueConcurrency()));
    this.retryLimit = Math.max(0, Math.trunc(options.retryLimit ?? DEFAULT_RETRY_LIMIT));
    this.retryDelay = Math.max(0, Math.trunc(options.retryDelay ?? DEFAULT_RETRY_DELAY_SECONDS));
    this.retryBackoff = options.retryBackoff ?? true;
    this.retryDelayMax = options.retryDelayMax;
    // pg-boss requires pollingIntervalSeconds >= 0.5
    this.pollingIntervalSeconds = Math.max(
      0.5,
      options.pollingIntervalSeconds ?? DEFAULT_POLLING_INTERVAL_SECONDS,
    );
    this.storage = options.storage ?? getStorageProvider();
    this.processor = options.processor;

    const bossConfig: ConstructorOptions = options.pglite
      ? {
          db: createMutexWrappedPgliteDb(options.pglite, options.runExclusive),
          backend: 'pglite',
          schema: this.schema,
          supervise: options.supervise ?? false,
          schedule: false,
        }
      : {
          db: createPoolDbAdapter(options.pool ?? defaultPool),
          schema: this.schema,
          supervise: options.supervise ?? true,
          schedule: false,
        };

    this.boss = new PgBoss(bossConfig);
    this.boss.on('error', (err) => {
      console.error(`[BhoomiAI][Queue] pg-boss error: ${sanitizeQueueError(err)}`);
    });
  }

  async start(opts?: { startWorker?: boolean }): Promise<void> {
    if (!this.started) {
      await this.boss.start();
      await this.boss.createQueue(this.queueName, {
        retryLimit: this.retryLimit,
        retryBackoff: this.retryBackoff,
        retryDelay: this.retryDelay,
        ...(this.retryDelayMax !== undefined ? { retryDelayMax: this.retryDelayMax } : {}),
      });
      this.started = true;
    }

    if (opts?.startWorker !== false && !this.workerId) {
      await this.startWorker();
    }
  }

  async startWorker(): Promise<string> {
    if (!this.started) {
      await this.start({ startWorker: false });
    }
    if (this.workerId) return this.workerId;

    this.workerId = await this.boss.work<ProcessDocumentJobPayload>(
      this.queueName,
      {
        localConcurrency: this.concurrency,
        batchSize: 1,
        includeMetadata: true,
        pollingIntervalSeconds: this.pollingIntervalSeconds,
      },
      async (jobs) => {
        const job = jobs[0] as JobWithMetadata<ProcessDocumentJobPayload> | undefined;
        if (!job) return;
        const payload = job.data;
        const retryLimit = Number.isFinite(job.retryLimit) ? job.retryLimit : this.retryLimit;
        const retryCount = Number.isFinite(job.retryCount) ? job.retryCount : 0;
        const isFinalAttempt = retryCount >= retryLimit;

        try {
          if (this.processor) {
            await this.processor(payload, {
              storage: this.storage,
              actorLabel: payload.actorLabel,
              retryCount,
              retryLimit,
              isFinalAttempt,
            });
            return;
          }

          await processQueuedDocument(payload.documentId, {
            storage: this.storage,
            actorLabel: payload.actorLabel,
            isFinalAttempt,
            throwOnError: true,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unexpected processing error.';
          if (isFinalAttempt) {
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
                `[BhoomiAI][Queue] Failed to record terminal failure for document #${payload.documentId}: ${sanitizeQueueError(dbErr)}`,
              );
            }
          }
          throw error;
        }
      },
    );

    return this.workerId;
  }

  async enqueueDocument(payload: ProcessDocumentJobPayload): Promise<string | null> {
    if (!this.started) {
      await this.start({ startWorker: false });
    }
    return this.boss.send(this.queueName, payload, {
      singletonKey: `${this.queueName}:${payload.documentId}`,
    });
  }

  async getJobById(jobId: string): Promise<JobWithMetadata<ProcessDocumentJobPayload> | null> {
    return this.boss.getJobById<ProcessDocumentJobPayload>(this.queueName, jobId);
  }

  async stop(timeoutMs = 10000): Promise<void> {
    if (!this.started) return;
    this.started = false;
    this.workerId = null;
    await this.boss.stop({ graceful: true, timeout: timeoutMs });
  }
}

let singletonQueue: DocumentQueue | null = null;

export function getDocumentQueue(options?: CreateDocumentQueueOptions): DocumentQueue {
  if (!singletonQueue) {
    singletonQueue = new DocumentQueue(options);
  }
  return singletonQueue;
}

export async function startDocumentQueue(
  options?: CreateDocumentQueueOptions & { startWorker?: boolean },
): Promise<DocumentQueue> {
  const queue = getDocumentQueue(options);
  await queue.start({ startWorker: options?.startWorker ?? true });
  return queue;
}

export async function stopDocumentQueue(timeoutMs = 10000): Promise<void> {
  if (!singletonQueue) return;
  const active = singletonQueue;
  singletonQueue = null;
  await active.stop(timeoutMs);
}

export async function enqueueDocumentProcessing(
  payload: ProcessDocumentJobPayload,
): Promise<string | null> {
  return getDocumentQueue().enqueueDocument(payload);
}
