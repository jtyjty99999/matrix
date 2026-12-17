import {
  buildHubLabel,
  normalizeHubBaseUrl,
  parseMobilePairingPayload,
  type MobilePairingParseResult,
} from '@agent-hub/shared';

export type NativeMobilePlatform = 'web' | 'ios' | 'android';

export type NativePairScanOutcome =
  | { readonly status: 'navigated'; readonly targetUrl: string }
  | { readonly status: 'cancelled' }
  | { readonly status: 'error'; readonly error: string };

interface CapacitorPreferencesPluginLike {
  get?(options: { readonly key: string }): Promise<{ readonly value: string | null }>;
  set?(options: { readonly key: string; readonly value: string }): Promise<void>;
}

interface CapacitorGlobalLike {
  readonly isNativePlatform?: () => boolean;
  readonly getPlatform?: () => string;
  readonly Plugins?: {
    readonly Preferences?: CapacitorPreferencesPluginLike;
  };
}

const HUBS_STORAGE_KEY = 'matrix.mobile.hubs.v1';
const MAX_SAVED_HUBS = 12;
const HEALTH_TIMEOUT_MS = 4_000;

function getCapacitorGlobal(): CapacitorGlobalLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const candidate = (window as unknown as { readonly Capacitor?: CapacitorGlobalLike }).Capacitor;
  return candidate && typeof candidate === 'object' ? candidate : null;
}

export function getNativeMobilePlatform(): NativeMobilePlatform {
  try {
    const platform = getCapacitorGlobal()?.getPlatform?.();
    return platform === 'ios' || platform === 'android' ? platform : 'web';
  } catch {
    return 'web';
  }
}

export function isNativeMobileApp(): boolean {
  try {
    const cap = getCapacitorGlobal();
    return Boolean(cap?.isNativePlatform?.()) && getNativeMobilePlatform() !== 'web';
  } catch {
    return false;
  }
}

/**
 * Dynamically imports `@capacitor/barcode-scanner` only inside the native app
 * so desktop and mobile web browsers never pay the ~360 kB `html5-qrcode` cost.
 */
export async function scanPairingQrText(): Promise<string | null> {
  if (!isNativeMobileApp()) {
    return null;
  }
  const mod = await import('@capacitor/barcode-scanner');
  const result = await mod.CapacitorBarcodeScanner.scanBarcode({
    hint: mod.CapacitorBarcodeScannerTypeHint.QR_CODE,
    scanInstructions: 'Align the Matrix desktop QR code inside the frame',
    scanButton: false,
    cameraDirection: mod.CapacitorBarcodeScannerCameraDirection.BACK,
    scanOrientation: mod.CapacitorBarcodeScannerScanOrientation.ADAPTIVE,
  });
  const text = result.ScanResult?.trim();
  return text ? text : null;
}

async function defaultCheckHubHealth(baseUrl: string): Promise<boolean> {
  const normalized = normalizeHubBaseUrl(baseUrl);
  if (!normalized) {
    return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const res = await fetch(`${normalized}/api/health`, { signal: controller.signal });
    if (!res.ok) {
      return false;
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return body?.['success'] === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function defaultRememberHub(params: {
  readonly hubBaseUrl: string;
  readonly sessionId: string | null;
}): Promise<void> {
  const prefs = getCapacitorGlobal()?.Plugins?.Preferences;
  if (!prefs?.get || !prefs?.set) {
    return;
  }
  const baseUrl = normalizeHubBaseUrl(params.hubBaseUrl);
  if (!baseUrl) {
    return;
  }
  try {
    const existingRaw = (await prefs.get({ key: HUBS_STORAGE_KEY })).value;
    const parsed = existingRaw ? (JSON.parse(existingRaw) as unknown) : [];
    const list = Array.isArray(parsed)
      ? parsed.filter(
          (item): item is Record<string, unknown> =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as Record<string, unknown>)['baseUrl'] === 'string' &&
            normalizeHubBaseUrl((item as Record<string, unknown>)['baseUrl'] as string) !== baseUrl,
        )
      : [];
    const entry = {
      baseUrl,
      label: buildHubLabel(baseUrl),
      lastConnectedAt: Date.now(),
      ...(params.sessionId ? { lastSessionId: params.sessionId } : {}),
    };
    await prefs.set({
      key: HUBS_STORAGE_KEY,
      value: JSON.stringify([entry, ...list].slice(0, MAX_SAVED_HUBS)),
    });
  } catch {
    // Non-fatal: navigation can still proceed even if preferences write fails
  }
}

/**
 * Scans a pairing QR code, probes Hub health, saves the Hub to native
 * Preferences (`Saved Hubs`), and navigates the WebView to the target URL.
 */
export async function scanAndOpenPairing(
  options: {
    readonly scan?: () => Promise<string | null>;
    readonly checkHealth?: (baseUrl: string) => Promise<boolean>;
    readonly rememberHub?: (params: {
      readonly hubBaseUrl: string;
      readonly sessionId: string | null;
    }) => Promise<void>;
    readonly navigate?: (url: string) => void;
  } = {},
): Promise<NativePairScanOutcome> {
  const scan = options.scan ?? scanPairingQrText;
  const checkHealth = options.checkHealth ?? defaultCheckHubHealth;
  const rememberHub = options.rememberHub ?? defaultRememberHub;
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

  const reachable = await checkHealth(parsed.target.hubBaseUrl);
  if (!reachable) {
    return { status: 'error', error: 'HUB_UNREACHABLE' };
  }

  await rememberHub({
    hubBaseUrl: parsed.target.hubBaseUrl,
    sessionId: parsed.target.sessionId,
  });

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
    const { App } = await import('@capacitor/app');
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
 * Subscribes to warm-start native deep links (`matrix://pair?...`).
 * Intentionally does NOT re-read `App.getLaunchUrl()` because the local
 * pairing shell already consumes cold-start launch URLs once — re-reading it
 * here would cause an infinite redirect loop and burn the single-use token.
 */
export async function attachNativeUrlOpenHandler(
  onUrl: (url: string) => void,
): Promise<() => void> {
  if (!isNativeMobileApp()) {
    return () => undefined;
  }
  try {
    const { App } = await import('@capacitor/app');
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
    const { StatusBar, Style } = await import('@capacitor/status-bar');
    await StatusBar.setStyle({ style: params.isDark ? Style.Dark : Style.Light });
    if (getNativeMobilePlatform() === 'android') {
      await StatusBar.setBackgroundColor({ color: params.backgroundColor });
    }
  } catch {
    // Status bar APIs may be unavailable in preview/webviews; non-fatal.
  }
}
