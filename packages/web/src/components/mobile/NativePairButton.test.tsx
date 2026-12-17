// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PreferencesProvider } from '../../preferences/context.js';

vi.mock('../../native/mobile-native.js', () => ({
  isNativeMobileApp: vi.fn(),
  scanAndOpenPairing: vi.fn(),
}));

import { isNativeMobileApp, scanAndOpenPairing } from '../../native/mobile-native.js';
import { NativePairButton } from './NativePairButton.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('NativePairButton', () => {
  it('renders nothing when not running inside the native mobile app', () => {
    vi.mocked(isNativeMobileApp).mockReturnValue(false);
    const { container } = render(
      <PreferencesProvider>
        <NativePairButton variant="login" />
      </PreferencesProvider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it('triggers QR scanning in login variant and shows error feedback', async () => {
    vi.mocked(isNativeMobileApp).mockReturnValue(true);
    vi.mocked(scanAndOpenPairing).mockResolvedValue({
      status: 'error',
      error: 'INVALID_MOBILE_TOKEN',
    });
    render(
      <PreferencesProvider>
        <NativePairButton variant="login" />
      </PreferencesProvider>,
    );
    fireEvent.click(screen.getByTestId('native-scan-connect'));
    await waitFor(() => {
      expect(screen.getByTestId('native-pair-error').textContent).toContain('Unrecognized');
    });
    expect(scanAndOpenPairing).toHaveBeenCalledTimes(1);
  });

  it('renders compact header variant that scans to switch Hub', async () => {
    vi.mocked(isNativeMobileApp).mockReturnValue(true);
    vi.mocked(scanAndOpenPairing).mockResolvedValue({
      status: 'navigated',
      targetUrl: 'http://100.1.2.3:7777/#mobile_token=abcdefghijklmnop1234',
    });
    render(
      <PreferencesProvider>
        <NativePairButton variant="header" />
      </PreferencesProvider>,
    );
    fireEvent.click(screen.getByTestId('native-scan-switch'));
    await waitFor(() => {
      expect(scanAndOpenPairing).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('native-pair-error')).toBeNull();
  });
});
