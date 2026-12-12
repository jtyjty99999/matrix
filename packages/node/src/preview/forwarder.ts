import { execFile } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import {
  BinaryFrameFlags,
  BinaryFrameKind,
  type BinaryFrameKindValue,
  type DiscoveredPort,
} from '@agent-hub/shared';

const execFileAsync = promisify(execFile);

export async function discoverListeningPorts(
  pidToSessionId?: ReadonlyMap<number, string>,
): Promise<DiscoveredPort[]> {
  try {
    const { stdout } = await execFileAsync(
      'lsof',
      ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'],
      { maxBuffer: 2 * 1024 * 1024 },
    );
    return parseLsofOutput(stdout, pidToSessionId);
  } catch {
    return [];
  }
}

export function parseLsofOutput(
  stdout: string,
  pidToSessionId?: ReadonlyMap<number, string>,
): DiscoveredPort[] {
  const ports = new Map<number, DiscoveredPort>();
  let currentPid = 0;
  let currentCommand = '';

  for (const line of stdout.split('\n')) {
    if (!line) {
      continue;
    }
    const prefix = line[0];
    const value = line.slice(1);
    if (prefix === 'p') {
      currentPid = Number.parseInt(value, 10) || 0;
    } else if (prefix === 'c') {
      currentCommand = value;
    } else if (prefix === 'n' && currentPid > 0) {
      const match = /^(127\.0\.0\.1|localhost|\[::1\]|\*):(\d+)$/.exec(value);
      if (!match) {
        continue;
      }
      const address = match[1] ?? '127.0.0.1';
      const port = Number.parseInt(match[2] ?? '0', 10);
      if (port < 1024 || port > 65535) {
        continue;
      }
      const sessionId = pidToSessionId?.get(currentPid);
      if (!ports.has(port) || sessionId) {
        ports.set(port, {
          port,
          address,
          pid: currentPid,
          processName: currentCommand || 'unknown',
          sessionId,
        });
      }
    }
  }

  return [...ports.values()].sort((a, b) => a.port - b.port);
}

export interface StreamMetaPayload {
  readonly ok: boolean;
  readonly status?: number;
  readonly headers?: Record<string, string | string[]>;
  readonly error?: string;
}

export interface ForwarderCallbacks {
  readonly onStreamMeta: (streamId: number, meta: StreamMetaPayload) => void;
  readonly onBinaryFrame: (
    kind: BinaryFrameKindValue,
    streamId: number,
    flags: number,
    payload: Uint8Array,
  ) => void;
  readonly onStreamClosed: (streamId: number, reason?: string) => void;
}

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
]);

export class LocalProxyForwarder {
  private readonly callbacks: ForwarderCallbacks;
  private readonly httpRequests = new Map<number, http.ClientRequest>();
  private readonly wsConnections = new Map<number, WebSocket>();
  private readonly wsPendingQueue = new Map<
    number,
    Array<{ readonly payload: Uint8Array; readonly isBinary: boolean }>
  >();
  private readonly maxChunkBytes = 32 * 1024;

  public constructor(callbacks: ForwarderCallbacks) {
    this.callbacks = callbacks;
  }

