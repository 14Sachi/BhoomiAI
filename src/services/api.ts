import type {
  AuditLogEntry,
  AuthUser,
  ConfidenceTier,
  DashboardMetrics,
  DocumentKindHint,
  HybridMlStatus,
  LandRecordDetail,
  LandRecordSummary,
  OcrFailureReason,
  PendingAccessRequest,
  PipelineStageRecord,
  SystemValidationSettings,
  UserRole,
} from '../types/bhoomi.ts';

export interface DocumentStatusResponse {
  id: number;
  documentId: number;
  status: string;
  processingStatus: string;
  stage: string;
  currentStage: string;
  errorMessage: string | null;
  pipelineStages: PipelineStageRecord[];
  landRecordId: number | null;
  ocrStatus: string | null;
  ocrEngine: string | null;
  ocrConfidence: number | null;
  extractionConfidence?: number | null;
  extractedFieldCount?: number | null;
  documentKindHint?: DocumentKindHint;
  ocrFailureReason?: OcrFailureReason | null;
  ocrErrorInfo?: string | null;
  overallConfidence: number | null;
  confidenceTier: ConfidenceTier | null;
  isIncomplete: boolean;
  validationStatus: string | null;
  verificationStatus: string | null;
  updatedAt: string;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function apiRequest<T>(
  path: string,
  options: RequestInit & { skipAuth?: boolean } = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...options,
    credentials: 'same-origin',
    headers,
  });

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const message =
      (data && typeof data.error === 'string' ? data.error : null) ||
      `Request failed with status ${response.status}`;
    const code = data && typeof data.code === 'string' ? data.code : undefined;
    throw new ApiError(message, response.status, code);
  }

  return data as T;
}

export async function fetchProtectedFileBlob(
  documentId: number,
  variant: 'original' | 'processed' = 'original',
): Promise<{ url: string; contentType: string; textContent?: string }> {
  const response = await fetch(`/api/documents/${documentId}/file?variant=${variant}`, {
    credentials: 'same-origin',
  });

  if (!response.ok) {
    throw new ApiError('Unable to load protected document file.', response.status);
  }

  const contentType = response.headers.get('content-type') || 'application/octet-stream';
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const textContent = contentType.startsWith('text/') ? await blob.text() : undefined;
  return { url, contentType, textContent };
}

