import { describe, expect, it } from 'vitest';
import { HubDatabase } from '../db/database.js';
import { buildMobileAccessInfo } from '../routes/mobile-access.js';
import { AuthService, hashPassword, timingSafeEqualStr, verifyPassword } from './auth.js';

describe('AuthService & crypto helpers', () => {
  it('hashes and verifies passwords with scrypt and rejects malformed hashes', async () => {
    const hash = await hashPassword('my-pass-123');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('my-pass-123', hash)).toBe(true);
    expect(await verifyPassword('wrong-pass', hash)).toBe(false);
    expect(await verifyPassword('my-pass-123', 'plain$bad')).toBe(false);
  });

  it('compares strings in constant time with length check', () => {
    expect(timingSafeEqualStr('abc', 'abc')).toBe(true);
    expect(timingSafeEqualStr('abc', 'abd')).toBe(false);
    expect(timingSafeEqualStr('abc', 'abcd')).toBe(false);
  });

  it('enforces purpose-scoped single-use WS tickets and explicit allowedOrigins', async () => {
    const db = new HubDatabase(':memory:');
    try {
      const auth = new AuthService(db, ['https://hub.example.com']);
      await auth.ensureAdminUser('admin', 'secret');
      const login = await auth.login('admin', 'secret', 'vitest');
      expect(login).not.toBeNull();

      const ctx = auth.authenticateCookie(login!.rawSessionToken);
      expect(ctx?.user.username).toBe('admin');
      expect(auth.verifyCsrf(ctx!.session, login!.csrfToken)).toBe(true);
      expect(auth.verifyCsrf(ctx!.session, 'wrong')).toBe(false);

      // Purpose mismatch consumes & rejects
      const ticket = auth.issueWsTicket(ctx!.user.id, 'events');
      expect(auth.consumeWsTicket(ticket, 'terminal')).toBeNull();
      expect(auth.consumeWsTicket(ticket, 'events')).toBeNull();

      // Origin allowlist checks
      expect(auth.isAllowedOrigin('https://hub.example.com', 'localhost:7777')).toBe(true);
      expect(auth.isAllowedOrigin('https://evil.example.com', 'hub.example.com')).toBe(false);
      expect(auth.isAllowedOrigin('not-a-url', 'hub.example.com')).toBe(false);

      // Logout invalidates cookie
      auth.logout(login!.rawSessionToken);
      expect(auth.authenticateCookie(login!.rawSessionToken)).toBeNull();
    } finally {
      db.close();
    }
  });

  it('enforces single-use mobile login tokens and creates a valid auth session', async () => {
    const db = new HubDatabase(':memory:');
    try {
      const auth = new AuthService(db);
      const admin = await auth.ensureAdminUser('admin', 'secret');
      const issued = auth.issueMobileLoginToken(admin.id);
      expect(issued.token.length).toBeGreaterThanOrEqual(32);
      expect(issued.ttlSeconds).toBe(120);

      const consumed = auth.consumeMobileLoginToken(issued.token, 'MobileSafari/18');
      expect(consumed).not.toBeNull();
      expect(consumed!.user.username).toBe('admin');
      expect(auth.authenticateCookie(consumed!.rawSessionToken)?.user.id).toBe(admin.id);

      // Replay must fail immediately
      expect(auth.consumeMobileLoginToken(issued.token, 'MobileSafari/18')).toBeNull();
      expect(auth.consumeMobileLoginToken('short', 'MobileSafari/18')).toBeNull();
    } finally {
      db.close();
    }
  });

  it('discovers LAN, Tailscale, and public reverse-proxy URLs for mobile QR access', () => {
    const mockIfaces = {
      lo0: [{ address: '127.0.0.1', family: 'IPv4' as const, internal: true, netmask: '255.0.0.0', mac: '00:00:00:00:00:00', cidr: '127.0.0.1/8' }],
      en0: [{ address: '192.168.1.42', family: 'IPv4' as const, internal: false, netmask: '255.255.255.0', mac: 'aa:bb:cc:dd:ee:ff', cidr: '192.168.1.42/24' }],
      utun4: [{ address: '100.88.12.5', family: 'IPv4' as const, internal: false, netmask: '255.192.0.0', mac: '00:00:00:00:00:00', cidr: '100.88.12.5/10' }],
    };

    const lanBound = buildMobileAccessInfo({
      listenHost: '0.0.0.0',
      listenPort: 7777,
      requestProtocol: 'http',
      requestHost: '127.0.0.1:7777',
      interfaces: mockIfaces,
    });
    expect(lanBound.isLoopbackOnly).toBe(false);
    expect(lanBound.recommendedUrl).toBe('http://192.168.1.42:7777');
    expect(lanBound.candidates.map((c) => c.kind)).toEqual(['lan', 'tailscale']);
    expect(lanBound.candidates.every((c) => c.reachable)).toBe(true);

    const loopbackProxy = buildMobileAccessInfo({
      listenHost: '127.0.0.1',
      listenPort: 7777,
      requestProtocol: 'https',
      requestHost: 'matrix.example.com',
      interfaces: mockIfaces,
    });
    expect(loopbackProxy.isLoopbackOnly).toBe(true);
    expect(loopbackProxy.isCurrentOriginReachable).toBe(true);
    expect(loopbackProxy.recommendedUrl).toBe('https://matrix.example.com');
    expect(loopbackProxy.candidates[0]?.kind).toBe('public');

    // Physical Wi-Fi (en0 192.168.x) must beat VPN utun (10.x) and ignore 198.18.x fake-ip
    const withVpn = buildMobileAccessInfo({
      listenHost: '0.0.0.0',
      listenPort: 7777,
      requestProtocol: 'http',
      requestHost: '127.0.0.1:7777',
      interfaces: {
        utun4: [
          {
            address: '10.61.56.4',
            netmask: '255.255.248.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: false,
            cidr: '10.61.56.4/21',
          },
        ],
        utun9: [
          {
            address: '198.18.0.1',
            netmask: '255.255.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: false,
            cidr: '198.18.0.1/16',
          },
        ],
        en0: [
          {
            address: '192.168.3.21',
            netmask: '255.255.255.0',
            family: 'IPv4',
            mac: 'aa:bb:cc:dd:ee:ff',
            internal: false,
            cidr: '192.168.3.21/24',
          },
        ],
      },
    });
    expect(withVpn.recommendedUrl).toBe('http://192.168.3.21:7777');
    expect(withVpn.candidates.map((c) => c.url)).toEqual([
      'http://192.168.3.21:7777',
      'http://10.61.56.4:7777',
    ]);
    expect(withVpn.candidates[0]?.label).toBe('Wi-Fi / LAN (en0)');
    expect(withVpn.candidates[1]?.label).toBe('VPN / Tunnel (utun4)');
  });
});
