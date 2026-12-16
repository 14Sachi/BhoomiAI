import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { firebaseAuth, signInWithGooglePopup, signOutFirebase } from '../lib/firebase.ts';
import {
  ApiError,
  bhoomiApi,
  clearAuthSession,
  setFirebaseAuthMode,
  setLocalSessionToken,
} from '../services/api.ts';
import type { AuthUser } from '../types/bhoomi.ts';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  authStatus: { hasUsers: boolean; hasAdmin: boolean; envAdminPasscodeConfigured?: boolean } | null;
  pendingApprovalMessage: string | null;
  clearPendingApproval: () => void;
  refreshAuthStatus: () => Promise<void>;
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
  const [authStatus, setAuthStatus] = useState<{
    hasUsers: boolean;
    hasAdmin: boolean;
    envAdminPasscodeConfigured?: boolean;
  } | null>(null);

  const clearPendingApproval = useCallback(() => {
    setPendingApprovalMessage(null);
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const status = await bhoomiApi.getAuthStatus();
      setAuthStatus(status);
    } catch {
      setAuthStatus({ hasUsers: false, hasAdmin: false, envAdminPasscodeConfigured: false });
    }
  }, []);

  useEffect(() => {
    refreshAuthStatus();

    if (!firebaseAuth) {
      setLoading(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(firebaseAuth, async (fbUser) => {
      if (fbUser) {
        try {
          setFirebaseAuthMode(true);
          const idToken = await fbUser.getIdToken();
          const res = await bhoomiApi.exchangeGoogleToken(idToken);
          setPendingApprovalMessage(null);
          setUser(res.user);
        } catch (err) {
          if (err instanceof ApiError && err.code === 'PENDING_APPROVAL') {
            setPendingApprovalMessage(err.message);
          }
          clearAuthSession();
          setUser(null);
          await signOutFirebase().catch(() => {});
        }
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, [refreshAuthStatus]);

  const loginWithPassword = async (email: string, password: string) => {
    setPendingApprovalMessage(null);
    const res = await bhoomiApi.login({ email, password });
    setLocalSessionToken(res.token);
    setUser(res.user);
  };

  const bootstrapAdmin = async (payload: {
    email: string;
    fullName: string;
    password: string;
    department?: string;
    adminPasscode?: string;
  }) => {
    setPendingApprovalMessage(null);
    const res = await bhoomiApi.bootstrapAdmin(payload);
    setLocalSessionToken(res.token);
    setUser(res.user);
    await refreshAuthStatus();
  };

  const loginWithGoogle = async () => {
    setPendingApprovalMessage(null);
    const credential = await signInWithGooglePopup();
    try {
      setFirebaseAuthMode(true);
      const idToken = await credential.user.getIdToken();
      const res = await bhoomiApi.exchangeGoogleToken(idToken);
      setUser(res.user);
      await refreshAuthStatus();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PENDING_APPROVAL') {
        setPendingApprovalMessage(err.message);
      }
      clearAuthSession();
      setUser(null);
      await signOutFirebase().catch(() => {});
      throw err;
    }
  };

  const logout = async () => {
    try {
      await bhoomiApi.logout();
    } catch {
      // ignore if token already expired
    }
    try {
      if (firebaseAuth?.currentUser) {
        await signOutFirebase();
      }
    } catch {
      // ignore sign out error
    }
    clearAuthSession();
    setPendingApprovalMessage(null);
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        authStatus,
        pendingApprovalMessage,
        clearPendingApproval,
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
