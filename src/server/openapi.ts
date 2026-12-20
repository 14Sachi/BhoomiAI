import './zodSetup.ts';
import { OpenApiGeneratorV3, OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  adminCreateUserSchema,
  adminUpdateUserSchema,
  auditLogsQuerySchema,
} from './routes/admin.ts';
import { bootstrapAdminSchema, changePasswordSchema, loginSchema } from './routes/auth.ts';
import { documentsQuerySchema } from './routes/documents.ts';
import { patchRecordFieldsSchema, recordsQuerySchema } from './routes/records.ts';
import { settingsSchema } from './routes/settings.ts';
import { verifyRecordSchema } from './routes/verification.ts';
import { z } from './zodSetup.ts';

let cachedSpec: ReturnType<OpenApiGeneratorV3['generateDocument']> | null = null;

export function getOpenApiSpec() {
  if (cachedSpec) return cachedSpec;

  const registry = new OpenAPIRegistry();

  registry.registerComponent('securitySchemes', 'cookieAuth', {
    type: 'apiKey',
    in: 'cookie',
    name: 'bhoomi_session',
    description: 'HTTP-only signed session cookie issued on login or admin bootstrap.',
  });

  registry.registerComponent('securitySchemes', 'firebaseBearer', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description: 'Firebase ID token exchanged via POST /api/auth/google.',
  });

  const errorSchema = registry.register(
    'ApiError',
    z.object({
      error: z.string(),
      code: z.string().optional(),
    }),
  );

  const idPathParams = z.object({
    id: z.coerce.number().int().min(1).openapi({ description: 'Numeric entity identifier.' }),
  });

  const userSchema = registry.register(
    'AuthUser',
    z.object({
      id: z.number().int(),
      uid: z.string(),
      email: z.string().email(),
      fullName: z.string(),
      role: z.enum(['administrator', 'officer', 'reviewer']),
      department: z.string(),
      isActive: z.boolean(),
      authProvider: z.string(),
    }),
  );

  const paginationMetaShape = {
    page: z.number().int(),
    pageSize: z.number().int(),
    total: z.number().int(),
    totalPages: z.number().int(),
  };

  // Health
  registry.registerPath({
    method: 'get',
    path: '/api/health',
    tags: ['Health'],
    summary: 'Database and service connectivity check',
    responses: {
      200: {
        description: 'Service and Postgres database connected',
        content: {
          'application/json': {
            schema: z.object({
              status: z.enum(['connected', 'degraded']),
              database: z.string(),
              timestamp: z.string(),
            }),
          },
        },
      },
      503: {
        description: 'Database unreachable',
        content: { 'application/json': { schema: errorSchema } },
      },
    },
  });

  // Auth
  registry.registerPath({
    method: 'get',
    path: '/api/auth/status',
    tags: ['Authentication'],
    summary: 'Check bootstrap and user provisioning state',
    responses: {
      200: {
        description: 'Provisioning flags',
        content: {
          'application/json': {
            schema: z.object({
              hasUsers: z.boolean(),
              hasAdmin: z.boolean(),
              envAdminPasscodeConfigured: z.boolean().optional(),
            }),
          },
        },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/bootstrap-admin',
    tags: ['Authentication'],
    summary: 'Create initial administrator account when no administrator exists',
    request: {
      body: { content: { 'application/json': { schema: bootstrapAdminSchema } } },
    },
    responses: {
      201: {
        description: 'Administrator created and session cookie issued',
        content: { 'application/json': { schema: z.object({ user: userSchema }) } },
      },
      400: { description: 'Validation failure', content: { 'application/json': { schema: errorSchema } } },
      403: { description: 'Passcode missing or invalid', content: { 'application/json': { schema: errorSchema } } },
      409: { description: 'Administrator already exists', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/login',
    tags: ['Authentication'],
    summary: 'Sign in with email and password',
    request: {
      body: { content: { 'application/json': { schema: loginSchema } } },
    },
    responses: {
      200: {
        description: 'Authenticated user',
        content: { 'application/json': { schema: z.object({ user: userSchema }) } },
      },
      401: { description: 'Invalid credentials', content: { 'application/json': { schema: errorSchema } } },
      429: { description: 'Rate limit exceeded', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/google',
    tags: ['Authentication'],
    security: [{ firebaseBearer: [] }],
    summary: 'Exchange Firebase Google ID token for BhoomiAI session',
    responses: {
      200: {
        description: 'Authenticated user',
        content: { 'application/json': { schema: z.object({ user: userSchema }) } },
      },
      401: { description: 'Missing or invalid token', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/auth/me',
    tags: ['Authentication'],
    security: [{ cookieAuth: [] }],
    summary: 'Return currently authenticated user profile',
    responses: {
      200: {
        description: 'Session user',
        content: { 'application/json': { schema: z.object({ user: userSchema }) } },
      },
      401: { description: 'Not authenticated', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/change-password',
    tags: ['Authentication'],
    security: [{ cookieAuth: [] }],
    summary: 'Change local account password and rotate session tokens',
    request: {
      body: { content: { 'application/json': { schema: changePasswordSchema } } },
    },
    responses: {
      200: { description: 'Password updated', content: { 'application/json': { schema: z.object({ ok: z.boolean() }) } } },
      400: { description: 'Validation error', content: { 'application/json': { schema: errorSchema } } },
      401: { description: 'Unauthorized', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/logout',
    tags: ['Authentication'],
    security: [{ cookieAuth: [] }],
    summary: 'Revoke active session token and clear cookie',
    responses: {
      200: { description: 'Logged out', content: { 'application/json': { schema: z.object({ ok: z.boolean() }) } } },
    },
  });

  // Documents
  registry.registerPath({
    method: 'post',
    path: '/api/documents/upload',
    tags: ['Documents'],
    security: [{ cookieAuth: [] }],
    summary: 'Upload up to 5 land-record documents and enqueue them for asynchronous 7-stage processing (administrator, officer)',
    request: {
      body: {
        content: {
          'multipart/form-data': {
            schema: z.object({
              languageHint: z.enum(['eng', 'hin', 'eng+hin']).optional(),
              files: z.array(z.string().openapi({ format: 'binary' })),
            }),
          },
        },
      },
    },
    responses: {
      202: {
        description: 'Documents validated, stored, and queued for background processing',
        content: {
          'application/json': {
            schema: z.object({
              documentIds: z.array(z.number().int()),
              results: z.array(z.record(z.string(), z.unknown())),
            }),
          },
        },
      },
      400: { description: 'Upload validation failed', content: { 'application/json': { schema: errorSchema } } },
      403: { description: 'Role denied', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/documents/load-samples',
    tags: ['Documents'],
    security: [{ cookieAuth: [] }],
    summary: 'Ingest and process bundled synthetic sample documents (administrator, officer)',
    responses: {
      201: {
        description: 'Sample batch processed',
        content: {
          'application/json': {
            schema: z.object({
              count: z.number().int(),
              results: z.array(z.record(z.string(), z.unknown())),
            }),
          },
        },
      },
      403: { description: 'Role denied', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/documents',
    tags: ['Documents'],
    security: [{ cookieAuth: [] }],
    summary: 'Paginated list of processed documents with search, filtering, and sorting',
    request: { query: documentsQuerySchema },
    responses: {
      200: {
        description: 'Paginated processing history',
        content: {
          'application/json': {
            schema: z.object({
              ...paginationMetaShape,
              documents: z.array(z.record(z.string(), z.unknown())),
            }),
          },
        },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/documents/{id}/status',
    tags: ['Documents'],
    security: [{ cookieAuth: [] }],
    summary: 'Poll asynchronous pipeline stage, status, and error message for a document',
    request: { params: idPathParams },
    responses: {
      200: {
        description: 'Current processing status and stage provenance',
        content: {
          'application/json': {
            schema: z.object({
              id: z.number().int(),
              documentId: z.number().int(),
              status: z.string(),
              processingStatus: z.string(),
              stage: z.string(),
              currentStage: z.string(),
              errorMessage: z.string().nullable(),
              pipelineStages: z.array(z.record(z.string(), z.unknown())),
              landRecordId: z.number().int().nullable(),
            }),
          },
        },
      },
      400: { description: 'Invalid document ID', content: { 'application/json': { schema: errorSchema } } },
      404: { description: 'Document not found', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/documents/{id}/file',
    tags: ['Documents'],
    security: [{ cookieAuth: [] }],
    summary: 'Stream protected original or preprocessed document artifact',
    request: {
      params: idPathParams,
      query: z.object({ variant: z.enum(['original', 'processed']).optional() }),
    },
    responses: {
      200: { description: 'Binary document stream' },
      404: { description: 'Document or variant not found', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  // Records & Verification
  registry.registerPath({
    method: 'get',
    path: '/api/dashboard',
    tags: ['Records'],
    security: [{ cookieAuth: [] }],
    summary: 'Operational pipeline metrics, distributions, and recent activity',
    responses: {
      200: {
        description: 'Dashboard analytics payload',
        content: { 'application/json': { schema: z.record(z.string(), z.unknown()) } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/records',
    tags: ['Records'],
    security: [{ cookieAuth: [] }],
    summary: 'Paginated search and filtering over extracted land records',
    request: { query: recordsQuerySchema },
    responses: {
      200: {
        description: 'Paginated land records',
        content: {
          'application/json': {
            schema: z.object({
              ...paginationMetaShape,
              records: z.array(z.record(z.string(), z.unknown())),
            }),
          },
        },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/records/{id}',
    tags: ['Records'],
    security: [{ cookieAuth: [] }],
    summary: 'Full land-record detail including 13 extracted fields, OCR telemetry, and audit trail',
    request: { params: idPathParams },
    responses: {
      200: { description: 'Record detail', content: { 'application/json': { schema: z.object({ record: z.record(z.string(), z.unknown()) }) } } },
      404: { description: 'Not found', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/records/{id}',
    tags: ['Verification'],
    security: [{ cookieAuth: [] }],
    summary: 'Save officer field corrections and re-run automated validation',
    request: {
      params: idPathParams,
      body: { content: { 'application/json': { schema: patchRecordFieldsSchema } } },
    },
    responses: {
      200: {
        description: 'Corrections saved',
        content: {
          'application/json': {
            schema: z.object({ ok: z.boolean(), modifiedFields: z.array(z.string()) }),
          },
        },
      },
      400: { description: 'Invalid payload', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/verification/queue',
    tags: ['Verification'],
    security: [{ cookieAuth: [] }],
    summary: 'List records awaiting human review or rejected',
    responses: {
      200: {
        description: 'Queue records',
        content: { 'application/json': { schema: z.object({ records: z.array(z.record(z.string(), z.unknown())) }) } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/records/{id}/verify',
    tags: ['Verification'],
    security: [{ cookieAuth: [] }],
    summary: 'Submit official verification or rejection decision on a land record',
    request: {
      params: idPathParams,
      body: { content: { 'application/json': { schema: verifyRecordSchema } } },
    },
    responses: {
      200: {
        description: 'Verification decision persisted',
        content: {
          'application/json': {
            schema: z.object({ ok: z.boolean(), verificationStatus: z.string() }),
          },
        },
      },
      400: { description: 'Missing required fields or invalid decision', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  // Admin & Audit Logs
  registry.registerPath({
    method: 'get',
    path: '/api/audit-logs',
    tags: ['Administration'],
    security: [{ cookieAuth: [] }],
    summary: 'Paginated role-scoped audit logs with search, action filter, and sorting',
    request: { query: auditLogsQuerySchema },
    responses: {
      200: {
        description: 'Paginated audit log entries',
        content: {
          'application/json': {
            schema: z.object({
              scope: z.enum(['system_wide', 'record_operations']),
              ...paginationMetaShape,
              logs: z.array(z.record(z.string(), z.unknown())),
            }),
          },
        },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/users',
    tags: ['Administration'],
    security: [{ cookieAuth: [] }],
    summary: 'List all platform user accounts (administrator only)',
    responses: {
      200: { description: 'User list', content: { 'application/json': { schema: z.object({ users: z.array(userSchema) }) } } },
      403: { description: 'Administrator role required', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/users',
    tags: ['Administration'],
    security: [{ cookieAuth: [] }],
    summary: 'Provision a new local user account (administrator only)',
    request: {
      body: { content: { 'application/json': { schema: adminCreateUserSchema } } },
    },
    responses: {
      201: { description: 'User created', content: { 'application/json': { schema: z.object({ user: userSchema }) } } },
      400: { description: 'Validation error', content: { 'application/json': { schema: errorSchema } } },
      403: { description: 'Administrator role required', content: { 'application/json': { schema: errorSchema } } },
      409: { description: 'Email already exists', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/users/{id}',
    tags: ['Administration'],
    security: [{ cookieAuth: [] }],
    summary: 'Update user role, department, status, or reset local password (administrator only)',
    request: {
      params: idPathParams,
      body: { content: { 'application/json': { schema: adminUpdateUserSchema } } },
    },
    responses: {
      200: { description: 'User updated', content: { 'application/json': { schema: z.object({ user: userSchema }) } } },
      400: { description: 'Invalid payload or self-deactivation attempt', content: { 'application/json': { schema: errorSchema } } },
      403: { description: 'Administrator role required', content: { 'application/json': { schema: errorSchema } } },
      404: { description: 'User not found', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  // Settings
  registry.registerPath({
    method: 'get',
    path: '/api/settings',
    tags: ['Settings'],
    security: [{ cookieAuth: [] }],
    summary: 'Load active OCR routing and validation configuration',
    responses: {
      200: { description: 'Current settings', content: { 'application/json': { schema: z.object({ settings: settingsSchema }) } } },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/settings',
    tags: ['Settings'],
    security: [{ cookieAuth: [] }],
    summary: 'Update validation rules and OCR routing thresholds (administrator only)',
    request: {
      body: { content: { 'application/json': { schema: settingsSchema } } },
    },
    responses: {
      200: { description: 'Updated settings', content: { 'application/json': { schema: z.object({ settings: settingsSchema }) } } },
      400: { description: 'Invalid threshold or regex settings', content: { 'application/json': { schema: errorSchema } } },
      403: { description: 'Administrator role required', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  // Hybrid ML
  registry.registerPath({
    method: 'get',
    path: '/api/ml/status',
    tags: ['Hybrid ML'],
    security: [{ cookieAuth: [] }],
    summary: 'Inspect local Naive Bayes classifier and Gemini OCR telemetry',
    responses: {
      200: { description: 'Hybrid ML status', content: { 'application/json': { schema: z.record(z.string(), z.unknown()) } } },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/ml/retrain',
    tags: ['Hybrid ML'],
    security: [{ cookieAuth: [] }],
    summary: 'Retrain local token classifier from verified land records (administrator only)',
    responses: {
      200: { description: 'Model retrained', content: { 'application/json': { schema: z.record(z.string(), z.unknown()) } } },
      403: { description: 'Administrator role required', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/ml/export-dataset',
    tags: ['Hybrid ML'],
    security: [{ cookieAuth: [] }],
    summary: 'Export verified or all land records as NDJSON fine-tuning dataset (administrator only)',
    request: {
      query: z.object({ scope: z.enum(['all', 'verified']).optional() }),
    },
    responses: {
      200: { description: 'NDJSON stream' },
      403: { description: 'Administrator role required', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  // Docs itself
  registry.registerPath({
    method: 'get',
    path: '/api/docs',
    tags: ['Documentation'],
    security: [{ cookieAuth: [] }],
    summary: 'Retrieve OpenAPI 3 specification (JSON default, HTML view via ?format=html) — administrator only',
    request: {
      query: z.object({ format: z.enum(['json', 'html']).optional() }),
    },
    responses: {
      200: { description: 'OpenAPI 3.0.3 JSON document or HTML reference page' },
      401: { description: 'Unauthenticated', content: { 'application/json': { schema: errorSchema } } },
      403: { description: 'Administrator role required', content: { 'application/json': { schema: errorSchema } } },
    },
  });

  const generator = new OpenApiGeneratorV3(registry.definitions);
  cachedSpec = generator.generateDocument({
    openapi: '3.0.3',
    info: {
      title: 'BhoomiAI Digitization & Verification API',
      version: '1.0.0',
      description:
        'REST API for land-record ingestion, 7-stage OCR & extraction pipeline, human-in-the-loop verification, RBAC administration, and Hybrid ML telemetry.',
    },
    servers: [{ url: '/', description: 'Current BhoomiAI instance' }],
  });

  return cachedSpec;
}
