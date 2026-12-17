// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: vi.fn(async () => undefined) })),
    exitApp: vi.fn(async () => undefined),
    getLaunchUrl: vi.fn(async () => ({
      url: 'matrix://pair?hub=http%3A%2F%2F100.1.2.3%3A7777&token=abcdefghijklmnop1234',
    })),
  },
}));

vi.mock('@capacitor/status-bar', () => ({
  StatusBar: {
    setStyle: vi.fn(async () => undefined),
    setBackgroundColor: vi.fn(async () => undefined),
  },
  Style: { Dark: 'DARK', Light: 'LIGHT' },
}));

vi.mock('@capacitor/barcode-scanner', () => ({
  CapacitorBarcodeScanner: {
    scanBarcode: vi.fn(),
  },
  CapacitorBarcodeScannerCameraDirection: { BACK: 1, FRONT: 2 },
  CapacitorBarcodeScannerScanOrientation: { PORTRAIT: 1, LANDSCAPE: 2, ADAPTIVE: 3 },
  CapacitorBarcodeScannerTypeHint: { QR_CODE: 0 },
}));

import { App } from '@capacitor/app';
import { StatusBar } from '@capacitor/status-bar';
import {
  attachNativeBackHandler,
  attachNativeUrlOpenHandler,
  getNativeMobilePlatform,
  isNativeMobileApp,
  scanAndOpenPairing,
  syncNativeStatusBar,
} from './mobile-native.js';

function setMockCapacitor(options: {
  readonly native: boolean;
  readonly platform: string;
  readonly prefs?: {
    readonly get: ReturnType<typeof vi.fn>;
    readonly set: ReturnType<typeof vi.fn>;
  };
} | null): void {
  const win = window as unknown as { Capacitor?: unknown };
  if (!options) {
    delete win.Capacitor;
    return;
  }
  win.Capacitor = {
    isNativePlatform: () => options.native,
    getPlatform: () => options.platform,
    Plugins: options.prefs ? { Preferences: options.prefs } : {},
  };
}

function getAppListenerCalls(): Array<[string, unknown]> {
  return (
    App.addListener as unknown as {
      mock: { calls: Array<[string, unknown]> };
    }
  ).mock.calls;
}

beforeEach(() => {
  setMockCapacitor({ native: true, platform: 'ios' });
});

afterEach(() => {
  vi.clearAllMocks();
  setMockCapacitor(null);
});

describe('mobile native bridge detection', () => {
  it('detects ios/android platforms via window.Capacitor and treats web as non-native', () => {
    expect(getNativeMobilePlatform()).toBe('ios');
    expect(isNativeMobileApp()).toBe(true);

    setMockCapacitor({ native: true, platform: 'android' });
    expect(getNativeMobilePlatform()).toBe('android');

    setMockCapacitor({ native: false, platform: 'web' });
    expect(getNativeMobilePlatform()).toBe('web');
    expect(isNativeMobileApp()).toBe(false);

    setMockCapacitor(null);
    expect(isNativeMobileApp()).toBe(false);
  });
});

