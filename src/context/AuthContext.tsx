import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ApiError, bhoomiApi } from '../services/api.ts';
import type { AuthUser } from '../types/bhoomi.ts';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  authStatus: { hasUsers: boolean; hasAdmin: boolean; envAdminPasscodeConfigured?: boolean } | null;
  pendingApprovalMessage: string | null;
  sessionEndedMessage: string | null;
  clearPendingApproval: () => void;
  clearSessionEnded: () => void;
  refreshAuthStatus: () => Promise<{ hasUsers: boolean; hasAdmin: boolean; envAdminPasscodeConfigured?: boolean } | null>;
  loginWithPassword: (email: string, password: string) => Promise<void>;
  bootstrapAdmin: (payload: {
    email: string;
    fullName: string;
    password: string;
    department?: string;
    adminPasscode?: string;
  }) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingApprovalMessage, setPendingApprovalMessage] = useState<string | null>(null);
  const [sessionEndedMessage, setSessionEndedMessage] = useState<string | null>(null);
  const firebaseInitializedRef = useRef(false);
  const [authStatus, setAuthStatus] = useState<{
    hasUsers: boolean;
    hasAdmin: boolean;
    envAdminPasscodeConfigured?: boolean;
  } | null>(null);

  const clearPendingApproval = useCallback(() => {
    setPendingApprovalMessage(null);
  }, []);

  const clearSessionEnded = useCallback(() => {
    setSessionEndedMessage(null);
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const status = await bhoomiApi.getAuthStatus();
      setAuthStatus(status);
      return status;
    } catch {
      setAuthStatus(null);
      return null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function restoreSession() {
      const status = await refreshAuthStatus();
      try {
        const res = await bhoomiApi.getMe();
        if (!cancelled) {
          setPendingApprovalMessage(null);
          setSessionEndedMessage(null);
          setUser(res.user);
        }
      } catch (err) {
        if (!cancelled) {
          setUser(null);
          if (err instanceof ApiError && err.status === 401 && status?.hasAdmin !== false) {
            setSessionEndedMessage('Your session has ended. Please sign in again.');
          }
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void restoreSession();
    return () => {
      cancelled = true;
    };
  }, [refreshAuthStatus]);

  const loginWithPassword = async (email: string, password: string) => {
    setPendingApprovalMessage(null);
    setSessionEndedMessage(null);
    try {
      const res = await bhoomiApi.login({ email, password });
      setUser(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PENDING_APPROVAL') {
        setPendingApprovalMessage(err.message);
      }
      throw err;
    }
  };

  const bootstrapAdmin = async (payload: {
    email: string;
    fullName: string;
    password: string;
    department?: string;
    adminPasscode?: string;
  }) => {
    setPendingApprovalMessage(null);
    setSessionEndedMessage(null);
    const res = await bhoomiApi.bootstrapAdmin(payload);
    setUser(res.user);
    await refreshAuthStatus();
  };

  const loginWithGoogle = async () => {
    setPendingApprovalMessage(null);
    setSessionEndedMessage(null);
    firebaseInitializedRef.current = true;
    const { signInWithGooglePopup, signOutFirebase } = await import('../lib/firebase.ts');
    const credential = await signInWithGooglePopup();
    try {
      const idToken = await credential.user.getIdToken();
      const res = await bhoomiApi.exchangeGoogleToken(idToken);
      setUser(res.user);
      await refreshAuthStatus();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PENDING_APPROVAL') {
        setPendingApprovalMessage(err.message);
      }
      setUser(null);
      throw err;
    } finally {
      // Clear Firebase client-side token cache so no session token remains readable from browser JS/IndexedDB
      await signOutFirebase().catch(() => {});
    }
  };

  const logout = async () => {
    try {
      await bhoomiApi.logout();
    } catch {
      // ignore if session already expired or revoked
    }
    if (firebaseInitializedRef.current) {
      try {
        const { firebaseAuth, signOutFirebase } = await import('../lib/firebase.ts');
        if (firebaseAuth?.currentUser) {
          await signOutFirebase();
        }
      } catch {
        // ignore sign out error
      }
    }
    setPendingApprovalMessage(null);
    setSessionEndedMessage(null);
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        authStatus,
        pendingApprovalMessage,
        sessionEndedMessage,
        clearPendingApproval,
        clearSessionEnded,
        refreshAuthStatus,
        loginWithPassword,
        bootstrapAdmin,
        loginWithGoogle,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
