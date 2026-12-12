import { describe, expect, it } from 'vitest';
import { HubDatabase } from '../db/database.js';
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
});
