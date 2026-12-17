import { describe, expect, it } from 'vitest';
import {
  buildHubLabel,
  buildMobilePairDeepLink,
  classifyHubNetwork,
  isTailscaleHubUrl,
  normalizeHubBaseUrl,
  parseMobilePairingPayload,
} from './pairing.js';

describe('normalizeHubBaseUrl', () => {
  it('defaults bare host:port input to http and strips trailing slashes', () => {
    expect(normalizeHubBaseUrl('100.88.12.34:7777/')).toBe('http://100.88.12.34:7777');
    expect(normalizeHubBaseUrl('  https://matrix.example.com/// ')).toBe(
      'https://matrix.example.com',
    );
  });

  it('rejects unsupported schemes, credentials, whitespace, and empty input', () => {
    expect(normalizeHubBaseUrl('')).toBeNull();
    expect(normalizeHubBaseUrl('ftp://example.com')).toBeNull();
    expect(normalizeHubBaseUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeHubBaseUrl('http://user:pass@example.com')).toBeNull();
    expect(normalizeHubBaseUrl('http://bad host:7777')).toBeNull();
  });
});

describe('buildHubLabel', () => {
  it('shows hostname and omits default ports', () => {
    expect(buildHubLabel('http://100.88.12.34:7777')).toBe('100.88.12.34:7777');
    expect(buildHubLabel('https://matrix.example.com:443')).toBe('matrix.example.com');
  });
});

describe('classifyHubNetwork', () => {
  it('identifies Tailscale 100.64.0.0/10 and *.ts.net hosts', () => {
    expect(classifyHubNetwork('http://100.88.12.34:7777')).toBe('tailscale');
    expect(classifyHubNetwork('http://100.64.0.1:7777')).toBe('tailscale');
    expect(classifyHubNetwork('http://100.127.255.254:7777')).toBe('tailscale');
    expect(classifyHubNetwork('https://mac-studio.tail1234.ts.net')).toBe('tailscale');
    expect(isTailscaleHubUrl('http://100.88.12.34:7777')).toBe(true);
  });

  it('distinguishes lan, loopback, public, and invalid inputs', () => {
    expect(classifyHubNetwork('http://192.168.1.20:7777')).toBe('lan');
    expect(classifyHubNetwork('http://10.0.0.5:7777')).toBe('lan');
    expect(classifyHubNetwork('http://172.16.0.9:7777')).toBe('lan');
    expect(classifyHubNetwork('http://127.0.0.1:7777')).toBe('loopback');
    expect(classifyHubNetwork('https://matrix.example.com')).toBe('public');
    expect(classifyHubNetwork('http://100.128.0.1:7777')).toBe('public');
    expect(classifyHubNetwork('not-a-url')).toBe('other');
  });
});

describe('parseMobilePairingPayload', () => {
  it('parses existing desktop QR URL with one-tap mobile token and session', () => {
    const result = parseMobilePairingPayload(
      'http://100.88.12.34:7777/#mobile_token=abcdefghijklmnop1234&session=sess_01',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.target).toEqual({
        hubBaseUrl: 'http://100.88.12.34:7777',
        hubLabel: '100.88.12.34:7777',
        targetUrl:
          'http://100.88.12.34:7777/#mobile_token=abcdefghijklmnop1234&session=sess_01',
        mobileToken: 'abcdefghijklmnop1234',
        sessionId: 'sess_01',
        mode: 'quick',
      });
    }
  });

  it('parses URL-only QR codes as mode url', () => {
    const result = parseMobilePairingPayload('https://matrix.example.com/');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.target.mode).toBe('url');
      expect(result.target.mobileToken).toBeNull();
      expect(result.target.targetUrl).toBe('https://matrix.example.com/');
    }
  });

  it('parses matrix://pair deep links including tailscale HTTPS hosts', () => {
    const result = parseMobilePairingPayload(
      'matrix://pair?hub=https%3A%2F%2Fmac.tail1234.ts.net&token=abcdefghijklmnop9876&session=s-1',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.target.hubBaseUrl).toBe('https://mac.tail1234.ts.net');
      expect(result.target.targetUrl).toBe(
        'https://mac.tail1234.ts.net/#mobile_token=abcdefghijklmnop9876&session=s-1',
      );
      expect(result.target.mode).toBe('quick');
    }
  });

  it('rejects malformed tokens, session ids, schemes, and unknown deep links', () => {
    expect(parseMobilePairingPayload('')).toEqual({ ok: false, error: 'EMPTY_PAYLOAD' });
    expect(parseMobilePairingPayload('not a url')).toEqual({ ok: false, error: 'INVALID_URL' });
    expect(parseMobilePairingPayload('ftp://hub.example.com')).toEqual({
      ok: false,
      error: 'UNSUPPORTED_PROTOCOL',
    });
    expect(
      parseMobilePairingPayload('http://hub.example.com/#mobile_token=short'),
    ).toEqual({ ok: false, error: 'INVALID_MOBILE_TOKEN' });
    expect(
      parseMobilePairingPayload(
        'http://hub.example.com/#mobile_token=abcdefghijklmnop1234&session=bad/session',
      ),
    ).toEqual({ ok: false, error: 'INVALID_SESSION_ID' });
    expect(parseMobilePairingPayload('matrix://other?hub=http://a.com')).toEqual({
      ok: false,
      error: 'UNSUPPORTED_DEEP_LINK',
    });
    expect(parseMobilePairingPayload('matrix://pair?hub=ftp://a.com')).toEqual({
      ok: false,
      error: 'INVALID_HUB_URL',
    });
  });
});

describe('buildMobilePairDeepLink', () => {
  it('builds an encoded matrix://pair deep link', () => {
    const link = buildMobilePairDeepLink({
      hubBaseUrl: 'http://100.1.2.3:7777/',
      mobileToken: 'abcdefghijklmnop9876',
      sessionId: 'sess_9',
    });
    expect(link).toBe(
      'matrix://pair?hub=http%3A%2F%2F100.1.2.3%3A7777&token=abcdefghijklmnop9876&session=sess_9',
    );
    expect(link && parseMobilePairingPayload(link).ok).toBe(true);
  });

  it('returns null for invalid hub URLs', () => {
    expect(buildMobilePairDeepLink({ hubBaseUrl: 'ftp://bad' })).toBeNull();
  });
});
