/**
 * BhoomiAI - In-App PWA Installation Prompt Component
 * Compliant with PWA standards: hides in standalone, supports Chromium & iOS Safari.
 */

import React, { useEffect, useState } from 'react';
import { Download, Smartphone } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export const PWAInstallButton: React.FC = () => {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const userAgent = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(userAgent));

    const handleBeforePrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforePrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforePrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  if (isInstalled) return null;

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
    }
  };

  if (deferredPrompt) {
    return (
      <button
        onClick={handleInstallClick}
        aria-label="Install BhoomiAI as Progressive Web Application"
        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded bg-teal-800 text-teal-100 hover:bg-teal-900 focus:outline-none focus:ring-2 focus:ring-amber-400 transition-colors shadow-sm"
      >
        <Download className="w-3.5 h-3.5 text-amber-300" />
        <span>Install PWA</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          onClick={() => setShowIOSGuide(true)}
          aria-label="Install BhoomiAI on iOS"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded bg-teal-800 text-teal-100 hover:bg-teal-900 focus:outline-none focus:ring-2 focus:ring-amber-400 transition-colors shadow-sm"
        >
          <Smartphone className="w-3.5 h-3.5 text-amber-300" />
          <span>Install iOS</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-sm rounded-lg bg-white p-6 shadow-2xl text-slate-900 border-2 border-teal-700">
              <h3 className="text-base font-bold text-teal-900">Install BhoomiAI PWA on iOS</h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-700">
                1. Tap the <strong>Share</strong> button in the Safari toolbar.<br />
                2. Scroll down and tap <strong>Add to Home Screen</strong>.<br />
                3. The official sovereign app shell will open standalone without browser bars.
              </p>
              <button
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full rounded bg-teal-700 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
              >
                Understood / Close
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
