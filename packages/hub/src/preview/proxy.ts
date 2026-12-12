import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { BinaryFrameFlags, BinaryFrameKind } from '@agent-hub/shared';
import type { NodeRegistry } from '../nodes/registry.js';
import { SESSION_COOKIE_NAME, type AuthService } from '../security/auth.js';

export function stripHubCookieHeader(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }
  const kept = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !part.startsWith(`${SESSION_COOKIE_NAME}=`));
  return kept.length > 0 ? kept.join('; ') : undefined;
}

export function registerPreviewProxyRoutes(
  app: FastifyInstance,
  auth: AuthService,
  registry: NodeRegistry,
): void {
  const handleHttpPreview = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const authCtx = auth.authenticateCookie(req.cookies?.[SESSION_COOKIE_NAME]);
    if (!authCtx) {
      await reply.code(401).send({ error: 'Authentication required' });
      return;
    }

    const params = req.params as { nodeId: string; port: string; '*'?: string };
    const port = Number.parseInt(params.port, 10);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      await reply.code(400).send({ error: 'Invalid preview port (must be 1024..65535)' });
      return;
    }

    let conn;
    try {
      conn = registry.getConnection(params.nodeId);
    } catch {
      await reply.code(502).send({ error: 'Target node is offline' });
      return;
    }

    const rawTail = params['*'] ?? '';
    const queryIdx = req.url.indexOf('?');
    const queryStr = queryIdx >= 0 ? req.url.slice(queryIdx) : '';
    const upstreamPath = `/${rawTail}${queryStr}`;

    const forwardHeaders: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) {
        continue;
      }
      const lower = k.toLowerCase();
      if (lower === 'authorization' || lower === 'host') {
        continue;
      }
      if (lower === 'cookie') {
        const cleaned = stripHubCookieHeader(Array.isArray(v) ? v.join('; ') : v);
        if (cleaned) {
          forwardHeaders['cookie'] = cleaned;
        }
        continue;
      }
      forwardHeaders[lower] = v;
    }

    const streamId = registry.allocateStreamId();
    reply.hijack();
    const rawRes = reply.raw;
    let headersSent = false;
    let finished = false;

    const finalize = (): void => {
      if (!finished) {
        finished = true;
        if (!rawRes.writableEnded) {
          rawRes.end();
        }
      }
    };

    conn.openStream(
      streamId,
      {
        kind: 'proxy.http',
        port,
        method: req.method,
        path: upstreamPath,
        headers: forwardHeaders,
      },
      {
        onMeta: (meta) => {
          if (headersSent || finished) {
            return;
          }
          headersSent = true;
          const outHeaders: Record<string, string | string[]> = {
            'x-content-type-options': 'nosniff',
            'content-security-policy': "frame-ancestors 'self'",
          };
          if (meta.headers) {
            for (const [hk, hv] of Object.entries(meta.headers)) {
              const lower = hk.toLowerCase();
              if (lower === 'set-cookie' || lower === 'x-frame-options') {
                continue;
              }
              if (lower === 'location' && typeof hv === 'string' && hv.startsWith('/')) {
                outHeaders['location'] = `/preview/${params.nodeId}/${port}${hv}`;
                continue;
              }
              outHeaders[lower] = hv;
            }
          }
          rawRes.writeHead(meta.status ?? (meta.ok ? 200 : 502), outHeaders);
        },
        onData: (_kind, flags, payload) => {
          if (finished) {
            return;
          }
          if (!headersSent) {
            headersSent = true;
            rawRes.writeHead(200, {
              'x-content-type-options': 'nosniff',
              'content-security-policy': "frame-ancestors 'self'",
            });
          }
          if (payload.length > 0) {
            rawRes.write(Buffer.from(payload));
          }
          if ((flags & BinaryFrameFlags.FIN) !== 0) {
            finalize();
          }
        },
        onClose: (reason) => {
          if (!headersSent && !finished) {
            headersSent = true;
            rawRes.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
            rawRes.write(reason ?? 'Preview stream closed');
          }
          finalize();
        },
      },
    );

    // Pipe incoming request body to the remote node
    const rawBody = await readRawBody(req);
    const chunkSize = 32 * 1024;
    if (rawBody.length === 0) {
      conn.sendBinaryFrame(
        BinaryFrameKind.PROXY_HTTP_REQ,
        streamId,
        BinaryFrameFlags.FIN,
        new Uint8Array(0),
      );
    } else {
      for (let offset = 0; offset < rawBody.length; offset += chunkSize) {
        const end = Math.min(offset + chunkSize, rawBody.length);
        const isLast = end === rawBody.length;
        conn.sendBinaryFrame(
          BinaryFrameKind.PROXY_HTTP_REQ,
          streamId,
          isLast ? BinaryFrameFlags.FIN : BinaryFrameFlags.NONE,
          new Uint8Array(rawBody.subarray(offset, end)),
        );
      }
    }

    rawRes.on('close', () => {
      if (!finished && !rawRes.writableFinished) {
        conn.closeStream(streamId, 'client_aborted');
      }
    });
  };

  // Support WebSocket upgrades on GET /preview/:nodeId/:port/* (for Vite HMR / dev servers)
  app.route({
    method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
    url: '/preview/:nodeId/:port',
    handler: handleHttpPreview,
  });

  app.route({
    method: ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
    url: '/preview/:nodeId/:port/*',
    handler: handleHttpPreview,
  });

  app.route({
    method: 'GET',
    url: '/preview/:nodeId/:port/*',
    handler: handleHttpPreview,
    wsHandler: (socket: WebSocket, req: FastifyRequest) => {
      const authCtx = auth.authenticateCookie(req.cookies?.[SESSION_COOKIE_NAME]);
      if (!authCtx) {
        socket.close(1008, 'Unauthorized');
        return;
      }
      const params = req.params as { nodeId: string; port: string; '*'?: string };
      const port = Number.parseInt(params.port, 10);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        socket.close(1008, 'Invalid port');
        return;
      }
      let conn;
      try {
        conn = registry.getConnection(params.nodeId);
      } catch {
        socket.close(1011, 'Node offline');
        return;
      }

      const queryIdx = req.url.indexOf('?');
      const queryStr = queryIdx >= 0 ? req.url.slice(queryIdx) : '';
      const upstreamPath = `/${params['*'] ?? ''}${queryStr}`;
      const streamId = registry.allocateStreamId();
      let closed = false;

      conn.openStream(
        streamId,
        {
          kind: 'proxy.ws',
          port,
          path: upstreamPath,
          headers: {},
        },
        {
          onData: (_kind, flags, payload) => {
            if (closed || socket.readyState !== socket.OPEN) {
              return;
            }
            const isBinary = (flags & BinaryFrameFlags.WS_BINARY) !== 0;
            if (isBinary) {
              socket.send(Buffer.from(payload), { binary: true });
            } else {
              socket.send(Buffer.from(payload).toString('utf8'));
            }
          },
          onClose: (reason) => {
            if (!closed) {
              closed = true;
              if (socket.readyState === socket.OPEN) {
                socket.close(1000, reason ?? 'upstream_closed');
              }
            }
          },
        },
      );

      socket.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
        if (closed) {
          return;
        }
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        conn.sendBinaryFrame(
          BinaryFrameKind.PROXY_WS_DATA,
          streamId,
          isBinary ? BinaryFrameFlags.WS_BINARY : BinaryFrameFlags.WS_TEXT,
          new Uint8Array(buf),
        );
      });

      socket.on('close', () => {
        if (!closed) {
          closed = true;
          conn.closeStream(streamId, 'browser_ws_closed');
        }
      });
    },
  });
}

async function readRawBody(req: FastifyRequest): Promise<Buffer> {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return Buffer.alloc(0);
  }
  if (Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body === 'string') {
    return Buffer.from(req.body, 'utf8');
  }
  if (req.body !== undefined && req.body !== null) {
    return Buffer.from(JSON.stringify(req.body), 'utf8');
  }
  return Buffer.alloc(0);
}
