import React, { useEffect, useState } from 'react';
import { Lock, Shield, UserCheck } from 'lucide-react';
import { LanguageSwitcher } from '../components/LanguageSwitcher.tsx';
import { BhoomiLogo } from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import { ApiError, bhoomiApi } from '../services/api.ts';

type AuthMode = 'login' | 'bootstrap' | 'forgot' | 'request';

export function AuthPage() {
  const {
    authStatus,
    pendingApprovalMessage,
    sessionEndedMessage,
    clearPendingApproval,
    clearSessionEnded,
    loginWithPassword,
    bootstrapAdmin,
    loginWithGoogle,
  } = useAuth();
  const { t } = useI18n();

  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [department, setDepartment] = useState('District Land Revenue Office');
  const [adminPasscode, setAdminPasscode] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  const canBootstrapAdmin = authStatus !== null && authStatus.hasAdmin === false;

  useEffect(() => {
    if (canBootstrapAdmin) {
      setMode('bootstrap');
    } else if (authStatus?.hasAdmin === true && mode === 'bootstrap') {
      setMode('login');
    }
  }, [authStatus, canBootstrapAdmin, mode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessNotice(null);
    clearPendingApproval();
    clearSessionEnded();
    setSubmitting(true);
    try {
      if (mode === 'bootstrap') {
        await bootstrapAdmin({
          email,
          fullName,
          password,
          department,
          adminPasscode: adminPasscode || undefined,
        });
      } else if (mode === 'forgot') {
        if (password !== confirmPassword) {
          setError(t('auth.resetMismatchError'));
          return;
        }
        await bhoomiApi.resetPassword({
          email,
          adminPasscode,
          newPassword: password,
        });
        setPassword('');
        setConfirmPassword('');
        setAdminPasscode('');
        setSuccessNotice(t('auth.resetSuccess'));
        setMode('login');
      } else if (mode === 'request') {
        if (password !== confirmPassword) {
          setError(t('auth.requestMismatchError'));
          return;
        }
        const res = await bhoomiApi.requestAccess({
          name: fullName,
          email,
          department,
          password,
        });
        setFullName('');
        setPassword('');
        setConfirmPassword('');
        setSuccessNotice(res.message);
        setMode('login');
      } else {
        await loginWithPassword(email, password);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PENDING_APPROVAL') {
        return;
      }
      setError(err instanceof Error ? err.message : 'Authentication failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    clearPendingApproval();
    clearSessionEnded();
    setSubmitting(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PENDING_APPROVAL') {
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Google Sign-In could not complete. You can sign in using Officer Email & Password below.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next: AuthMode = mode === 'login' ? 'bootstrap' : 'login';
      setMode(next);
      setError(null);
      document.getElementById(`auth-tab-${next}`)?.focus();
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F8F7] flex flex-col lg:flex-row">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:px-4 focus:py-2 focus:rounded-md focus:bg-[#0F1D2B] focus:text-white focus:text-sm focus:font-semibold"
      >
        {t('common.skipToContent')}
      </a>

      {/* Left Institutional Brief Panel */}
      <aside className="lg:w-[44%] bg-[#14533C] text-white p-8 sm:p-12 flex flex-col justify-between">
        <div>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-md bg-white/15 flex items-center justify-center border border-white/25">
                <Shield className="w-5 h-5 text-white" aria-hidden="true" />
              </div>
              <span className="font-display text-xl font-bold tracking-tight">
                {t('common.brandName')}
              </span>
            </div>
            <LanguageSwitcher variant="dark" />
          </div>

          <p className="mt-8 text-xs font-semibold uppercase tracking-wider text-[#C4DFD3]">
            {t('auth.authorityBadge')}
          </p>
          <h1 className="mt-2 text-3xl sm:text-4xl font-bold tracking-tight leading-tight text-white">
            {t('auth.heroTitle')}
          </h1>
          <p className="mt-4 text-sm sm:text-base text-[#D3E6DD] leading-relaxed max-w-lg">
            {t('auth.heroDesc')}
          </p>

          <ul className="mt-8 space-y-2.5 text-sm text-[#D3E6DD] border-t border-white/15 pt-6 list-disc pl-5">
            <li>{t('auth.bullet1')}</li>
            <li>{t('auth.bullet2')}</li>
            <li>{t('auth.bullet3')}</li>
          </ul>
        </div>

        <p className="mt-10 text-xs text-[#D3E6DD] leading-relaxed border-t border-white/15 pt-5">
          {t('auth.footerNote')}
        </p>
      </aside>

      {/* Right Authentication Form Panel */}
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 flex items-center justify-center p-6 sm:p-12 focus:outline-none"
      >
        <div className="w-full max-w-md bg-white border border-[#DCE3E0] rounded-lg p-6 sm:p-8">
          <div className="lg:hidden mb-6 flex items-center justify-between gap-3">
            <BhoomiLogo />
            <LanguageSwitcher variant="light" />
          </div>

          {mode !== 'forgot' && mode !== 'request' && canBootstrapAdmin && (
            <div
              role="tablist"
              aria-label="Authentication Mode"
              className="flex items-center gap-1 p-1 bg-[#F1F5F3] rounded-md mb-6"
            >
              <button
                id="auth-tab-login"
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                tabIndex={mode === 'login' ? 0 : -1}
                onKeyDown={handleTabKeyDown}
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`flex-1 py-2 px-3 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-white text-[#0F1D2B] shadow-xs'
                    : 'text-[#4B5B6B] hover:text-[#0F1D2B]'
                }`}
              >
                {t('auth.tabSignIn')}
              </button>
              <button
                id="auth-tab-bootstrap"
                type="button"
                role="tab"
                aria-selected={mode === 'bootstrap'}
                tabIndex={mode === 'bootstrap' ? 0 : -1}
                onKeyDown={handleTabKeyDown}
                onClick={() => {
                  setMode('bootstrap');
                  setError(null);
                }}
                className={`flex-1 py-2 px-3 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  mode === 'bootstrap'
                    ? 'bg-white text-[#0F1D2B] shadow-xs'
                    : 'text-[#4B5B6B] hover:text-[#0F1D2B]'
                }`}
              >
                {t('auth.tabBootstrap')}
              </button>
            </div>
          )}

          <h2 className="text-xl font-bold text-[#0F1D2B]">
            {mode === 'bootstrap'
              ? t('auth.formHeadingBootstrap')
              : mode === 'forgot'
                ? t('auth.formHeadingForgot')
                : mode === 'request'
                  ? t('auth.formHeadingRequest')
                  : t('auth.formHeadingSignIn')}
          </h2>
          <p className="mt-1.5 text-sm text-[#4B5B6B]">
            {mode === 'bootstrap'
              ? t('auth.formSubBootstrap')
              : mode === 'forgot'
                ? t('auth.formSubForgot')
                : mode === 'request'
                  ? t('auth.formSubRequest')
                  : t('auth.formSubSignIn')}
          </p>

          {sessionEndedMessage && !pendingApprovalMessage && !error && (
            <div
              role="status"
              className="mt-4 p-3 rounded-md bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#92400E]"
            >
              {sessionEndedMessage}
            </div>
          )}

          {pendingApprovalMessage && (
            <div
              role="status"
              className="mt-4 p-3.5 rounded-md bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#92400E] space-y-1"
            >
              <p className="font-semibold text-[#78350F]">{t('auth.pendingHeading')}</p>
              <p>{pendingApprovalMessage}</p>
            </div>
          )}

          {successNotice && (
            <div
              role="status"
              className="mt-4 p-3 rounded-md bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534]"
            >
              {successNotice}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mt-4 p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {(mode === 'bootstrap' || mode === 'request') && (
              <div>
                <label
                  htmlFor="auth-fullname"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  {t('auth.fullNameLabel')}
                </label>
                <input
                  id="auth-fullname"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g., Dr. Sanjay Deshpande"
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] focus:border-[#14533C]"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="block text-xs font-medium text-[#334155] mb-1"
              >
                {t('auth.emailLabel')}
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="officer@revenue.gov.in"
                className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] focus:border-[#14533C]"
              />
            </div>

            {mode === 'forgot' && (
              <div>
                <label
                  htmlFor="auth-recovery-passcode"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  {t('auth.recoveryPasscodeLabel')}
                </label>
                <input
                  id="auth-recovery-passcode"
                  type="password"
                  required
                  value={adminPasscode}
                  onChange={(e) => setAdminPasscode(e.target.value)}
                  placeholder={t('auth.recoveryPasscodePlaceholder')}
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] focus:border-[#14533C]"
                />
              </div>
            )}

            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label
                  htmlFor="auth-password"
                  className="block text-xs font-medium text-[#334155]"
                >
                  {mode === 'forgot'
                    ? t('auth.newPasswordLabel')
                    : mode === 'request'
                      ? t('auth.requestPasswordLabel')
                      : `${t('auth.passwordLabel')}${mode === 'bootstrap' ? ' (minimum 8 characters)' : ''}`}
                </label>
                {mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode('forgot');
                      setError(null);
                      setSuccessNotice(null);
                      setPassword('');
                      setConfirmPassword('');
                      setAdminPasscode('');
                    }}
                    className="text-xs font-medium text-[#14533C] hover:underline focus:outline-none focus:underline whitespace-nowrap"
                  >
                    {t('auth.forgotLink')}
                  </button>
                )}
              </div>
              <input
                id="auth-password"
                type="password"
                required
                minLength={mode === 'login' ? 1 : 8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter secure password"
                className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] focus:border-[#14533C]"
              />
            </div>

            {(mode === 'forgot' || mode === 'request') && (
              <div>
                <label
                  htmlFor="auth-confirm-password"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  {mode === 'request'
                    ? t('auth.confirmRequestPasswordLabel')
                    : t('auth.confirmPasswordLabel')}
                </label>
                <input
                  id="auth-confirm-password"
                  type="password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={mode === 'request' ? 'Re-enter password' : 'Re-enter new password'}
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] focus:border-[#14533C]"
                />
              </div>
            )}

            {(mode === 'bootstrap' || mode === 'request') && (
              <div>
                <label
                  htmlFor="auth-department"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  {t('auth.departmentLabel')}
                </label>
                <input
                  id="auth-department"
                  type="text"
                  required={mode === 'request'}
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] focus:border-[#14533C]"
                />
              </div>
            )}

            {mode === 'bootstrap' && authStatus?.envAdminPasscodeConfigured && (
              <div>
                <label
                  htmlFor="auth-passcode"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  {t('auth.passcodeLabel')}
                </label>
                <input
                  id="auth-passcode"
                  type="password"
                  required
                  value={adminPasscode}
                  onChange={(e) => setAdminPasscode(e.target.value)}
                  placeholder={t('auth.passcodePlaceholder')}
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {mode === 'bootstrap' ? (
                <>
                  <UserCheck className="w-4 h-4" aria-hidden="true" />
                  <span>{submitting ? t('auth.working') : t('auth.submitBootstrap')}</span>
                </>
              ) : mode === 'forgot' ? (
                <>
                  <Lock className="w-4 h-4" aria-hidden="true" />
                  <span>{submitting ? t('auth.resetting') : t('auth.submitReset')}</span>
                </>
              ) : mode === 'request' ? (
                <>
                  <UserCheck className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {submitting ? t('auth.submittingRequest') : t('auth.submitRequestAccess')}
                  </span>
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4" aria-hidden="true" />
                  <span>{submitting ? t('auth.working') : t('auth.submitSignIn')}</span>
                </>
              )}
            </button>

            {mode === 'login' && (
              <p className="text-center text-xs text-[#4B5B6B]">
                {t('auth.newOfficerPrompt')}{' '}
                <button
                  type="button"
                  onClick={() => {
                    setMode('request');
                    setError(null);
                    setSuccessNotice(null);
                    clearPendingApproval();
                    setPassword('');
                    setConfirmPassword('');
                  }}
                  className="font-medium text-[#14533C] hover:underline focus:outline-none focus:underline"
                >
                  {t('auth.requestAccessLink')}
                </button>
              </p>
            )}

            {(mode === 'forgot' || mode === 'request') && (
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setPassword('');
                  setConfirmPassword('');
                  setAdminPasscode('');
                }}
                className="w-full px-4 py-2 text-xs font-medium text-[#334155] hover:text-[#0F1D2B] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md transition-colors"
              >
                {t('auth.backToSignIn')}
              </button>
            )}
          </form>

          <div className="my-5 flex items-center gap-3">
            <div className="flex-1 h-px bg-[#E5EAE8]" />
            <span className="text-xs text-[#4B5B6B]">{t('auth.orSeparator')}</span>
            <div className="flex-1 h-px bg-[#E5EAE8]" />
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={handleGoogleSignIn}
            className="w-full px-4 py-2.5 text-sm font-medium text-[#0F1D2B] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {submitting ? t('auth.googleConnecting') : t('auth.googleSignIn')}
          </button>
        </div>
      </main>
    </div>
  );
}
