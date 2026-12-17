import { App } from '@capacitor/app';
import {
  CapacitorBarcodeScanner,
  CapacitorBarcodeScannerCameraDirection,
  CapacitorBarcodeScannerScanOrientation,
  CapacitorBarcodeScannerTypeHint,
} from '@capacitor/barcode-scanner';
import { Capacitor } from '@capacitor/core';
import { Style, StatusBar } from '@capacitor/status-bar';
import {
  parseMobilePairingPayload,
  type MobilePairingParseResult,
} from '@agent-hub/shared';

export type NativeMobilePlatform = 'web' | 'ios' | 'android';

export type NativePairScanOutcome =
  | { readonly status: 'navigated'; readonly targetUrl: string }
  | { readonly status: 'cancelled' }
  | { readonly status: 'error'; readonly error: string };

export function getNativeMobilePlatform(): NativeMobilePlatform {
  try {
    const platform = Capacitor.getPlatform();
    return platform === 'ios' || platform === 'android' ? platform : 'web';
  } catch {
    return 'web';
  }
}

export function isNativeMobileApp(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return Capacitor.isNativePlatform() && getNativeMobilePlatform() !== 'web';
  } catch {
    return false;
  }
}

export async function scanPairingQrText(): Promise<string | null> {
  const result = await CapacitorBarcodeScanner.scanBarcode({
    hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
    scanInstructions: 'Align the Matrix desktop QR code inside the frame',
    scanButton: false,
    cameraDirection: CapacitorBarcodeScannerCameraDirection.BACK,
    scanOrientation: CapacitorBarcodeScannerScanOrientation.ADAPTIVE,
  });
  const text = result.ScanResult?.trim();
  return text ? text : null;
}

/**
 * Scans a pairing QR code and navigates the WebView to the Hub target URL.
 * Dependencies are injectable for unit testing.
 */
export async function scanAndOpenPairing(
  options: {
    readonly scan?: () => Promise<string | null>;
    readonly navigate?: (url: string) => void;
  } = {},
): Promise<NativePairScanOutcome> {
  const scan = options.scan ?? scanPairingQrText;
  const navigate =
    options.navigate ??
    ((url: string): void => {
      window.location.replace(url);
    });

  let raw: string | null;
  try {
    raw = await scan();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : '';
    if (/cancel/i.test(message)) {
      return { status: 'cancelled' };
    }
    return { status: 'error', error: 'SCAN_FAILED' };
  }

  if (!raw) {
    return { status: 'cancelled' };
  }

  const parsed: MobilePairingParseResult = parseMobilePairingPayload(raw);
  if (!parsed.ok) {
    return { status: 'error', error: parsed.error };
  }

  navigate(parsed.target.targetUrl);
  return { status: 'navigated', targetUrl: parsed.target.targetUrl };
}

/**
 * Wires Android hardware back button to the provided handler.
 * Returning `false` from the handler exits the app.
 */
export async function attachNativeBackHandler(
  handler: () => boolean,
): Promise<() => void> {
  if (!isNativeMobileApp()) {
    return () => undefined;
  }
  try {
    const listener = await App.addListener('backButton', () => {
      const handled = handler();
      if (!handled) {
        void App.exitApp().catch(() => undefined);
      }
    });
    return () => {
      void listener.remove().catch(() => undefined);
    };
  } catch {
    return () => undefined;
  }
}

/**
 * Subscribes to native deep links (`matrix://pair?...`) including cold-start URLs.
 */
export async function attachNativeUrlOpenHandler(
  onUrl: (url: string) => void,
): Promise<() => void> {
  if (!isNativeMobileApp()) {
    return () => undefined;
  }
  try {
    const launchUrl = await App.getLaunchUrl();
    if (launchUrl?.url) {
      onUrl(launchUrl.url);
    }
    const listener = await App.addListener('appUrlOpen', (event) => {
      if (event.url) {
        onUrl(event.url);
      }
    });
    return () => {
      void listener.remove().catch(() => undefined);
    };
  } catch {
    return () => undefined;
  }
}

export async function syncNativeStatusBar(params: {
  readonly backgroundColor: string;
  readonly isDark: boolean;
}): Promise<void> {
  if (!isNativeMobileApp()) {
    return;
  }
  try {
    await StatusBar.setStyle({ style: params.isDark ? Style.Dark : Style.Light });
    if (getNativeMobilePlatform() === 'android') {
      await StatusBar.setBackgroundColor({ color: params.backgroundColor });
    }
  } catch {
    // Status bar APIs may be unavailable in preview/webviews; non-fatal.
  }
}