describe('scanAndOpenPairing', () => {
  it('probes health, remembers the Hub in native Preferences, and navigates', async () => {
    const prefGet = vi.fn(async (_opts: { readonly key: string }) => ({ value: null as string | null }));
    const prefSet = vi.fn(async (_opts: { readonly key: string; readonly value: string }) => undefined);
    setMockCapacitor({ native: true, platform: 'ios', prefs: { get: prefGet, set: prefSet } });

    const navigate = vi.fn();
    const checkHealth = vi.fn(async () => true);
    const target =
      'http://100.88.12.34:7777/#mobile_token=abcdefghijklmnop1234&session=s1';
    const outcome = await scanAndOpenPairing({
      scan: async () => target,
      checkHealth,
      navigate,
    });
    expect(outcome).toEqual({ status: 'navigated', targetUrl: target });
    expect(checkHealth).toHaveBeenCalledWith('http://100.88.12.34:7777');
    expect(prefSet).toHaveBeenCalledTimes(1);
    const savedArg = prefSet.mock.calls[0]?.[0] as unknown as {
      readonly key: string;
      readonly value: string;
    };
    expect(savedArg.key).toBe('matrix.mobile.hubs.v1');
    expect(savedArg.value).toContain('http://100.88.12.34:7777');
    expect(navigate).toHaveBeenCalledWith(target);
  });

  it('returns HUB_UNREACHABLE and does not navigate when health probe fails', async () => {
    const navigate = vi.fn();
    const rememberHub = vi.fn(async () => undefined);
    const outcome = await scanAndOpenPairing({
      scan: async () => 'http://100.88.12.34:7777/#mobile_token=abcdefghijklmnop1234',
      checkHealth: async () => false,
      rememberHub,
      navigate,
    });
    expect(outcome).toEqual({ status: 'error', error: 'HUB_UNREACHABLE' });
    expect(rememberHub).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('returns cancelled for empty scans and cancelled camera errors', async () => {
    expect(await scanAndOpenPairing({ scan: async () => null, navigate: vi.fn() })).toEqual({
      status: 'cancelled',
    });
    expect(
      await scanAndOpenPairing({
        scan: async () => {
          throw new Error('User cancelled photos app');
        },
        navigate: vi.fn(),
      }),
    ).toEqual({ status: 'cancelled' });
  });

  it('returns error for invalid QR payloads and scan failures', async () => {
    expect(
      await scanAndOpenPairing({
        scan: async () => 'http://hub.example.com/#mobile_token=short',
        navigate: vi.fn(),
      }),
    ).toEqual({ status: 'error', error: 'INVALID_MOBILE_TOKEN' });

    expect(
      await scanAndOpenPairing({
        scan: async () => 'not-a-valid-url',
        navigate: vi.fn(),
      }),
    ).toEqual({ status: 'error', error: 'INVALID_URL' });

    expect(
      await scanAndOpenPairing({
        scan: async () => {
          throw new Error('Camera permission denied');
        },
        navigate: vi.fn(),
      }),
    ).toEqual({ status: 'error', error: 'SCAN_FAILED' });
  });
});

describe('attachNativeBackHandler', () => {
  it('invokes handler and exits only when unhandled', async () => {
    const dispose = await attachNativeBackHandler(() => true);
    expect(App.addListener).toHaveBeenCalledWith('backButton', expect.any(Function));
    const listenerFn = getAppListenerCalls().find((call) => call[0] === 'backButton')?.[1] as () => void;
    listenerFn();
    expect(App.exitApp).not.toHaveBeenCalled();
    dispose();

    await attachNativeBackHandler(() => false);
    const backCalls = getAppListenerCalls().filter((call) => call[0] === 'backButton');
    const secondFn = backCalls[1]?.[1] as () => void;
    secondFn();
    expect(App.exitApp).toHaveBeenCalledTimes(1);
  });

  it('returns a no-op disposer on web', async () => {
    setMockCapacitor(null);
    const dispose = await attachNativeBackHandler(() => false);
    expect(App.addListener).not.toHaveBeenCalled();
    expect(typeof dispose).toBe('function');
  });
});

describe('attachNativeUrlOpenHandler', () => {
  it('subscribes only to warm-start appUrlOpen and never replays cold-start getLaunchUrl', async () => {
    const onUrl = vi.fn();
    await attachNativeUrlOpenHandler(onUrl);
    // Regression guard (C2): remote web must not re-consume cold-start getLaunchUrl.
    expect(App.getLaunchUrl).not.toHaveBeenCalled();
    expect(onUrl).not.toHaveBeenCalled();

    const listenerFn = getAppListenerCalls().find((call) => call[0] === 'appUrlOpen')?.[1] as (event: {
      url: string;
    }) => void;
    listenerFn({ url: 'matrix://pair?hub=http%3A%2F%2F100.1.2.4%3A7777' });
    expect(onUrl).toHaveBeenCalledTimes(1);
    expect(onUrl).toHaveBeenCalledWith('matrix://pair?hub=http%3A%2F%2F100.1.2.4%3A7777');
  });

  it('is a no-op on web', async () => {
    setMockCapacitor(null);
    const onUrl = vi.fn();
    const dispose = await attachNativeUrlOpenHandler(onUrl);
    expect(App.addListener).not.toHaveBeenCalled();
    expect(typeof dispose).toBe('function');
  });
});

describe('syncNativeStatusBar', () => {
  it('sets dark style on iOS and also background color on Android', async () => {
    await syncNativeStatusBar({ backgroundColor: '#0b0e14', isDark: true });
    expect(StatusBar.setStyle).toHaveBeenCalledWith({ style: 'DARK' });
    expect(StatusBar.setBackgroundColor).not.toHaveBeenCalled();

    setMockCapacitor({ native: true, platform: 'android' });
    await syncNativeStatusBar({ backgroundColor: '#f8fafc', isDark: false });
    expect(StatusBar.setStyle).toHaveBeenLastCalledWith({ style: 'LIGHT' });
    expect(StatusBar.setBackgroundColor).toHaveBeenLastCalledWith({ color: '#f8fafc' });
  });
});
