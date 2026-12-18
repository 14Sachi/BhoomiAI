import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { I18nProvider, useI18n } from './context/I18nContext.tsx';

const AdminLayout = lazy(() =>
  import('./layouts/AdminLayout.tsx').then((m) => ({ default: m.AdminLayout })),
);
const AuditLogsPage = lazy(() =>
  import('./pages/AuditLogsPage.tsx').then((m) => ({ default: m.AuditLogsPage })),
);
const AuthPage = lazy(() =>
  import('./pages/AuthPage.tsx').then((m) => ({ default: m.AuthPage })),
);
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage.tsx').then((m) => ({ default: m.DashboardPage })),
);
const LandRecordsPage = lazy(() =>
  import('./pages/LandRecordsPage.tsx').then((m) => ({ default: m.LandRecordsPage })),
);
const ProcessingHistoryPage = lazy(() =>
  import('./pages/ProcessingHistoryPage.tsx').then((m) => ({ default: m.ProcessingHistoryPage })),
);
const RecordDetailsPage = lazy(() =>
  import('./pages/RecordDetailsPage.tsx').then((m) => ({ default: m.RecordDetailsPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage })),
);
const UploadPage = lazy(() =>
  import('./pages/UploadPage.tsx').then((m) => ({ default: m.UploadPage })),
);
const VerificationQueuePage = lazy(() =>
  import('./pages/VerificationQueuePage.tsx').then((m) => ({ default: m.VerificationQueuePage })),
);
const VerificationWorkspacePage = lazy(() =>
  import('./pages/VerificationWorkspacePage.tsx').then((m) => ({
    default: m.VerificationWorkspacePage,
  })),
);

function RouteLoadingFallback({ fullScreen = false }: { fullScreen?: boolean }) {
  const { t } = useI18n();
  return (
    <div
      role="status"
      aria-live="polite"
      className={
        fullScreen
          ? 'min-h-screen bg-[#F6F8F7] flex items-center justify-center text-sm text-[#4B5B6B]'
          : 'py-16 flex items-center justify-center text-sm text-[#4B5B6B]'
      }
    >
      {t('common.loadingWorkspace')}
    </div>
  );
}

function AuthenticatedRouter() {
  const { user, loading } = useAuth();
  const { t } = useI18n();

  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="min-h-screen bg-[#F6F8F7] flex items-center justify-center text-sm text-[#4B5B6B]"
      >
        {t('common.initializingSession')}
      </div>
    );
  }

  if (!user) {
    return (
      <Suspense fallback={<RouteLoadingFallback fullScreen />}>
        <AuthPage />
      </Suspense>
    );
  }

  const canUpload = user.role === 'administrator' || user.role === 'officer';

  return (
    <Suspense fallback={<RouteLoadingFallback fullScreen />}>
      <Routes>
        <Route element={<AdminLayout />}>
          <Route path="/" element={<DashboardPage />} />
          <Route
            path="/upload"
            element={canUpload ? <UploadPage /> : <Navigate to="/verification" replace />}
          />
          <Route path="/verification" element={<VerificationQueuePage />} />
          <Route path="/verification/:id" element={<VerificationWorkspacePage />} />
          <Route path="/records" element={<LandRecordsPage />} />
          <Route path="/records/:id" element={<RecordDetailsPage />} />
          <Route path="/history" element={<ProcessingHistoryPage />} />
          <Route path="/audit" element={<AuditLogsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <I18nProvider>
        <AuthProvider>
          <AuthenticatedRouter />
        </AuthProvider>
      </I18nProvider>
    </BrowserRouter>
  );
}
