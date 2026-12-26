import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import type { NodeRuntime, StreamCtrlPayload, StreamMetaPayload } from '@agent-hub/node';
import {
  AppError,
  decodeBinaryFrame,
  encodeBinaryFrame,
  NodeWireMessageSchema,
  toErrorMessage,
  type BinaryFrameKindValue,
  type DiscoveredPort,
  type NodeEvent,
  type NodeSummary,
  type NodeWireMessage,
  type SessionBackendKind,
  type SessionSummary,
  type StreamOpenParams,
  type TimelineItem,
} from '@agent-hub/shared';
import type { HubDatabase, NodeRecord } from '../db/database.js';
import type { HubEventBus } from '../events/event-bus.js';
import type { TerminalLedgerService } from '../records/ledger.js';
import { sha256Hex, timingSafeEqualStr } from '../security/auth.js';
import { TimelineCache, type TimelineSlice } from './timeline-cache.js';

export interface StreamConsumer {
  onMeta?(meta: StreamMetaPayload): void;
  onData(kind: BinaryFrameKindValue, flags: number, payload: Uint8Array): void;
  onClose(reason?: string): void;
}

export interface NodeConnection {
  readonly nodeId: string;
  callRpc<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T>;
  openStream(streamId: number, params: StreamOpenParams, consumer: StreamConsumer): void;
  sendStreamCtrl(streamId: number, ctrl: StreamCtrlPayload): void;
  sendBinaryFrame(
    kind: BinaryFrameKindValue,
    streamId: number,
    flags: number,
    payload: Uint8Array,
  ): void;
  closeStream(streamId: number, reason?: string): void;
  disconnect(): void;
}

class InProcessNodeConnection implements NodeConnection {
  public readonly nodeId: string;
  private readonly runtime: NodeRuntime;
  private readonly consumers = new Map<number, StreamConsumer>();

  public constructor(
    runtime: NodeRuntime,
    onEvent: (nodeId: string, event: NodeEvent) => void,
  ) {
    this.nodeId = runtime.nodeId;
    this.runtime = runtime;
    this.runtime.attachSink({
      emitEvent: (event) => onEvent(this.nodeId, event),
      sendStreamMeta: (streamId, meta) => {
        this.consumers.get(streamId)?.onMeta?.(meta);
      },
      sendStreamCtrl: (streamId, ctrl) => {
        if (ctrl.action === 'close') {
          const consumer = this.consumers.get(streamId);
          this.consumers.delete(streamId);
          consumer?.onClose(ctrl.reason);
        }
      },
      sendBinaryFrame: (kind, streamId, flags, payload) => {
        this.consumers.get(streamId)?.onData(kind, flags, payload);
      },
    });
  }

  public async callRpc<T = unknown>(method: string, params: unknown): Promise<T> {
    return (await this.runtime.handleRpc(method, params)) as T;
  }

  public openStream(streamId: number, params: StreamOpenParams, consumer: StreamConsumer): void {
    this.consumers.set(streamId, consumer);
    try {
      this.runtime.openStream(streamId, params);
    } catch (err) {
      this.consumers.delete(streamId);
      consumer.onClose(toErrorMessage(err));
    }
  }

  public sendStreamCtrl(streamId: number, ctrl: StreamCtrlPayload): void {
    if (ctrl.action === 'close') {
      this.consumers.delete(streamId);
    }
    this.runtime.handleStreamCtrl(streamId, ctrl);
  }

  public sendBinaryFrame(
    kind: BinaryFrameKindValue,
    streamId: number,
    flags: number,
    payload: Uint8Array,
  ): void {
    this.runtime.handleBinaryFrame(kind, streamId, flags, payload);
  }

  public closeStream(streamId: number, reason?: string): void {
    this.consumers.delete(streamId);
    this.runtime.handleStreamCtrl(streamId, { action: 'close', reason });
  }

  public disconnect(): void {
    for (const [streamId, consumer] of this.consumers.entries()) {
      this.runtime.handleStreamCtrl(streamId, { action: 'close', reason: 'node_disconnected' });
      consumer.onClose('node_disconnected');
    }
    this.consumers.clear();
  }
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
}

