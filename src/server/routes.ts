import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { type Router } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, pool } from '../db/index.ts';
import {
  auditLogs,
  documents,
  extractedFields,
  landRecords,
  ocrResults,
  systemSettings,
  users,
  validationResults,
  verificationHistory,
} from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { MAX_UPLOAD_SIZE_BYTES, validateUploadedFile } from '../pipeline/fileValidator.ts';
import { isGeminiVisionAvailable } from '../pipeline/geminiVisionOcr.ts';
import {
  classifyLandDocument,
  inferCategoryFromText,
  trainDocumentClassifier,
  type ClassifierTrainingSample,
} from '../pipeline/localMlEngine.ts';
import {
  getLocalMlModelState,
  getSystemSettings,
  orchestrateDocumentProcessing,
  ORIGINALS_DIR,
  PROCESSED_DIR,
  recordAuditLog,
  revalidateStoredLandRecord,
} from '../pipeline/orchestrator.ts';
import {
  DEFAULT_VALIDATION_SETTINGS,
  LAND_FIELD_ORDER,
  type HybridMlStatus,
  type LandFieldName,
  type UserRole,
} from '../types/bhoomi.ts';
import {
  createSessionToken,
  GoogleAuthError,
  hashPassword,
  requireAuth,
  requireRole,
  serializeUser,
  upsertGoogleUser,
  verifyPassword,
  type AuthRequest,
} from './authService.ts';
import { processSampleDocumentBatch } from './sampleBatch.ts';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_SIZE_BYTES,
    files: 5,
  },
});

