import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { ZodError } from 'zod';
import { AppError, toErrorMessage } from '@agent-hub/shared';
import { NodeRuntime, type NodeRuntimeOptions } from '@agent-hub/node';
import { HubDatabase } from './db/database.js';
import { HubEventBus } from './events/event-bus.js';
import { NodeRegistry } from './nodes/registry.js';
import { registerPreviewProxyRoutes } from './preview/proxy.js';
import { TerminalLedgerService } from './records/ledger.js';
import { registerApiRoutes } from './routes/api.js';
import { registerRecordRoutes } from './routes/records.js';
import { AuthService } from './security/auth.js';
import { BrowserWsHub } from './ws/browser-hub.js';
import { registerWsRoutes } from './ws/routes.js';

export interface CreateHubServerOptions {
  readonly dbPath: string;
  readonly adminUsername?: string;
  readonly adminPassword?: string;
  readonly allowedOrigins?: readonly string[];
  readonly secureCookies?: boolean;
  readonly trustProxy?: boolean;
  readonly webDistDir?: string;
  readonly embeddedNode?: Omit<NodeRuntimeOptions, 'nodeId'> & { readonly nodeId?: string };
  readonly loginRateLimitMax?: number;
  readonly apiRateLimitMax?: number;
  readonly logger?: boolean;
}

export interface HubServerInstance {
  readonly app: FastifyInstance;
  readonly db: HubDatabase;
  readonly auth: AuthService;
  readonly eventBus: HubEventBus;
  readonly registry: NodeRegistry;
  readonly ledger: TerminalLedgerService;
  readonly localNode: NodeRuntime | null;
  start(host?: string, port?: number): Promise<string>;
  stop(): Promise<void>;
}

export async function createHubServer(options: CreateHubServerOptions): Promise<HubServerInstance> {
  const db = new HubDatabase(options.dbPath);
  const eventBus = new HubEventBus(db);
  const auth = new AuthService(db, options.allowedOrigins ?? []);
  const ledger = new TerminalLedgerService(db, eventBus);
  ledger.markAllLiveDisconnectedOnStartup();
  const registry = new NodeRegistry(db, eventBus, ledger);
  ledger.attachConnectionProvider(registry);
  const browserHub = new BrowserWsHub(db, eventBus, registry);

  if (options.adminUsername && options.adminPassword) {
    await auth.ensureAdminUser(options.adminUsername, options.adminPassword);
  }

  const app = Fastify({
    trustProxy: options.trustProxy ?? true,
    logger: options.logger ?? false,
    bodyLimit: 4 * 1024 * 1024,
  });

  await app.register(fastifyCookie);
  await app.register(fastifyRateLimit, {
    max: options.apiRateLimitMax ?? 300,
    timeWindow: '1 minute',
  });
  await app.register(fastifyWebsocket, {
    options: {
      maxPayload: 2 * 1024 * 1024,
      perMessageDeflate: {
        threshold: 1024,
      },
    },
  });

  // Security headers for Hub UI & API responses (preview routes manage their own headers)
  app.addHook('onSend', async (req, reply, payload) => {
    if (!req.url.startsWith('/preview/')) {
      reply.header('x-content-type-options', 'nosniff');
      reply.header('referrer-policy', 'same-origin');
      reply.header('x-frame-options', 'SAMEORIGIN');
    }
    return payload;
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({
        success: false,
        code: err.code,
        error: err.message,
      });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        success: false,
        code: 'BAD_REQUEST',
        error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      });
    }
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    return reply.code(statusCode).send({
      success: false,
      code: statusCode === 429 ? 'RATE_LIMITED' : 'INTERNAL_ERROR',
      error: statusCode >= 500 ? 'Internal server error' : toErrorMessage(err),
    });
  });

  let listenInfo: { readonly host: string; readonly port: number } = {
    host: '127.0.0.1',
    port: 7777,
  };

  registerApiRoutes(app, {
    db,
    auth,
    registry,
    ledger,
    secureCookies: options.secureCookies ?? false,
    loginRateLimitMax: options.loginRateLimitMax,
    getListenInfo: () => listenInfo,
  });
  registerRecordRoutes(app, {
    db,
    auth,
    ledger,
    eventBus,
  });
  registerWsRoutes(app, auth, registry, browserHub);
  registerPreviewProxyRoutes(app, auth, registry);

  if (options.webDistDir && fs.existsSync(options.webDistDir)) {
    const resolvedDist = path.resolve(options.webDistDir);
    await app.register(fastifyStatic, {
      root: resolvedDist,
      prefix: '/',
      wildcard: false,
    });
    app.setNotFoundHandler((req, reply) => {
      if (
        req.url.startsWith('/api/') ||
        req.url.startsWith('/ws/') ||
        req.url.startsWith('/preview/')
      ) {
        return reply.code(404).send({ success: false, code: 'NOT_FOUND', error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  let localNode: NodeRuntime | null = null;
  if (options.embeddedNode) {
    localNode = new NodeRuntime({
      ...options.embeddedNode,
      nodeId: options.embeddedNode.nodeId ?? 'local',
    });
    registry.registerLocalNode(localNode);
  }

  return {
    app,
    db,
    auth,
    eventBus,
    registry,
    ledger,
    localNode,
    async start(host = '127.0.0.1', port = 7777): Promise<string> {
      if (localNode) {
        await localNode.start();
      }
      const address = await app.listen({ host, port });
      const addrInfo = app.server.address();
      const actualPort =
        typeof addrInfo === 'object' && addrInfo !== null ? addrInfo.port : port;
      listenInfo = { host, port: actualPort };
      return address;
    },
    async stop(): Promise<void> {
      browserHub.dispose();
      registry.disconnectAll();
      if (localNode) {
        await localNode.stop();
      }
      await app.close();
      db.close();
    },
  };
}