export const bhoomiApi = {
  getHealth: () =>
    apiRequest<{
      status: 'connected' | 'degraded';
      database: string;
      tessdata?: {
        allAvailable: boolean;
        missing: string[];
        languages: Record<string, { available: boolean; sizeBytes: number }>;
      };
      ollama?: {
        configured: boolean;
        reachable: boolean;
        status: 'unconfigured' | 'ready' | 'degraded' | 'unreachable' | 'blocked_non_localhost';
        model: string | null;
        modelInstalled?: boolean;
        error?: string | null;
      };
      timestamp: string;
    }>('/api/health', { skipAuth: true }),

  getAuthStatus: () =>
    apiRequest<{ hasUsers: boolean; hasAdmin: boolean; envAdminPasscodeConfigured?: boolean }>(
      '/api/auth/status',
      { skipAuth: true },
    ),

  bootstrapAdmin: (payload: {
    email: string;
    fullName: string;
    password: string;
    department?: string;
    adminPasscode?: string;
  }) =>
    apiRequest<{ user: AuthUser }>('/api/auth/bootstrap-admin', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuth: true,
    }),

  login: (payload: { email: string; password: string }) =>
    apiRequest<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuth: true,
    }),

  requestAccess: (payload: {
    name: string;
    email: string;
    department: string;
    password: string;
  }) =>
    apiRequest<{ ok: boolean; message: string }>('/api/auth/request-access', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuth: true,
    }),

  exchangeGoogleToken: (idToken: string) =>
    apiRequest<{ user: AuthUser }>('/api/auth/google', {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}` },
      skipAuth: true,
    }),

  getMe: () => apiRequest<{ user: AuthUser }>('/api/auth/me'),

  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    apiRequest<{ ok: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resetPassword: (payload: { email: string; adminPasscode: string; newPassword: string }) =>
    apiRequest<{ ok: boolean }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuth: true,
    }),

  logout: () => apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getDashboard: () => apiRequest<DashboardMetrics>('/api/dashboard'),

  uploadDocuments: async (
    files: File[],
    languageHint: 'eng' | 'hin' | 'eng+hin',
    onProgress?: (percent: number) => void,
    documentKind: DocumentKindHint = 'land_record_extract',
  ): Promise<{ documentIds?: number[]; results: Array<Record<string, any>> }> => {
    const formData = new FormData();
    formData.append('languageHint', languageHint);
    formData.append('documentKind', documentKind);
    for (const file of files) {
      formData.append('files', file);
    }

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/documents/upload');
      xhr.withCredentials = true;

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };

      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(parsed);
          } else {
            reject(new ApiError(parsed.error || 'Document upload failed.', xhr.status));
          }
        } catch {
          reject(new ApiError('Unexpected server response during upload.', xhr.status));
        }
      };

      xhr.onerror = () => reject(new ApiError('Network error during document upload.', 0));
      xhr.send(formData);
    });
  },

  loadSampleBatch: () =>
    apiRequest<{
      count: number;
      results: Array<{ filename: string; documentId: number; landRecordId: number | null; status: string }>;
    }>('/api/documents/load-samples', { method: 'POST' }),

  getDocuments: (params?: {
    search?: string;
    status?: string;
    documentType?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.documentType && params.documentType !== 'all') {
      qs.set('documentType', params.documentType);
    }
    if (params?.sortBy) qs.set('sortBy', params.sortBy);
    if (params?.sortDir) qs.set('sortDir', params.sortDir);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const queryStr = qs.toString();
    return apiRequest<{
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      documents: Array<{
        id: number;
        originalFilename: string;
        mimeType: string;
        fileSizeBytes: number;
        documentType: string;
        documentKindHint?: DocumentKindHint;
        languageHint: string;
        processingStatus: string;
        currentStage: string;
        pipelineStages?: PipelineStageRecord[];
        hasProcessedImage: boolean;
        errorMessage: string | null;
        uploadedByName: string;
        createdAt: string;
        ocrStatus: string | null;
        ocrEngine: string | null;
        ocrConfidence: number | null;
        extractionConfidence?: number | null;
        extractedFieldCount?: number | null;
        ocrFailureReason?: OcrFailureReason | null;
        ocrErrorInfo?: string | null;
        ocrTimeMs: number | null;
        landRecordId: number | null;
        verificationStatus: string | null;
        validationStatus: string | null;
        overallConfidence: number | null;
        confidenceTier: ConfidenceTier | null;
        isIncomplete: boolean;
      }>;
    }>(`/api/documents${queryStr ? `?${queryStr}` : ''}`);
  },

  getDocumentStatus: (documentId: number) =>
    apiRequest<DocumentStatusResponse>(`/api/documents/${documentId}/status`),

  rerunDocumentOcr: (documentId: number) =>
    apiRequest<{
      documentId: number;
      landRecordId: number | null;
      processingStatus: 'completed' | 'failed';
      errorMessage: string | null;
      ocrStatus?: 'completed' | 'partial' | 'failed' | null;
      failureReason?: OcrFailureReason | null;
      meanConfidence?: number | null;
      warning?: string | null;
    }>(`/api/documents/${documentId}/rerun-ocr`, { method: 'POST' }),

  getRecords: (params: {
    search?: string;
    verificationStatus?: string;
    validationStatus?: string;
    confidenceTier?: string;
    duplicateOnly?: boolean;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.verificationStatus && params.verificationStatus !== 'all') {
      qs.set('verificationStatus', params.verificationStatus);
    }
    if (params.validationStatus && params.validationStatus !== 'all') {
      qs.set('validationStatus', params.validationStatus);
    }
    if (params.confidenceTier && params.confidenceTier !== 'all') {
      qs.set('confidenceTier', params.confidenceTier);
    }
    if (params.duplicateOnly) qs.set('duplicateOnly', 'true');
    if (params.sortBy) qs.set('sortBy', params.sortBy);
    if (params.sortDir) qs.set('sortDir', params.sortDir);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return apiRequest<{
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      records: LandRecordSummary[];
    }>(`/api/records?${qs.toString()}`);
  },

  getVerificationQueue: () =>
    apiRequest<{ records: LandRecordSummary[] }>('/api/verification/queue'),

  getRecordDetail: (id: number) =>
    apiRequest<{ record: LandRecordDetail }>(`/api/records/${id}`),

  saveRecordCorrections: (
    id: number,
    fields: Record<string, string | null>,
    notes?: string,
  ) =>
    apiRequest<{ ok: boolean; modifiedFields: string[] }>(`/api/records/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ fields, notes }),
    }),

  submitVerificationDecision: (
    id: number,
    decision: 'verified' | 'in_review' | 'rejected' | 'pending_verification',
    notes?: string,
  ) =>
    apiRequest<{ ok: boolean; verificationStatus: string }>(`/api/records/${id}/verify`, {
      method: 'POST',
      body: JSON.stringify({ decision, notes }),
    }),

  getAuditLogs: (params?: {
    action?: string;
    search?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.action && params.action !== 'all') qs.set('action', params.action);
    if (params?.search) qs.set('search', params.search);
    if (params?.sortBy) qs.set('sortBy', params.sortBy);
    if (params?.sortDir) qs.set('sortDir', params.sortDir);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const queryStr = qs.toString();
    return apiRequest<{
      scope: string;
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      logs: AuditLogEntry[];
    }>(`/api/audit-logs${queryStr ? `?${queryStr}` : ''}`);
  },

  getSettings: () => apiRequest<{ settings: SystemValidationSettings }>('/api/settings'),

  updateSettings: (settings: SystemValidationSettings) =>
    apiRequest<{ settings: SystemValidationSettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(settings),
    }),

  getMlStatus: () => apiRequest<HybridMlStatus>('/api/ml/status'),

  retrainLocalMl: () =>
    apiRequest<{
      ok: boolean;
      localClassifier: HybridMlStatus['localClassifier'];
    }>('/api/ml/retrain', { method: 'POST' }),

  exportMlDatasetJsonl: async (
    scope: 'all' | 'verified' = 'all',
  ): Promise<{ filename: string; recordCount: number }> => {
    const response = await fetch(`/api/ml/export-dataset?scope=${scope}`, {
      credentials: 'same-origin',
    });
    if (!response.ok) {
      let errMsg = `Dataset export failed (${response.status}).`;
      try {
        const parsed = await response.json();
        if (parsed?.error) errMsg = parsed.error;
      } catch {
        // ignore JSON parse failure
      }
      throw new ApiError(errMsg, response.status);
    }

    const countHeader = Number(response.headers.get('X-Export-Count') || '0');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const filename = 'bhoomiai-finetune-dataset.jsonl';
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { filename, recordCount: Number.isFinite(countHeader) ? countHeader : 0 };
  },

  getUsers: () => apiRequest<{ users: AuthUser[] }>('/api/users'),

  getPendingRequests: () =>
    apiRequest<{ requests: PendingAccessRequest[] }>('/api/users/pending'),

  approvePendingRequest: (id: number, role: 'officer' | 'reviewer') =>
    apiRequest<{ user: AuthUser }>(`/api/users/pending/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ role }),
    }),

  rejectPendingRequest: (id: number) =>
    apiRequest<{ ok: boolean; id: number }>(`/api/users/pending/${id}`, {
      method: 'DELETE',
    }),

  createUser: (payload: {
    email: string;
    fullName: string;
    password: string;
    role: UserRole;
    department: string;
  }) =>
    apiRequest<{ user: AuthUser }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateUser: (
    id: number,
    payload: { role?: UserRole; department?: string; isActive?: boolean },
  ) =>
    apiRequest<{ user: AuthUser }>(`/api/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
};
