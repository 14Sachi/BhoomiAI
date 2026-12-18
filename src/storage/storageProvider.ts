import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Storage } from '@google-cloud/storage';

export type StorageDriver = 'local' | 'gcs';

export interface StoragePutOptions {
  contentType?: string;
}

export interface StorageProvider {
  readonly driver: StorageDriver;
  put(key: string, data: Buffer | Readable, options?: StoragePutOptions): Promise<void>;
  getStream(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
}

export class StorageNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(key: string) {
    super(`Stored object not found for key: ${key}`);
    this.name = 'StorageNotFoundError';
  }
}

export class StorageConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageConfigError';
  }
}

export function normalizeStorageKey(rawKey: string): string {
  const key = rawKey.trim();
  if (!key || key.includes('\0') || key.includes('\\') || key.startsWith('/')) {
    throw new Error(`Invalid storage key: "${rawKey}"`);
  }
  const segments = key.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Unsafe storage key path segment in "${rawKey}"`);
  }
  return segments.join('/');
}

function assertSingleFilename(filename: string): string {
  const trimmed = filename.trim();
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0')
  ) {
    throw new Error(`Invalid stored filename: "${filename}"`);
  }
  return trimmed;
}

export function originalStorageKey(storedFilename: string): string {
  return `originals/${assertSingleFilename(storedFilename)}`;
}

export function processedStorageKey(processedFilename: string): string {
  return `processed/${assertSingleFilename(processedFilename)}`;
}

export async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export class LocalDiskStorageProvider implements StorageProvider {
  readonly driver = 'local' as const;
  readonly rootDir: string;

  constructor(rootDir: string = path.resolve(process.cwd(), 'uploads')) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolveConfinedPath(rawKey: string): string {
    const normalized = normalizeStorageKey(rawKey);
    const resolved = path.resolve(this.rootDir, normalized);
    if (!resolved.startsWith(this.rootDir + path.sep)) {
      throw new Error(`Resolved path escapes storage root for key "${rawKey}"`);
    }
    return resolved;
  }

  async put(key: string, data: Buffer | Readable): Promise<void> {
    const targetPath = this.resolveConfinedPath(key);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    if (Buffer.isBuffer(data)) {
      await fs.writeFile(targetPath, data);
      return;
    }
    await pipeline(data, createWriteStream(targetPath));
  }

  async getStream(key: string): Promise<Readable> {
    const targetPath = this.resolveConfinedPath(key);
    try {
      await fs.access(targetPath);
    } catch {
      throw new StorageNotFoundError(key);
    }
    return createReadStream(targetPath);
  }

  async delete(key: string): Promise<void> {
    const targetPath = this.resolveConfinedPath(key);
    try {
      await fs.unlink(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return;
      }
      throw error;
    }
  }
}

export interface GcsFileLike {
  save(
    data: Buffer,
    options?: { resumable?: boolean; contentType?: string },
  ): Promise<void>;
  createWriteStream(options?: { resumable?: boolean; contentType?: string }): NodeJS.WritableStream;
  exists(): Promise<[boolean, ...unknown[]]>;
  createReadStream(): Readable;
  delete(options?: { ignoreNotFound?: boolean }): Promise<unknown>;
}

export interface GcsBucketLike {
  file(name: string): GcsFileLike;
}

export class GcsStorageProvider implements StorageProvider {
  readonly driver = 'gcs' as const;
  readonly bucketName: string;
  readonly keyPrefix: string;
  private readonly bucket: GcsBucketLike;

  constructor(options: {
    bucketName: string;
    keyPrefix?: string;
    projectId?: string;
    bucket?: GcsBucketLike;
  }) {
    const trimmedBucket = options.bucketName.trim();
    if (!trimmedBucket) {
      throw new StorageConfigError('GCS_BUCKET environment variable is required when STORAGE_DRIVER=gcs.');
    }
    this.bucketName = trimmedBucket;
    const rawPrefix = (options.keyPrefix ?? '').trim().replace(/^\/+|\/+$/g, '');
    this.keyPrefix = rawPrefix ? normalizeStorageKey(rawPrefix) : '';

    if (options.bucket) {
      this.bucket = options.bucket;
    } else {
      const storage = new Storage(options.projectId ? { projectId: options.projectId } : undefined);
      this.bucket = storage.bucket(this.bucketName);
    }
  }

  private toObjectName(key: string): string {
    const normalized = normalizeStorageKey(key);
    return this.keyPrefix ? `${this.keyPrefix}/${normalized}` : normalized;
  }

  async put(key: string, data: Buffer | Readable, options?: StoragePutOptions): Promise<void> {
    const objectName = this.toObjectName(key);
    const file = this.bucket.file(objectName);
    if (Buffer.isBuffer(data)) {
      await file.save(data, {
        resumable: false,
        ...(options?.contentType ? { contentType: options.contentType } : {}),
      });
      return;
    }
    const writeStream = file.createWriteStream({
      resumable: false,
      ...(options?.contentType ? { contentType: options.contentType } : {}),
    });
    await pipeline(data, writeStream);
  }

  async getStream(key: string): Promise<Readable> {
    const objectName = this.toObjectName(key);
    const file = this.bucket.file(objectName);
    const [exists] = await file.exists();
    if (!exists) {
      throw new StorageNotFoundError(key);
    }
    return file.createReadStream();
  }

  async delete(key: string): Promise<void> {
    const objectName = this.toObjectName(key);
    await this.bucket.file(objectName).delete({ ignoreNotFound: true });
  }
}

export function createStorageProvider(
  env: Record<string, string | undefined> = process.env,
): StorageProvider {
  let rawDriver = (env['STORAGE_DRIVER'] || 'local').trim().toLowerCase();
  const isProd = (env['NODE_ENV'] || '').trim().toLowerCase() === 'production';

  if (rawDriver === 'driver' && !isProd) {
    console.warn(
      '[BhoomiAI] Warning: STORAGE_DRIVER is set to placeholder "driver"; falling back to "local" storage driver in non-production.',
    );
    rawDriver = 'local';
  }

  if (rawDriver === 'local') {
    const localRoot = env['LOCAL_STORAGE_DIR']?.trim()
      ? path.resolve(env['LOCAL_STORAGE_DIR'].trim())
      : path.resolve(process.cwd(), 'uploads');
    return new LocalDiskStorageProvider(localRoot);
  }

  if (rawDriver === 'gcs') {
    const bucketName = (env['GCS_BUCKET'] || '').trim();
    if (!bucketName) {
      throw new StorageConfigError(
        'GCS_BUCKET environment variable is required when STORAGE_DRIVER=gcs.',
      );
    }
    const keyPrefix = env['GCS_KEY_PREFIX']?.trim() || undefined;
    const projectId =
      (env['GCP_PROJECT_ID'] || env['FIREBASE_PROJECT_ID'] || '').trim() || undefined;
    return new GcsStorageProvider({ bucketName, keyPrefix, projectId });
  }

  throw new StorageConfigError(
    `Invalid STORAGE_DRIVER "${rawDriver}". Expected "local" or "gcs".`,
  );
}

let cachedStorageProvider: StorageProvider | null = null;

export function getStorageProvider(): StorageProvider {
  if (!cachedStorageProvider) {
    cachedStorageProvider = createStorageProvider(process.env);
  }
  return cachedStorageProvider;
}

export function resetStorageProviderCache(): void {
  cachedStorageProvider = null;
}
