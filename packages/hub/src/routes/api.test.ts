import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createHubServer, SESSION_COOKIE_NAME, type HubServerInstance } from '../index.js';

const execFileAsync = promisify(execFile);

function extractCookie(setCookie: string | null): string {
  const match = setCookie?.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  if (!match?.[1]) {
    throw new Error('Missing session cookie');
  }
  return match[1];
}

describe('Hub REST API + embedded local Node full lifecycle', () => {
  const socketName = `agent-hub-api-${process.pid}-${Date.now()}`;
  let tempRepo: string;
  let hub: HubServerInstance;
  let baseUrl: string;
  let wsBaseUrl: string;
  let hostHeader: string;
  let cookie = '';
  let csrf = '';
  let previewServer: http.Server;
  let previewPort = 0;

  beforeAll(async () => {
    tempRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-api-repo-'));
    await execFileAsync('git', ['init'], { cwd: tempRepo });
    await execFileAsync('git', ['config', 'user.email', 'test@agent-hub.local'], { cwd: tempRepo });
    await execFileAsync('git', ['config', 'user.name', 'Agent Hub'], { cwd: tempRepo });
    fs.writeFileSync(path.join(tempRepo, 'README.md'), '# Demo\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: tempRepo });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: tempRepo });

    previewServer = http.createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/target', 'set-cookie': 'evil=1' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`embedded-ok:${req.method}:${req.url}`);
    });
    await new Promise<void>((resolve) => previewServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = previewServer.address();
    if (addr && typeof addr === 'object') {
      previewPort = addr.port;
    }

    hub = await createHubServer({
      dbPath: ':memory:',
      adminUsername: 'admin',
      adminPassword: 'api-test-password',
      embeddedNode: {
        nodeId: 'local',
        nodeName: 'local-box',
        socketName,
        pollIntervalMs: 500,
        enableHookServer: false,
      },
    });
    baseUrl = await hub.start('127.0.0.1', 0);
    const parsed = new URL(baseUrl);
    hostHeader = parsed.host;
    wsBaseUrl = `ws://${parsed.host}`;

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'api-test-password' }),
    });
    expect(loginRes.status).toBe(200);
    cookie = extractCookie(loginRes.headers.get('set-cookie'));
    const body = (await loginRes.json()) as { data: { csrfToken: string } };
    csrf = body.data.csrfToken;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => previewServer.close(() => resolve()));
    await hub.stop();
    try {
      await execFileAsync('tmux', ['-L', socketName, 'kill-server']);
    } catch {
      // ignore
    }
    fs.rmSync(tempRepo, { recursive: true, force: true });
  });

  function authHeaders(withCsrf = false, withJson = false): Record<string, string> {
    return {
      cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
      ...(withCsrf ? { 'x-csrf-token': csrf } : {}),
      ...(withJson ? { 'content-type': 'application/json' } : {}),
    };
  }

  it('exercises health, auth/me, session CRUD, adopt, input, actions, files, git, ports, events, preview, and logout', async () => {
    // Health & me
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get('access-control-allow-origin')).toBe('*');

    const me = await fetch(`${baseUrl}/api/auth/me`, { headers: authHeaders() });
    expect(me.status).toBe(200);

    // Node directory browser for Create Session cwd picker
    const dirsUnauth = await fetch(`${baseUrl}/api/nodes/local/fs/dirs`);
    expect(dirsUnauth.status).toBe(401);
    const dirsRes = await fetch(`${baseUrl}/api/nodes/local/fs/dirs`, { headers: authHeaders() });
    expect(dirsRes.status).toBe(200);
    const dirsBody = (await dirsRes.json()) as {
      data: { path: string; home: string; entries: Array<{ name: string; path: string }> };
    };
    expect(dirsBody.data.path).toBeTruthy();
    expect(dirsBody.data.home).toBeTruthy();
    expect(Array.isArray(dirsBody.data.entries)).toBe(true);

    // Connect /ws/events and send subscribe + ping
    const ticketRes = await fetch(`${baseUrl}/api/auth/ws-ticket`, {
      method: 'POST',
      headers: authHeaders(true, true),
      body: JSON.stringify({ purpose: 'events' }),
    });
    const ticket = ((await ticketRes.json()) as { data: { ticket: string } }).data.ticket;
    const eventsWs = new WebSocket(`${wsBaseUrl}/ws/events?ticket=${ticket}`, {
      headers: { origin: `http://${hostHeader}` },
    });
    await new Promise<void>((resolve, reject) => {
      eventsWs.once('open', () => resolve());
      eventsWs.once('error', reject);
    });
    const wsMessages: string[] = [];
    eventsWs.on('message', (m) => wsMessages.push(m.toString('utf8')));
    eventsWs.send(JSON.stringify({ type: 'ping' }));

    // Create a managed session on embedded local node
    const createRes = await fetch(`${baseUrl}/api/nodes/local/sessions`, {
      method: 'POST',
      headers: authHeaders(true, true),
      body: JSON.stringify({
        name: 'api-worker',
        displayName: 'API Worker',
        cwd: tempRepo,
        agentKind: 'generic',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; tmuxSessionId: string };
    };
    const sid = created.data.id;
    eventsWs.send(JSON.stringify({ type: 'subscribe', sessionIds: [sid] }));

    // Get session & 404 for unknown
    expect((await fetch(`${baseUrl}/api/sessions/${sid}`, { headers: authHeaders() })).status).toBe(
      200,
    );
    expect(
      (await fetch(`${baseUrl}/api/sessions/nonexistent`, { headers: authHeaders() })).status,
    ).toBe(404);

    // Rename/update session
    const patchRes = await fetch(`${baseUrl}/api/sessions/${sid}`, {
      method: 'PATCH',
      headers: authHeaders(true, true),
      body: JSON.stringify({ displayName: 'Renamed Worker' }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { data: { displayName: string } };
    expect(patched.data.displayName).toBe('Renamed Worker');

    // Adopt an untracked tmux session created directly in tmux
    await execFileAsync('tmux', ['-L', socketName, 'new-session', '-d', '-s', 'untracked-box', '-c', tempRepo]);
    const listOut = await execFileAsync('tmux', [
      '-L',
      socketName,
      'list-sessions',
      '-F',
      '#{session_id}:#{session_name}',
    ]);
    const untrackedLine = listOut.stdout
      .trim()
      .split('\n')
      .find((l) => l.endsWith(':untracked-box'));
    const untrackedTmuxId = untrackedLine?.split(':')[0] ?? '';
    expect(untrackedTmuxId).toMatch(/^\$/);

    const adoptRes = await fetch(`${baseUrl}/api/nodes/local/sessions/adopt`, {
      method: 'POST',
      headers: authHeaders(true, true),
      body: JSON.stringify({
        tmuxSessionId: untrackedTmuxId,
        agentKind: 'generic',
        displayName: 'Adopted Box',
      }),
    });
    expect(adoptRes.status).toBe(200);

    // Input, actions, and timeline
    const inputRes = await fetch(`${baseUrl}/api/sessions/${sid}/input`, {
      method: 'POST',
      headers: authHeaders(true, true),
      body: JSON.stringify({ text: 'echo HELLO_API', submit: true }),
    });
    expect(inputRes.status).toBe(200);

    const actionRes = await fetch(`${baseUrl}/api/sessions/${sid}/actions`, {
      method: 'POST',
      headers: authHeaders(true, true),
      body: JSON.stringify({ kind: 'interrupt' }),
    });
    expect(actionRes.status).toBe(200);

    const approveAction = await fetch(`${baseUrl}/api/sessions/${sid}/actions`, {
      method: 'POST',
      headers: authHeaders(true, true),
      body: JSON.stringify({ kind: 'approve' }),
    });
    expect(approveAction.status).toBe(200);

    const denyAction = await fetch(`${baseUrl}/api/sessions/${sid}/actions`, {
      method: 'POST',
      headers: authHeaders(true, true),
      body: JSON.stringify({ kind: 'deny' }),
    });
    expect(denyAction.status).toBe(200);

    const keyAction = await fetch(`${baseUrl}/api/sessions/${sid}/actions`, {
      method: 'POST',
      headers: authHeaders(true, true),
      body: JSON.stringify({ kind: 'send_key', key: 'Enter' }),
    });
    expect(keyAction.status).toBe(200);

    const timelineRes = await fetch(`${baseUrl}/api/sessions/${sid}/timeline?limit=50`, {
      headers: authHeaders(),
    });
    expect(timelineRes.status).toBe(200);

    // Files tree + content + path traversal rejection
    const treeRes = await fetch(`${baseUrl}/api/sessions/${sid}/files/tree?path=.`, {
      headers: authHeaders(),
    });
    expect(treeRes.status).toBe(200);
    const treeJson = (await treeRes.json()) as { data: Array<{ name: string }> };
    expect(treeJson.data.some((f) => f.name === 'README.md')).toBe(true);

    const contentRes = await fetch(`${baseUrl}/api/sessions/${sid}/files/content?path=README.md`, {
      headers: authHeaders(),
    });
    expect(contentRes.status).toBe(200);
    const contentJson = (await contentRes.json()) as { data: { content: string } };
    expect(contentJson.data.content).toContain('# Demo');

    const traversalRes = await fetch(
      `${baseUrl}/api/sessions/${sid}/files/content?path=../../etc/passwd`,
      { headers: authHeaders() },
    );
    expect(traversalRes.status).toBeGreaterThanOrEqual(400);

    // Raw file serving (for relative images, CSS, and sandboxed HTML previews)
    fs.mkdirSync(path.join(tempRepo, 'docs', 'images'), { recursive: true });
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    fs.writeFileSync(path.join(tempRepo, 'docs', 'images', 'pixel.png'), tinyPng);
    fs.writeFileSync(
      path.join(tempRepo, 'docs', 'page.html'),
      '<html><head><link rel="stylesheet" href="./style.css"></head><body><img src="./images/pixel.png"></body></html>',
      'utf8',
    );

    const rawPngRes = await fetch(`${baseUrl}/api/sessions/${sid}/files/raw/docs/images/pixel.png`, {
      headers: authHeaders(),
    });
    expect(rawPngRes.status).toBe(200);
    expect(rawPngRes.headers.get('content-type')).toBe('image/png');
    expect(rawPngRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(rawPngRes.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(Buffer.from(await rawPngRes.arrayBuffer())).toEqual(tinyPng);

    const rawHtmlRes = await fetch(`${baseUrl}/api/sessions/${sid}/files/raw/docs/page.html`, {
      headers: authHeaders(),
    });
    expect(rawHtmlRes.status).toBe(200);
    expect(rawHtmlRes.headers.get('content-type')).toContain('text/html');
    expect(await rawHtmlRes.text()).toContain('./images/pixel.png');

    const rawTraversalRes = await fetch(
      `${baseUrl}/api/sessions/${sid}/files/raw/..%2F..%2Fetc%2Fpasswd`,
      { headers: authHeaders() },
    );
    expect(rawTraversalRes.status).toBe(403);

    // Git status + diff
    fs.writeFileSync(path.join(tempRepo, 'README.md'), '# Demo\nUpdated line\n', 'utf8');
    fs.writeFileSync(path.join(tempRepo, 'newfile.txt'), 'untracked content\n', 'utf8');

    const gitStatusRes = await fetch(`${baseUrl}/api/sessions/${sid}/git/status`, {
      headers: authHeaders(),
    });
    expect(gitStatusRes.status).toBe(200);
    const gitStatus = (await gitStatusRes.json()) as {
      data: { isRepo: boolean; changes: Array<{ path: string }> };
    };
    expect(gitStatus.data.isRepo).toBe(true);
    expect(gitStatus.data.changes.some((c) => c.path === 'README.md')).toBe(true);

    const gitDiffRes = await fetch(
      `${baseUrl}/api/sessions/${sid}/git/diff?path=README.md&mode=unstaged`,
      { headers: authHeaders() },
    );
    expect(gitDiffRes.status).toBe(200);
    const gitDiff = (await gitDiffRes.json()) as { data: { diff: string } };
    expect(gitDiff.data.diff).toContain('Updated line');

    // Ports list + allow + embedded HTTP preview proxy (POST + redirect rewrite)
    const portsRes = await fetch(`${baseUrl}/api/nodes/local/ports`, { headers: authHeaders() });
    expect(portsRes.status).toBe(200);

    const allowRes = await fetch(`${baseUrl}/api/nodes/local/ports/allow`, {
      method: 'POST',
      headers: authHeaders(true, true),
      body: JSON.stringify({ port: previewPort }),
    });
    expect(allowRes.status).toBe(200);

    const previewPost = await fetch(`${baseUrl}/preview/local/${previewPort}/submit`, {
      method: 'POST',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ok: true }),
    });
    expect(previewPost.status).toBe(200);
    expect(await previewPost.text()).toBe('embedded-ok:POST:/submit');

    const previewRedirect = await fetch(`${baseUrl}/preview/local/${previewPort}/redirect`, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      redirect: 'manual',
    });
    expect(previewRedirect.status).toBe(302);
    expect(previewRedirect.headers.get('location')).toBe(`/preview/local/${previewPort}/target`);
    expect(previewRedirect.headers.get('set-cookie')).toBeNull();

    // Recent events
    const eventsRes = await fetch(`${baseUrl}/api/events/recent?limit=20`, {
      headers: authHeaders(),
    });
    expect(eventsRes.status).toBe(200);

    // Pair, rotate token, and delete a remote node + local/404 guards
    const pairRes = await fetch(`${baseUrl}/api/nodes`, {
      method: 'POST',
      headers: authHeaders(true, true),
      body: JSON.stringify({ name: 'temp-node' }),
    });
    const pairJson = (await pairRes.json()) as {
      data: { node: { id: string }; token: string };
    };
    expect(pairRes.status).toBe(201);
    expect(pairJson.data.token.length).toBeGreaterThan(20);

    const rotateRes = await fetch(`${baseUrl}/api/nodes/${pairJson.data.node.id}/rotate-token`, {
      method: 'POST',
      headers: authHeaders(true),
    });
    expect(rotateRes.status).toBe(200);
    const rotateJson = (await rotateRes.json()) as {
      data: { node: { id: string }; token: string };
    };
    expect(rotateJson.data.node.id).toBe(pairJson.data.node.id);
    expect(rotateJson.data.token).not.toBe(pairJson.data.token);

    const rotateLocalRes = await fetch(`${baseUrl}/api/nodes/local/rotate-token`, {
      method: 'POST',
      headers: authHeaders(true),
    });
    expect(rotateLocalRes.status).toBe(400);

    const delNodeRes = await fetch(`${baseUrl}/api/nodes/${pairJson.data.node.id}`, {
      method: 'DELETE',
      headers: authHeaders(true),
    });
    expect(delNodeRes.status).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/nodes/missing-node`, {
          method: 'DELETE',
          headers: authHeaders(true),
        })
      ).status,
    ).toBe(404);

    // Kill session
    const delSessionRes = await fetch(`${baseUrl}/api/sessions/${sid}`, {
      method: 'DELETE',
      headers: authHeaders(true),
    });
    expect(delSessionRes.status).toBe(200);

    eventsWs.close();

    // Mobile QR access info + one-time quick login token flow
    const mobileInfoRes = await fetch(`${baseUrl}/api/access/mobile-info`, {
      headers: authHeaders(),
    });
    expect(mobileInfoRes.status).toBe(200);
    const mobileInfoJson = (await mobileInfoRes.json()) as {
      data: { listenHost: string; isLoopbackOnly: boolean; recommendedUrl: string };
    };
    expect(mobileInfoJson.data.isLoopbackOnly).toBe(true);
    expect(mobileInfoJson.data.recommendedUrl.length).toBeGreaterThan(0);

    const mobileTokRes = await fetch(`${baseUrl}/api/auth/mobile-token`, {
      method: 'POST',
      headers: authHeaders(true),
    });
    expect(mobileTokRes.status).toBe(200);
    const mobileTokJson = (await mobileTokRes.json()) as { data: { token: string } };
    expect(mobileTokJson.data.token.length).toBeGreaterThanOrEqual(32);

    const mobileLoginRes = await fetch(`${baseUrl}/api/auth/mobile-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: mobileTokJson.data.token }),
    });
    expect(mobileLoginRes.status).toBe(200);
    expect(mobileLoginRes.headers.get('set-cookie')).toContain('agent_hub_session=');

    // Replaying the consumed one-time mobile token must fail with 401
    const mobileReplayRes = await fetch(`${baseUrl}/api/auth/mobile-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: mobileTokJson.data.token }),
    });
    expect(mobileReplayRes.status).toBe(401);

    // Logout
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: authHeaders(true),
    });
    expect(logoutRes.status).toBe(200);
    expect((await fetch(`${baseUrl}/api/auth/me`, { headers: authHeaders() })).status).toBe(401);
  });
});
