import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { AuthSessionRecord, HubDatabase, UserRecord } from '../db/database.js';

const scryptAsync = promisify(crypto.scrypt);

export const SESSION_COOKIE_NAME = 'agent_hub_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const WS_TICKET_TTL_MS = 30_000;
const MOBILE_LOGIN_TOKEN_TTL_MS = 120_000;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex) {
    return false;
  }
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expected);
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

interface WsTicketRecord {
  readonly userId: string;
  readonly purpose: 'events' | 'terminal';
  readonly expiresAt: number;
}

interface MobileLoginTokenRecord {
  readonly userId: string;
  readonly expiresAt: number;
}

export interface LoginSessionResult {
  readonly rawSessionToken: string;
  readonly csrfToken: string;
  readonly expiresAt: number;
  readonly user: Omit<UserRecord, 'passwordHash'>;
}

export interface MobileLoginTokenResult {
  readonly token: string;
  readonly expiresAt: number;
  readonly ttlSeconds: number;
}

export interface AuthenticatedContext {
  readonly user: Omit<UserRecord, 'passwordHash'>;
  readonly session: AuthSessionRecord;
}

export class AuthService {
  private readonly db: HubDatabase;
  private readonly wsTickets = new Map<string, WsTicketRecord>();
  private readonly mobileLoginTokens = new Map<string, MobileLoginTokenRecord>();
  private readonly allowedOrigins: ReadonlySet<string>;

  public constructor(db: HubDatabase, allowedOrigins: readonly string[] = []) {
    this.db = db;
    this.allowedOrigins = new Set(allowedOrigins.map((o) => o.toLowerCase()));
  }

  public async ensureAdminUser(username: string, password: string): Promise<UserRecord> {
    const existing = this.db.findUserByUsername(username);
    if (existing) {
      return existing;
    }
    const user: UserRecord = {
      id: `usr_${crypto.randomBytes(8).toString('hex')}`,
      username,
      passwordHash: await hashPassword(password),
      role: 'admin',
      createdAt: Date.now(),
    };
    this.db.createUser(user);
    return user;
  }

  public async login(
    username: string,
    password: string,
    userAgent: string | null,
  ): Promise<LoginSessionResult | null> {
    const user = this.db.findUserByUsername(username);
    if (!user) {
      // Constant-ish delay to avoid user enumeration timing leaks
      await hashPassword(password);
      return null;
    }
    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      return null;
    }

    return this.createSessionForUser(user, userAgent);
  }

  public issueMobileLoginToken(userId: string): MobileLoginTokenResult {
    this.pruneExpiredMobileTokens();
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + MOBILE_LOGIN_TOKEN_TTL_MS;
    this.mobileLoginTokens.set(token, { userId, expiresAt });
    return {
      token,
      expiresAt,
      ttlSeconds: Math.floor(MOBILE_LOGIN_TOKEN_TTL_MS / 1000),
    };
  }

  public consumeMobileLoginToken(
    token: string | undefined,
    userAgent: string | null,
  ): LoginSessionResult | null {
    if (!token || token.length < 16) {
      return null;
    }
    const record = this.mobileLoginTokens.get(token);
    // Always delete immediately to enforce atomic single-use
    this.mobileLoginTokens.delete(token);
    if (!record || record.expiresAt <= Date.now()) {
      return null;
    }
    const user = this.db.findUserById(record.userId);
    if (!user) {
      return null;
    }
    return this.createSessionForUser(user, userAgent);
  }

  private createSessionForUser(user: UserRecord, userAgent: string | null): LoginSessionResult {
    const now = Date.now();
    this.db.pruneExpiredAuthSessions(now);

    const rawSessionToken = crypto.randomBytes(32).toString('base64url');
    const hashedId = sha256Hex(rawSessionToken);
    const csrfToken = crypto.randomBytes(24).toString('base64url');
    const expiresAt = now + SESSION_TTL_MS;

    this.db.createAuthSession({
      id: hashedId,
      userId: user.id,
      csrfToken,
      expiresAt,
      lastSeenAt: now,
      userAgent,
    });

    return {
      rawSessionToken,
      csrfToken,
      expiresAt,
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        createdAt: user.createdAt,
      },
    };
  }

  public authenticateCookie(rawCookie: string | undefined): AuthenticatedContext | null {
    if (!rawCookie || rawCookie.length < 16) {
      return null;
    }
    const hashedId = sha256Hex(rawCookie);
    const session = this.db.findAuthSession(hashedId);
    const now = Date.now();
    if (!session || session.expiresAt <= now) {
      if (session) {
        this.db.deleteAuthSession(hashedId);
      }
      return null;
    }
    const user = this.db.findUserById(session.userId);
    if (!user) {
      return null;
    }
    this.db.touchAuthSession(hashedId, now);
    return {
      session,
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        createdAt: user.createdAt,
      },
    };
  }

  public logout(rawCookie: string | undefined): void {
    if (!rawCookie) {
      return;
    }
    this.db.deleteAuthSession(sha256Hex(rawCookie));
  }

  public verifyCsrf(session: AuthSessionRecord, provided: string | undefined): boolean {
    if (!provided) {
      return false;
    }
    return timingSafeEqualStr(session.csrfToken, provided);
  }

  public issueWsTicket(userId: string, purpose: 'events' | 'terminal'): string {
    this.pruneExpiredTickets();
    const ticket = crypto.randomBytes(24).toString('base64url');
    this.wsTickets.set(ticket, {
      userId,
      purpose,
      expiresAt: Date.now() + WS_TICKET_TTL_MS,
    });
    return ticket;
  }

  public consumeWsTicket(ticket: string | undefined, purpose: 'events' | 'terminal'): string | null {
    if (!ticket) {
      return null;
    }
    const record = this.wsTickets.get(ticket);
    // Always delete immediately to enforce single-use atomicity
    this.wsTickets.delete(ticket);
    if (!record) {
      return null;
    }
    if (record.expiresAt <= Date.now() || record.purpose !== purpose) {
      return null;
    }
    return record.userId;
  }

  public isAllowedOrigin(originHeader: string | undefined, hostHeader: string | undefined): boolean {
    if (!originHeader) {
      // Non-browser WS clients (or same-origin curl/tests without Origin) allowed if ticket is valid
      return true;
    }
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(originHeader);
    } catch {
      return false;
    }
    const normalized = parsedOrigin.origin.toLowerCase();
    if (this.allowedOrigins.size > 0) {
      return this.allowedOrigins.has(normalized);
    }
    if (!hostHeader) {
      return false;
    }
    return parsedOrigin.host.toLowerCase() === hostHeader.toLowerCase();
  }

  private pruneExpiredTickets(): void {
    const now = Date.now();
    for (const [key, value] of this.wsTickets.entries()) {
      if (value.expiresAt <= now) {
        this.wsTickets.delete(key);
      }
    }
  }

  private pruneExpiredMobileTokens(): void {
    const now = Date.now();
    for (const [key, value] of this.mobileLoginTokens.entries()) {
      if (value.expiresAt <= now) {
        this.mobileLoginTokens.delete(key);
      }
    }
  }
}
