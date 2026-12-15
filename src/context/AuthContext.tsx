import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { firebaseAuth, signInWithGooglePopup, signOutFirebase } from '../lib/firebase.ts';
import {
  bhoomiApi,
  clearAuthSession,
  setFirebaseAuthMode,
  setLocalSessionToken,
} from '../services/api.ts';
import type { AuthUser } from '../types/bhoomi.ts';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  authStatus: { hasUsers: boolean; hasAdmin: boolean; envAdminPasscodeConfigured: boolean } | null;
  refreshAuthStatus: () => Promise<void>;
  loginWithPassword: (email: string, password: string) => Promise<void>;
  bootstrapAdmin: (payload: {
    email: string;
    fullName: string;
    password: string;
    department?: string;
    adminPasscode?: string;
  }) => Promise<void>;
  registerAccount: (payload: {
    email: string;
    fullName: string;
    password: string;
    role: 'officer' | 'reviewer';
    department?: string;
  }) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [authStatus, setAuthStatus] = useState<{
    hasUsers: boolean;
    hasAdmin: boolean;
    envAdminPasscodeConfigured: boolean;
  } | null>(null);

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

    const unsubscribe = onAuthStateChanged(firebaseAuth, async (fbUser) => {
      if (fbUser) {
        try {
          setFirebaseAuthMode(true);
          const idToken = await fbUser.getIdToken();
          const res = await bhoomiApi.exchangeGoogleToken(idToken);
          setUser(res.user);
        } catch {
          clearAuthSession();
          setUser(null);
        }
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, [refreshAuthStatus]);

  const loginWithPassword = async (email: string, password: string) => {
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
    const res = await bhoomiApi.bootstrapAdmin(payload);
    setLocalSessionToken(res.token);
    setUser(res.user);
    await refreshAuthStatus();
  };

  const registerAccount = async (payload: {
    email: string;
    fullName: string;
    password: string;
    role: 'officer' | 'reviewer';
    department?: string;
  }) => {
    const res = await bhoomiApi.register(payload);
    setLocalSessionToken(res.token);
    setUser(res.user);
    await refreshAuthStatus();
  };

  const loginWithGoogle = async () => {
    const credential = await signInWithGooglePopup();
    setFirebaseAuthMode(true);
    const idToken = await credential.user.getIdToken();
    const res = await bhoomiApi.exchangeGoogleToken(idToken);
    setUser(res.user);
    await refreshAuthStatus();
  };

  const logout = async () => {
    try {
      await bhoomiApi.logout();
    } catch {
      // ignore if token already expired
    }
    try {
      if (firebaseAuth.currentUser) {
        await signOutFirebase();
      }
    } catch {
      // ignore sign out error
    }
    clearAuthSession();
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        authStatus,
        refreshAuthStatus,
        loginWithPassword,
        bootstrapAdmin,
        registerAccount,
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
