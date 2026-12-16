import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const projectId = (
  process.env['FIREBASE_PROJECT_ID'] ||
  process.env['VITE_FIREBASE_PROJECT_ID'] ||
  ''
).trim();

if (!projectId && process.env['NODE_ENV'] === 'production') {
  throw new Error(
    'Missing FIREBASE_PROJECT_ID (or VITE_FIREBASE_PROJECT_ID) environment variable in production.',
  );
}

const adminApp = getApps().length
  ? getApp()
  : initializeApp(projectId ? { projectId } : {});

export const adminAuth = getAuth(adminApp);

