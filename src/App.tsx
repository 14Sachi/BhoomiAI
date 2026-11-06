/**
 * BhoomiAI Government Edition - Main Application Controller
 * Connects sovereign navigation, dual-pane verification, records directory,
 * reconciliation hub, audit inspector, and GIGW 3.0 accessibility shell.
 */

import React, { useState, useEffect } from 'react';
import { Header } from './components/Header.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { DualPaneVerification } from './components/DualPaneVerification.tsx';
import { DashboardView } from './views/DashboardView.tsx';
import { UploadView } from './views/UploadView.tsx';
import { QueueView } from './views/QueueView.tsx';
import { RecordsView } from './views/RecordsView.tsx';
import { ReconciliationHubView } from './views/ReconciliationHubView.tsx';
import { ReportsView } from './views/ReportsView.tsx';
import { AuditLogView } from './views/AuditLogView.tsx';
import { AdminView } from './views/AdminView.tsx';
import { HelpView } from './views/HelpView.tsx';
import { LoginView } from './views/LoginView.tsx';
import { LandRecord, LandRecordFields, User, UserRole } from './types/index.ts';
import { Language } from './i18n/translations.ts';

export default function App() {
  const [currentUser, setCurrentUser] = useState<User | null>({
    id: 'usr-rev-01',
    name: 'Priyanka Sharma (Reviewer)',
    email: 'reviewer@bhoomi.gov.in',
    role: 'reviewer',
    designation: 'Assistant Revenue Inspector (Kanoongo)',
    department: 'Tehsil Office, Revenue Division',
    mfaEnabled: true,
    isLocked: false,
    failedLoginAttempts: 0,
    createdAt: '2026-01-01',
  });

  const [activeLanguage, setActiveLanguage] = useState<Language>('en');
  const [currentView, setCurrentView] = useState<string>('dashboard');
  const [records, setRecords] = useState<LandRecord[]>([]);
  const [selectedRecord, setSelectedRecord] = useState<LandRecord | null>(null);
  const [isLoadingRecords, setIsLoadingRecords] = useState<boolean>(true);

  // Fetch records from backend
  const fetchRecords = async () => {
    setIsLoadingRecords(true);
    try {
      const res = await fetch('/api/v1/records');
      if (res.ok) {
        const data = await res.json();
        setRecords(data.records || []);
        if (!selectedRecord && data.records && data.records.length > 0) {
          setSelectedRecord(data.records[0]);
        }
      }
    } catch (err) {
      console.error('Failed to fetch records:', err);
    } finally {
      setIsLoadingRecords(false);
    }
  };

  useEffect(() => {
    fetchRecords();
  }, []);

  // Demo role switch handler
  const handleRoleSwitch = async (role: UserRole) => {
    try {
      const res = await fetch('/api/v1/auth/demo-switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      });
      if (res.ok) {
        const data = await res.json();
        setCurrentUser(data.user);
      }
    } catch (err) {
      console.error('Role switch error:', err);
    }
  };

  const handleSelectRecordForVerification = (rec: LandRecord) => {
    setSelectedRecord(rec);
    setCurrentView('verification');
  };

  const handleSaveDraft = async (updatedFields: Partial<Record<keyof LandRecordFields, any>>) => {
    if (!selectedRecord) return;
    const res = await fetch(`/api/v1/records/${selectedRecord.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: updatedFields }),
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.message || 'Draft save rejected');
    }

    const data = await res.json();
    setSelectedRecord(data.record);
    fetchRecords();
  };

  const handleVerify = async () => {
    if (!selectedRecord) return;
    const res = await fetch(`/api/v1/records/${selectedRecord.id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.message || 'Verification rejected');
    }

    const data = await res.json();
    setSelectedRecord(data.record);
    fetchRecords();
  };

  const handleApprove = async () => {
    if (!selectedRecord) return;
    const res = await fetch(`/api/v1/records/${selectedRecord.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.message || 'Approval rejected');
    }

    const data = await res.json();
    setSelectedRecord(data.record);
    fetchRecords();
  };

  const handleLogout = () => {
    setCurrentUser(null);
    setCurrentView('login');
  };

  if (!currentUser && currentView !== 'login') {
    return (
      <div className="min-h-screen bg-slate-100 font-sans text-slate-900 antialiased">
        <LoginView
          language={activeLanguage}
          onLoginSuccess={(user) => {
            setCurrentUser(user);
            setCurrentView('dashboard');
          }}
        />
        <OfflineIndicator />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans text-slate-900 antialiased">
      {/* Sovereign Header with GIGW Skip Link & Role Switcher */}
      <Header
        currentUser={currentUser}
        activeLanguage={activeLanguage}
        onLanguageChange={setActiveLanguage}
        onRoleSwitch={handleRoleSwitch}
        onLogout={handleLogout}
        currentView={currentView}
        onNavigate={setCurrentView}
      />

      {/* Main Content Area */}
      <main id="main-content" className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8">
        {currentView === 'dashboard' && (
          <DashboardView
            records={records}
            currentUser={currentUser}
            language={activeLanguage}
            onNavigate={setCurrentView}
            onSelectRecord={handleSelectRecordForVerification}
          />
        )}

        {currentView === 'upload' && (
          <UploadView
            currentUser={currentUser}
            language={activeLanguage}
            onNavigate={setCurrentView}
            onRecordCreated={(newRec) => {
              setRecords((prev) => [newRec, ...prev]);
              setSelectedRecord(newRec);
              setCurrentView('verification');
            }}
          />
        )}

        {currentView === 'queue' && (
          <QueueView
            records={records}
            currentUser={currentUser}
            language={activeLanguage}
            onSelectRecord={handleSelectRecordForVerification}
          />
        )}

        {currentView === 'records' && (
          <RecordsView
            records={records}
            currentUser={currentUser}
            language={activeLanguage}
            onSelectRecord={handleSelectRecordForVerification}
          />
        )}

        {currentView === 'reconciliation' && (
          <ReconciliationHubView
            records={records}
            currentUser={currentUser}
            language={activeLanguage}
          />
        )}

        {currentView === 'reports' && <ReportsView language={activeLanguage} />}

        {currentView === 'audit' && (
          <AuditLogView currentUser={currentUser} language={activeLanguage} />
        )}

        {currentView === 'admin' && (
          <AdminView currentUser={currentUser} language={activeLanguage} />
        )}

        {currentView === 'help' && <HelpView language={activeLanguage} />}

        {currentView === 'verification' && selectedRecord && (
          <DualPaneVerification
            record={selectedRecord}
            currentUser={currentUser}
            language={activeLanguage}
            onSaveDraft={handleSaveDraft}
            onVerify={handleVerify}
            onApprove={handleApprove}
          />
        )}

        {currentView === 'login' && (
          <LoginView
            language={activeLanguage}
            onLoginSuccess={(user) => {
              setCurrentUser(user);
              setCurrentView('dashboard');
            }}
          />
        )}
      </main>

      {/* Non-intrusive Offline Shell Indicator */}
      <OfflineIndicator />

      {/* Sovereign National Footer */}
      <footer className="bg-slate-900 text-slate-400 text-xs border-t border-slate-800 mt-auto py-6">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between flex-wrap gap-4">
          <div className="space-y-1">
            <div className="text-slate-200 font-bold">
              BhoomiAI Sovereign Government Edition • Safe-to-Host Audit Ready
            </div>
            <p className="text-[11px] text-slate-500">
              State Land Records &amp; Revenue Administration Division. Strictly air-gapped on-premises architecture. Zero telemetry.
            </p>
          </div>
          <div className="flex items-center gap-4 text-[11px]">
            <button
              onClick={() => setCurrentView('help')}
              className="hover:text-slate-200 underline"
            >
              GIGW 3.0 Matrix
            </button>
            <button
              onClick={() => setCurrentView('audit')}
              className="hover:text-slate-200 underline"
            >
              Audit Trail (SHA-256)
            </button>
            <span className="text-slate-600">|</span>
            <span>Version 1.0.0-pilot</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
