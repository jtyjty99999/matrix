import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  CreateSessionInputSchema,
  SessionActionSchema,
  SessionInputSchema,
  UpdateSessionInputSchema,
  type SessionSummary,
} from '@agent-hub/shared';
import type { HubDatabase } from '../db/database.js';
import type { NodeRegistry } from '../nodes/registry.js';
import type { TerminalLedgerService } from '../records/ledger.js';
import {
  SESSION_COOKIE_NAME,
  type AuthenticatedContext,
  type AuthService,
} from '../security/auth.js';
import { buildMobileAccessInfo } from './mobile-access.js';

export interface ApiRoutesDeps {
  readonly db: HubDatabase;
  readonly auth: AuthService;
  readonly registry: NodeRegistry;
  readonly ledger?: TerminalLedgerService;
  readonly secureCookies: boolean;
  readonly loginRateLimitMax?: number;
  readonly getListenInfo?: () => { readonly host: string; readonly port: number };
}

const LoginBodySchema = z.object({
  username: z.string().min(1).max(120),
  password: z.string().min(1).max(256),
});

const MobileLoginBodySchema = z.object({
  token: z.string().min(16).max(256),
});

const WsTicketBodySchema = z.object({
  purpose: z.enum(['events', 'terminal']).default('events'),
});

const PairNodeBodySchema = z.object({
  name: z.string().min(1).max(120),
});

const AdoptSessionBodySchema = z.object({
  tmuxSessionId: z.string().min(1),
  agentKind: z.enum(['claude', 'dsh', 'generic', 'daemon']).optional(),
  displayName: z.string().max(120).optional(),
});

const AllowPortBodySchema = z.object({
  port: z.number().int().min(1024).max(65535),
});

function requireAuth(
  req: FastifyRequest,
  auth: AuthService,
  requireCsrf: boolean,
): AuthenticatedContext {
  const ctx = auth.authenticateCookie(req.cookies?.[SESSION_COOKIE_NAME]);
  if (!ctx) {
    throw new AppError('UNAUTHORIZED', 'Authentication required');
  }
  if (requireCsrf) {
    const tokenHeader = req.headers['x-csrf-token'];
    const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
    if (!auth.verifyCsrf(ctx.session, token)) {
      throw new AppError('FORBIDDEN', 'Invalid or missing CSRF token');
    }
  }
  return ctx;
}

function sendOk<T>(reply: FastifyReply, data: T, statusCode = 200): FastifyReply {
  return reply.code(statusCode).send({ success: true, data });
}

