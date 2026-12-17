// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, type MobileAccessInfo, type MobileLoginTokenResponse } from '../../api/client.js';
import { PreferencesProvider } from '../../preferences/context.js';
import { buildMobileTargetUrl, MobileQrModal } from './MobileQrModal.js';

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

const SAMPLE_LOOPBACK_INFO: MobileAccessInfo = {
  listenHost: '127.0.0.1',
  listenPort: 7777,
  isLoopbackOnly: true,
  currentOrigin: 'http://127.0.0.1:7777',
  isCurrentOriginReachable: false,
  candidates: [
    {
      url: 'http://192.168.1.50:7777',
      label: 'Wi-Fi / LAN (en0)',
      kind: 'lan',
      reachable: false,
    },
  ],
  recommendedUrl: 'http://192.168.1.50:7777',
};

describe('MobileQrModal', () => {
  it('builds hash-encoded quick-login URLs with optional session target', () => {
    expect(
      buildMobileTargetUrl({
        baseUrl: 'http://192.168.1.50:7777/',
        mode: 'quick',
        token: 'tok_abc123',
        sessionId: 'sess_42',
        includeSession: true,
      }),
    ).toBe('http://192.168.1.50:7777/#mobile_token=tok_abc123&session=sess_42');

    expect(
      buildMobileTargetUrl({
        baseUrl: 'https://matrix.example.com',
        mode: 'url',
        token: 'tok_abc123',
        sessionId: 'sess_42',
        includeSession: false,
      }),
    ).toBe('https://matrix.example.com/');
  });

  it('renders QR code SVG, loopback warning, mode toggle, custom URL, and refresh', async () => {
    let seq = 0;
    const issueToken = vi.fn(
      async (): Promise<MobileLoginTokenResponse> => ({
        token: `tok_test_${++seq}_0123456789abcdef`,
        expiresAt: Date.now() + 120_000,
        ttlSeconds: 120,
      }),
    );

    render(
      <PreferencesProvider>
        <MobileQrModal
          selectedSessionId="sess_demo"
          onClose={() => {}}
          fetchAccessInfo={async () => SAMPLE_LOOPBACK_INFO}
          issueToken={issueToken}
        />
      </PreferencesProvider>,
    );

    const img = (await screen.findByTestId('mobile-qr-image')) as HTMLImageElement;
    expect(img.src.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(screen.getByTestId('mobile-loopback-warning')).toBeDefined();
    expect(screen.getByTestId('mobile-qr-url').textContent).toContain(
      'http://192.168.1.50:7777/#mobile_token=tok_test_1_',
    );

    // Refresh issues a fresh token
    fireEvent.click(screen.getByTestId('mobile-qr-refresh'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-qr-url').textContent).toContain('tok_test_2_');
    });

    // Switching to URL-only removes mobile_token from QR URL
    fireEvent.click(screen.getByTestId('mobile-mode-url'));
    expect(screen.getByTestId('mobile-qr-url').textContent).not.toContain('mobile_token');

    // Entering a custom HTTPS URL hides loopback warning and persists to localStorage
    fireEvent.change(screen.getByTestId('mobile-custom-url'), {
      target: { value: 'https://matrix.example.com' },
    });
    expect(screen.queryByTestId('mobile-loopback-warning')).toBeNull();
    expect(screen.getByTestId('mobile-qr-url').textContent).toContain(
      'https://matrix.example.com/',
    );
    expect(window.localStorage.getItem('matrix.mobileCustomUrl')).toBe(
      'https://matrix.example.com',
    );
  });

  it('prefers a reachable Tailscale Hub address for QR codes when available', async () => {
    const infoWithTailscale: MobileAccessInfo = {
      listenHost: '0.0.0.0',
      listenPort: 7777,
      isLoopbackOnly: false,
      currentOrigin: 'http://192.168.1.50:7777',
      isCurrentOriginReachable: true,
      candidates: [
        {
          url: 'http://192.168.1.50:7777',
          label: 'Wi-Fi / LAN (en0)',
          kind: 'lan',
          reachable: true,
        },
        {
          url: 'http://100.88.12.34:7777',
          label: 'Tailscale (utun4)',
          kind: 'tailscale',
          reachable: true,
        },
      ],
      recommendedUrl: 'http://192.168.1.50:7777',
    };

    render(
      <PreferencesProvider>
        <MobileQrModal
          selectedSessionId={null}
          onClose={() => {}}
          fetchAccessInfo={async () => infoWithTailscale}
          issueToken={async () => ({
            token: 'tok_tailscale_0123456789abcdef',
            expiresAt: Date.now() + 120_000,
            ttlSeconds: 120,
          })}
        />
      </PreferencesProvider>,
    );

    await screen.findByTestId('mobile-qr-image');
    expect(screen.getByTestId('mobile-qr-url').textContent).toBe(
      'http://100.88.12.34:7777/#mobile_token=tok_tailscale_0123456789abcdef',
    );
    expect(screen.getByTestId('mobile-app-hint').textContent).toContain('Matrix Mobile App');
  });

  it('calls default apiClient fetchAccessInfo and issueToken exactly once on mount without looping', async () => {
    const infoSpy = vi
      .spyOn(apiClient, 'getMobileAccessInfo')
      .mockResolvedValue(SAMPLE_LOOPBACK_INFO);
    const tokenSpy = vi.spyOn(apiClient, 'issueMobileLoginToken').mockResolvedValue({
      token: 'tok_once_only_0123456789abcdef',
      expiresAt: Date.now() + 120_000,
      ttlSeconds: 120,
    });

    try {
      render(
        <PreferencesProvider>
          <MobileQrModal selectedSessionId="sess_demo" onClose={() => {}} />
        </PreferencesProvider>,
      );

      await screen.findByTestId('mobile-qr-image');
      // Toggle UI state to trigger multiple re-renders of MobileQrModal with default props
      fireEvent.click(screen.getByTestId('mobile-mode-url'));
      fireEvent.click(screen.getByTestId('mobile-mode-quick'));

      await waitFor(() => {
        expect(screen.getByTestId('mobile-qr-url').textContent).toContain('tok_once_only_');
      });

      expect(infoSpy).toHaveBeenCalledTimes(1);
      expect(tokenSpy).toHaveBeenCalledTimes(1);
    } finally {
      infoSpy.mockRestore();
      tokenSpy.mockRestore();
    }
  });
});
