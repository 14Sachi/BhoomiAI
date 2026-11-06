/**
 * BhoomiAI Government Edition - Navigation & Sovereign Header
 * GIGW 3.0 compliant, deep teal sovereign theme, active role switcher,
 * language toggle, and PWA install prompt.
 */

import React from 'react';
import { Shield, UserCheck, Globe, LogOut, CheckCircle2 } from 'lucide-react';
import { User, UserRole } from '../types/index.ts';
import { Language, translations } from '../i18n/translations.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface HeaderProps {
  currentUser: User | null;
  activeLanguage: Language;
  onLanguageChange: (lang: Language) => void;
  onRoleSwitch: (role: UserRole) => void;
  onLogout: () => void;
  currentView: string;
  onNavigate: (view: string) => void;
}

export const Header: React.FC<HeaderProps> = ({
  currentUser,
  activeLanguage,
  onLanguageChange,
  onRoleSwitch,
  onLogout,
  currentView,
  onNavigate,
}) => {
  const t = translations[activeLanguage];

  return (
    <header className="sticky top-0 z-40 bg-[#0f766e] text-white shadow-md border-b-2 border-amber-500">
      {/* Skip to Main Content Link for GIGW / WCAG 2.1 AA Keyboard Accessibility */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:bg-amber-400 focus:text-slate-950 focus:font-bold focus:rounded focus:outline-none focus:ring-2 focus:ring-slate-900"
      >
        Skip to main content / मुख्य सामग्री पर जाएं
      </a>

      {/* Sovereign Top Bar */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Logo & National Emblem Branding */}
          <div className="flex items-center gap-3">
            <button
              onClick={() => onNavigate('dashboard')}
              className="flex items-center gap-3 text-left focus:outline-none focus:ring-2 focus:ring-amber-300 rounded-md p-1"
            >
              <div className="w-10 h-10 rounded-lg bg-teal-900 border border-teal-500 flex items-center justify-center shadow-inner">
                <Shield className="w-6 h-6 text-amber-400" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-base sm:text-lg font-black tracking-tight text-white leading-none">
                    {t.appName}
                  </h1>
                  <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-400/40">
                    <CheckCircle2 className="w-3 h-3 text-amber-300" />
                    {t.auditReadyBadge}
                  </span>
                </div>
                <p className="text-[11px] text-teal-100 hidden sm:block mt-0.5 font-normal">
                  {t.subTitle}
                </p>
              </div>
            </button>
          </div>

          {/* Right Controls: Role Switcher, Language Toggle, PWA Install, User Profile */}
          <div className="flex items-center gap-2.5">
            {/* Safe-to-Host Pill on mobile */}
            <span className="md:hidden text-[10px] px-2 py-0.5 bg-teal-800 text-teal-200 rounded font-semibold border border-teal-600">
              Audit Ready
            </span>

            {/* PWA Install Button */}
            <PWAInstallButton />

            {/* Language Switcher */}
            <div className="flex items-center border border-teal-600 rounded bg-teal-800/80 p-0.5 text-xs font-semibold">
              <Globe className="w-3.5 h-3.5 text-teal-200 ml-1.5 mr-1" />
              <button
                onClick={() => onLanguageChange('en')}
                aria-pressed={activeLanguage === 'en'}
                className={`px-2 py-1 rounded transition-colors ${
                  activeLanguage === 'en'
                    ? 'bg-amber-400 text-slate-950 shadow-xs'
                    : 'text-teal-100 hover:text-white'
                }`}
              >
                English
              </button>
              <button
                onClick={() => onLanguageChange('hi')}
                aria-pressed={activeLanguage === 'hi'}
                className={`px-2 py-1 rounded transition-colors ${
                  activeLanguage === 'hi'
                    ? 'bg-amber-400 text-slate-950 shadow-xs'
                    : 'text-teal-100 hover:text-white'
                }`}
              >
                हिन्दी
              </button>
            </div>

            {/* Demo Role Switcher for Auditors & Pilot Officers */}
            {currentUser && (
              <div className="hidden lg:flex items-center gap-1.5 bg-teal-900/90 px-2.5 py-1 rounded border border-teal-600/70 text-xs">
                <UserCheck className="w-3.5 h-3.5 text-amber-300" />
                <span className="text-teal-200 text-[11px] font-medium">Role:</span>
                <select
                  value={currentUser.role}
                  onChange={(e) => onRoleSwitch(e.target.value as UserRole)}
                  className="bg-teal-950 text-white font-semibold rounded px-1.5 py-0.5 border border-teal-600 text-xs focus:ring-1 focus:ring-amber-400 focus:outline-none cursor-pointer"
                  aria-label="Switch active test role for pilot audit"
                >
                  <option value="operator">Operator (Rajesh)</option>
                  <option value="reviewer">Reviewer (Priyanka)</option>
                  <option value="supervisor">Supervisor (Vikramaditya)</option>
                  <option value="auditor">Auditor (Ananya)</option>
                  <option value="admin">Admin (Suresh)</option>
                </select>
              </div>
            )}

            {/* Sign Out */}
            {currentUser && (
              <button
                onClick={onLogout}
                title={t.nav.logout}
                aria-label={t.nav.logout}
                className="p-1.5 rounded hover:bg-teal-800 text-teal-200 hover:text-white focus:outline-none focus:ring-2 focus:ring-amber-300 transition-colors"
              >
                <LogOut className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Secondary Sovereign Navigation Bar */}
      <nav className="bg-[#115e59] border-t border-teal-700/60 overflow-x-auto">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <ul className="flex items-center gap-1 sm:gap-2 h-10 text-xs font-semibold whitespace-nowrap">
            {[
              { id: 'dashboard', label: t.nav.dashboard },
              { id: 'upload', label: t.nav.upload },
              { id: 'queue', label: t.nav.queue },
              { id: 'records', label: t.nav.records },
              { id: 'reconciliation', label: t.nav.reconciliation },
              { id: 'reports', label: t.nav.reports },
              { id: 'audit', label: t.nav.audit },
              { id: 'admin', label: t.nav.admin },
              { id: 'help', label: t.nav.help },
            ].map((item) => {
              const isActive = currentView === item.id;
              return (
                <li key={item.id}>
                  <button
                    onClick={() => onNavigate(item.id)}
                    className={`px-3 py-1.5 rounded-md transition-colors font-medium focus:outline-none focus:ring-2 focus:ring-amber-300 ${
                      isActive
                        ? 'bg-white text-teal-950 font-bold shadow-xs'
                        : 'text-teal-100 hover:bg-teal-800 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </nav>
    </header>
  );
};
