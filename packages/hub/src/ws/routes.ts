import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import type { NodeRegistry } from '../nodes/registry.js';
import type { AuthService } from '../security/auth.js';
import type { BrowserWsHub } from './browser-hub.js';

export function registerWsRoutes(
  app: FastifyInstance,
  auth: AuthService,
  registry: NodeRegistry,
  browserHub: BrowserWsHub,
): void {
  // Remote agent-node outbound tunnel
  app.get('/ws/node', { websocket: true }, (socket: WebSocket, req: FastifyRequest) => {
    const authHeader =
      typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
    const node = registry.authenticateNodeBearer(authHeader);
    if (!node) {
      socket.close(1008, 'Unauthorized node credentials');
      return;
    }
    registry.attachRemoteWs(node.id, socket);
  });

  // Browser live roster & timeline event stream
  app.get('/ws/events', { websocket: true }, (socket: WebSocket, req: FastifyRequest) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const host = typeof req.headers.host === 'string' ? req.headers.host : undefined;
    if (!auth.isAllowedOrigin(origin, host)) {
      socket.close(1008, 'Origin not allowed');
      return;
    }

    const query = req.query as { ticket?: string };
    const userId = auth.consumeWsTicket(query.ticket, 'events');
    if (!userId) {
      socket.close(1008, 'Invalid or expired WS ticket');
      return;
    }

    browserHub.attachEventsClient(socket);
  });

  // Browser interactive PTY terminal stream
  app.get(
    '/ws/terminal/:sessionId',
    { websocket: true },
    (socket: WebSocket, req: FastifyRequest) => {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      const host = typeof req.headers.host === 'string' ? req.headers.host : undefined;
      if (!auth.isAllowedOrigin(origin, host)) {
        socket.close(1008, 'Origin not allowed');
        return;
      }

      const query = req.query as { ticket?: string; cols?: string; rows?: string };
      const userId = auth.consumeWsTicket(query.ticket, 'terminal');
      if (!userId) {
        socket.close(1008, 'Invalid or expired WS ticket');
        return;
      }

      const { sessionId } = req.params as { sessionId: string };
      const cols = Number.parseInt(query.cols ?? '120', 10) || 120;
      const rows = Number.parseInt(query.rows ?? '32', 10) || 32;

      browserHub.attachTerminalClient(socket, sessionId, cols, rows);
    },
  );
}
