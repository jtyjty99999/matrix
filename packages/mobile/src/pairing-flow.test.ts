import { describe, expect, it } from 'vitest';
import {
  buildHubHomeUrl,
  checkHubHealth,
  parseScannedPayload,
  resolveManualHub,
  type FetchLike,
} from './pairing-flow.js';

describe('resolveManualHub / buildHubHomeUrl', () => {
  it('resolves valid manual addresses including Tailscale IPs and ts.net hosts', () => {
    expect(resolveManualHub(' 100.8.8.8:7777 ')).toEqual({
      ok: true,
      baseUrl: 'http://100.8.8.8:7777',
      label: '100.8.8.8:7777',
    });
    expect(resolveManualHub('https://hub.example.com/')).toEqual({
      ok: true,
      baseUrl: 'https://hub.example.com',
      label: 'hub.example.com',
    });
    expect(resolveManualHub('mac.tail1234.ts.net')).toEqual({
      ok: true,
      baseUrl: 'http://mac.tail1234.ts.net',
      label: 'mac.tail1234.ts.net',
    });
    expect(resolveManualHub('ftp://bad')).toEqual({ ok: false, error: 'INVALID_HUB_URL' });
  });

  it('builds hub home URLs with optional session hash', () => {
    expect(buildHubHomeUrl('http://100.8.8.8:7777/')).toBe('http://100.8.8.8:7777/');
    expect(buildHubHomeUrl('http://100.8.8.8:7777', 'sess_1')).toBe(
      'http://100.8.8.8:7777/#session=sess_1',
    );
    expect(buildHubHomeUrl('ftp://bad')).toBe('');
  });
});

describe('parseScannedPayload', () => {
  it('delegates to shared pairing parser for Tailscale QR codes', () => {
    const result = parseScannedPayload(
      'http://100.88.12.34:7777/#mobile_token=abcdefghijklmnop1234',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.target.targetUrl).toBe(
        'http://100.88.12.34:7777/#mobile_token=abcdefghijklmnop1234',
      );
    }
  });
});

describe('checkHubHealth', () => {
  it('returns true for a healthy Hub response and probes /api/health', async () => {
    let calledUrl = '';
    const fetchImpl: FetchLike = async (url) => {
      calledUrl = url;
      return {
        ok: true,
        json: async () => ({ success: true, data: { status: 'ok' } }),
      };
    };
    expect(await checkHubHealth('http://100.8.8.8:7777/', fetchImpl)).toBe(true);
    expect(calledUrl).toBe('http://100.8.8.8:7777/api/health');
  });

  it('returns false for non-ok responses, malformed bodies, network failures, and invalid URLs', async () => {
    expect(await checkHubHealth('http://hub.local:7777', async () => ({ ok: false }))).toBe(false);
    expect(
      await checkHubHealth('http://hub.local:7777', async () => ({
        ok: true,
        json: async () => ({ success: false }),
      })),
    ).toBe(false);
    expect(
      await checkHubHealth('http://hub.local:7777', async () => {
        throw new Error('network down');
      }),
    ).toBe(false);
    expect(await checkHubHealth('ftp://bad', async () => ({ ok: true }))).toBe(false);
  });

  it('aborts the request after the timeout window', async () => {
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    expect(await checkHubHealth('http://slow.local:7777', fetchImpl, 10)).toBe(false);
  });
});