const bootstrapAdminSchema = z.object({
  email: z.string().email().max(160),
  fullName: z.string().trim().min(2).max(120),
  password: z.string().min(8).max(128),
  department: z.string().trim().min(2).max(120).optional(),
  adminPasscode: z.string().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const patchRecordFieldsSchema = z.object({
  fields: z.record(z.string(), z.string().nullable()),
  notes: z.string().max(1000).optional(),
});

const verifyRecordSchema = z.object({
  decision: z.enum(['verified', 'in_review', 'rejected', 'pending_verification']),
  notes: z.string().max(1000).optional(),
});

const settingsSchema = z.object({
  highConfidenceThreshold: z.number().min(50).max(99),
  mediumConfidenceThreshold: z.number().min(20).max(95),
  surveyNumberPattern: z.string().min(2).max(200),
  maxAreaHectares: z.number().min(1).max(100000),
  defaultOcrLanguage: z.enum(['eng', 'hin', 'eng+hin']),
  enableAutoProcessing: z.boolean(),
  ocrMode: z.enum(['hybrid_tiered', 'local_only', 'vision_first']).default('hybrid_tiered'),
  localEscalationConfidenceThreshold: z.number().min(40).max(95).default(78),
});

const adminCreateUserSchema = z.object({
  email: z.string().email().max(160),
  fullName: z.string().trim().min(2).max(120),
  password: z.string().min(8).max(128),
  role: z.enum(['administrator', 'officer', 'reviewer']),
  department: z.string().trim().min(2).max(120).default('Revenue & Land Records'),
});

const adminUpdateUserSchema = z.object({
  role: z.enum(['administrator', 'officer', 'reviewer']).optional(),
  department: z.string().trim().min(2).max(120).optional(),
  isActive: z.boolean().optional(),
});

const BOOTSTRAP_ADVISORY_LOCK_KEY = 26018001;

function safeComparePasscode(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const providedDigest = crypto.createHash('sha256').update(provided).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

function resolveConfinedPath(baseDir: string, filename: string): string | null {
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    return null;
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, filename);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

export function createApiRouter(): Router {
  const router = express.Router();

  const apiGlobalRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please try again later.' },
  });

  const loginRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => {
      const ipKey = ipKeyGenerator(req.ip || req.socket.remoteAddress || 'unknown');
      const body = req.body as Record<string, unknown> | undefined;
      const emailKey = typeof body?.['email'] === 'string' ? body['email'].trim().toLowerCase() : '';
      return `${ipKey}:${emailKey}`;
    },
    message: { error: 'Too many requests. Please try again later.' },
  });

  router.use(apiGlobalRateLimiter);

  // ---------------------------------------------------------------------------
  // 1. Health Check (live PostgreSQL connectivity check)
  // ---------------------------------------------------------------------------
  router.get('/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({
        status: 'connected',
        database: 'postgresql',
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      console.error('Health check failed:', error);
      res.status(503).json({
        status: 'degraded',
        database: 'unreachable',
        timestamp: new Date().toISOString(),
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Authentication & Provisioning
  // ---------------------------------------------------------------------------
  router.get('/auth/status', async (_req, res) => {
    try {
      const [{ totalUsers }] = await db
        .select({ totalUsers: sql<number>`count(*)::int` })
        .from(users);
      const [{ totalAdmins }] = await db
        .select({ totalAdmins: sql<number>`count(*)::int` })
        .from(users)
        .where(eq(users.role, 'administrator'));

      res.json({
        hasUsers: totalUsers > 0,
        hasAdmin: totalAdmins > 0,
        ...(totalUsers === 0
          ? { envAdminPasscodeConfigured: Boolean(process.env['BHOOMI_ADMIN_PASSCODE']?.trim()) }
          : {}),
      });
    } catch (error) {
      console.error('Auth status check failed:', error);
      res.status(500).json({ error: 'Unable to check authentication status.' });
    }
  });

  router.post('/auth/bootstrap-admin', async (req, res) => {
    const parsed = bootstrapAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid administrator registration details. Password must be at least 8 characters.',
      });
      return;
    }

    const envPasscode = process.env['BHOOMI_ADMIN_PASSCODE']?.trim();
    if (!envPasscode) {
      res.status(403).json({
        error:
          'Administrator bootstrap is disabled because BHOOMI_ADMIN_PASSCODE is not configured on the server.',
      });
      return;
    }

    if (!safeComparePasscode(parsed.data.adminPasscode, envPasscode)) {
      res.status(403).json({
        error: 'Invalid server administrator passcode.',
      });
      return;
    }

    try {
      const email = parsed.data.email.toLowerCase();
      const passwordHash = await hashPassword(parsed.data.password);
      const txResult = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${BOOTSTRAP_ADVISORY_LOCK_KEY})`);

        const [{ totalAdmins }] = await tx
          .select({ totalAdmins: sql<number>`count(*)::int` })
          .from(users)
          .where(eq(users.role, 'administrator'));

        // Permanently lock bootstrap once an administrator exists (no passcode override)
        if (totalAdmins > 0) {
          return {
            ok: false as const,
            status: 403,
            error:
              'An administrator account is already provisioned. Please sign in or ask an administrator to create your account.',
          };
        }

        const existing = await tx.select().from(users).where(eq(users.email, email)).limit(1);
        if (existing.length > 0) {
          return {
            ok: false as const,
            status: 409,
            error: 'An account with this email already exists.',
          };
        }

        const [created] = await tx
          .insert(users)
          .values({
            uid: `local_${crypto.randomUUID()}`,
            email,
            fullName: parsed.data.fullName,
            role: 'administrator',
            department: parsed.data.department || 'State Land Administration',
            passwordHash,
            authProvider: 'local',
            isActive: true,
          })
          .returning();

        return { ok: true as const, created };
      });

      if (!txResult.ok) {
        res.status(txResult.status).json({ error: txResult.error });
        return;
      }

      const { created } = txResult;
      const authUser = serializeUser(created);
      const token = createSessionToken({
        id: created.id,
        uid: created.uid,
        role: 'administrator',
      });

      await recordAuditLog({
        actorUserId: created.id,
        actorLabel: `${created.fullName} (Administrator)`,
        action: 'admin_bootstrapped',
        entityType: 'user',
        entityId: created.id,
        details: { email: created.email },
      });

      // Automatically populate realistic sample batch on first bootstrap if DB has 0 documents
      const [{ docCount }] = await db
        .select({ docCount: sql<number>`count(*)::int` })
        .from(documents);
      if (docCount === 0) {
        await processSampleDocumentBatch({
          userId: created.id,
          actorLabel: `${created.fullName} (Initial Sample Intake)`,
        }).catch((err) => console.error('Initial sample intake warning:', err));
      }

      res.status(201).json({ token, user: authUser });
    } catch (error) {
      console.error('Bootstrap admin failed:', error);
      res.status(500).json({ error: 'Failed to create administrator account.' });
    }
  });

  router.post('/auth/login', loginRateLimiter, async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email and password are required.' });
      return;
    }

    try {
      const email = parsed.data.email.toLowerCase();
      const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
      const userRow = rows[0] ?? null;

      // Always execute async scrypt verification so unknown emails and wrong passwords
      // return the same error message with similar timing.
      const passwordMatches = await verifyPassword(
        parsed.data.password,
        userRow ? userRow.passwordHash : null,
      );

      if (!userRow || !passwordMatches) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      if (!userRow.isActive) {
        res.status(403).json({ error: 'This account has been deactivated.' });
        return;
      }

      const token = createSessionToken({
        id: userRow.id,
        uid: userRow.uid,
        role: userRow.role as UserRole,
      });

      await recordAuditLog({
        actorUserId: userRow.id,
        actorLabel: `${userRow.fullName} (${userRow.role})`,
        action: 'user_login',
        entityType: 'user',
        entityId: userRow.id,
        details: { method: 'password' },
      });

      res.json({ token, user: serializeUser(userRow) });
    } catch (error) {
      console.error('Login failed:', error);
      res.status(500).json({ error: 'Authentication failed.' });
    }
  });

  router.post('/auth/google', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing Firebase ID token.' });
      return;
    }
    const idToken = authHeader.slice('Bearer '.length).trim();
    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      const authUser = await upsertGoogleUser(decoded);
      if (!authUser.isActive) {
        res.status(403).json({
          error:
            'Your account is pending administrator approval. Please contact an administrator to activate your access.',
          code: 'PENDING_APPROVAL',
        });
        return;
      }

      await recordAuditLog({
        actorUserId: authUser.id,
        actorLabel: `${authUser.fullName} (${authUser.role})`,
        action: 'user_login',
        entityType: 'user',
        entityId: authUser.id,
        details: { method: 'google_firebase' },
      });

      const [{ docCount }] = await db
        .select({ docCount: sql<number>`count(*)::int` })
        .from(documents);
      if (docCount === 0) {
        await processSampleDocumentBatch({
          userId: authUser.id,
          actorLabel: `${authUser.fullName} (Initial Sample Intake)`,
        }).catch((err) => console.error('Initial sample intake warning:', err));
      }

      res.json({ user: authUser });
    } catch (error) {
      if (error instanceof GoogleAuthError) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      console.error(
        'Google auth verification failed:',
        error instanceof Error ? error.message : 'unknown',
      );
      res.status(401).json({ error: 'Failed to verify Google Sign-In token.' });
    }
  });

  router.get('/auth/me', requireAuth, (req: AuthRequest, res) => {
    res.json({ user: req.authUser });
  });

  router.post('/auth/logout', requireAuth, async (req: AuthRequest, res) => {
    await recordAuditLog({
      actorUserId: req.authUser!.id,
      actorLabel: `${req.authUser!.fullName} (${req.authUser!.role})`,
      action: 'user_logout',
      entityType: 'user',
      entityId: req.authUser!.id,
    });
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // 3. Dashboard Statistics & Analytics (100% live PostgreSQL data)
  // ---------------------------------------------------------------------------
  router.get('/dashboard', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const [allDocs, allRecords, allOcr, allValidation, recentLogs] = await Promise.all([
        db.select().from(documents).orderBy(desc(documents.createdAt)),
        db.select().from(landRecords).orderBy(desc(landRecords.createdAt)),
        db.select().from(ocrResults),
        db.select().from(validationResults),
        db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(15),
      ]);

      const totalDocuments = allDocs.length;
      const totalLandRecords = allRecords.length;
      const pendingVerification = allRecords.filter(
        (r) => r.verificationStatus === 'pending_verification' || r.verificationStatus === 'in_review',
      ).length;
      const verifiedRecords = allRecords.filter((r) => r.verificationStatus === 'verified').length;
      const autoProcessedRecords = allRecords.filter(
        (r) => r.verificationStatus === 'auto_processed',
      ).length;
      const recordsWithValidationIssues = allRecords.filter(
        (r) => r.validationStatus === 'failed' || r.validationStatus === 'warnings',
      ).length;
      const duplicateRiskRecords = allRecords.filter((r) => r.hasDuplicateRisk).length;
      const failedDocuments = allDocs.filter((d) => d.processingStatus === 'failed').length;
      const averageConfidence =
        totalLandRecords > 0
          ? Number(
              (
                allRecords.reduce((acc, r) => acc + (r.overallConfidence || 0), 0) /
                totalLandRecords
              ).toFixed(1),
            )
          : 0;

      // Records over time grouped by YYYY-MM-DD
      const dateBuckets = new Map<string, { processed: number; verified: number }>();
      for (const r of allRecords) {
        const day = r.createdAt.toISOString().slice(0, 10);
        const cur = dateBuckets.get(day) ?? { processed: 0, verified: 0 };
        cur.processed += 1;
        if (r.verificationStatus === 'verified') cur.verified += 1;
        dateBuckets.set(day, cur);
      }
      const recordsOverTime = Array.from(dateBuckets.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(-14)
        .map(([date, counts]) => ({ date, ...counts }));

      const verificationStatusLabels: Record<string, string> = {
        verified: 'Verified',
        auto_processed: 'Auto-Processed',
        pending_verification: 'Pending Verification',
        in_review: 'In Review',
        rejected: 'Rejected',
      };
      const verificationDistribution = Object.entries(verificationStatusLabels).map(
        ([status, label]) => ({
          status,
          label,
          count: allRecords.filter((r) => r.verificationStatus === status).length,
        }),
      );

      const docTypeLabels: Record<string, string> = {
        scanned_image: 'Scanned Image',
        pdf_document: 'PDF Document',
        docx_document: 'Word Document (DOCX)',
        plain_text: 'Text Extract',
      };
      const documentTypeDistribution = Object.entries(docTypeLabels).map(([type, label]) => ({
        type,
        label,
        count: allDocs.filter((d) => d.documentType === type).length,
      }));

      const ocrStatusDistribution = [
        {
          status: 'completed',
          label: 'Completed',
          count: allOcr.filter((o) => o.processingStatus === 'completed').length,
        },
        {
          status: 'partial',
          label: 'Partial / Low Quality',
          count: allOcr.filter((o) => o.processingStatus === 'partial').length,
        },
        {
          status: 'failed',
          label: 'OCR Failed',
          count: allOcr.filter((o) => o.processingStatus === 'failed').length,
        },
      ];

      const issueGroupMap = new Map<string, { count: number; severity: 'error' | 'warning' | 'info' }>();
      for (const issue of allValidation) {
        if (issue.resolved) continue;
        const label = issue.ruleCode
          .toLowerCase()
          .replace(/_/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase());
        const prev = issueGroupMap.get(label);
        issueGroupMap.set(label, {
          count: (prev?.count ?? 0) + 1,
          severity: issue.severity as 'error' | 'warning' | 'info',
        });
      }
      const validationIssueBreakdown = Array.from(issueGroupMap.entries())
        .map(([category, info]) => ({ category, ...info }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 6);

      const pipelineOverview = [
        { stage: 'upload', label: 'Upload', completedCount: totalDocuments },
        {
          stage: 'preprocessing',
          label: 'Preprocess',
          completedCount: allDocs.filter((d) => d.processedFilename !== null).length,
        },
        { stage: 'ocr', label: 'OCR', completedCount: allOcr.length },
        { stage: 'extraction', label: 'Extraction', completedCount: totalLandRecords },
        { stage: 'validation', label: 'Validation', completedCount: totalLandRecords },
        { stage: 'verification', label: 'Verified', completedCount: verifiedRecords },
        { stage: 'storage', label: 'Stored', completedCount: totalLandRecords },
      ];

      res.json({
        totals: {
          totalDocuments,
          totalLandRecords,
          pendingVerification,
          verifiedRecords,
          autoProcessedRecords,
          recordsWithValidationIssues,
          duplicateRiskRecords,
          failedDocuments,
          averageConfidence,
        },
        recordsOverTime,
        verificationDistribution,
        documentTypeDistribution,
        ocrStatusDistribution,
        validationIssueBreakdown,
        pipelineOverview,
        recentActivity: recentLogs.map((l) => ({
          id: l.id,
          actorUserId: l.actorUserId,
          actorLabel: l.actorLabel,
          action: l.action,
          entityType: l.entityType,
          entityId: l.entityId,
          details: (l.details as Record<string, unknown> | null) ?? null,
          createdAt: l.createdAt.toISOString(),
        })),
      });
    } catch (error) {
      console.error('Dashboard aggregation failed:', error);
      res.status(500).json({ error: 'Failed to load dashboard metrics.' });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. Document Upload, Sample Batch & Processing History
  // ---------------------------------------------------------------------------
  router.post(
    '/documents/upload',
    requireAuth,
    requireRole('administrator', 'officer'),
    (req, res, next) => {
      upload.array('files', 5)(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err.message || 'File upload failed.' });
          return;
        }
        next();
      });
    },
    async (req: AuthRequest, res) => {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Please select at least one supported document to upload.' });
        return;
      }

      const rawLang = typeof req.body?.languageHint === 'string' ? req.body.languageHint : 'eng+hin';
      const languageHint: 'eng' | 'hin' | 'eng+hin' =
        rawLang === 'eng' || rawLang === 'hin' || rawLang === 'eng+hin' ? rawLang : 'eng+hin';

      await fs.mkdir(ORIGINALS_DIR, { recursive: true });
      const results = [];

      for (const file of files) {
        const check = validateUploadedFile(file.originalname, file.mimetype, file.size);
        if (!check.valid || !check.documentType || !check.extension || !check.sanitizedOriginalName) {
          results.push({
            originalFilename: file.originalname,
            accepted: false,
            error: check.error || 'Unsupported file.',
          });
          continue;
        }

        const storedFilename = `${crypto.randomUUID()}${check.extension}`;
        const targetPath = resolveConfinedPath(ORIGINALS_DIR, storedFilename);
        if (!targetPath) {
          results.push({
            originalFilename: file.originalname,
            accepted: false,
            error: 'Invalid storage path.',
          });
          continue;
        }

        await fs.writeFile(targetPath, file.buffer);
        const processed = await orchestrateDocumentProcessing({
          originalFilename: check.sanitizedOriginalName,
          storedFilename,
          originalFilePath: targetPath,
          mimeType: file.mimetype || 'application/octet-stream',
          fileSizeBytes: file.size,
          documentType: check.documentType,
          languageHint,
          uploadedByUserId: req.authUser!.id,
          actorLabel: `${req.authUser!.fullName} (${req.authUser!.role})`,
        });

        const [docRow] = await db
          .select()
          .from(documents)
          .where(eq(documents.id, processed.documentId))
          .limit(1);
        const [ocrRow] = await db
          .select()
          .from(ocrResults)
          .where(eq(ocrResults.documentId, processed.documentId))
          .limit(1);
        const [recordRow] = processed.landRecordId
          ? await db
              .select()
              .from(landRecords)
              .where(eq(landRecords.id, processed.landRecordId))
              .limit(1)
          : [];

        results.push({
          accepted: true,
          documentId: processed.documentId,
          landRecordId: processed.landRecordId,
          originalFilename: docRow?.originalFilename ?? check.sanitizedOriginalName,
          documentType: check.documentType,
          mimeType: file.mimetype,
          fileSizeBytes: file.size,
          uploadedAt: docRow?.createdAt.toISOString() ?? new Date().toISOString(),
          processingStatus: processed.processingStatus,
          ocrStatus: ocrRow?.processingStatus ?? 'failed',
          ocrEngine: ocrRow?.engine ?? 'none',
          ocrConfidence: ocrRow?.meanConfidence ?? 0,
          overallConfidence: recordRow?.overallConfidence ?? 0,
          confidenceTier: recordRow?.confidenceTier ?? 'low',
          validationStatus: recordRow?.validationStatus ?? 'failed',
          verificationStatus: recordRow?.verificationStatus ?? 'pending_verification',
          errorMessage: processed.errorMessage ?? ocrRow?.errorInfo ?? null,
        });
      }

      const anyAccepted = results.some((r) => r.accepted);
      res.status(anyAccepted ? 201 : 400).json({ results });
    },
  );

  router.post(
    '/documents/load-samples',
    requireAuth,
    requireRole('administrator', 'officer'),
    async (req: AuthRequest, res) => {
      try {
        const processed = await processSampleDocumentBatch({
          userId: req.authUser!.id,
          actorLabel: `${req.authUser!.fullName} (${req.authUser!.role})`,
        });
        res.status(201).json({
          count: processed.length,
          results: processed,
        });
      } catch (error) {
        console.error('Sample batch processing failed:', error);
        res.status(500).json({ error: 'Failed to process sample land-record batch.' });
      }
    },
  );

  router.get('/documents', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const rows = await db
        .select({
          document: documents,
          ocr: ocrResults,
          record: landRecords,
          uploaderName: users.fullName,
        })
        .from(documents)
        .leftJoin(ocrResults, eq(ocrResults.documentId, documents.id))
        .leftJoin(landRecords, eq(landRecords.documentId, documents.id))
        .leftJoin(users, eq(users.id, documents.uploadedByUserId))
        .orderBy(desc(documents.createdAt))
        .limit(100);

      res.json({
        documents: rows.map((r) => ({
          id: r.document.id,
          originalFilename: r.document.originalFilename,
          mimeType: r.document.mimeType,
          fileSizeBytes: r.document.fileSizeBytes,
          documentType: r.document.documentType,
          languageHint: r.document.languageHint,
          processingStatus: r.document.processingStatus,
          currentStage: r.document.currentStage,
          hasProcessedImage: Boolean(r.document.processedFilename),
          pipelineStages: r.document.pipelineStages,
          errorMessage: r.document.errorMessage,
          uploadedByName: r.uploaderName ?? 'System',
          createdAt: r.document.createdAt.toISOString(),
          ocrStatus: r.ocr?.processingStatus ?? null,
          ocrEngine: r.ocr?.engine ?? null,
          ocrConfidence: r.ocr?.meanConfidence ?? null,
          ocrTimeMs: r.ocr?.processingTimeMs ?? null,
          landRecordId: r.record?.id ?? null,
          verificationStatus: r.record?.verificationStatus ?? null,
          validationStatus: r.record?.validationStatus ?? null,
          overallConfidence: r.record?.overallConfidence ?? null,
        })),
      });
    } catch (error) {
      console.error('Failed to list documents:', error);
      res.status(500).json({ error: 'Failed to retrieve processing history.' });
    }
  });

  // Protected document file viewer (never publicly exposed)
  router.get('/documents/:id/file', requireAuth, async (req: AuthRequest, res) => {
    const docId = Number(req.params.id);
    if (!Number.isInteger(docId) || docId <= 0) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }

    const variant = req.query.variant === 'processed' ? 'processed' : 'original';
    try {
      const [doc] = await db.select().from(documents).where(eq(documents.id, docId)).limit(1);
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const targetFilename = variant === 'processed' ? doc.processedFilename : doc.storedFilename;
      const baseDir = variant === 'processed' ? PROCESSED_DIR : ORIGINALS_DIR;
      if (!targetFilename) {
        res.status(404).json({ error: 'Processed image variant is not available for this document.' });
        return;
      }

      const safePath = resolveConfinedPath(baseDir, targetFilename);
      if (!safePath) {
        res.status(400).json({ error: 'Invalid document file path.' });
        return;
      }

      await fs.access(safePath);
      res.setHeader(
        'Content-Type',
        variant === 'processed' ? 'image/png' : doc.mimeType || 'application/octet-stream',
      );
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${encodeURIComponent(doc.originalFilename)}"`,
      );
      res.sendFile(safePath);
    } catch {
      res.status(404).json({ error: 'Stored document file could not be read.' });
    }
  });

  // ---------------------------------------------------------------------------
  // 5. Land Records Repository, Details, Corrections & Verification
  // ---------------------------------------------------------------------------
  router.get('/records', requireAuth, async (req: AuthRequest, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const verificationStatus =
        typeof req.query.verificationStatus === 'string' ? req.query.verificationStatus : '';
      const validationStatus =
        typeof req.query.validationStatus === 'string' ? req.query.validationStatus : '';
      const confidenceTier =
        typeof req.query.confidenceTier === 'string' ? req.query.confidenceTier : '';
      const duplicateOnly = req.query.duplicateOnly === 'true';
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'createdAt';
      const sortDir = req.query.sortDir === 'asc' ? 'asc' : 'desc';
      const page = Math.max(1, Number(req.query.page) || 1);
      const pageSize = Math.min(50, Math.max(5, Number(req.query.pageSize) || 15));

      const conditions = [];
      if (search) {
        const pattern = `%${search}%`;
        conditions.push(
          or(
            ilike(landRecords.ownerName, pattern),
            ilike(landRecords.surveyNumber, pattern),
            ilike(landRecords.khasraNumber, pattern),
            ilike(landRecords.khataNumber, pattern),
            ilike(landRecords.village, pattern),
            ilike(landRecords.tehsil, pattern),
            ilike(landRecords.district, pattern),
            ilike(documents.originalFilename, pattern),
          ),
        );
      }
      if (verificationStatus && verificationStatus !== 'all') {
        conditions.push(eq(landRecords.verificationStatus, verificationStatus));
      }
      if (validationStatus && validationStatus !== 'all') {
        conditions.push(eq(landRecords.validationStatus, validationStatus));
      }
      if (confidenceTier && confidenceTier !== 'all') {
        conditions.push(eq(landRecords.confidenceTier, confidenceTier));
      }
      if (duplicateOnly) {
        conditions.push(eq(landRecords.hasDuplicateRisk, true));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const sortColumnMap = {
        createdAt: landRecords.createdAt,
        ownerName: landRecords.ownerName,
        surveyNumber: landRecords.surveyNumber,
        village: landRecords.village,
        area: landRecords.area,
        overallConfidence: landRecords.overallConfidence,
      };
      const sortCol =
        sortColumnMap[sortBy as keyof typeof sortColumnMap] ?? landRecords.createdAt;
      const orderExpr = sortDir === 'asc' ? asc(sortCol) : desc(sortCol);

      const [{ total }] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(landRecords)
        .innerJoin(documents, eq(documents.id, landRecords.documentId))
        .where(whereClause);

      const rows = await db
        .select({
          record: landRecords,
          doc: documents,
          verifierName: users.fullName,
        })
        .from(landRecords)
        .innerJoin(documents, eq(documents.id, landRecords.documentId))
        .leftJoin(users, eq(users.id, landRecords.verifiedByUserId))
        .where(whereClause)
        .orderBy(orderExpr)
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      const issueCountsRows = await db
        .select({
          landRecordId: validationResults.landRecordId,
          total: sql<number>`count(*)::int`,
          errors: sql<number>`count(*) filter (where ${validationResults.severity} = 'error')::int`,
        })
        .from(validationResults)
        .groupBy(validationResults.landRecordId);

      const issueMap = new Map(issueCountsRows.map((i) => [i.landRecordId, i]));

      res.json({
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        records: rows.map(({ record, doc, verifierName }) => {
          const ic = issueMap.get(record.id);
          return {
            id: record.id,
            documentId: record.documentId,
            originalFilename: doc.originalFilename,
            documentType: doc.documentType,
            mimeType: doc.mimeType,
            ownerName: record.ownerName,
            surveyNumber: record.surveyNumber,
            khasraNumber: record.khasraNumber,
            khataNumber: record.khataNumber,
            area: record.area,
            areaRaw: record.areaRaw,
            areaUnit: record.areaUnit,
            village: record.village,
            tehsil: record.tehsil,
            district: record.district,
            landType: record.landType,
            ownershipDetails: record.ownershipDetails,
            mutationNumber: record.mutationNumber,
            registrationNumber: record.registrationNumber,
            overallConfidence: record.overallConfidence,
            confidenceTier: record.confidenceTier,
            validationStatus: record.validationStatus,
            verificationStatus: record.verificationStatus,
            hasDuplicateRisk: record.hasDuplicateRisk,
            issueCount: ic?.total ?? 0,
            errorCount: ic?.errors ?? 0,
            verifiedByName: verifierName ?? null,
            verifiedAt: record.verifiedAt ? record.verifiedAt.toISOString() : null,
            reviewNotes: record.reviewNotes,
            createdAt: record.createdAt.toISOString(),
            updatedAt: record.updatedAt.toISOString(),
          };
        }),
      });
    } catch (error) {
      console.error('Failed to query land records:', error);
      res.status(500).json({ error: 'Failed to retrieve land records.' });
    }
  });

  router.get('/verification/queue', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const rows = await db
        .select({
          record: landRecords,
          doc: documents,
        })
        .from(landRecords)
        .innerJoin(documents, eq(documents.id, landRecords.documentId))
        .where(
          or(
            eq(landRecords.verificationStatus, 'pending_verification'),
            eq(landRecords.verificationStatus, 'in_review'),
            eq(landRecords.verificationStatus, 'auto_processed'),
          ),
        )
        .orderBy(
          desc(landRecords.hasDuplicateRisk),
          asc(landRecords.overallConfidence),
          desc(landRecords.createdAt),
        );

      const issueCountsRows = await db
        .select({
          landRecordId: validationResults.landRecordId,
          total: sql<number>`count(*)::int`,
          errors: sql<number>`count(*) filter (where ${validationResults.severity} = 'error')::int`,
        })
        .from(validationResults)
        .groupBy(validationResults.landRecordId);
      const issueMap = new Map(issueCountsRows.map((i) => [i.landRecordId, i]));

      res.json({
        records: rows.map(({ record, doc }) => {
          const ic = issueMap.get(record.id);
          return {
            id: record.id,
            documentId: record.documentId,
            originalFilename: doc.originalFilename,
            documentType: doc.documentType,
            mimeType: doc.mimeType,
            ownerName: record.ownerName,
            surveyNumber: record.surveyNumber,
            khasraNumber: record.khasraNumber,
            khataNumber: record.khataNumber,
            area: record.area,
            areaRaw: record.areaRaw,
            areaUnit: record.areaUnit,
            village: record.village,
            tehsil: record.tehsil,
            district: record.district,
            landType: record.landType,
            ownershipDetails: record.ownershipDetails,
            mutationNumber: record.mutationNumber,
            registrationNumber: record.registrationNumber,
            overallConfidence: record.overallConfidence,
            confidenceTier: record.confidenceTier,
            validationStatus: record.validationStatus,
            verificationStatus: record.verificationStatus,
            hasDuplicateRisk: record.hasDuplicateRisk,
            issueCount: ic?.total ?? 0,
            errorCount: ic?.errors ?? 0,
            reviewNotes: record.reviewNotes,
            createdAt: record.createdAt.toISOString(),
            updatedAt: record.updatedAt.toISOString(),
          };
        }),
      });
    } catch (error) {
      console.error('Failed to load verification queue:', error);
      res.status(500).json({ error: 'Failed to retrieve verification queue.' });
    }
  });

  router.get('/records/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid record ID.' });
      return;
    }

    try {
      const [row] = await db
        .select({
          record: landRecords,
          doc: documents,
          uploaderName: users.fullName,
        })
        .from(landRecords)
        .innerJoin(documents, eq(documents.id, landRecords.documentId))
        .leftJoin(users, eq(users.id, documents.uploadedByUserId))
        .where(eq(landRecords.id, id))
        .limit(1);

      if (!row) {
        res.status(404).json({ error: 'Land record not found.' });
        return;
      }

      const [ocrRow, fieldRows, issueRows, historyRows, auditRows, verifierRows] =
        await Promise.all([
          db
            .select()
            .from(ocrResults)
            .where(eq(ocrResults.documentId, row.doc.id))
            .limit(1),
          db
            .select()
            .from(extractedFields)
            .where(eq(extractedFields.landRecordId, id)),
          db
            .select()
            .from(validationResults)
            .where(eq(validationResults.landRecordId, id)),
          db
            .select()
            .from(verificationHistory)
            .where(eq(verificationHistory.landRecordId, id))
            .orderBy(desc(verificationHistory.createdAt)),
          db
            .select()
            .from(auditLogs)
            .where(
              or(
                and(eq(auditLogs.entityType, 'land_record'), eq(auditLogs.entityId, id)),
                and(eq(auditLogs.entityType, 'document'), eq(auditLogs.entityId, row.doc.id)),
              ),
            )
            .orderBy(desc(auditLogs.createdAt)),
          row.record.verifiedByUserId
            ? db
                .select({ fullName: users.fullName })
                .from(users)
                .where(eq(users.id, row.record.verifiedByUserId))
                .limit(1)
            : Promise.resolve([]),
        ]);

      const ocr = ocrRow[0] ?? null;
      const orderedFields = LAND_FIELD_ORDER.map((name) => {
        const match = fieldRows.find((f) => f.fieldName === name);
        return (
          match ?? {
            id: 0,
            fieldName: name,
            extractedValue: null,
            correctedValue: null,
            status: 'not_found',
            confidence: 0,
            sourceSnippet: null,
            extractionMethod: 'not_found',
          }
        );
      });

      res.json({
        record: {
          id: row.record.id,
          documentId: row.record.documentId,
          originalFilename: row.doc.originalFilename,
          documentType: row.doc.documentType,
          mimeType: row.doc.mimeType,
          ownerName: row.record.ownerName,
          surveyNumber: row.record.surveyNumber,
          khasraNumber: row.record.khasraNumber,
          khataNumber: row.record.khataNumber,
          area: row.record.area,
          areaRaw: row.record.areaRaw,
          areaUnit: row.record.areaUnit,
          village: row.record.village,
          tehsil: row.record.tehsil,
          district: row.record.district,
          landType: row.record.landType,
          ownershipDetails: row.record.ownershipDetails,
          mutationNumber: row.record.mutationNumber,
          registrationNumber: row.record.registrationNumber,
          overallConfidence: row.record.overallConfidence,
          confidenceTier: row.record.confidenceTier,
          validationStatus: row.record.validationStatus,
          verificationStatus: row.record.verificationStatus,
          hasDuplicateRisk: row.record.hasDuplicateRisk,
          issueCount: issueRows.length,
          errorCount: issueRows.filter((i) => i.severity === 'error').length,
          verifiedByName: verifierRows[0]?.fullName ?? null,
          verifiedAt: row.record.verifiedAt ? row.record.verifiedAt.toISOString() : null,
          reviewNotes: row.record.reviewNotes,
          createdAt: row.record.createdAt.toISOString(),
          updatedAt: row.record.updatedAt.toISOString(),
          document: {
            id: row.doc.id,
            originalFilename: row.doc.originalFilename,
            mimeType: row.doc.mimeType,
            fileSizeBytes: row.doc.fileSizeBytes,
            documentType: row.doc.documentType,
            languageHint: row.doc.languageHint,
            processingStatus: row.doc.processingStatus,
            currentStage: row.doc.currentStage,
            hasProcessedImage: Boolean(row.doc.processedFilename),
            preprocessingMeta: row.doc.preprocessingMeta ?? null,
            pipelineStages: row.doc.pipelineStages ?? null,
            errorMessage: row.doc.errorMessage,
            uploadedByName: row.uploaderName ?? 'System',
            createdAt: row.doc.createdAt.toISOString(),
          },
          ocr: ocr
            ? {
                id: ocr.id,
                engine: ocr.engine,
                languageUsed: ocr.languageUsed,
                rawText: ocr.rawText,
                meanConfidence: ocr.meanConfidence,
                wordCount: ocr.wordCount,
                lineCount: ocr.lineCount,
                processingStatus: ocr.processingStatus,
                processingTimeMs: ocr.processingTimeMs,
                errorInfo: ocr.errorInfo,
              }
            : null,
          extractedFields: orderedFields.map((f) => ({
            id: f.id,
            fieldName: f.fieldName,
            extractedValue: f.extractedValue,
            correctedValue: f.correctedValue,
            status: f.status,
            confidence: f.confidence,
            sourceSnippet: f.sourceSnippet,
            extractionMethod: f.extractionMethod,
          })),
          validationIssues: issueRows.map((i) => ({
            id: i.id,
            fieldName: i.fieldName,
            ruleCode: i.ruleCode,
            severity: i.severity,
            description: i.description,
            suggestedCorrection: i.suggestedCorrection,
            duplicateRecordId: i.duplicateRecordId,
            duplicateType: i.duplicateType,
            resolved: i.resolved,
          })),
          verificationHistory: historyRows.map((h) => ({
            id: h.id,
            landRecordId: h.landRecordId,
            actorUserId: h.actorUserId,
            actorName: h.actorName,
            action: h.action,
            previousStatus: h.previousStatus,
            newStatus: h.newStatus,
            changes: h.changes ?? null,
            notes: h.notes,
            createdAt: h.createdAt.toISOString(),
          })),
          auditHistory: auditRows.map((a) => ({
            id: a.id,
            actorUserId: a.actorUserId,
            actorLabel: a.actorLabel,
            action: a.action,
            entityType: a.entityType,
            entityId: a.entityId,
            details: (a.details as Record<string, unknown> | null) ?? null,
            createdAt: a.createdAt.toISOString(),
          })),
        },
      });
    } catch (error) {
      console.error('Failed to fetch record details:', error);
      res.status(500).json({ error: 'Failed to retrieve land record details.' });
    }
  });

  router.patch(
    '/records/:id',
    requireAuth,
    requireRole('administrator', 'officer', 'reviewer'),
    async (req: AuthRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid record ID.' });
        return;
      }

      const parsed = patchRecordFieldsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid field correction payload.' });
        return;
      }

      try {
        const [existing] = await db
          .select()
          .from(landRecords)
          .where(eq(landRecords.id, id))
          .limit(1);
        if (!existing) {
          res.status(404).json({ error: 'Land record not found.' });
          return;
        }

        const changes: Record<string, { before: string | null; after: string | null }> = {};
        const updates: Record<string, unknown> = { updatedAt: new Date() };

        const allowedFields = new Set<string>(LAND_FIELD_ORDER);
        for (const [key, rawVal] of Object.entries(parsed.data.fields)) {
          if (!allowedFields.has(key)) continue;
          const fieldName = key as LandFieldName;
          const cleaned = rawVal !== null && rawVal.trim() !== '' ? rawVal.trim() : null;

          if (fieldName === 'area') {
            const beforeStr = existing.areaRaw ?? (existing.area !== null ? String(existing.area) : null);
            if (beforeStr !== cleaned) {
              changes['area'] = { before: beforeStr, after: cleaned };
              updates.areaRaw = cleaned;
              if (cleaned === null) {
                updates.area = null;
              } else if (/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) {
                updates.area = Number(cleaned);
              } else {
                updates.area = null;
              }
            }
          } else {
            const beforeVal = (existing as Record<string, unknown>)[fieldName] as string | null;
            if (beforeVal !== cleaned) {
              changes[fieldName] = { before: beforeVal ?? null, after: cleaned };
              updates[fieldName] = cleaned;
            }
          }

          if (changes[fieldName]) {
            const existingFieldRows = await db
              .select()
              .from(extractedFields)
              .where(
                and(
                  eq(extractedFields.landRecordId, id),
                  eq(extractedFields.fieldName, fieldName),
                ),
              )
              .limit(1);

            if (existingFieldRows.length > 0) {
              await db
                .update(extractedFields)
                .set({
                  correctedValue: cleaned,
                  status: cleaned ? 'corrected' : 'not_found',
                  confidence: cleaned ? 100 : 0,
                  updatedAt: new Date(),
                })
                .where(eq(extractedFields.id, existingFieldRows[0].id));
            } else {
              await db.insert(extractedFields).values({
                landRecordId: id,
                fieldName,
                extractedValue: null,
                correctedValue: cleaned,
                status: cleaned ? 'corrected' : 'not_found',
                confidence: cleaned ? 100 : 0,
                extractionMethod: 'manual_officer_entry',
              });
            }
          }
        }

        if (parsed.data.notes !== undefined) {
          updates.reviewNotes = parsed.data.notes.trim() || null;
        }
        if (existing.verificationStatus === 'pending_verification' && Object.keys(changes).length > 0) {
          updates.verificationStatus = 'in_review';
        }

        await db.update(landRecords).set(updates).where(eq(landRecords.id, id));
        await revalidateStoredLandRecord(id);

        if (Object.keys(changes).length > 0 || parsed.data.notes) {
          await db.insert(verificationHistory).values({
            landRecordId: id,
            actorUserId: req.authUser!.id,
            actorName: req.authUser!.fullName,
            action: 'correction_saved',
            previousStatus: existing.verificationStatus,
            newStatus: (updates.verificationStatus as string | undefined) ?? existing.verificationStatus,
            changes,
            notes: parsed.data.notes?.trim() || null,
          });

          await recordAuditLog({
            actorUserId: req.authUser!.id,
            actorLabel: `${req.authUser!.fullName} (${req.authUser!.role})`,
            action: 'manual_correction_saved',
            entityType: 'land_record',
            entityId: id,
            details: {
              modifiedFields: Object.keys(changes),
              notes: parsed.data.notes?.trim() || null,
            },
          });
        }

        res.json({ ok: true, modifiedFields: Object.keys(changes) });
      } catch (error) {
        console.error('Failed to save corrections:', error);
        res.status(500).json({ error: 'Failed to save record corrections.' });
      }
    },
  );

  router.post(
    '/records/:id/verify',
    requireAuth,
    requireRole('administrator', 'officer', 'reviewer'),
    async (req: AuthRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid record ID.' });
        return;
      }

      const parsed = verifyRecordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid verification decision.' });
        return;
      }

      try {
        await revalidateStoredLandRecord(id);
        const [existing] = await db
          .select()
          .from(landRecords)
          .where(eq(landRecords.id, id))
          .limit(1);
        if (!existing) {
          res.status(404).json({ error: 'Land record not found.' });
          return;
        }

        if (parsed.data.decision === 'verified') {
          if (!existing.ownerName || !existing.surveyNumber || !existing.village || existing.area === null || existing.area <= 0) {
            res.status(400).json({
              error:
                'Cannot verify record while required fields (Owner Name, Survey Number, Positive Area, Village) are missing or invalid. Please correct and save fields first.',
            });
            return;
          }
        }

        const isVerified = parsed.data.decision === 'verified';
        await db
          .update(landRecords)
          .set({
            verificationStatus: parsed.data.decision,
            verifiedByUserId: isVerified ? req.authUser!.id : null,
            verifiedAt: isVerified ? new Date() : null,
            reviewNotes: parsed.data.notes?.trim() || existing.reviewNotes,
            updatedAt: new Date(),
          })
          .where(eq(landRecords.id, id));

        if (isVerified) {
          await db
            .update(validationResults)
            .set({ resolved: true })
            .where(eq(validationResults.landRecordId, id));
        }

        await db.insert(verificationHistory).values({
          landRecordId: id,
          actorUserId: req.authUser!.id,
          actorName: req.authUser!.fullName,
          action: parsed.data.decision,
          previousStatus: existing.verificationStatus,
          newStatus: parsed.data.decision,
          notes: parsed.data.notes?.trim() || null,
        });

        await recordAuditLog({
          actorUserId: req.authUser!.id,
          actorLabel: `${req.authUser!.fullName} (${req.authUser!.role})`,
          action: `record_${parsed.data.decision}`,
          entityType: 'land_record',
          entityId: id,
          details: {
            previousStatus: existing.verificationStatus,
            newStatus: parsed.data.decision,
            notes: parsed.data.notes?.trim() || null,
          },
        });

        res.json({ ok: true, verificationStatus: parsed.data.decision });
      } catch (error) {
        console.error('Verification decision failed:', error);
        res.status(500).json({ error: 'Failed to update verification status.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 6. Audit Logs (Role-scoped access control)
  // ---------------------------------------------------------------------------
  router.get('/audit-logs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actionFilter = typeof req.query.action === 'string' ? req.query.action.trim() : '';
      const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 100));

      const conditions = [];
      if (actionFilter && actionFilter !== 'all') {
        conditions.push(eq(auditLogs.action, actionFilter));
      }

      // Non-administrators only view land_record and document operational logs (not user admin/login events)
      if (req.authUser!.role !== 'administrator') {
        conditions.push(
          or(eq(auditLogs.entityType, 'land_record'), eq(auditLogs.entityType, 'document')),
        );
      }

      const rows = await db
        .select()
        .from(auditLogs)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(auditLogs.createdAt))
        .limit(limit);

      res.json({
        scope: req.authUser!.role === 'administrator' ? 'system_wide' : 'record_operations',
        logs: rows.map((l) => ({
          id: l.id,
          actorUserId: l.actorUserId,
          actorLabel: l.actorLabel,
          action: l.action,
          entityType: l.entityType,
          entityId: l.entityId,
          details: (l.details as Record<string, unknown> | null) ?? null,
          createdAt: l.createdAt.toISOString(),
        })),
      });
    } catch (error) {
      console.error('Failed to retrieve audit logs:', error);
      res.status(500).json({ error: 'Failed to load audit logs.' });
    }
  });

  // ---------------------------------------------------------------------------
  // 7. System Settings & User Management (Admin RBAC)
  // ---------------------------------------------------------------------------
  router.get('/settings', requireAuth, async (_req: AuthRequest, res) => {
    const settings = await getSystemSettings();
    res.json({ settings });
  });

  router.patch(
    '/settings',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      const parsed = settingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid settings values provided.' });
        return;
      }

      if (parsed.data.mediumConfidenceThreshold >= parsed.data.highConfidenceThreshold) {
        res.status(400).json({
          error: 'Medium confidence threshold must be strictly lower than high confidence threshold.',
        });
        return;
      }

      try {
        new RegExp(parsed.data.surveyNumberPattern);
      } catch {
        res.status(400).json({ error: 'Survey number validation pattern is not a valid regular expression.' });
        return;
      }

      try {
        await db
          .insert(systemSettings)
          .values({
            key: 'validation_config',
            value: parsed.data,
            updatedByUserId: req.authUser!.id,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: systemSettings.key,
            set: {
              value: parsed.data,
              updatedByUserId: req.authUser!.id,
              updatedAt: new Date(),
            },
          });

        await recordAuditLog({
          actorUserId: req.authUser!.id,
          actorLabel: `${req.authUser!.fullName} (administrator)`,
          action: 'settings_updated',
          entityType: 'system_settings',
          entityId: null,
          details: parsed.data,
        });

        res.json({ settings: parsed.data });
      } catch (error) {
        console.error('Settings update failed:', error);
        res.status(500).json({ error: 'Failed to update system settings.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 10b. Hybrid OCR Telemetry, Local ML Classifier Retraining & Dataset Export
  // ---------------------------------------------------------------------------
  router.get('/ml/status', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const [settings, mlModel, ocrRows, verifiedCountRow] = await Promise.all([
        getSystemSettings(),
        getLocalMlModelState(),
        db.select({ engine: ocrResults.engine }).from(ocrResults),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(landRecords)
          .where(eq(landRecords.verificationStatus, 'verified')),
      ]);

      let localFastPathCount = 0;
      let escalatedToVisionCount = 0;
      let visionDirectCount = 0;

      for (const row of ocrRows) {
        const eng = (row.engine || '').toLowerCase();
        if (eng.includes('hybrid escalated')) {
          escalatedToVisionCount++;
        } else if (eng.includes('gemini-vision')) {
          visionDirectCount++;
        } else {
          localFastPathCount++;
        }
      }

      const totalProcessedOcr = ocrRows.length;
      const localHandledPercent =
        totalProcessedOcr > 0
          ? Number(((localFastPathCount / totalProcessedOcr) * 100).toFixed(1))
          : 0;

      const payload: HybridMlStatus = {
        ocrMode: settings.ocrMode,
        localEscalationConfidenceThreshold: settings.localEscalationConfidenceThreshold,
        visionApiConfigured: isGeminiVisionAvailable(),
        routingMetrics: {
          totalProcessedOcr,
          localFastPathCount,
          escalatedToVisionCount,
          visionDirectCount,
          localHandledPercent,
        },
        localClassifier: {
          version: mlModel.version,
          trainedAt: mlModel.trainedAt,
          seedSampleCount: mlModel.seedSampleCount,
          verifiedSampleCount: mlModel.verifiedSampleCount,
          totalSamples: mlModel.totalSamples,
          vocabularySize: mlModel.vocabularySize,
        },
        verifiedRecordsAvailableForTraining: verifiedCountRow[0]?.count ?? 0,
      };

      res.json(payload);
    } catch (error) {
      console.error('Failed to load Hybrid ML status:', error);
      res.status(500).json({ error: 'Failed to load Hybrid ML engine status.' });
    }
  });

  router.post(
    '/ml/retrain',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      try {
        const rows = await db
          .select({
            recordId: landRecords.id,
            verificationStatus: landRecords.verificationStatus,
            ownerName: landRecords.ownerName,
            village: landRecords.village,
            district: landRecords.district,
            landType: landRecords.landType,
            ownershipDetails: landRecords.ownershipDetails,
            rawText: ocrResults.rawText,
          })
          .from(landRecords)
          .innerJoin(ocrResults, eq(ocrResults.documentId, landRecords.documentId))
          .where(
            or(
              eq(landRecords.verificationStatus, 'verified'),
              eq(landRecords.verificationStatus, 'auto_processed'),
            ),
          );

        const samples: ClassifierTrainingSample[] = [];
        for (const row of rows) {
          const combinedText = [
            row.rawText || '',
            row.landType || '',
            row.ownershipDetails || '',
          ]
            .join(' ')
            .trim();
          if (combinedText.length < 12) continue;
          samples.push({
            category: inferCategoryFromText(combinedText),
            text: combinedText,
          });
        }

        const trainedModel = trainDocumentClassifier(samples);

        await db
          .insert(systemSettings)
          .values({
            key: 'local_ml_model_state',
            value: trainedModel,
            updatedByUserId: req.authUser!.id,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: systemSettings.key,
            set: {
              value: trainedModel,
              updatedByUserId: req.authUser!.id,
              updatedAt: new Date(),
            },
          });

        await recordAuditLog({
          actorUserId: req.authUser!.id,
          actorLabel: `${req.authUser!.fullName} (administrator)`,
          action: 'ml_model_retrained',
          entityType: 'system_settings',
          entityId: null,
          details: {
            version: trainedModel.version,
            seedSampleCount: trainedModel.seedSampleCount,
            verifiedSampleCount: trainedModel.verifiedSampleCount,
            vocabularySize: trainedModel.vocabularySize,
          },
        });

        res.json({
          ok: true,
          localClassifier: {
            version: trainedModel.version,
            trainedAt: trainedModel.trainedAt,
            seedSampleCount: trainedModel.seedSampleCount,
            verifiedSampleCount: trainedModel.verifiedSampleCount,
            totalSamples: trainedModel.totalSamples,
            vocabularySize: trainedModel.vocabularySize,
          },
        });
      } catch (error) {
        console.error('Local ML retraining failed:', error);
        res.status(500).json({ error: 'Failed to retrain local ML classifier.' });
      }
    },
  );

  router.get(
    '/ml/export-dataset',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      try {
        const verifiedOnly = req.query.scope === 'verified';
        const mlModel = await getLocalMlModelState();

        const baseQuery = db
          .select({
            recordId: landRecords.id,
            documentId: landRecords.documentId,
            filename: documents.originalFilename,
            documentType: documents.documentType,
            verificationStatus: landRecords.verificationStatus,
            validationStatus: landRecords.validationStatus,
            overallConfidence: landRecords.overallConfidence,
            ownerName: landRecords.ownerName,
            surveyNumber: landRecords.surveyNumber,
            khasraNumber: landRecords.khasraNumber,
            khataNumber: landRecords.khataNumber,
            area: landRecords.area,
            areaUnit: landRecords.areaUnit,
            village: landRecords.village,
            tehsil: landRecords.tehsil,
            district: landRecords.district,
            landType: landRecords.landType,
            ownershipDetails: landRecords.ownershipDetails,
            mutationNumber: landRecords.mutationNumber,
            registrationNumber: landRecords.registrationNumber,
            verifiedAt: landRecords.verifiedAt,
            ocrEngine: ocrResults.engine,
            ocrText: ocrResults.rawText,
          })
          .from(landRecords)
          .innerJoin(documents, eq(documents.id, landRecords.documentId))
          .leftJoin(ocrResults, eq(ocrResults.documentId, landRecords.documentId));

        const rows = verifiedOnly
          ? await baseQuery
              .where(eq(landRecords.verificationStatus, 'verified'))
              .orderBy(desc(landRecords.id))
          : await baseQuery.orderBy(desc(landRecords.id));

        const lines = rows.map((row) => {
          const textForCls = row.ocrText || '';
          const classification = classifyLandDocument(textForCls, mlModel);
          return JSON.stringify({
            recordId: row.recordId,
            documentId: row.documentId,
            filename: row.filename,
            documentType: row.documentType,
            mlCategory: classification.category,
            mlCategoryLabel: classification.label,
            mlCategoryConfidence: classification.confidence,
            verificationStatus: row.verificationStatus,
            validationStatus: row.validationStatus,
            overallConfidence: row.overallConfidence,
            ocrEngine: row.ocrEngine,
            ocrText: row.ocrText || '',
            structuredFields: {
              ownerName: row.ownerName,
              surveyNumber: row.surveyNumber,
              khasraNumber: row.khasraNumber,
              khataNumber: row.khataNumber,
              area: row.area,
              areaUnit: row.areaUnit,
              village: row.village,
              tehsil: row.tehsil,
              district: row.district,
              landType: row.landType,
              ownershipDetails: row.ownershipDetails,
              mutationNumber: row.mutationNumber,
              registrationNumber: row.registrationNumber,
            },
            verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
          });
        });

        await recordAuditLog({
          actorUserId: req.authUser!.id,
          actorLabel: `${req.authUser!.fullName} (administrator)`,
          action: 'ml_dataset_exported',
          entityType: 'system_settings',
          entityId: null,
          details: {
            format: 'jsonl',
            scope: verifiedOnly ? 'verified' : 'all',
            recordCount: lines.length,
          },
        });

        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="bhoomiai-finetune-dataset.jsonl"',
        );
        res.setHeader('X-Export-Count', String(lines.length));
        res.send(`${lines.join('\n')}${lines.length > 0 ? '\n' : ''}`);
      } catch (error) {
        console.error('Dataset export failed:', error);
        res.status(500).json({ error: 'Failed to export fine-tuning dataset.' });
      }
    },
  );

  router.get(
    '/users',
    requireAuth,
    requireRole('administrator'),
    async (_req: AuthRequest, res) => {
      try {
        const rows = await db.select().from(users).orderBy(asc(users.id));
        res.json({ users: rows.map(serializeUser) });
      } catch (error) {
        console.error('Failed to list users:', error);
        res.status(500).json({ error: 'Failed to load users.' });
      }
    },
  );

  router.post(
    '/users',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      const parsed = adminCreateUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid user details. Password must be at least 8 characters.' });
        return;
      }

      try {
        const email = parsed.data.email.toLowerCase();
        const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (existing.length > 0) {
          res.status(409).json({ error: 'User with this email already exists.' });
          return;
        }

        const passwordHash = await hashPassword(parsed.data.password);
        const [created] = await db
          .insert(users)
          .values({
            uid: `local_${crypto.randomUUID()}`,
            email,
            fullName: parsed.data.fullName,
            role: parsed.data.role,
            department: parsed.data.department,
            passwordHash,
            authProvider: 'local',
            isActive: true,
          })
          .returning();

        await recordAuditLog({
          actorUserId: req.authUser!.id,
          actorLabel: `${req.authUser!.fullName} (administrator)`,
          action: 'user_provisioned',
          entityType: 'user',
          entityId: created.id,
          details: { email: created.email, role: created.role },
        });

        res.status(201).json({ user: serializeUser(created) });
      } catch (error) {
        console.error('Admin user creation failed:', error);
        res.status(500).json({ error: 'Failed to create user.' });
      }
    },
  );

  router.patch(
    '/users/:id',
    requireAuth,
    requireRole('administrator'),
    async (req: AuthRequest, res) => {
      const targetId = Number(req.params.id);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        res.status(400).json({ error: 'Invalid user ID.' });
        return;
      }

      const parsed = adminUpdateUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid update payload.' });
        return;
      }

      if (targetId === req.authUser!.id && parsed.data.isActive === false) {
        res.status(400).json({ error: 'Administrators cannot deactivate their own active account.' });
        return;
      }

      try {
        const [updated] = await db
          .update(users)
          .set({
            ...(parsed.data.role ? { role: parsed.data.role } : {}),
            ...(parsed.data.department ? { department: parsed.data.department } : {}),
            ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
            updatedAt: new Date(),
          })
          .where(eq(users.id, targetId))
          .returning();

        if (!updated) {
          res.status(404).json({ error: 'User not found.' });
          return;
        }

        await recordAuditLog({
          actorUserId: req.authUser!.id,
          actorLabel: `${req.authUser!.fullName} (administrator)`,
          action: 'user_updated',
          entityType: 'user',
          entityId: updated.id,
          details: parsed.data,
        });

        res.json({ user: serializeUser(updated) });
      } catch (error) {
        console.error('User update failed:', error);
        res.status(500).json({ error: 'Failed to update user.' });
      }
    },
  );

  return router;
}
