/**
 * BhoomiAI - Non-Intrusive Offline Shell Indicator
 * Informs the officer when network connection is severed.
 * Reminds staff: "Records and original documents are never cached locally for data security."
 */

import React, { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';

export const OfflineIndicator: React.FC = () => {
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-3 right-3 z-50 flex items-center gap-2 rounded-md bg-amber-600 px-3 py-2 text-xs font-medium text-white shadow-lg border border-amber-400"
    >
      <WifiOff className="w-4 h-4 animate-pulse text-amber-200" />
      <span>
        <strong>Offline Shell:</strong> Network disconnected. Citizen records are never cached locally on device.
      </span>
    </div>
  );
};
