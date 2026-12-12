import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  BatchRestoreInputSchema,
  RestoreRecordInputSchema,
  TerminalRecordLifecycleSchema,
  UpdateTerminalRecordInputSchema,
} from '@agent-hub/shared';
import type { HubDatabase } from '../db/database.js';
import type { HubEventBus } from '../events/event-bus.js';
import type { TerminalLedgerService } from '../records/ledger.js';
import {
  SESSION_COOKIE_NAME,
  type AuthenticatedContext,
  type AuthService,
} from '../security/auth.js';

export interface RecordsRoutesDeps {
  readonly db: HubDatabase;
  readonly auth: AuthService;
  readonly ledger: TerminalLedgerService;
  readonly eventBus: HubEventBus;
}

const ListRecordsQuerySchema = z.object({
  nodeId: z.string().min(1).optional(),
  lifecycle: TerminalRecordLifecycleSchema.optional(),
  group: z.string().min(1).optional(),
  pinned: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  q: z.string().max(200).optional(),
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

export function registerRecordRoutes(app: FastifyInstance, deps: RecordsRoutesDeps): void {
  const { db, auth, ledger, eventBus } = deps;

  app.get('/api/records', async (req, reply) => {
    requireAuth(req, auth, false);
    const query = ListRecordsQuerySchema.parse(req.query);
    return sendOk(reply, db.records.list(query));
  });

  app.get('/api/records/:id', async (req, reply) => {
    requireAuth(req, auth, false);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const record = db.records.findById(id);
    if (!record) {
      throw new AppError('NOT_FOUND', `Terminal record ${id} not found`);
    }
    return sendOk(reply, record);
  });

  app.patch('/api/records/:id', async (req, reply) => {
    requireAuth(req, auth, true);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const patch = UpdateTerminalRecordInputSchema.parse(req.body);
    const updated = db.records.update(id, patch);
    if (!updated) {
      throw new AppError('NOT_FOUND', `Terminal record ${id} not found`);
    }

    // Mirror displayName and groupName onto live session projection when active
    if (updated.liveSessionId) {
      const liveSession = db.findSessionById(updated.liveSessionId);
      if (liveSession) {
        const nextLive = db.updateSessionMetadata(liveSession.id, {
          displayName: updated.displayName,
          meta: {
            ...liveSession.meta,
            recordId: updated.id,
            groupName: updated.groupName ?? undefined,
          },
        });
        if (nextLive) {
          eventBus.publish({
            topic: 'session.updated',
            nodeId: nextLive.nodeId,
            sessionId: nextLive.id,
            payload: { session: nextLive },
            persist: false,
          });
        }
      }
    }

    eventBus.publish({
      topic: 'records.updated',
      nodeId: updated.nodeId,
      payload: { nodeId: updated.nodeId },
      persist: false,
    });
    return sendOk(reply, updated);
  });

  app.delete('/api/records/:id', async (req, reply) => {
    requireAuth(req, auth, true);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const existing = db.records.findById(id);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Terminal record ${id} not found`);
    }
    if (existing.lifecycle === 'live') {
      throw new AppError('CONFLICT', 'Cannot delete a live terminal record; stop or archive it first');
    }
    db.records.delete(id);
    eventBus.publish({
      topic: 'records.updated',
      nodeId: existing.nodeId,
      payload: { nodeId: existing.nodeId },
      persist: false,
    });
    return sendOk(reply, { deleted: true });
  });

  app.post('/api/records/:id/restore', async (req, reply) => {
    requireAuth(req, auth, true);
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const input = RestoreRecordInputSchema.parse(req.body ?? {});
    const result = await ledger.restoreRecord(id, input);
    return sendOk(reply, result, 201);
  });

  app.post('/api/records/restore-batch', async (req, reply) => {
    requireAuth(req, auth, true);
    const input = BatchRestoreInputSchema.parse(req.body);
    const results = await ledger.restoreBatch(input);
    return sendOk(reply, results, 201);
  });
}
