import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { NodeRuntime, WsNodeClient } from '@agent-hub/node';
import { createHubServer, SESSION_COOKIE_NAME, type HubServerInstance } from './index.js';

const execFileAsync = promisify(execFile);

function extractCookieValue(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) {
    throw new Error('Missing set-cookie header');
  }
  const match = raw.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  if (!match?.[1]) {
    throw new Error(`Cookie ${SESSION_COOKIE_NAME} not found in ${raw}`);
  }
  return match[1];
}

async function waitForWsClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.once('close', (code, reasonBuf) => {
      resolve({ code, reason: reasonBuf.toString('utf8') });
    });
  });
}

async function waitForWsOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });
}

async function waitUntil(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for condition');
}

describe('Hub server security & multi-node tunnel integration', () => {
  const socketName = `agent-hub-e2e-${process.pid}-${Date.now()}`;
  let tempDir: string;
  let hub: HubServerInstance;
  let baseUrl: string;
  let wsBaseUrl: string;
  let hostHeader: string;
  let sessionCookie = '';
  let csrfToken = '';

  let remoteRuntime: NodeRuntime | null = null;
  let remoteClient: WsNodeClient | null = null;
  let remoteNodeId = '';

  let upstreamServer: http.Server | null = null;
  let upstreamWss: WebSocketServer | null = null;
  let upstreamPort = 0;
  let lastUpstreamCookieHeader: string | undefined;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-server-test-'));
    hub = await createHubServer({
      dbPath: ':memory:',
      adminUsername: 'pi-admin',
      adminPassword: 'super-secret-password-123',
      loginRateLimitMax: 4,
      apiRateLimitMax: 500,
    });
    baseUrl = await hub.start('127.0.0.1', 0);
    const parsed = new URL(baseUrl);
    hostHeader = parsed.host;
    wsBaseUrl = `ws://${parsed.host}`;

    // Start local upstream HTTP + WebSocket server to verify preview proxy + cookie stripping
    upstreamServer = http.createServer((req, res) => {
      lastUpstreamCookieHeader = req.headers.cookie;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          path: req.url,
          cookieReceived: req.headers.cookie ?? null,
          authReceived: req.headers.authorization ?? null,
        }),
      );
    });
    upstreamWss = new WebSocketServer({ server: upstreamServer, path: '/ws' });
    upstreamWss.on('connection', (ws) => {
      ws.on('message', (msg) => {
        ws.send(`echo:${msg.toString('utf8')}`);
      });
    });
    await new Promise<void>((resolve) => {
      upstreamServer!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = upstreamServer.address();
    if (addr && typeof addr === 'object') {
      upstreamPort = addr.port;
    }
  });

  afterAll(async () => {
    remoteClient?.stop();
    if (remoteRuntime) {
      await remoteRuntime.stop();
    }
    if (upstreamWss) {
      upstreamWss.close();
    }
    if (upstreamServer) {
      await new Promise<void>((resolve) => upstreamServer!.close(() => resolve()));
    }
    if (hub) {
      await hub.stop();
    }
    try {
      await execFileAsync('tmux', ['-L', socketName, 'kill-server']);
    } catch {
      // Ignore if no server running
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects unauthenticated requests and enforces HttpOnly + SameSite=Strict cookies and CSRF', async () => {
    const unauth = await fetch(`${baseUrl}/api/sessions`);
    expect(unauth.status).toBe(401);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'pi-admin', password: 'super-secret-password-123' }),
    });
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    sessionCookie = extractCookieValue(setCookie);

    const loginJson = (await loginRes.json()) as {
      success: boolean;
      data: { csrfToken: string; user: { username: string } };
    };
    expect(loginJson.success).toBe(true);
    expect(loginJson.data.user.username).toBe('pi-admin');
    csrfToken = loginJson.data.csrfToken;

    // Missing CSRF header must return 403
    const missingCsrf = await fetch(`${baseUrl}/api/nodes`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}`,
      },
      body: JSON.stringify({ name: 'gpu-box' }),
    });
    expect(missingCsrf.status).toBe(403);
  });

  it('enforces single-use WS tickets, strict Origin checks, and rejects invalid node tokens', async () => {
    // 1. Invalid node token rejected
    const badNodeWs = new WebSocket(`${wsBaseUrl}/ws/node`, {
      headers: { authorization: 'Bearer node_fake:wrong-token' },
    });
    const badNodeClose = await waitForWsClose(badNodeWs);
    expect(badNodeClose.code).toBe(1008);

    // 2. Issue single-use WS ticket
    const ticketRes = await fetch(`${baseUrl}/api/auth/ws-ticket`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}`,
        'x-csrf-token': csrfToken,
      },
      body: JSON.stringify({ purpose: 'events' }),
    });
    expect(ticketRes.status).toBe(200);
    const { data: ticketData } = (await ticketRes.json()) as { data: { ticket: string } };

    // Bad Origin must be rejected (and ticket NOT consumed or rejected before connect)
    const evilWs = new WebSocket(`${wsBaseUrl}/ws/events?ticket=${ticketData.ticket}`, {
      headers: { origin: 'https://evil.example.com' },
    });
    const evilClose = await waitForWsClose(evilWs);
    expect(evilClose.code).toBe(1008);

    // Valid Origin succeeds on 1st use
    const goodWs = new WebSocket(`${wsBaseUrl}/ws/events?ticket=${ticketData.ticket}`, {
      headers: { origin: `http://${hostHeader}` },
    });
    await waitForWsOpen(goodWs);

    // Replaying the exact same ticket must fail!
    const replayWs = new WebSocket(`${wsBaseUrl}/ws/events?ticket=${ticketData.ticket}`, {
      headers: { origin: `http://${hostHeader}` },
    });
    const replayClose = await waitForWsClose(replayWs);
    expect(replayClose.code).toBe(1008);

    goodWs.close();
  });

  it('connects remote agent-node over WS, runs RPC + PTY streaming, and proxies HTTP+WS preview with Hub cookie stripped', async () => {
    // Pair remote node
    const pairRes = await fetch(`${baseUrl}/api/nodes`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}`,
        'x-csrf-token': csrfToken,
      },
      body: JSON.stringify({ name: 'remote-worker-1' }),
    });
    expect(pairRes.status).toBe(201);
    const paired = (await pairRes.json()) as {
      data: { node: { id: string }; token: string };
    };
    remoteNodeId = paired.data.node.id;

    // Launch real remote NodeRuntime + WsNodeClient
    remoteRuntime = new NodeRuntime({
      nodeId: remoteNodeId,
      nodeName: 'remote-worker-1',
      socketName,
      pollIntervalMs: 500,
      enableHookServer: false,
    });
    remoteClient = new WsNodeClient({
      hubWsUrl: `${wsBaseUrl}/ws/node`,
      nodeId: remoteNodeId,
      token: paired.data.token,
      runtime: remoteRuntime,
    });
    await remoteRuntime.start();
    remoteClient.start();

    await waitUntil(async () => {
      const nodesRes = await fetch(`${baseUrl}/api/nodes`, {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}` },
      });
      const json = (await nodesRes.json()) as { data: Array<{ id: string; status: string }> };
      return json.data.some((n) => n.id === remoteNodeId && n.status === 'online');
    });

    // Create a tmux session on the remote node via Hub REST API
    const createRes = await fetch(`${baseUrl}/api/nodes/${remoteNodeId}/sessions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}`,
        'x-csrf-token': csrfToken,
      },
      body: JSON.stringify({
        name: 'worker-alpha',
        displayName: 'Worker Alpha',
        cwd: tempDir,
        agentKind: 'generic',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: { id: string; tmuxSessionId: string } };
    expect(created.data.id).toBeTruthy();

    // Open interactive Web Terminal over remote WS tunnel
    const termTicketRes = await fetch(`${baseUrl}/api/auth/ws-ticket`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}`,
        'x-csrf-token': csrfToken,
      },
      body: JSON.stringify({ purpose: 'terminal' }),
    });
    const termTicket = ((await termTicketRes.json()) as { data: { ticket: string } }).data.ticket;

    const termWs = new WebSocket(
      `${wsBaseUrl}/ws/terminal/${created.data.id}?ticket=${termTicket}&cols=100&rows=30`,
      { headers: { origin: `http://${hostHeader}` } },
    );
    await waitForWsOpen(termWs);

    let termOutput = '';
    termWs.on('message', (chunk) => {
      termOutput += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    });

    termWs.send('echo HUB_REMOTE_PTY_OK\r');
    await waitUntil(() => termOutput.includes('HUB_REMOTE_PTY_OK'), 6000);
    termWs.close();

    // Verify tmux session survives after browser terminal detach!
    const sessionsRes = await fetch(`${baseUrl}/api/sessions`, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}` },
    });
    const sessionsJson = (await sessionsRes.json()) as { data: Array<{ id: string }> };
    expect(sessionsJson.data.some((s) => s.id === created.data.id)).toBe(true);

    // Allow the ephemeral upstream port for preview proxy
    const allowRes = await fetch(`${baseUrl}/api/nodes/${remoteNodeId}/ports/allow`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}`,
        'x-csrf-token': csrfToken,
      },
      body: JSON.stringify({ port: upstreamPort }),
    });
    expect(allowRes.status).toBe(200);

    // Test HTTP Preview Proxy + Hub cookie stripping
    const previewRes = await fetch(
      `${baseUrl}/preview/${remoteNodeId}/${upstreamPort}/hello?x=42`,
      {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}; app_theme=dark`,
          authorization: 'Bearer should-be-stripped',
        },
      },
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect(previewRes.headers.get('x-content-type-options')).toBe('nosniff');

    const previewBody = (await previewRes.json()) as {
      path: string;
      cookieReceived: string | null;
      authReceived: string | null;
    };
    expect(previewBody.path).toBe('/hello?x=42');
    expect(previewBody.cookieReceived).toBe('app_theme=dark');
    expect(previewBody.cookieReceived).not.toContain(SESSION_COOKIE_NAME);
    expect(previewBody.authReceived).toBeNull();
    expect(lastUpstreamCookieHeader).toBe('app_theme=dark');

    // Test WebSocket Preview Proxy over remote node tunnel
    const previewWs = new WebSocket(`${wsBaseUrl}/preview/${remoteNodeId}/${upstreamPort}/ws`, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}` },
    });
    await waitForWsOpen(previewWs);
    const echoed = await new Promise<string>((resolve) => {
      previewWs.once('message', (msg) => resolve(msg.toString('utf8')));
      previewWs.send('hmr-ping');
    });
    expect(echoed).toBe('echo:hmr-ping');
    previewWs.close();
  });

  it('rate-limits login brute-force attempts with 429', async () => {
    let saw429 = false;
    for (let i = 0; i < 6; i += 1) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'pi-admin', password: 'wrong' }),
      });
      if (res.status === 429) {
        saw429 = true;
        break;
      }
    }
    expect(saw429).toBe(true);
  });
});
