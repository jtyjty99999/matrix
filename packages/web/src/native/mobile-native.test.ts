// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: vi.fn(() => 'ios'),
    isNativePlatform: vi.fn(() => true),
  },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: vi.fn(async () => undefined) })),
    exitApp: vi.fn(async () => undefined),
    getLaunchUrl: vi.fn(async () => undefined as { url: string } | undefined),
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
import { Capacitor } from '@capacitor/core';
import { StatusBar } from '@capacitor/status-bar';
import {
  attachNativeBackHandler,
  attachNativeUrlOpenHandler,
  getNativeMobilePlatform,
  isNativeMobileApp,
  scanAndOpenPairing,
  syncNativeStatusBar,
} from './mobile-native.js';

function getAppListenerCalls(): Array<[string, unknown]> {
  return (
    App.addListener as unknown as {
      mock: { calls: Array<[string, unknown]> };
    }
  ).mock.calls;
}

afterEach(() => {
  vi.clearAllMocks();
  vi.mocked(Capacitor.getPlatform).mockReturnValue('ios');
  vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
  vi.mocked(App.getLaunchUrl).mockResolvedValue(undefined);
});

describe('mobile native bridge detection', () => {
  it('detects ios/android platforms and treats web as non-native', () => {
    expect(getNativeMobilePlatform()).toBe('ios');
    expect(isNativeMobileApp()).toBe(true);

    vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
    expect(getNativeMobilePlatform()).toBe('android');

    vi.mocked(Capacitor.getPlatform).mockReturnValue('web');
    expect(getNativeMobilePlatform()).toBe('web');
    expect(isNativeMobileApp()).toBe(false);
  });
});

describe('scanAndOpenPairing', () => {
  it('navigates to the parsed Tailscale pairing target URL', async () => {
    const navigate = vi.fn();
    const target =
      'http://100.88.12.34:7777/#mobile_token=abcdefghijklmnop1234&session=s1';
    const outcome = await scanAndOpenPairing({
      scan: async () => target,
      navigate,
    });
    expect(outcome).toEqual({ status: 'navigated', targetUrl: target });
    expect(navigate).toHaveBeenCalledWith(target);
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
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    const dispose = await attachNativeBackHandler(() => false);
    expect(App.addListener).not.toHaveBeenCalled();
    expect(typeof dispose).toBe('function');
  });
});

describe('attachNativeUrlOpenHandler', () => {
  it('delivers cold-start launch URL and subsequent appUrlOpen events', async () => {
    vi.mocked(App.getLaunchUrl).mockResolvedValue({
      url: 'matrix://pair?hub=http%3A%2F%2F100.1.2.3%3A7777&token=abcdefghijklmnop1234',
    });
    const onUrl = vi.fn();
    await attachNativeUrlOpenHandler(onUrl);
    expect(onUrl).toHaveBeenCalledWith(
      'matrix://pair?hub=http%3A%2F%2F100.1.2.3%3A7777&token=abcdefghijklmnop1234',
    );
    const listenerFn = getAppListenerCalls().find((call) => call[0] === 'appUrlOpen')?.[1] as (event: {
      url: string;
    }) => void;
    listenerFn({ url: 'matrix://pair?hub=http%3A%2F%2F100.1.2.4%3A7777' });
    expect(onUrl).toHaveBeenCalledTimes(2);
  });

  it('is a no-op on web', async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    const onUrl = vi.fn();
    const dispose = await attachNativeUrlOpenHandler(onUrl);
    expect(App.getLaunchUrl).not.toHaveBeenCalled();
    expect(typeof dispose).toBe('function');
  });
});

describe('syncNativeStatusBar', () => {
  it('sets dark style on iOS and also background color on Android', async () => {
    await syncNativeStatusBar({ backgroundColor: '#0b0e14', isDark: true });
    expect(StatusBar.setStyle).toHaveBeenCalledWith({ style: 'DARK' });
    expect(StatusBar.setBackgroundColor).not.toHaveBeenCalled();

    vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
    await syncNativeStatusBar({ backgroundColor: '#f8fafc', isDark: false });
    expect(StatusBar.setStyle).toHaveBeenLastCalledWith({ style: 'LIGHT' });
    expect(StatusBar.setBackgroundColor).toHaveBeenLastCalledWith({ color: '#f8fafc' });
  });
});
