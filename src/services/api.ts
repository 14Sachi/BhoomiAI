import { firebaseAuth } from '../lib/firebase.ts';
import type {
  AuditLogEntry,
  AuthUser,
  DashboardMetrics,
  HybridMlStatus,
  LandRecordDetail,
  LandRecordSummary,
  SystemValidationSettings,
  UserRole,
} from '../types/bhoomi.ts';

// Session token held strictly in JavaScript memory (never written to localStorage/sessionStorage)
let inMemoryToken: string | null = null;
let authMode: 'local' | 'firebase' | null = null;

export function setLocalSessionToken(token: string | null): void {
  inMemoryToken = token;
  authMode = token ? 'local' : null;
}

export function setFirebaseAuthMode(active: boolean): void {
  if (active) {
    authMode = 'firebase';
    inMemoryToken = null;
  } else if (authMode === 'firebase') {
    authMode = null;
  }
}

export function clearAuthSession(): void {
  inMemoryToken = null;
  authMode = null;
}

async function resolveBearerToken(): Promise<string | null> {
  if (authMode === 'local' && inMemoryToken) {
    return inMemoryToken;
  }
  if (authMode === 'firebase' || firebaseAuth.currentUser) {
    await firebaseAuth.authStateReady();
    const user = firebaseAuth.currentUser;
    if (user) {
      return user.getIdToken();
    }
  }
  return inMemoryToken;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function apiRequest<T>(
  path: string,
  options: RequestInit & { skipAuth?: boolean } = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!options.skipAuth) {
    const token = await resolveBearerToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }
  if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...options,
    headers,
  });

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const message =
      (data && typeof data.error === 'string' ? data.error : null) ||
      `Request failed with status ${response.status}`;
    throw new ApiError(message, response.status);
  }

  return data as T;
}

export async function fetchProtectedFileBlob(
  documentId: number,
  variant: 'original' | 'processed' = 'original',
): Promise<{ url: string; contentType: string; textContent?: string }> {
  const token = await resolveBearerToken();
  const headers = new Headers();
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(`/api/documents/${documentId}/file?variant=${variant}`, {
    headers,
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
    apiRequest<{ status: 'connected' | 'degraded'; database: string; timestamp: string }>(
      '/api/health',
      { skipAuth: true },
    ),

  getAuthStatus: () =>
    apiRequest<{ hasUsers: boolean; hasAdmin: boolean; envAdminPasscodeConfigured: boolean }>(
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
    apiRequest<{ token: string; user: AuthUser }>('/api/auth/bootstrap-admin', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuth: true,
    }),

  register: (payload: {
    email: string;
    fullName: string;
    password: string;
    role: 'officer' | 'reviewer';
    department?: string;
  }) =>
    apiRequest<{ token: string; user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuth: true,
    }),

  login: (payload: { email: string; password: string }) =>
    apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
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

  logout: () => apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getDashboard: () => apiRequest<DashboardMetrics>('/api/dashboard'),

  uploadDocuments: async (
    files: File[],
    languageHint: 'eng' | 'hin' | 'eng+hin',
    onProgress?: (percent: number) => void,
  ): Promise<{ results: Array<Record<string, any>> }> => {
    const token = await resolveBearerToken();
    const formData = new FormData();
    formData.append('languageHint', languageHint);
    for (const file of files) {
      formData.append('files', file);
    }

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/documents/upload');
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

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

  getDocuments: () =>
    apiRequest<{
      documents: Array<{
        id: number;
        originalFilename: string;
        mimeType: string;
        fileSizeBytes: number;
        documentType: string;
        languageHint: string;
        processingStatus: string;
        currentStage: string;
        hasProcessedImage: boolean;
        errorMessage: string | null;
        uploadedByName: string;
        createdAt: string;
        ocrStatus: string | null;
        ocrEngine: string | null;
        ocrConfidence: number | null;
        ocrTimeMs: number | null;
        landRecordId: number | null;
        verificationStatus: string | null;
        validationStatus: string | null;
        overallConfidence: number | null;
      }>;
    }>('/api/documents'),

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

  getAuditLogs: (action?: string) => {
    const qs = action && action !== 'all' ? `?action=${encodeURIComponent(action)}` : '';
    return apiRequest<{ scope: string; logs: AuditLogEntry[] }>(`/api/audit-logs${qs}`);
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
    const token = await resolveBearerToken();
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);

    const response = await fetch(`/api/ml/export-dataset?scope=${scope}`, { headers });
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