export function registerApiRoutes(app: FastifyInstance, deps: ApiRoutesDeps): void {
  const { db, auth, registry, secureCookies } = deps;

  app.get('/api/health', async (_req, reply) => {
    // Public, unauthenticated probe used by the desktop/mobile pairing shells
    // (Capacitor WebView origins are cross-origin to the LAN/Tailscale Hub).
    reply.header('access-control-allow-origin', '*');
    return sendOk(reply, { status: 'ok', time: Date.now() });
  });

  // --- Auth Routes ---
  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: {
          max: deps.loginRateLimitMax ?? 5,
          timeWindow: '1 minute',
        },
      },
    },
    async (req, reply) => {
      const body = LoginBodySchema.parse(req.body);
      const userAgent =
        typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
      const result = await auth.login(body.username, body.password, userAgent);
      if (!result) {
        throw new AppError('UNAUTHORIZED', 'Invalid username or password');
      }

      const isHttps = req.protocol === 'https';
      reply.setCookie(SESSION_COOKIE_NAME, result.rawSessionToken, {
        path: '/',
        httpOnly: true,
        sameSite: 'strict',
        secure: secureCookies || isHttps,
        expires: new Date(result.expiresAt),
      });

      return sendOk(reply, {
        user: result.user,
        csrfToken: result.csrfToken,
      });
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    requireAuth(req, auth, true);
    auth.logout(req.cookies?.[SESSION_COOKIE_NAME]);
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return sendOk(reply, { loggedOut: true });
  });

  app.get('/api/auth/me', async (req, reply) => {
    const ctx = requireAuth(req, auth, false);
    return sendOk(reply, {
      user: ctx.user,
      csrfToken: ctx.session.csrfToken,
    });
  });

  app.post('/api/auth/ws-ticket', async (req, reply) => {
    const ctx = requireAuth(req, auth, true);
    const body = WsTicketBodySchema.parse(req.body ?? {});
    const ticket = auth.issueWsTicket(ctx.user.id, body.purpose);
    return sendOk(reply, { ticket, purpose: body.purpose, ttlSeconds: 30 });
  });

  app.post('/api/auth/mobile-token', async (req, reply) => {
    const ctx = requireAuth(req, auth, true);
    const issued = auth.issueMobileLoginToken(ctx.user.id);
    return sendOk(reply, issued);
  });

  app.post(
    '/api/auth/mobile-login',
    {
      config: {
        rateLimit: {
          max: deps.loginRateLimitMax ?? 5,
          timeWindow: '1 minute',
        },
      },
    },
    async (req, reply) => {
      const body = MobileLoginBodySchema.parse(req.body);
      const userAgent =
        typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
      const result = auth.consumeMobileLoginToken(body.token, userAgent);
      if (!result) {
        throw new AppError('UNAUTHORIZED', 'Invalid or expired mobile login QR token');
      }

      const isHttps = req.protocol === 'https';
      reply.setCookie(SESSION_COOKIE_NAME, result.rawSessionToken, {
        path: '/',
        httpOnly: true,
        sameSite: 'strict',
        secure: secureCookies || isHttps,
        expires: new Date(result.expiresAt),
      });

      return sendOk(reply, {
        user: result.user,
        csrfToken: result.csrfToken,
      });
    },
  );

  app.get('/api/access/mobile-info', async (req, reply) => {
    requireAuth(req, auth, false);
    const listen = deps.getListenInfo?.() ?? { host: '127.0.0.1', port: 7777 };
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : undefined;
    const info = buildMobileAccessInfo({
      listenHost: listen.host,
      listenPort: listen.port,
      requestProtocol: req.protocol,
      requestHost: hostHeader,
    });
    return sendOk(reply, info);
  });

  // --- Node Routes ---
  app.get('/api/nodes', async (req, reply) => {
    requireAuth(req, auth, false);
    return sendOk(reply, registry.listNodes());
  });

  app.post('/api/nodes', async (req, reply) => {
    requireAuth(req, auth, true);
    const body = PairNodeBodySchema.parse(req.body);
    const paired = registry.createRemoteNodePairing(body.name);
    return sendOk(reply, paired, 201);
  });

  app.post('/api/nodes/:nodeId/rotate-token', async (req, reply) => {
    requireAuth(req, auth, true);
    const { nodeId } = z.object({ nodeId: z.string().min(1) }).parse(req.params);
    const rotated = registry.rotateRemoteNodeToken(nodeId);
    return sendOk(reply, rotated);
  });

  app.delete('/api/nodes/:nodeId', async (req, reply) => {
    requireAuth(req, auth, true);
    const { nodeId } = z.object({ nodeId: z.string().min(1) }).parse(req.params);
    const deleted = registry.deleteNode(nodeId);
    if (!deleted) {
      throw new AppError('NOT_FOUND', `Node ${nodeId} not found`);
    }
    return sendOk(reply, { deleted: true });
  });

  app.get('/api/nodes/:nodeId/ports', async (req, reply) => {
    requireAuth(req, auth, false);
    const { nodeId } = z.object({ nodeId: z.string().min(1) }).parse(req.params);
    const conn = registry.getConnection(nodeId);
    const ports = await conn.callRpc('ports.list', {});
    return sendOk(reply, ports);
  });

  app.post('/api/nodes/:nodeId/ports/allow', async (req, reply) => {
    requireAuth(req, auth, true);
    const { nodeId } = z.object({ nodeId: z.string().min(1) }).parse(req.params);
    const body = AllowPortBodySchema.parse(req.body);
    const conn = registry.getConnection(nodeId);
    const result = await conn.callRpc('ports.allow', { port: body.port });
    return sendOk(reply, result);
  });

  // --- Session Routes ---
  app.get('/api/sessions', async (req, reply) => {
    requireAuth(req, auth, false);
    const query = z.object({ nodeId: z.string().optional() }).parse(req.query);
    return sendOk(reply, db.listSessions(query.nodeId));
  });

  app.get('/api/sessions/:id', async (req, reply) => {
    requireAuth(req, auth, false);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const session = db.findSessionById(id);
    if (!session) {
      throw new AppError('NOT_FOUND', `Session ${id} not found`);
    }
    return sendOk(reply, session);
  });

  app.post('/api/nodes/:nodeId/sessions', async (req, reply) => {
    requireAuth(req, auth, true);
    const { nodeId } = z.object({ nodeId: z.string().min(1) }).parse(req.params);
    const input = CreateSessionInputSchema.parse(req.body);
    const conn = registry.getConnection(nodeId);
    const session = await conn.callRpc<SessionSummary | null>('sessions.create', input);
    if (session) {
      const withGroup: SessionSummary = input.groupName
        ? { ...session, meta: { ...session.meta, groupName: input.groupName } }
        : session;
      const synced = deps.ledger ? deps.ledger.syncFromSessionUpdated(withGroup) : withGroup;
      db.upsertSession(synced);
      return sendOk(reply, synced, 201);
    }
    return sendOk(reply, session, 201);
  });

  app.post('/api/nodes/:nodeId/sessions/adopt', async (req, reply) => {
    requireAuth(req, auth, true);
    const { nodeId } = z.object({ nodeId: z.string().min(1) }).parse(req.params);
    const body = AdoptSessionBodySchema.parse(req.body);
    const conn = registry.getConnection(nodeId);
    const session = await conn.callRpc<SessionSummary | null>('sessions.adopt', body);
    if (session) {
      const synced = deps.ledger ? deps.ledger.syncFromSessionUpdated(session) : session;
      db.upsertSession(synced);
      return sendOk(reply, synced);
    }
    return sendOk(reply, session);
  });

  app.patch('/api/sessions/:id', async (req, reply) => {
    requireAuth(req, auth, true);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const patch = UpdateSessionInputSchema.parse(req.body);
    const existing = db.findSessionById(id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Session ${id} not found`);
    }
    const conn = registry.getConnection(existing.nodeId);
    const updated = await conn.callRpc<SessionSummary>('sessions.update', {
      sessionId: id,
      patch,
    });
    const synced = deps.ledger
      ? deps.ledger.syncFromSessionUpdated(updated, Date.now(), {
          preferIncomingDisplayName: patch.displayName !== undefined,
        })
      : updated;
    db.upsertSession(synced);
    return sendOk(reply, synced);
  });

  app.delete('/api/sessions/:id', async (req, reply) => {
    requireAuth(req, auth, true);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const existing = db.findSessionById(id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Session ${id} not found`);
    }
    try {
      const conn = registry.getConnection(existing.nodeId);
      await conn.callRpc('sessions.kill', { sessionId: id });
    } catch (err) {
      // Allow cleaning up stale ghost sessions whose tmux window or node already vanished
      const isGone =
        err instanceof AppError && (err.code === 'NOT_FOUND' || err.code === 'NODE_OFFLINE');
      if (!isGone && existing.status !== 'offline') {
        throw err;
      }
    }
    db.deleteSession(id);
    deps.ledger?.markSessionRemoved(existing.nodeId, id);
    return sendOk(reply, { killed: true });
  });

  app.get('/api/sessions/:id/timeline', async (req, reply) => {
    requireAuth(req, auth, false);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const query = z
      .object({
        limit: z.coerce.number().int().min(1).max(500).default(200),
      })
      .parse(req.query);
    const existing = db.findSessionById(id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Session ${id} not found`);
    }
    const conn = registry.getConnection(existing.nodeId);
    const timeline = await conn.callRpc('sessions.timeline', {
      sessionId: id,
      limit: query.limit,
    });
    return sendOk(reply, timeline);
  });

  app.post('/api/sessions/:id/input', async (req, reply) => {
    requireAuth(req, auth, true);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const input = SessionInputSchema.parse(req.body);
    const existing = db.findSessionById(id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Session ${id} not found`);
    }
    const conn = registry.getConnection(existing.nodeId);
    const res = await conn.callRpc('sessions.sendInput', { sessionId: id, input });
    return sendOk(reply, res);
  });

  app.post('/api/sessions/:id/actions', async (req, reply) => {
    requireAuth(req, auth, true);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const action = SessionActionSchema.parse(req.body);
    const existing = db.findSessionById(id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Session ${id} not found`);
    }
    const conn = registry.getConnection(existing.nodeId);
    const res = await conn.callRpc('sessions.action', { sessionId: id, action });
    return sendOk(reply, res);
  });

  app.get('/api/nodes/:nodeId/fs/dirs', async (req, reply) => {
    requireAuth(req, auth, false);
    const { nodeId } = z.object({ nodeId: z.string().min(1) }).parse(req.params);
    const { path: requestedPath } = z
      .object({ path: z.string().max(4096).optional() })
      .parse(req.query);
    const conn = registry.getConnection(nodeId);
    const result = await conn.callRpc(
      'fs.dirs',
      requestedPath ? { path: requestedPath } : {},
    );
    return sendOk(reply, result);
  });

  // --- Workspace Files & Git ---
  app.get('/api/sessions/:id/files/tree', async (req, reply) => {
    requireAuth(req, auth, false);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const { path: relPath } = z.object({ path: z.string().default('.') }).parse(req.query);
    const existing = db.findSessionById(id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Session ${id} not found`);
    }
    const conn = registry.getConnection(existing.nodeId);
    const tree = await conn.callRpc('files.tree', { sessionId: id, path: relPath });
    return sendOk(reply, tree);
  });

  app.get('/api/sessions/:id/files/content', async (req, reply) => {
    requireAuth(req, auth, false);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const { path: relPath } = z.object({ path: z.string().min(1) }).parse(req.query);
    const existing = db.findSessionById(id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Session ${id} not found`);
    }
    const conn = registry.getConnection(existing.nodeId);
    const content = await conn.callRpc('files.read', { sessionId: id, path: relPath });
    return sendOk(reply, content);
  });

  app.get('/api/sessions/:id/files/raw/*', async (req, reply) => {
    requireAuth(req, auth, false);
    const params = z
      .object({
        id: z.string().min(1),
        '*': z.string().min(1),
      })
      .parse(req.params);
    const relPath = decodeRawFilePath(params['*']);
    const existing = db.findSessionById(params.id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Session ${params.id} not found`);
    }
    const conn = registry.getConnection(existing.nodeId);
    const file = await conn.callRpc<{
      path: string;
      mimeType: string;
      encoding: 'utf8' | 'base64';
      content: string;
    }>('files.read', { sessionId: params.id, path: relPath });

    const contentType =
      file.encoding === 'utf8' &&
      (file.mimeType.startsWith('text/') ||
        file.mimeType === 'application/json' ||
        file.mimeType === 'image/svg+xml' ||
        file.mimeType === 'application/xml')
        ? `${file.mimeType}; charset=utf-8`
        : file.mimeType;

    reply
      .header('Content-Type', contentType)
      .header('Cache-Control', 'private, no-cache')
      .header('X-Content-Type-Options', 'nosniff')
      .header(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline' https:; font-src 'self' data: https:; media-src 'self' data: blob:; frame-ancestors 'self'; form-action 'none'; base-uri 'self'",
      );

    if (file.encoding === 'base64') {
      return reply.send(Buffer.from(file.content, 'base64'));
    }
    return reply.send(file.content);
  });

  app.get('/api/sessions/:id/git/status', async (req, reply) => {
    requireAuth(req, auth, false);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const existing = db.findSessionById(id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Session ${id} not found`);
    }
    const conn = registry.getConnection(existing.nodeId);
    const status = await conn.callRpc('git.status', { sessionId: id });
    return sendOk(reply, status);
  });

  app.get('/api/sessions/:id/git/diff', async (req, reply) => {
    requireAuth(req, auth, false);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const query = z
      .object({
        path: z.string().optional(),
        mode: z.enum(['unstaged', 'staged', 'untracked']).default('unstaged'),
      })
      .parse(req.query);
    const existing = db.findSessionById(id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Session ${id} not found`);
    }
    const conn = registry.getConnection(existing.nodeId);
    const diff = await conn.callRpc('git.diff', {
      sessionId: id,
      path: query.path,
      mode: query.mode,
    });
    return sendOk(reply, diff);
  });

  app.get('/api/events/recent', async (req, reply) => {
    requireAuth(req, auth, false);
    const { limit } = z
      .object({ limit: z.coerce.number().int().min(1).max(200).default(50) })
      .parse(req.query);
    return sendOk(reply, db.listRecentEvents(limit));
  });
}

function decodeRawFilePath(wildcardPath: string): string {
  const segments = wildcardPath.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) {
    throw new AppError('BAD_REQUEST', 'File path is required');
  }
  const decoded: string[] = [];
  for (const seg of segments) {
    let part: string;
    try {
      part = decodeURIComponent(seg);
    } catch {
      throw new AppError('BAD_REQUEST', 'Malformed URL encoding in file path');
    }
    if (!part || part === '.' || part === '..' || part.includes('\0') || part.includes('/')) {
      throw new AppError('FORBIDDEN', 'Invalid path segment');
    }
    decoded.push(part);
  }
  return decoded.join('/');
}
