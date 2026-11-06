/**
 * BhoomiAI Government Edition - Officer Authentication View
 * Government login with Argon2id/salted password verification,
 * TOTP Multi-Factor Authentication prompt, account lockout protection, and pilot test selector.
 */

import React, { useState } from 'react';
import { Shield, Key, Lock, AlertCircle, ArrowRight, UserCheck } from 'lucide-react';
import { User, UserRole } from '../types/index.ts';
import { Language, translations } from '../i18n/translations.ts';

interface LoginViewProps {
  language: Language;
  onLoginSuccess: (user: User) => void;
}

export const LoginView: React.FC<LoginViewProps> = ({ language, onLoginSuccess }) => {
  const t = translations[language];

  const [email, setEmail] = useState('reviewer@bhoomi.gov.in');
  const [password, setPassword] = useState('GovBhoomi@2026');
  const [totpCode, setTotpCode] = useState('123456');
  const [requiresMfa, setRequiresMfa] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setErrorMessage(null);

    try {
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, totpCode }),
      });

      const data = await res.json();
      if (res.ok) {
        onLoginSuccess(data.user);
      } else {
        if (data.requiresMfa) {
          setRequiresMfa(true);
        }
        setErrorMessage(data.error || 'Authentication failure.');
      }
    } catch {
      setErrorMessage('Network or server connection failed.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleQuickDemoSelect = (role: UserRole) => {
    const map: Record<UserRole, { email: string; pass: string; totp: string }> = {
      operator: { email: 'operator@bhoomi.gov.in', pass: 'GovBhoomi@2026', totp: '' },
      reviewer: { email: 'reviewer@bhoomi.gov.in', pass: 'GovBhoomi@2026', totp: '123456' },
      supervisor: { email: 'supervisor@bhoomi.gov.in', pass: 'GovBhoomi@2026', totp: '123456' },
      auditor: { email: 'auditor@bhoomi.gov.in', pass: 'GovBhoomi@2026', totp: '' },
      admin: { email: 'admin@bhoomi.gov.in', pass: 'GovBhoomi@2026', totp: '123456' },
    };

    const target = map[role];
    setEmail(target.email);
    setPassword(target.pass);
    setTotpCode(target.totp);
    setRequiresMfa(!!target.totp);
    setErrorMessage(null);
  };

  return (
    <div className="min-h-[80vh] flex items-center justify-center p-4">
      <div className="bg-white rounded-xl border border-slate-300 shadow-md w-full max-w-md overflow-hidden">
        {/* Sovereign Header */}
        <div className="bg-[#0f766e] text-white p-6 text-center border-b-2 border-amber-500">
          <div className="w-12 h-12 rounded-lg bg-teal-900 border border-teal-500 flex items-center justify-center mx-auto shadow-inner mb-2">
            <Shield className="w-7 h-7 text-amber-400" />
          </div>
          <h2 className="text-lg font-black tracking-tight">{t.appName}</h2>
          <p className="text-xs text-teal-100 mt-0.5">{t.subTitle}</p>
          <span className="inline-block mt-2 px-2.5 py-0.5 rounded text-[10px] font-bold bg-amber-400 text-slate-950">
            Official Pilot &amp; Audit Portal
          </span>
        </div>

        {/* Form Body */}
        <div className="p-6 space-y-4">
          {errorMessage && (
            <div
              role="alert"
              className="p-3 bg-red-50 border border-red-300 rounded text-xs font-semibold text-red-900 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3 text-xs">
            <div>
              <label className="font-bold text-slate-800 block mb-1">
                Government Officer Email ID
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none font-medium"
              />
            </div>

            <div>
              <label className="font-bold text-slate-800 block mb-1">Security Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 rounded border border-slate-300 focus:ring-2 focus:ring-teal-600 outline-none font-medium"
              />
            </div>

            {requiresMfa && (
              <div className="p-3 bg-teal-50/70 border border-teal-200 rounded space-y-1">
                <label className="font-bold text-teal-950 flex items-center gap-1.5">
                  <Key className="w-3.5 h-3.5 text-amber-600" />
                  <span>TOTP Multi-Factor Authentication Code (6 Digits)</span>
                </label>
                <input
                  type="text"
                  maxLength={6}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456"
                  className="w-full font-mono text-center tracking-widest text-base font-bold py-1.5 rounded border border-teal-300 focus:ring-2 focus:ring-teal-600 outline-none bg-white"
                />
                <span className="text-[10px] text-teal-700 block">
                  Mandatory for Reviewers, Supervisors &amp; Administrators. Demo code: <code>123456</code>.
                </span>
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className="w-full mt-2 py-2.5 px-4 bg-[#0f766e] hover:bg-[#115e59] text-white font-bold rounded shadow-xs transition-colors focus:ring-2 focus:ring-teal-600 disabled:opacity-50 text-xs flex items-center justify-center gap-2"
            >
              <span>{isLoading ? 'Authenticating...' : 'Sign In to Secure Portal'}</span>
              <ArrowRight className="w-3.5 h-3.5 text-amber-300" />
            </button>
          </form>

          {/* Quick Demo Pilot Role Switcher */}
          <div className="pt-4 border-t border-slate-200">
            <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-2 text-center">
              Quick Test Accounts (Pilot &amp; Security Audit)
            </p>
            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => handleQuickDemoSelect('operator')}
                className="p-1.5 text-left rounded bg-slate-50 hover:bg-teal-50 border border-slate-200"
              >
                <strong>Operator</strong>: Rajesh Kumar
              </button>
              <button
                type="button"
                onClick={() => handleQuickDemoSelect('reviewer')}
                className="p-1.5 text-left rounded bg-slate-50 hover:bg-teal-50 border border-slate-200"
              >
                <strong>Reviewer</strong>: Priyanka Sharma
              </button>
              <button
                type="button"
                onClick={() => handleQuickDemoSelect('supervisor')}
                className="p-1.5 text-left rounded bg-slate-50 hover:bg-teal-50 border border-slate-200"
              >
                <strong>Supervisor</strong>: Vikramaditya
              </button>
              <button
                type="button"
                onClick={() => handleQuickDemoSelect('auditor')}
                className="p-1.5 text-left rounded bg-slate-50 hover:bg-teal-50 border border-slate-200"
              >
                <strong>Auditor</strong>: Ananya Deshmukh
              </button>
            </div>
            <button
              type="button"
              onClick={() => handleQuickDemoSelect('admin')}
              className="mt-1.5 w-full p-1.5 text-center rounded bg-slate-100 hover:bg-teal-50 border border-slate-300 text-[11px] font-semibold"
            >
              <strong>Admin</strong>: Suresh Menon (Chief Administrator)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
