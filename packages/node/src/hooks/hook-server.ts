import crypto from 'node:crypto';
import http from 'node:http';
import { z } from 'zod';

const ClaudeHookPayloadSchema = z
  .object({
    hook_event_name: z.string().min(1),
    session_id: z.string().optional(),
    cwd: z.string().optional(),
    tool_name: z.string().optional(),
    tool_input: z.unknown().optional(),
    message: z.string().optional(),
    notification_type: z.string().optional(),
    error: z.string().optional(),
  })
  .passthrough();

export type ClaudeHookPayload = z.infer<typeof ClaudeHookPayloadSchema>;

const CodexHookPayloadSchema = z
  .object({
    hook_event_name: z.string().optional(),
    event_name: z.string().optional(),
    event: z.string().optional(),
    type: z.string().optional(),
    session_id: z.string().optional(),
    thread_id: z.string().optional(),
    cwd: z.string().optional(),
    tool_name: z.string().optional(),
    tool_input: z.unknown().optional(),
    message: z.string().optional(),
    reason: z.string().optional(),
    error: z.string().optional(),
    notification_type: z.string().optional(),
  })
  .passthrough();

export type CodexHookPayload = z.infer<typeof CodexHookPayloadSchema>;

export interface CodexHookCallbackPayload {
  readonly source: 'codex';
  readonly hubSessionId: string | null;
  readonly externalSessionId: string | null;
  readonly cwd: string | null;
  readonly eventName: string;
  readonly payload: CodexHookPayload;
  readonly ts: number;
}

const ShellHookPayloadSchema = z.object({
  command: z.string().min(1).max(2048),
  cwd: z.string().max(1024).optional(),
  sessionId: z.string().max(128).optional(),
  recordId: z.string().max(128).optional(),
  paneId: z.string().max(64).optional(),
});

export interface HookEventCallbackPayload {
  readonly source: 'claude';
  readonly hubSessionId: string | null;
  readonly externalSessionId: string | null;
  readonly cwd: string | null;
  readonly eventName: string;
  readonly payload: ClaudeHookPayload;
  readonly ts: number;
}

export interface ShellHookCallbackPayload {
  readonly source: 'shell';
  readonly hubSessionId: string | null;
  readonly recordId: string | null;
  readonly paneId: string | null;
  readonly command: string;
  readonly cwd: string | null;
  readonly ts: number;
}

export class LocalHookServer {
  private readonly secret: string;
  private readonly onHook: (event: HookEventCallbackPayload) => void;
  private readonly onShellHook?: (event: ShellHookCallbackPayload) => void;
  private readonly onCodexHook?: (event: CodexHookCallbackPayload) => void;
  private server: http.Server | null = null;
  private boundPort = 0;

  public constructor(options: {
    readonly secret?: string;
    readonly onHook: (event: HookEventCallbackPayload) => void;
    readonly onShellHook?: (event: ShellHookCallbackPayload) => void;
    readonly onCodexHook?: (event: CodexHookCallbackPayload) => void;
  }) {
    this.secret = options.secret ?? crypto.randomBytes(24).toString('hex');
    this.onHook = options.onHook;
    this.onShellHook = options.onShellHook;
    this.onCodexHook = options.onCodexHook;
  }

  public getSecret(): string {
    return this.secret;
  }

  public getPort(): number {
    return this.boundPort;
  }

  public getHookUrl(): string {
    return `http://127.0.0.1:${this.boundPort}/hooks/claude`;
  }

  public getShellHookUrl(): string {
    return `http://127.0.0.1:${this.boundPort}/hooks/shell`;
  }

  public getCodexHookUrl(): string {
    return `http://127.0.0.1:${this.boundPort}/hooks/codex`;
  }

  public async start(port = 0): Promise<number> {
    if (this.server) {
      return this.boundPort;
    }
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, '127.0.0.1', () => {
        const addr = this.server!.address();
        this.boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve();
      });
    });
    return this.boundPort;
  }

  public async stop(): Promise<void> {
    if (!this.server) {
      return;
    }
    const srv = this.server;
    this.server = null;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const isClaudeHook = req.method === 'POST' && Boolean(req.url?.startsWith('/hooks/claude'));
    const isShellHook = req.method === 'POST' && Boolean(req.url?.startsWith('/hooks/shell'));
    const isCodexHook = req.method === 'POST' && Boolean(req.url?.startsWith('/hooks/codex'));
    if (!isClaudeHook && !isShellHook && !isCodexHook) {
      res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    const providedSecret = req.headers['x-agent-hook-secret'];
    if (typeof providedSecret !== 'string' || !safeEqual(providedSecret, this.secret)) {
      res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    const body = await readBody(req, 256 * 1024);
    if (body === null) {
      res.writeHead(413, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Payload too large' }));
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(body);
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid JSON' }));
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const hubSessionId =
      url.searchParams.get('sessionId') ??
      (typeof req.headers['x-agent-session-id'] === 'string'
        ? req.headers['x-agent-session-id']
        : null);

    if (isShellHook) {
      const parsedShell = ShellHookPayloadSchema.safeParse(parsedJson);
      if (!parsedShell.success) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid shell hook payload' }));
        return;
      }
      this.onShellHook?.({
        source: 'shell',
        hubSessionId: parsedShell.data.sessionId ?? hubSessionId,
        recordId: parsedShell.data.recordId ?? url.searchParams.get('recordId'),
        paneId: parsedShell.data.paneId ?? null,
        command: parsedShell.data.command,
        cwd: parsedShell.data.cwd ?? null,
        ts: Date.now(),
      });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }

    if (isCodexHook) {
      const parsedCodex = CodexHookPayloadSchema.safeParse(parsedJson);
      if (!parsedCodex.success) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid codex hook payload' }));
        return;
      }
      const data = parsedCodex.data;
      const eventName =
        data.hook_event_name ?? data.event_name ?? data.event ?? data.type ?? 'Unknown';
      this.onCodexHook?.({
        source: 'codex',
        hubSessionId,
        externalSessionId: data.session_id ?? data.thread_id ?? null,
        cwd: data.cwd ?? null,
        eventName,
        payload: data,
        ts: Date.now(),
      });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }

    const result = ClaudeHookPayloadSchema.safeParse(parsedJson);
    if (!result.success) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid hook payload' }));
      return;
    }

    this.onHook({
      source: 'claude',
      hubSessionId,
      externalSessionId: result.data.session_id ?? null,
      cwd: result.data.cwd ?? null,
      eventName: result.data.hook_event_name,
      payload: result.data,
      ts: Date.now(),
    });

    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
  }
}

function readBody(req: http.IncomingMessage, maxBytes: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}
