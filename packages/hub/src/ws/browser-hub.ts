import type { WebSocket } from 'ws';
import {
  BinaryFrameFlags,
  BinaryFrameKind,
  BrowserClientMessageSchema,
  TerminalControlMessageSchema,
  type BrowserServerEvent,
  type SessionSummary,
  type TimelineItem,
} from '@agent-hub/shared';
import type { HubDatabase } from '../db/database.js';
import type { HubEvent, HubEventBus } from '../events/event-bus.js';
import type { NodeRegistry } from '../nodes/registry.js';

interface EventClient {
  readonly ws: WebSocket;
  readonly subscribedSessions: Set<string>;
}

export class BrowserWsHub {
  private readonly clients = new Set<EventClient>();
  private readonly db: HubDatabase;
  private readonly registry: NodeRegistry;
  private readonly unsubscribeBus: () => void;

  public constructor(db: HubDatabase, eventBus: HubEventBus, registry: NodeRegistry) {
    this.db = db;
    this.registry = registry;
    this.unsubscribeBus = eventBus.subscribe('*', (ev) => this.handleBusEvent(ev));
  }

  public dispose(): void {
    this.unsubscribeBus();
    for (const client of this.clients) {
      client.ws.close();
    }
    this.clients.clear();
  }

  public attachEventsClient(ws: WebSocket): void {
    const client: EventClient = {
      ws,
      subscribedSessions: new Set(),
    };
    this.clients.add(client);

    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');
      let parsed;
      try {
        parsed = BrowserClientMessageSchema.parse(JSON.parse(text));
      } catch {
        return;
      }
      if (parsed.type === 'subscribe') {
        client.subscribedSessions.add(parsed.sessionId);
      } else if (parsed.type === 'unsubscribe') {
        client.subscribedSessions.delete(parsed.sessionId);
      } else if (parsed.type === 'ping') {
        this.sendEvent(ws, { type: 'pong', ts: parsed.ts });
      }
    });

    ws.on('close', () => {
      this.clients.delete(client);
    });
  }

  public attachTerminalClient(
    ws: WebSocket,
    sessionId: string,
    cols: number,
    rows: number,
  ): void {
    const session = this.db.findSessionById(sessionId);
    if (!session) {
      ws.close(1008, 'Session not found');
      return;
    }

    let conn;
    try {
      conn = this.registry.getConnection(session.nodeId);
    } catch {
      ws.close(1011, 'Node offline');
      return;
    }

    const streamId = this.registry.allocateStreamId();
    let closed = false;

    conn.openStream(
      streamId,
      {
        kind: 'pty',
        backend: session.meta.backend,
        tmuxSessionId: session.tmuxSessionId,
        tmuxWindowId: session.meta.windowId,
        paneId: session.meta.paneId,
        cols: Math.max(20, Math.min(400, cols)),
        rows: Math.max(5, Math.min(150, rows)),
      },
      {
        onData: (_kind, _flags, payload) => {
          if (!closed && ws.readyState === ws.OPEN) {
            ws.send(payload, { binary: true });
          }
        },
        onClose: (reason) => {
          if (!closed) {
            closed = true;
            if (ws.readyState === ws.OPEN) {
              ws.close(1000, reason ?? 'pty_closed');
            }
          }
        },
      },
    );

    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      if (closed) {
        return;
      }
      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        conn.sendBinaryFrame(
          BinaryFrameKind.PTY_DATA,
          streamId,
          BinaryFrameFlags.NONE,
          new Uint8Array(buf),
        );
        return;
      }

      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');

      // Check if JSON control frame (resize/ping); otherwise raw terminal input text
      if (text.startsWith('{')) {
        try {
          const ctrl = TerminalControlMessageSchema.parse(JSON.parse(text));
          if (ctrl.type === 'resize') {
            conn.sendStreamCtrl(streamId, {
              action: 'resize',
              cols: ctrl.cols,
              rows: ctrl.rows,
            });
            return;
          }
          if (ctrl.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', ts: ctrl.ts }));
            return;
          }
        } catch {
          // Treat as normal terminal text if not a valid control message
        }
      }

      conn.sendBinaryFrame(
        BinaryFrameKind.PTY_DATA,
        streamId,
        BinaryFrameFlags.NONE,
        new Uint8Array(Buffer.from(text, 'utf8')),
      );
    });

    ws.on('close', () => {
      if (!closed) {
        closed = true;
        conn.closeStream(streamId, 'browser_detached');
      }
    });
  }

  private handleBusEvent(event: HubEvent): void {
    switch (event.topic) {
      case 'roster.updated': {
        const p = event.payload as { nodeId: string; sessions: SessionSummary[] };
        this.broadcast({ type: 'roster.updated', nodeId: p.nodeId, sessions: p.sessions });
        break;
      }
      case 'session.updated': {
        const p = event.payload as { session: SessionSummary };
        this.broadcast({ type: 'session.updated', session: p.session });
        break;
      }
      case 'session.removed': {
        const p = event.payload as { sessionId: string };
        this.broadcast({ type: 'session.removed', sessionId: p.sessionId });
        break;
      }
      case 'node.status': {
        const p = event.payload as {
          nodeId: string;
          status: 'online' | 'offline';
          lastSeenAt: number;
        };
        this.broadcast({
          type: 'node.status',
          nodeId: p.nodeId,
          status: p.status,
          lastSeenAt: p.lastSeenAt,
        });
        break;
      }
      case 'timeline.append': {
        const p = event.payload as { sessionId: string; items: TimelineItem[] };
        for (const client of this.clients) {
          if (client.subscribedSessions.has(p.sessionId)) {
            this.sendEvent(client.ws, {
              type: 'timeline.append',
              sessionId: p.sessionId,
              items: p.items,
            });
          }
        }
        break;
      }
      case 'attention.alert': {
        const p = event.payload as {
          sessionId: string;
          nodeId: string;
          status: 'waiting_approval' | 'error' | 'idle';
          summary: string;
        };
        this.broadcast({
          type: 'attention.alert',
          sessionId: p.sessionId,
          nodeId: p.nodeId,
          status: p.status,
          summary: p.summary,
        });
        break;
      }
      case 'records.updated': {
        const p = event.payload as { nodeId: string };
        this.broadcast({ type: 'records.updated', nodeId: p.nodeId });
        break;
      }
      default:
        break;
    }
  }

  private broadcast(event: BrowserServerEvent): void {
    const serialized = JSON.stringify(event);
    for (const client of this.clients) {
      if (client.ws.readyState === client.ws.OPEN) {
        client.ws.send(serialized);
      }
    }
  }

  private sendEvent(ws: WebSocket, event: BrowserServerEvent): void {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(event));
    }
  }
}