class WsNodeConnection implements NodeConnection {
  public readonly nodeId: string;
  private readonly ws: WebSocket;
  private readonly pendingRpcs = new Map<string, PendingRpc>();
  private readonly consumers = new Map<number, StreamConsumer>();
  private readonly onEvent: (nodeId: string, event: NodeEvent) => void;
  private readonly onHello: (
    nodeId: string,
    info: {
      readonly hostname: string;
      readonly os: string;
      readonly capabilities: readonly string[];
    },
  ) => void;
  private readonly onClose: (nodeId: string) => void;

  public constructor(options: {
    readonly nodeId: string;
    readonly ws: WebSocket;
    readonly onEvent: (nodeId: string, event: NodeEvent) => void;
    readonly onHello: (
      nodeId: string,
      info: {
        readonly hostname: string;
        readonly os: string;
        readonly capabilities: readonly string[];
      },
    ) => void;
    readonly onClose: (nodeId: string) => void;
  }) {
    this.nodeId = options.nodeId;
    this.ws = options.ws;
    this.onEvent = options.onEvent;
    this.onHello = options.onHello;
    this.onClose = options.onClose;

    this.ws.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        try {
          const frame = decodeBinaryFrame(new Uint8Array(buf));
          this.consumers.get(frame.streamId)?.onData(frame.kind, frame.flags, frame.payload);
        } catch {
          // Ignore malformed frame
        }
        return;
      }

      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');
      this.handleTextMessage(text);
    });

    this.ws.on('close', () => {
      this.failAll('node_disconnected');
      this.onClose(this.nodeId);
    });

    this.ws.on('error', () => {
      // close event handles cleanup
    });
  }

  public callRpc<T = unknown>(method: string, params: unknown, timeoutMs = 15_000): Promise<T> {
    if (this.ws.readyState !== this.ws.OPEN) {
      return Promise.reject(new AppError('NODE_OFFLINE', `Node ${this.nodeId} is offline`));
    }
    const id = `rpc_${crypto.randomBytes(6).toString('hex')}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(new AppError('NODE_OFFLINE', `RPC ${method} timed out on node ${this.nodeId}`));
      }, timeoutMs);
      this.pendingRpcs.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      this.sendJson({ type: 'rpc.req', id, method, params });
    });
  }

  public openStream(streamId: number, params: StreamOpenParams, consumer: StreamConsumer): void {
    if (this.ws.readyState !== this.ws.OPEN) {
      consumer.onClose('node_offline');
      return;
    }
    this.consumers.set(streamId, consumer);
    this.sendJson({ type: 'stream.open', streamId, params });
  }

  public sendStreamCtrl(streamId: number, ctrl: StreamCtrlPayload): void {
    if (ctrl.action === 'close') {
      this.consumers.delete(streamId);
    }
    this.sendJson({
      type: 'stream.ctrl',
      streamId,
      action: ctrl.action,
      cols: ctrl.cols,
      rows: ctrl.rows,
      code: ctrl.code,
      reason: ctrl.reason,
    });
  }

  public sendBinaryFrame(
    kind: BinaryFrameKindValue,
    streamId: number,
    flags: number,
    payload: Uint8Array,
  ): void {
    if (this.ws.readyState === this.ws.OPEN) {
      this.ws.send(encodeBinaryFrame({ kind, streamId, flags, payload }), { binary: true });
    }
  }

  public closeStream(streamId: number, reason?: string): void {
    this.consumers.delete(streamId);
    this.sendJson({ type: 'stream.ctrl', streamId, action: 'close', reason });
  }

  public disconnect(): void {
    this.failAll('hub_shutdown');
    this.ws.close();
  }

  private handleTextMessage(text: string): void {
    let msg: NodeWireMessage;
    try {
      msg = NodeWireMessageSchema.parse(JSON.parse(text));
    } catch {
      return;
    }

    switch (msg.type) {
      case 'hello':
        this.onHello(this.nodeId, {
          hostname: msg.hostname,
          os: msg.os,
          capabilities: msg.capabilities,
        });
        break;
      case 'ping':
        this.sendJson({ type: 'pong', ts: msg.ts });
        break;
      case 'rpc.res': {
        const pending = this.pendingRpcs.get(msg.id);
        if (!pending) {
          return;
        }
        this.pendingRpcs.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.ok) {
          pending.resolve(msg.result);
        } else {
          pending.reject(
            new AppError('INTERNAL_ERROR', msg.error?.message ?? 'Remote node RPC failed'),
          );
        }
        break;
      }
      case 'event.push':
        this.onEvent(this.nodeId, msg.event);
        break;
      case 'stream.meta':
        this.consumers.get(msg.streamId)?.onMeta?.({
          ok: msg.ok,
          status: msg.status,
          headers: msg.headers,
          error: msg.error,
        });
        break;
      case 'stream.ctrl':
        if (msg.action === 'close') {
          const consumer = this.consumers.get(msg.streamId);
          this.consumers.delete(msg.streamId);
          consumer?.onClose(msg.reason);
        }
        break;
      default:
        break;
    }
  }

  private failAll(reason: string): void {
    for (const [id, pending] of this.pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new AppError('NODE_OFFLINE', reason));
      this.pendingRpcs.delete(id);
    }
    for (const [streamId, consumer] of this.consumers.entries()) {
      consumer.onClose(reason);
      this.consumers.delete(streamId);
    }
  }

  private sendJson(msg: NodeWireMessage): void {
    if (this.ws.readyState === this.ws.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }
}

export class NodeRegistry {
  private readonly db: HubDatabase;
  private readonly eventBus: HubEventBus;
  private readonly ledger: TerminalLedgerService | null;
  private readonly connections = new Map<string, NodeConnection>();
  private readonly portsByNode = new Map<string, DiscoveredPort[]>();
  private readonly backendsByNode = new Map<string, SessionBackendKind[]>();
  private readonly timelineCache = new TimelineCache();
  private nextStreamId = 1;

  public constructor(db: HubDatabase, eventBus: HubEventBus, ledger?: TerminalLedgerService) {
    this.db = db;
    this.eventBus = eventBus;
    this.ledger = ledger ?? null;
  }

  public allocateStreamId(): number {
    const id = this.nextStreamId;
    this.nextStreamId = this.nextStreamId >= 0x7fffffff ? 1 : this.nextStreamId + 1;
    return id;
  }

  public registerLocalNode(runtime: NodeRuntime): NodeSummary {
    const now = Date.now();
    this.db.upsertNode({
      id: runtime.nodeId,
      name: runtime.nodeName,
      kind: 'local',
      tokenHash: null,
      hostname: runtime.nodeName,
      os: process.platform,
      status: 'online',
      lastSeenAt: now,
      createdAt: now,
    });
    const conn = new InProcessNodeConnection(runtime, (nodeId, ev) =>
      this.handleNodeEvent(nodeId, ev),
    );
    this.connections.set(runtime.nodeId, conn);
    this.backendsByNode.set(runtime.nodeId, runtime.getAvailableBackends());
    this.eventBus.publish({
      topic: 'node.status',
      nodeId: runtime.nodeId,
      payload: { nodeId: runtime.nodeId, status: 'online', lastSeenAt: now },
    });
    return this.toNodeSummary(this.db.findNodeById(runtime.nodeId)!);
  }

  public createRemoteNodePairing(name: string): { readonly node: NodeSummary; readonly token: string } {
    const now = Date.now();
    const id = `node_${crypto.randomBytes(6).toString('hex')}`;
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const record: NodeRecord = {
      id,
      name,
      kind: 'remote',
      tokenHash: sha256Hex(rawToken),
      hostname: null,
      os: null,
      status: 'offline',
      lastSeenAt: null,
      createdAt: now,
    };
    this.db.upsertNode(record);
    return { node: this.toNodeSummary(record), token: rawToken };
  }

  public rotateRemoteNodeToken(nodeId: string): {
    readonly node: NodeSummary;
    readonly token: string;
  } {
    const existing = this.db.findNodeById(nodeId);
    if (!existing) {
      throw new AppError('NOT_FOUND', `Node ${nodeId} not found`);
    }
    if (existing.kind !== 'remote') {
      throw new AppError('BAD_REQUEST', 'Only remote nodes support pairing tokens');
    }
    const prev = this.connections.get(nodeId);
    if (prev) {
      prev.disconnect();
      this.connections.delete(nodeId);
    }
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const updated: NodeRecord = {
      ...existing,
      tokenHash: sha256Hex(rawToken),
      status: 'offline',
    };
    this.db.upsertNode(updated);
    return { node: this.toNodeSummary(updated), token: rawToken };
  }

  public authenticateNodeBearer(authHeader: string | undefined): NodeRecord | null {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null;
    }
    const creds = authHeader.slice('Bearer '.length).trim();
    const sepIdx = creds.indexOf(':');
    if (sepIdx <= 0) {
      return null;
    }
    const nodeId = creds.slice(0, sepIdx);
    const rawToken = creds.slice(sepIdx + 1);
    const record = this.db.findNodeById(nodeId);
    if (!record || !record.tokenHash) {
      return null;
    }
    if (!timingSafeEqualStr(record.tokenHash, sha256Hex(rawToken))) {
      return null;
    }
    return record;
  }

  public attachRemoteWs(nodeId: string, ws: WebSocket): void {
    const prev = this.connections.get(nodeId);
    if (prev) {
      prev.disconnect();
    }
    this.timelineCache.evictNode(nodeId);
    const now = Date.now();
    this.db.setNodeStatus(nodeId, 'online', now);
    const conn = new WsNodeConnection({
      nodeId,
      ws,
      onEvent: (id, ev) => this.handleNodeEvent(id, ev),
      onHello: (id, info) => {
        const ts = Date.now();
        const detected: SessionBackendKind[] = [];
        if (info.capabilities.includes('rex')) {
          detected.push('rex');
        }
        if (info.capabilities.includes('tmux') || detected.length === 0) {
          detected.push('tmux');
        }
        this.backendsByNode.set(id, detected);
        this.db.setNodeStatus(id, 'online', ts, info.hostname, info.os);
        this.eventBus.publish({
          topic: 'node.status',
          nodeId: id,
          payload: { nodeId: id, status: 'online', lastSeenAt: ts },
        });
      },
      onClose: (id) => {
        if (this.connections.get(id) === conn) {
          this.connections.delete(id);
          this.timelineCache.evictNode(id);
          const ts = Date.now();
          this.db.setNodeStatus(id, 'offline', ts);
          this.db.markNodeSessionsOffline(id, ts);
          this.ledger?.markNodeDisconnected(id, ts);
          this.eventBus.publish({
            topic: 'node.status',
            nodeId: id,
            payload: { nodeId: id, status: 'offline', lastSeenAt: ts },
          });
        }
      },
    });
    this.connections.set(nodeId, conn);
    this.eventBus.publish({
      topic: 'node.status',
      nodeId,
      payload: { nodeId, status: 'online', lastSeenAt: now },
    });
  }

  public async getSessionTimeline(
    sessionId: string,
    nodeId: string,
    limit = 200,
  ): Promise<TimelineSlice> {
    const conn = this.getConnection(nodeId);
    return this.timelineCache.getOrFetch(sessionId, nodeId, limit, (fetchLimit) =>
      conn.callRpc<{ readonly items: readonly TimelineItem[] }>('sessions.timeline', {
        sessionId,
        limit: fetchLimit,
      }),
    );
  }

  public getConnection(nodeId: string): NodeConnection {
    const conn = this.connections.get(nodeId);
    if (!conn) {
      throw new AppError('NODE_OFFLINE', `Node ${nodeId} is not connected`);
    }
    return conn;
  }

  public listNodes(): NodeSummary[] {
    return this.db.listNodes().map((n) => this.toNodeSummary(n));
  }

  public getNodePorts(nodeId: string): DiscoveredPort[] {
    return [...(this.portsByNode.get(nodeId) ?? [])];
  }

  public deleteNode(nodeId: string): boolean {
    const conn = this.connections.get(nodeId);
    if (conn) {
      conn.disconnect();
      this.connections.delete(nodeId);
    }
    this.portsByNode.delete(nodeId);
    return this.db.deleteNode(nodeId);
  }

  public disconnectAll(): void {
    for (const conn of this.connections.values()) {
      conn.disconnect();
    }
    this.connections.clear();
  }

  private handleNodeEvent(nodeId: string, event: NodeEvent): void {
    const now = Date.now();
    this.db.setNodeStatus(nodeId, 'online', now);

    switch (event.kind) {
      case 'sessions.snapshot': {
        const synced = this.ledger
          ? this.ledger.syncFromSnapshot(nodeId, event.sessions, now)
          : event.sessions;
        for (const s of synced) {
          this.db.upsertSession(s);
        }
        const removed = this.db.pruneMissingNodeSessions(
          nodeId,
          synced.map((s) => s.id),
        );
        for (const removedId of removed) {
          this.eventBus.publish({
            topic: 'session.removed',
            nodeId,
            sessionId: removedId,
            payload: { sessionId: removedId },
          });
        }
        this.eventBus.publish({
          topic: 'roster.updated',
          nodeId,
          payload: { nodeId, sessions: this.db.listSessions(nodeId) },
          persist: false,
        });
        break;
      }

      case 'session.updated': {
        const prev = this.db.findSessionById(event.session.id);
        const enriched = this.ledger
          ? this.ledger.syncFromSessionUpdated(event.session, now)
          : event.session;
        this.db.upsertSession(enriched);
        const persisted = this.db.findSessionById(enriched.id) ?? enriched;
        this.eventBus.publish({
          topic: 'session.updated',
          nodeId,
          sessionId: persisted.id,
          payload: { session: persisted },
          persist: prev?.status !== persisted.status,
        });
        if (
          persisted.needsAttention &&
          (!prev || !prev.needsAttention || prev.status !== persisted.status) &&
          (persisted.status === 'waiting_approval' ||
            persisted.status === 'error' ||
            persisted.status === 'idle')
        ) {
          this.eventBus.publish({
            topic: 'attention.alert',
            nodeId,
            sessionId: persisted.id,
            payload: {
              sessionId: persisted.id,
              nodeId,
              status: persisted.status,
              summary:
                persisted.meta.lastSnippet ??
                `${persisted.displayName ?? persisted.tmuxName} is ${persisted.status}`,
            },
          });
        }
        break;
      }

      case 'session.removed':
        this.timelineCache.evictSession(event.sessionId);
        this.db.deleteSession(event.sessionId);
        this.ledger?.markSessionRemoved(nodeId, event.sessionId, now);
        this.eventBus.publish({
          topic: 'session.removed',
          nodeId,
          sessionId: event.sessionId,
          payload: { sessionId: event.sessionId },
        });
        break;

      case 'timeline.append':
        this.timelineCache.append(event.sessionId, nodeId, event.items);
        this.eventBus.publish({
          topic: 'timeline.append',
          nodeId,
          sessionId: event.sessionId,
          payload: { sessionId: event.sessionId, items: event.items },
          persist: false,
        });
        break;

      case 'ports.updated':
        this.portsByNode.set(nodeId, event.ports);
        this.ledger?.syncNodePorts(nodeId, event.ports, now);
        this.eventBus.publish({
          topic: 'ports.updated',
          nodeId,
          payload: { nodeId, ports: event.ports },
          persist: false,
        });
        break;

      case 'command.recorded':
        this.ledger?.recordCommand(nodeId, event.sessionId, event.recordId, event.entry, now);
        break;
    }
  }

  private toNodeSummary(record: NodeRecord): NodeSummary {
    const backends = this.backendsByNode.get(record.id);
    return {
      id: record.id,
      name: record.name,
      kind: record.kind,
      hostname: record.hostname,
      os: record.os,
      status: this.connections.has(record.id) ? 'online' : 'offline',
      ...(backends ? { backends } : {}),
      lastSeenAt: record.lastSeenAt,
      createdAt: record.createdAt,
    };
  }
}

export function normalizeSessionForHub(session: SessionSummary): SessionSummary {
  return session;
}
