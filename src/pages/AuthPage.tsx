import React, { useEffect, useState } from 'react';
import { Lock, Shield, UserCheck, UserPlus } from 'lucide-react';
import { BhoomiLogo } from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';

type AuthMode = 'login' | 'bootstrap' | 'register';

export function AuthPage() {
  const { authStatus, loginWithPassword, bootstrapAdmin, registerAccount, loginWithGoogle } =
    useAuth();

  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [department, setDepartment] = useState('District Land Revenue Office');
  const [role, setRole] = useState<'officer' | 'reviewer'>('officer');
  const [adminPasscode, setAdminPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (authStatus && !authStatus.hasAdmin) {
      setMode('bootstrap');
    }
  }, [authStatus]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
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
      } else if (mode === 'register') {
        await registerAccount({
          email,
          fullName,
          password,
          role,
          department,
        });
      } else {
        await loginWithPassword(email, password);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Google Sign-In could not complete. You can sign in using Officer Email & Password below.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F8F7] flex flex-col lg:flex-row">
      {/* Left Institutional Brief Panel */}
      <div className="lg:w-[44%] bg-[#14533C] text-white p-8 sm:p-12 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-md bg-white/15 flex items-center justify-center border border-white/25">
              <Shield className="w-5 h-5 text-white" />
            </div>
            <span className="font-display text-xl font-bold tracking-tight">BhoomiAI</span>
          </div>

          <h1 className="mt-10 text-3xl sm:text-4xl font-bold tracking-tight leading-tight text-white">
            Intelligent Land Record Digitization and Validation
          </h1>
          <p className="mt-4 text-sm sm:text-base text-[#D3E6DD] leading-relaxed max-w-lg">
            Centralized document-processing platform for Indian land administration. Convert scanned
            Khatauni, Jamabandi, and Form 7/12 extracts into structured, validated, and auditable
            digital records with officer-in-the-loop verification.
          </p>

          <div className="mt-10 space-y-5 border-t border-white/15 pt-8 text-sm">
            <div>
              <h2 className="font-semibold text-white">Administrator</h2>
              <p className="mt-0.5 text-[#C4DFD3]">
                Manages authorized officers, validation thresholds, system settings, and full audit logs.
              </p>
            </div>
            <div>
              <h2 className="font-semibold text-white">Land Record Officer</h2>
              <p className="mt-0.5 text-[#C4DFD3]">
                Uploads scanned land records, inspects OCR output, corrects fields, and verifies records.
              </p>
            </div>
            <div>
              <h2 className="font-semibold text-white">Reviewer</h2>
              <p className="mt-0.5 text-[#C4DFD3]">
                Audits flagged, duplicate-risk, and low-confidence extractions against source scans.
              </p>
            </div>
          </div>
        </div>

        <p className="mt-10 text-xs text-[#A7CEBD] leading-relaxed border-t border-white/15 pt-5">
          Notice: BhoomiAI assists official verification workflows and does not independently
          establish legal ownership of land parcels.
        </p>
      </div>

      {/* Right Authentication Form Panel */}
      <div className="flex-1 flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md bg-white border border-[#DCE3E0] rounded-lg p-6 sm:p-8">
          <div className="lg:hidden mb-6">
            <BhoomiLogo />
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#F1F5F3] rounded-md mb-6">
            <button
              type="button"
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
              Sign In
            </button>
            {(!authStatus || !authStatus.hasAdmin) && (
              <button
                type="button"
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
                Admin Setup
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                mode === 'register'
                  ? 'bg-white text-[#0F1D2B] shadow-xs'
                  : 'text-[#4B5B6B] hover:text-[#0F1D2B]'
              }`}
            >
              Officer Access
            </button>
          </div>

          <h2 className="text-xl font-bold text-[#0F1D2B]">
            {mode === 'bootstrap'
              ? 'First-Run Administrator Setup'
              : mode === 'register'
                ? 'Create Officer / Reviewer Account'
                : 'Authorized Officer Sign In'}
          </h2>
          <p className="mt-1.5 text-sm text-[#5A6A79]">
            {mode === 'bootstrap'
              ? 'Claim the initial Administrator account to initialize the workspace and process the starter bilingual sample records.'
              : mode === 'register'
                ? 'Provision a password-protected Land Record Officer or Reviewer account.'
                : 'Sign in with your department credentials or verified Google account.'}
          </p>

          {error && (
            <div
              role="alert"
              className="mt-4 p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {(mode === 'bootstrap' || mode === 'register') && (
              <div>
                <label
                  htmlFor="auth-fullname"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  Full Name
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
                Official Email Address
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

            <div>
              <label
                htmlFor="auth-password"
                className="block text-xs font-medium text-[#334155] mb-1"
              >
                Password {mode !== 'login' && '(minimum 8 characters)'}
              </label>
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

            {mode === 'register' && (
              <div>
                <label
                  htmlFor="auth-role"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  Assigned Role
                </label>
                <select
                  id="auth-role"
                  value={role}
                  onChange={(e) => setRole(e.target.value as 'officer' | 'reviewer')}
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] focus:border-[#14533C]"
                >
                  <option value="officer">Land Record Officer</option>
                  <option value="reviewer">Reviewer</option>
                </select>
              </div>
            )}

            {(mode === 'bootstrap' || mode === 'register') && (
              <div>
                <label
                  htmlFor="auth-department"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  Department / Tehsil Office
                </label>
                <input
                  id="auth-department"
                  type="text"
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
                  Server Administrator Passcode
                </label>
                <input
                  id="auth-passcode"
                  type="password"
                  required
                  value={adminPasscode}
                  onChange={(e) => setAdminPasscode(e.target.value)}
                  placeholder="Configured BHOOMI_ADMIN_PASSCODE"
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
                  <UserCheck className="w-4 h-4" />
                  <span>{submitting ? 'Setting Up Workspace...' : 'Create Administrator & Initialize'}</span>
                </>
              ) : mode === 'register' ? (
                <>
                  <UserPlus className="w-4 h-4" />
                  <span>{submitting ? 'Creating Account...' : 'Create Account'}</span>
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4" />
                  <span>{submitting ? 'Signing In...' : 'Sign In'}</span>
                </>
              )}
            </button>
          </form>

          <div className="my-5 flex items-center gap-3">
            <div className="flex-1 h-px bg-[#E5EAE8]" />
            <span className="text-xs text-[#64748B]">or</span>
            <div className="flex-1 h-px bg-[#E5EAE8]" />
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={handleGoogleSignIn}
            className="w-full px-4 py-2.5 text-sm font-medium text-[#0F1D2B] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            Continue with Google (Firebase Auth)
          </button>
        </div>
      </div>
    </div>
  );
}
