/**
 * BhoomiAI - Security Hardening, Magic-Byte Validator & Metrics
 * Enforces OWASP ASVS Level 2 principles, non-PII structured logging,
 * rate limiting, and Prometheus telemetry.
 */

import { Request, Response, NextFunction } from 'express';

// File magic bytes signatures
const MAGIC_SIGNATURES: { mime: string; bytes: number[] }[] = [
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'application/pdf', bytes: [0x25, 0x50, 0x44, 0x46] }, // %PDF
];

export function validateMagicBytes(buffer: Buffer): { valid: boolean; detectedMime?: string; error?: string } {
  if (!buffer || buffer.length < 8) {
    return { valid: false, error: 'File too small or empty to verify magic header.' };
  }

  for (const sig of MAGIC_SIGNATURES) {
    let match = true;
    for (let i = 0; i < sig.bytes.length; i++) {
      if (buffer[i] !== sig.bytes[i]) {
        match = false;
        break;
      }
    }
    if (match) {
      return { valid: true, detectedMime: sig.mime };
    }
  }

  return {
    valid: false,
    error: 'Security verification failed: File content signature does not match allowed types (JPEG, PNG, PDF). Potential polyglot or disguised executable.',
  };
}

// In-Memory Rate Limiter (sliding window 1 minute, 120 requests)
interface RateBucket {
  tokens: number;
  lastRefill: number;
}

const rateBuckets = new Map<string, RateBucket>();
const MAX_TOKENS = 150;
const REFILL_RATE_MS = 60000; // 150 requests per minute

export function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
  const clientIp = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
  const now = Date.now();

  let bucket = rateBuckets.get(clientIp);
  if (!bucket) {
    bucket = { tokens: MAX_TOKENS - 1, lastRefill: now };
    rateBuckets.set(clientIp, bucket);
    return next();
  }

  // Refill tokens
  const elapsed = now - bucket.lastRefill;
  if (elapsed > REFILL_RATE_MS) {
    bucket.tokens = MAX_TOKENS;
    bucket.lastRefill = now;
  }

  if (bucket.tokens > 0) {
    bucket.tokens--;
    return next();
  }

  metricsCollector.recordRateLimitHit();
  res.status(429).json({
    error: 'Too Many Requests',
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Rate limit exceeded. Please wait before retrying state operations.',
    retryAfterSeconds: 30,
  });
}

// Structured Non-PII Logger
export function logStructured(level: 'INFO' | 'WARN' | 'ERROR' | 'AUDIT', message: string, metadata: Record<string, unknown> = {}): void {
  // Hard Rule: Structured JSON logs must NEVER contain land record field values or citizen PII.
  const sanitized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(metadata)) {
    // Exclude potential PII keys
    if (/owner|name|aadhaar|phone|address|field_value/i.test(k)) {
      sanitized[k] = '[REDACTED_BY_POLICY]';
    } else {
      sanitized[k] = v;
    }
  }

  const logEntry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...sanitized,
  };

  if (level === 'ERROR') {
    console.error(JSON.stringify(logEntry));
  } else {
    console.log(JSON.stringify(logEntry));
  }
}

// Prometheus Metrics Collector
class MetricsCollector {
  private requestCount = 0;
  private errorCount = 0;
  private ocrJobsTotal = 0;
  private makerCheckerBlocks = 0;
  private rateLimitHits = 0;
  private totalVerifiedCount = 0;

  public recordRequest(isError: boolean): void {
    this.requestCount++;
    if (isError) this.errorCount++;
  }

  public recordOcrJob(): void {
    this.ocrJobsTotal++;
  }

  public recordMakerCheckerBlock(): void {
    this.makerCheckerBlocks++;
  }

  public recordRateLimitHit(): void {
    this.rateLimitHits++;
  }

  public recordVerification(): void {
    this.totalVerifiedCount++;
  }

  public getPrometheusText(): string {
    return [
      '# HELP bhoomi_http_requests_total Total HTTP requests processed',
      '# TYPE bhoomi_http_requests_total counter',
      `bhoomi_http_requests_total ${this.requestCount}`,
      '# HELP bhoomi_http_errors_total Total HTTP error responses (4xx/5xx)',
      '# TYPE bhoomi_http_errors_total counter',
      `bhoomi_http_errors_total ${this.errorCount}`,
      '# HELP bhoomi_ocr_jobs_total Total document OCR jobs queued and executed',
      '# TYPE bhoomi_ocr_jobs_total counter',
      `bhoomi_ocr_jobs_total ${this.ocrJobsTotal}`,
      '# HELP bhoomi_maker_checker_blocks_total Segregation of duty verification blocks',
      '# TYPE bhoomi_maker_checker_blocks_total counter',
      `bhoomi_maker_checker_blocks_total ${this.makerCheckerBlocks}`,
      '# HELP bhoomi_rate_limit_hits_total Total requests rejected due to rate limits',
      '# TYPE bhoomi_rate_limit_hits_total counter',
      `bhoomi_rate_limit_hits_total ${this.rateLimitHits}`,
      '# HELP bhoomi_records_verified_total Total land records verified by human reviewers',
      '# TYPE bhoomi_records_verified_total counter',
      `bhoomi_records_verified_total ${this.totalVerifiedCount}`,
    ].join('\n');
  }
}

export const metricsCollector = new MetricsCollector();
