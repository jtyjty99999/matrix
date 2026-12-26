import os from 'node:os';
import { WebSocket } from 'ws';
import {
  decodeBinaryFrame,
  encodeBinaryFrame,
  NodeWireMessageSchema,
  toErrorMessage,
  type BinaryFrameKindValue,
  type NodeEvent,
  type NodeWireMessage,
} from '@agent-hub/shared';
import type { StreamMetaPayload } from '../preview/forwarder.js';
import type { NodeRuntime, StreamCtrlPayload } from '../runtime.js';

export interface WsNodeClientOptions {
  readonly hubWsUrl: string;
  readonly nodeId: string;
  readonly token: string;
  readonly runtime: NodeRuntime;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  readonly onConnected?: () => void;
  readonly onDisconnected?: (reason: string) => void;
}

export class WsNodeClient {
  private readonly options: WsNodeClientOptions;
  private ws: WebSocket | null = null;
  private stopped = false;
  private seq = 0;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;

  public constructor(options: WsNodeClientOptions) {
    this.options = options;
    options.runtime.attachSink({
      emitEvent: (event: NodeEvent) => {
        this.seq += 1;
        this.sendJson({ type: 'event.push', seq: this.seq, event });
      },
      sendStreamMeta: (streamId: number, meta: StreamMetaPayload) =>
        this.sendJson({
          type: 'stream.meta',
          streamId,
          ok: meta.ok,
          status: meta.status,
          headers: meta.headers,
          error: meta.error,
        }),
      sendStreamCtrl: (streamId: number, ctrl: StreamCtrlPayload) =>
        this.sendJson({
          type: 'stream.ctrl',
          streamId,
          action: ctrl.action,
          cols: ctrl.cols,
          rows: ctrl.rows,
          code: ctrl.code,
          reason: ctrl.reason,
        }),
      sendBinaryFrame: (
        kind: BinaryFrameKindValue,
        streamId: number,
        flags: number,
        payload: Uint8Array,
      ) => this.sendBinary(encodeBinaryFrame({ kind, streamId, flags, payload })),
    });
  }

  public start(): void {
    this.stopped = false;
    this.connect();
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private connect(): void {
    if (this.stopped) {
      return;
    }
    const ws = new WebSocket(this.options.hubWsUrl, {
      headers: {
        authorization: `Bearer ${this.options.nodeId}:${this.options.token}`,
      },
      perMessageDeflate: {
        threshold: 1024,
      },
    });
    this.ws = ws;

    ws.on('open', () => {
      void this.onSocketOpen();
    });

    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        try {
          const frame = decodeBinaryFrame(new Uint8Array(buf));
          this.options.runtime.handleBinaryFrame(
            frame.kind,
            frame.streamId,
            frame.flags,
            frame.payload,
          );
        } catch {
          // Ignore malformed binary frame
        }
        return;
      }

      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');
      void this.handleTextMessage(text);
    });

    ws.on('close', (_code, reasonBuf) => {
      this.cleanupSocket();
      this.options.onDisconnected?.(reasonBuf.toString('utf8') || 'closed');
      this.scheduleReconnect();
    });

    ws.on('error', () => {
      // Close event handles cleanup & reconnect
    });
  }

  private async onSocketOpen(): Promise<void> {
    this.reconnectAttempts = 0;
    const tmuxVersion = await this.options.runtime.getTmuxVersion();
    const backends = this.options.runtime.getAvailableBackends();
    this.sendJson({
      type: 'hello',
      nodeId: this.options.nodeId,
      hostname: os.hostname(),
      os: process.platform,
      arch: process.arch,
      tmuxVersion,
      capabilities: [...backends, 'pty', 'claude', 'dsh', 'codex', 'proxy'],
    });
    this.seq += 1;
    this.sendJson({
      type: 'event.push',
      seq: this.seq,
      event: {
        kind: 'sessions.snapshot',
        sessions: this.options.runtime.getSessions(),
      },
    });
    this.seq += 1;
    this.sendJson({
      type: 'event.push',
      seq: this.seq,
      event: {
        kind: 'ports.updated',
        ports: this.options.runtime.getDiscoveredPorts(),
      },
    });
    this.startHeartbeat();
    this.options.onConnected?.();
  }

  private async handleTextMessage(text: string): Promise<void> {
    let parsed: NodeWireMessage;
    try {
      parsed = NodeWireMessageSchema.parse(JSON.parse(text));
    } catch {
      return;
    }

    switch (parsed.type) {
      case 'ping':
        this.sendJson({ type: 'pong', ts: parsed.ts });
        break;
      case 'rpc.req':
        try {
          const result = await this.options.runtime.handleRpc(parsed.method, parsed.params);
          this.sendJson({ type: 'rpc.res', id: parsed.id, ok: true, result });
        } catch (err) {
          this.sendJson({
            type: 'rpc.res',
            id: parsed.id,
            ok: false,
            error: {
              code: 'INTERNAL_ERROR',
              message: toErrorMessage(err),
            },
          });
        }
        break;
      case 'stream.open':
        try {
          this.options.runtime.openStream(parsed.streamId, parsed.params);
        } catch (err) {
          this.sendJson({
            type: 'stream.ctrl',
            streamId: parsed.streamId,
            action: 'close',
            reason: toErrorMessage(err),
          });
        }
        break;
      case 'stream.ctrl':
        this.options.runtime.handleStreamCtrl(parsed.streamId, {
          action: parsed.action,
          cols: parsed.cols,
          rows: parsed.rows,
          code: parsed.code,
          reason: parsed.reason,
        });
        break;
      default:
        break;
    }
  }

  private startHeartbeat(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
    }
    this.pingTimer = setInterval(() => {
      this.sendJson({ type: 'ping', ts: Date.now() });
    }, 15_000);
    this.pingTimer.unref?.();
  }

  private cleanupSocket(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.ws = null;
  }

  private scheduleReconnect(): void {
    if (this.stopped) {
      return;
    }
    const base = this.options.reconnectBaseMs ?? 500;
    const max = this.options.reconnectMaxMs ?? 30_000;
    const exp = Math.min(max, base * 2 ** Math.min(this.reconnectAttempts, 8));
    const jitter = Math.floor(Math.random() * Math.min(500, exp * 0.25));
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, exp + jitter);
    this.reconnectTimer.unref?.();
  }

  private sendJson(msg: NodeWireMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private sendBinary(frame: Uint8Array): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(frame, { binary: true });
    }
  }
}
