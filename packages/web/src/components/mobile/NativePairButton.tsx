import { useState } from 'react';
import { QrCode } from 'lucide-react';
import { usePreferences } from '../../preferences/context.js';
import { isNativeMobileApp, scanAndOpenPairing } from '../../native/mobile-native.js';

interface NativePairButtonProps {
  readonly variant: 'login' | 'header';
}

/**
 * Native-only button that opens the camera QR scanner to pair / switch Hub.
 * Renders nothing in regular web browsers.
 */
export function NativePairButton({ variant }: NativePairButtonProps) {
  const { t } = usePreferences();
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isNativeMobileApp()) {
    return null;
  }

  const handleScan = async (): Promise<void> => {
    setError(null);
    setScanning(true);
    try {
      const outcome = await scanAndOpenPairing();
      if (outcome.status === 'error') {
        const message =
          outcome.error === 'SCAN_FAILED'
            ? t('native.scanFailed')
            : outcome.error === 'HUB_UNREACHABLE'
              ? t('native.hubUnreachable')
              : t('native.invalidQr');
        setError(message);
      }
    } finally {
      setScanning(false);
    }
  };

  const errorToast = error ? (
    <div
      role="alert"
      data-testid="native-pair-error"
      className="fixed bottom-24 left-1/2 z-[60] w-max max-w-[90vw] -translate-x-1/2 rounded-lg border border-rose-500/40 bg-[#1a0d12] px-3 py-2 text-xs text-rose-200 shadow-xl"
    >
      {error}
    </div>
  ) : null;

  if (variant === 'login') {
    return (
      <>
        <button
          type="button"
          onClick={() => void handleScan()}
          disabled={scanning}
          data-testid="native-scan-connect"
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-[#0d111a] px-4 py-2.5 text-sm font-medium text-sky-300 transition hover:border-sky-500/50 disabled:opacity-50"
        >
          <QrCode className="h-4 w-4" />
          <span>{scanning ? t('native.scanning') : t('native.scanConnect')}</span>
        </button>
        {errorToast}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handleScan()}
        disabled={scanning}
        title={t('native.switchHub')}
        data-testid="native-scan-switch"
        className="rounded-lg border border-slate-700/80 bg-slate-800/60 p-1.5 text-slate-300 transition hover:border-sky-500/50 hover:text-sky-300 disabled:opacity-50"
      >
        <QrCode className="h-4 w-4" />
      </button>
      {errorToast}
    </>
  );
}