  public openHttp(options: {
    readonly streamId: number;
    readonly port: number;
    readonly method: string;
    readonly path: string;
    readonly headers: Record<string, string | string[]>;
  }): void {
    if (options.port < 1024 || options.port > 65535) {
      this.sendHttpError(options.streamId, 403, 'Port out of allowed range');
      return;
    }

    const cleanHeaders: Record<string, string | string[]> = {};
    for (const [key, val] of Object.entries(options.headers)) {
      const lower = key.toLowerCase();
      if (!HOP_BY_HOP_HEADERS.has(lower)) {
        cleanHeaders[lower] = val;
      }
    }
    cleanHeaders['host'] = `127.0.0.1:${options.port}`;

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path.startsWith('/') ? options.path : `/${options.path}`,
        headers: cleanHeaders,
        timeout: 30_000,
      },
      (res) => {
        const responseHeaders: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) {
            continue;
          }
          const lower = k.toLowerCase();
          if (HOP_BY_HOP_HEADERS.has(lower)) {
            continue;
          }
          responseHeaders[lower] = v;
        }

        this.callbacks.onStreamMeta(options.streamId, {
          ok: true,
          status: res.statusCode ?? 502,
          headers: responseHeaders,
        });

        res.on('data', (chunk: Buffer) => {
          for (let offset = 0; offset < chunk.length; offset += this.maxChunkBytes) {
            const slice = chunk.subarray(offset, offset + this.maxChunkBytes);
            this.callbacks.onBinaryFrame(
              BinaryFrameKind.PROXY_HTTP_RES,
              options.streamId,
              BinaryFrameFlags.NONE,
              new Uint8Array(slice),
            );
          }
        });

        res.on('end', () => {
          this.httpRequests.delete(options.streamId);
          this.callbacks.onBinaryFrame(
            BinaryFrameKind.PROXY_HTTP_RES,
            options.streamId,
            BinaryFrameFlags.FIN,
            new Uint8Array(0),
          );
          this.callbacks.onStreamClosed(options.streamId);
        });

        res.on('error', (err) => {
          this.httpRequests.delete(options.streamId);
          this.callbacks.onStreamClosed(options.streamId, err.message);
        });
      },
    );

    req.on('error', (err) => {
      this.httpRequests.delete(options.streamId);
      this.sendHttpError(options.streamId, 502, `Upstream error: ${err.message}`);
    });

    req.on('timeout', () => {
      req.destroy(new Error('Upstream timeout'));
    });

    this.httpRequests.set(options.streamId, req);
  }

  public writeHttpBody(streamId: number, payload: Uint8Array, isFin: boolean): void {
    const req = this.httpRequests.get(streamId);
    if (!req) {
      return;
    }
    if (payload.length > 0) {
      req.write(Buffer.from(payload));
    }
    if (isFin) {
      req.end();
    }
  }

  public openWebSocket(options: {
    readonly streamId: number;
    readonly port: number;
    readonly path: string;
    readonly protocols?: readonly string[];
  }): void {
    if (options.port < 1024 || options.port > 65535) {
      this.callbacks.onStreamClosed(options.streamId, 'Port out of allowed range');
      return;
    }

    const url = `ws://127.0.0.1:${options.port}${options.path.startsWith('/') ? options.path : `/${options.path}`}`;
    const ws = options.protocols?.length
      ? new WebSocket(url, [...options.protocols])
      : new WebSocket(url);

    this.wsConnections.set(options.streamId, ws);
    this.wsPendingQueue.set(options.streamId, []);

    ws.on('open', () => {
      this.callbacks.onStreamMeta(options.streamId, { ok: true, status: 101 });
      const pending = this.wsPendingQueue.get(options.streamId);
      this.wsPendingQueue.delete(options.streamId);
      if (pending) {
        for (const msg of pending) {
          if (ws.readyState !== WebSocket.OPEN) {
            break;
          }
          if (msg.isBinary) {
            ws.send(Buffer.from(msg.payload));
          } else {
            ws.send(Buffer.from(msg.payload).toString('utf8'));
          }
        }
      }
    });

    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      const buf = Buffer.isBuffer(data)
        ? data
        : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data);
      const flags = isBinary ? BinaryFrameFlags.WS_BINARY : BinaryFrameFlags.WS_TEXT;
      this.callbacks.onBinaryFrame(
        BinaryFrameKind.PROXY_WS_DATA,
        options.streamId,
        flags,
        new Uint8Array(buf),
      );
    });

    ws.on('close', () => {
      this.wsConnections.delete(options.streamId);
      this.wsPendingQueue.delete(options.streamId);
      this.callbacks.onStreamClosed(options.streamId, 'upstream ws closed');
    });

    ws.on('error', (err) => {
      this.wsConnections.delete(options.streamId);
      this.wsPendingQueue.delete(options.streamId);
      this.callbacks.onStreamClosed(options.streamId, err.message);
    });
  }

  public writeWebSocket(streamId: number, payload: Uint8Array, isBinary: boolean): void {
    const ws = this.wsConnections.get(streamId);
    if (!ws) {
      return;
    }
    if (ws.readyState === WebSocket.CONNECTING) {
      const queue = this.wsPendingQueue.get(streamId);
      if (queue && queue.length < 64) {
        queue.push({ payload: new Uint8Array(payload), isBinary });
      }
      return;
    }
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (isBinary) {
      ws.send(Buffer.from(payload));
    } else {
      ws.send(Buffer.from(payload).toString('utf8'));
    }
  }

  public closeStream(streamId: number): void {
    const req = this.httpRequests.get(streamId);
    if (req) {
      this.httpRequests.delete(streamId);
      req.destroy();
    }
    const ws = this.wsConnections.get(streamId);
    if (ws) {
      this.wsConnections.delete(streamId);
      ws.close();
    }
  }

  public closeAll(): void {
    for (const id of [...this.httpRequests.keys()]) {
      this.closeStream(id);
    }
    for (const id of [...this.wsConnections.keys()]) {
      this.closeStream(id);
    }
  }

  private sendHttpError(streamId: number, status: number, message: string): void {
    this.callbacks.onStreamMeta(streamId, {
      ok: false,
      status,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      error: message,
    });
    this.callbacks.onBinaryFrame(
      BinaryFrameKind.PROXY_HTTP_RES,
      streamId,
      BinaryFrameFlags.FIN,
      new Uint8Array(Buffer.from(message, 'utf8')),
    );
    this.callbacks.onStreamClosed(streamId, message);
  }
}
