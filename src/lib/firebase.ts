import { initializeApp, getApps, getApp, type FirebaseOptions } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type Auth,
} from 'firebase/auth';

const firebaseConfig: FirebaseOptions = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim(),
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim(),
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim(),
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim(),
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim(),
  appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim(),
  ...(import.meta.env.VITE_FIREBASE_MEASUREMENT_ID?.trim()
    ? { measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID.trim() }
    : {}),
};

const requiredMissing = (
  ['apiKey', 'authDomain', 'projectId', 'appId'] as const
).filter((key) => !firebaseConfig[key]);

export const isFirebaseConfigured = requiredMissing.length === 0;

if (!isFirebaseConfigured && import.meta.env.PROD) {
  throw new Error(
    `Missing required VITE_FIREBASE_* environment variables: ${requiredMissing.join(', ')}`,
  );
}

const app = isFirebaseConfigured
  ? getApps().length
    ? getApp()
    : initializeApp(firebaseConfig)
  : null;

export const firebaseAuth: Auth | null = app ? getAuth(app) : null;
export const googleAuthProvider = new GoogleAuthProvider();

export const signInWithGooglePopup = () => {
  if (!firebaseAuth) {
    return Promise.reject(
      new Error('Google Sign-In is not configured. Set VITE_FIREBASE_* environment variables.'),
    );
  }
  return signInWithPopup(firebaseAuth, googleAuthProvider);
};

export const signOutFirebase = () => {
  if (!firebaseAuth) return Promise.resolve();
  return signOut(firebaseAuth);
};
