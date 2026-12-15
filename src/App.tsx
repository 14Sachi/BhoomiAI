import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { AdminLayout } from './layouts/AdminLayout.tsx';
import { AuditLogsPage } from './pages/AuditLogsPage.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { LandRecordsPage } from './pages/LandRecordsPage.tsx';
import { ProcessingHistoryPage } from './pages/ProcessingHistoryPage.tsx';
import { RecordDetailsPage } from './pages/RecordDetailsPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { UploadPage } from './pages/UploadPage.tsx';
import { VerificationQueuePage } from './pages/VerificationQueuePage.tsx';
import { VerificationWorkspacePage } from './pages/VerificationWorkspacePage.tsx';

function AuthenticatedRouter() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F6F8F7] flex items-center justify-center text-sm text-[#4B5B6B]">
        Initializing BhoomiAI secure session...
      </div>
    );
  }

  if (!user) {
    return <AuthPage />;
  }

  const canUpload = user.role === 'administrator' || user.role === 'officer';

  return (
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
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AuthenticatedRouter />
      </AuthProvider>
    </BrowserRouter>
  );
}
