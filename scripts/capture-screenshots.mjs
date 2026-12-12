import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const hubRequire = createRequire(path.join(ROOT_DIR, 'packages', 'hub', 'package.json'));
const Fastify = hubRequire('fastify');
const fastifyStatic = hubRequire('@fastify/static');
const fastifyWebsocket = hubRequire('@fastify/websocket');
const WEB_DIST_DIR = path.join(ROOT_DIR, 'packages', 'web', 'dist');
const IMAGES_DIR = path.join(ROOT_DIR, 'docs', 'images');

const NOW = Date.now();

const DEMO_NODES = [
  {
    id: 'local',
    name: 'mac-studio-m4',
    kind: 'local',
    hostname: 'mac-studio.local',
    os: 'darwin',
    status: 'online',
    lastSeenAt: NOW - 2_000,
    createdAt: NOW - 86_400_000 * 5,
  },
  {
    id: 'node_gpu01',
    name: 'gpu-worker-01',
    kind: 'remote',
    hostname: 'gpu-worker-01.tailnet',
    os: 'linux',
    status: 'online',
    lastSeenAt: NOW - 4_000,
    createdAt: NOW - 86_400_000 * 3,
  },
];

const DEMO_SESSIONS = [
  {
    id: 'sess_oauth',
    nodeId: 'local',
    tmuxName: 'feat-oauth-pkce',
    tmuxSessionId: '$0',
    displayName: 'OAuth PKCE Migration',
    managed: true,
    agentKind: 'claude',
    cwd: '/workspace/payments-api',
    externalSessionId: 'cl_9f20a81c',
    title: 'Implement OAuth 2.1 PKCE token exchange & refresh rotation',
    status: 'waiting_approval',
    needsAttention: true,
    lastActivityAt: NOW - 18_000,
    usage: {
      inputTokens: 48_320,
      outputTokens: 6_410,
      cacheReadTokens: 31_200,
      cacheWriteTokens: 4_800,
    },
    meta: {
      paneId: '%0',
      panePid: 41022,
      paneDead: false,
      currentCommand: 'claude',
      permissionMode: 'default',
      worktreePath: '/workspace/payments-api-wt-oauth-pkce',
      allowedPorts: [3000],
      lastSnippet: 'Waiting for permission to run pnpm test:auth',
    },
    updatedAt: NOW - 18_000,
  },
  {
    id: 'sess_dsh_perf',
    nodeId: 'node_gpu01',
    tmuxName: 'cuda-kv-cache',
    tmuxSessionId: '$3',
    displayName: 'KV-Cache Optimizer',
    managed: true,
    agentKind: 'dsh',
    cwd: '/srv/models/inference-engine',
    externalSessionId: 'dsh_7a4e1092',
    title: 'Benchmark FP8 KV-cache quantization on H100',
    status: 'running',
    needsAttention: false,
    lastActivityAt: NOW - 5_000,
    usage: {
      inputTokens: 92_100,
      outputTokens: 14_250,
    },
    meta: {
      paneId: '%3',
      panePid: 18204,
      paneDead: false,
      currentCommand: 'dsh',
      lastSnippet: 'Running batch_size=64 throughput sweep...',
    },
    updatedAt: NOW - 5_000,
  },
  {
    id: 'sess_ui_polish',
    nodeId: 'local',
    tmuxName: 'web-dashboard',
    tmuxSessionId: '$1',
    displayName: 'Billing UI Redesign',
    managed: true,
    agentKind: 'claude',
    cwd: '/workspace/console-web',
    externalSessionId: 'cl_1b88e20f',
    title: 'Add responsive invoice breakdown table & CSV export',
    status: 'idle',
    needsAttention: false,
    lastActivityAt: NOW - 320_000,
    usage: {
      inputTokens: 21_400,
      outputTokens: 3_190,
    },
    meta: {
      paneId: '%1',
      panePid: 42309,
      paneDead: false,
      currentCommand: 'claude',
      allowedPorts: [5173],
    },
    updatedAt: NOW - 320_000,
  },
  {
    id: 'sess_daemon_api',
    nodeId: 'node_gpu01',
    tmuxName: 'vllm-server',
    tmuxSessionId: '$4',
    displayName: 'vLLM Dev Daemon',
    managed: true,
    agentKind: 'daemon',
    cwd: '/srv/models/inference-engine',
    externalSessionId: null,
    title: null,
    status: 'running',
    needsAttention: false,
    lastActivityAt: NOW - 12_000,
    usage: null,
    meta: {
      paneId: '%4',
      panePid: 19901,
      paneDead: false,
      currentCommand: 'python',
      allowedPorts: [8000],
    },
    updatedAt: NOW - 12_000,
  },
];

const DEMO_TIMELINE = [
  {
    id: 'u-1',
    ts: NOW - 180_000,
    kind: 'user_message',
    text: 'Migrate the OAuth callback handler to OAuth 2.1 PKCE (S256), rotate refresh tokens on each exchange, and add unit tests covering replay detection.',
  },
  {
    id: 'th-1',
    ts: NOW - 165_000,
    kind: 'thinking',
    text: 'Inspecting src/auth/oauth-handler.ts and src/auth/token-store.ts. Current flow exchanges authorization code without verifying code_verifier against code_challenge. Need constant-time SHA-256 comparison and atomic refresh token revocation on replay.',
  },
  {
    id: 'tc-1',
    ts: NOW - 150_000,
    kind: 'tool_call',
    toolUseId: 'tu_read_1',
    name: 'Read',
    input: { file_path: 'src/auth/oauth-handler.ts', limit: 120 },
    output: 'export async function handleCallback(req, reply) { ... 94 lines }',
    status: 'completed',
  },
  {
    id: 'tc-2',
    ts: NOW - 120_000,
    kind: 'tool_call',
    toolUseId: 'tu_edit_1',
    name: 'Edit',
    input: {
      file_path: 'src/auth/oauth-handler.ts',
      summary: 'Enforce S256 PKCE verifier & atomic refresh rotation',
    },
    output: 'Updated src/auth/oauth-handler.ts (+42 / -14 lines)',
    status: 'completed',
  },
  {
    id: 'a-1',
    ts: NOW - 60_000,
    kind: 'assistant_text',
    text: [
      'I have updated the OAuth 2.1 handler and token store with three security improvements:',
      '',
      '1. **PKCE `S256` Verification**: Computes `base64url(sha256(code_verifier))` and compares against the stored `code_challenge` using `crypto.timingSafeEqual`.',
      '2. **Refresh Token Rotation**: Every `/oauth/token` refresh atomically revokes the previous token family entry and mints a fresh opaque handle.',
      '3. **Replay Detection**: Reusing an already-rotated refresh token revokes the entire session family and returns `401 invalid_grant`.',
      '',
      'Next, I need permission to execute the auth integration suite against the ephemeral SQLite fixture.',
    ].join('\n'),
  },
  {
    id: 'ap-1',
    ts: NOW - 18_000,
    kind: 'approval_request',
    requestId: 'req_bash_test',
    toolName: 'Bash',
    summary: 'Run command: pnpm --filter payments-api test src/auth/oauth-handler.test.ts',
    detail: { command: 'pnpm --filter payments-api test src/auth/oauth-handler.test.ts' },
    source: 'hook',
  },
];

const DEMO_GIT_STATUS = {
  isRepo: true,
  branch: 'agent/oauth-pkce',
  changes: [
    { path: 'src/auth/oauth-handler.ts', category: 'unstaged' },
    { path: 'src/auth/token-store.ts', category: 'unstaged' },
    { path: 'src/auth/oauth-handler.test.ts', category: 'staged' },
    { path: 'docs/oauth-pkce.md', category: 'untracked' },
  ],
};

const DEMO_GIT_DIFF = {
  filePath: 'src/auth/oauth-handler.ts',
  truncated: false,
  diff: [
    'diff --git a/src/auth/oauth-handler.ts b/src/auth/oauth-handler.ts',
    'index 4a81c02..9f2e118 100644',
    '--- a/src/auth/oauth-handler.ts',
    '+++ b/src/auth/oauth-handler.ts',
    '@@ -18,16 +18,34 @@ export async function exchangeAuthorizationCode(',
    '   const grant = await store.consumeAuthCode(input.code);',
    '   if (!grant || grant.expiresAt <= Date.now()) {',
    '     throw new AuthError("INVALID_GRANT", "Authorization code expired or invalid");',
    '   }',
    '-  if (grant.clientId !== input.clientId) {',
    '-    throw new AuthError("INVALID_CLIENT", "Client mismatch");',
    '-  }',
    '+  if (!timingSafeEqualStr(grant.clientId, input.clientId)) {',
    '+    throw new AuthError("INVALID_CLIENT", "Client mismatch");',
    '+  }',
    '+',
    '+  const computedChallenge = sha256Base64Url(input.codeVerifier);',
    '+  if (!timingSafeEqualStr(computedChallenge, grant.codeChallenge)) {',
    '+    throw new AuthError("INVALID_GRANT", "PKCE S256 verification failed");',
    '+  }',
    ' ',
    '   const rotated = await store.rotateRefreshFamily({',
    '     userId: grant.userId,',
    '+    familyId: grant.familyId,',
    '+    previousTokenHash: null,',
    '     ttlMs: REFRESH_TOKEN_TTL_MS,',
    '   });',
    '   return {',
    '     accessToken: issueAccessJwt(grant.userId),',
    '     refreshToken: rotated.rawToken,',
    '+    tokenType: "Bearer",',
    '     expiresIn: 900,',
    '   };',
    ' }',
  ].join('\n'),
};

const TERMINAL_DEMO_OUTPUT = [
  '\x1b[1;36m╭──────────────────────────────────────────────────────────────────────╮\x1b[0m',
  '\x1b[1;36m│\x1b[0m \x1b[1;37mClaude Code\x1b[0m \x1b[90mv2.1 · tmux:feat-oauth-pkce · /workspace/payments-api\x1b[0m    \x1b[1;36m│\x1b[0m',
  '\x1b[1;36m╰──────────────────────────────────────────────────────────────────────╯\x1b[0m',
  '',
  '\x1b[32m●\x1b[0m \x1b[1mRead\x1b[0m(\x1b[36msrc/auth/oauth-handler.ts\x1b[0m)',
  '  \x1b[90m⎿  Read 94 lines\x1b[0m',
  '',
  '\x1b[32m●\x1b[0m \x1b[1mEdit\x1b[0m(\x1b[36msrc/auth/oauth-handler.ts\x1b[0m)',
  '  \x1b[90m⎿  Added PKCE S256 verifier + atomic refresh family rotation (+42/-14)\x1b[0m',
  '',
  '\x1b[32m●\x1b[0m \x1b[1mWrite\x1b[0m(\x1b[36msrc/auth/oauth-handler.test.ts\x1b[0m)',
  '  \x1b[90m⎿  Created 6 test cases (PKCE mismatch, expired code, refresh replay)\x1b[0m',
  '',
  '\x1b[33m●\x1b[0m \x1b[1mBash\x1b[0m(\x1b[33mpnpm --filter payments-api test src/auth/oauth-handler.test.ts\x1b[0m)',
  '  \x1b[32m✓\x1b[0m rejects mismatched PKCE S256 code_verifier \x1b[90m(4ms)\x1b[0m',
  '  \x1b[32m✓\x1b[0m rotates refresh token atomically on each grant \x1b[90m(7ms)\x1b[0m',
  '  \x1b[32m✓\x1b[0m revokes entire token family on replay attempt \x1b[90m(6ms)\x1b[0m',
  '  \x1b[32m✓\x1b[0m issues Bearer JWT with 900s expiry \x1b[90m(3ms)\x1b[0m',
  '',
  '  \x1b[1;32mTest Files\x1b[0m  1 passed (1)',
  '  \x1b[1;32m     Tests\x1b[0m  6 passed (6)',
  '  \x1b[90m  Duration\x1b[0m  412ms',
  '',
  '\x1b[1;34m❯\x1b[0m \x1b[90mReady for next instruction · tmux attach -t feat-oauth-pkce\x1b[0m',
].join('\r\n');

async function startShowcaseServer() {
  const app = Fastify({ logger: false });
  await app.register(fastifyWebsocket);

  app.get('/api/auth/me', async () => ({
    success: true,
    data: {
      user: { id: 'usr_demo', username: 'admin', role: 'admin', createdAt: NOW - 86_400_000 },
      csrfToken: 'demo-csrf-token',
    },
  }));

  app.post('/api/auth/ws-ticket', async (_req, reply) =>
    reply.send({ success: true, data: { ticket: 'demo-ticket', ttlSeconds: 30 } }),
  );

  app.get('/api/access/mobile-info', async () => ({
    success: true,
    data: {
      listenHost: '0.0.0.0',
      listenPort: 7777,
      isLoopbackOnly: false,
      currentOrigin: 'http://192.168.1.28:7777',
      isCurrentOriginReachable: true,
      candidates: [
        {
          url: 'http://192.168.1.28:7777',
          label: 'Wi-Fi / LAN (en0)',
          kind: 'lan',
          reachable: true,
        },
        {
          url: 'http://100.88.42.19:7777',
          label: 'Tailscale (utun4)',
          kind: 'tailscale',
          reachable: true,
        },
        {
          url: 'https://matrix.example.com',
          label: 'Public HTTPS',
          kind: 'public',
          reachable: true,
        },
      ],
      recommendedUrl: 'http://192.168.1.28:7777',
    },
  }));

  app.post('/api/auth/mobile-token', async () => ({
    success: true,
    data: {
      token: 'qr_demo_one_time_token_9f2a4b8c1d6e7f0a2b3c4d5e',
      expiresAt: Date.now() + 120_000,
      ttlSeconds: 120,
    },
  }));

  app.get('/api/nodes', async () => ({ success: true, data: DEMO_NODES }));
  app.get('/api/sessions', async () => ({ success: true, data: DEMO_SESSIONS }));
  app.get('/api/sessions/:id/timeline', async () => ({
    success: true,
    data: { items: DEMO_TIMELINE, hasMore: false },
  }));
  app.get('/api/sessions/:id/git/status', async () => ({
    success: true,
    data: DEMO_GIT_STATUS,
  }));
  app.get('/api/sessions/:id/git/diff', async () => ({
    success: true,
    data: DEMO_GIT_DIFF,
  }));
  app.get('/api/sessions/:id/files', async () => ({
    success: true,
    data: [
      { name: 'src', path: 'src', isDir: true, size: 0, mtimeMs: NOW },
      { name: 'package.json', path: 'package.json', isDir: false, size: 1240, mtimeMs: NOW },
      { name: 'README.md', path: 'README.md', isDir: false, size: 3200, mtimeMs: NOW },
    ],
  }));
  app.get('/api/nodes/:id/ports', async () => ({
    success: true,
    data: [{ port: 3000, pid: 41022, command: 'node', sessionId: 'sess_oauth' }],
  }));

  app.get('/ws/events', { websocket: true }, (socket) => {
    socket.send(JSON.stringify({ type: 'hello', time: Date.now() }));
  });

  app.get('/ws/terminal/:id', { websocket: true }, (socket) => {
    setTimeout(() => {
      if (socket.readyState === socket.OPEN) {
        socket.send(Buffer.from(TERMINAL_DEMO_OUTPUT, 'utf8'));
      }
    }, 120);
  });

  await app.register(fastifyStatic, {
    root: WEB_DIST_DIR,
    prefix: '/',
    wildcard: false,
  });

  app.setNotFoundHandler((_req, reply) => reply.sendFile('index.html'));

  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  return { app, url: address };
}

async function launchBrowser() {
  try {
    return await chromium.launch();
  } catch {
    return await chromium.launch({ channel: 'chrome' });
  }
}

async function run() {
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
  const { app, url } = await startShowcaseServer();
  const browser = await launchBrowser();

  try {
    // --- Desktop screenshots (1440x900 @ 2x retina) ---
    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    const page = await desktopCtx.newPage();
    page.on('pageerror', (err) => {
      process.stderr.write(`PAGEERROR: ${err.stack || err.message}\n`);
    });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.getByTestId('roster-session-feat-oauth-pkce').click();
    await page.waitForTimeout(350);

    // 1. Desktop Chat Console (Midnight Sky, EN)
    await page.screenshot({ path: path.join(IMAGES_DIR, 'workspace-chat.png') });

    // 2. Desktop Web Terminal (xterm.js)
    await page.getByTestId('tab-terminal').click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(IMAGES_DIR, 'workspace-terminal.png') });

    // 3. Desktop Git Diff Review ("Comment -> Send to Chat")
    await page.getByTestId('tab-review').click();
    await page.waitForSelector('[data-testid="git-diff-content"]');
    const reviewInput = page.locator('input[placeholder*="Comment on"]').first();
    if (await reviewInput.count()) {
      await reviewInput.fill('Also check codeVerifier length (43–128 chars per RFC 7636) before hashing.');
    }
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(IMAGES_DIR, 'workspace-diff.png') });

    // 4. Mobile QR Access Modal (switch back to Chat first so background looks rich)
    await page.getByTestId('tab-chat').click();
    await page.waitForTimeout(200);
    await page.getByTestId('open-mobile-qr').click();
    await page.waitForSelector('[data-testid="mobile-qr-image"]');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(IMAGES_DIR, 'mobile-qr-access.png') });
    await page.getByRole('button', { name: 'Close' }).click();
    await page.waitForTimeout(150);

    // 5. Chinese UI + Matrix Emerald Theme
    await page.locator('header [data-testid="lang-toggle"]').click();
    await page.locator('header [data-testid="theme-toggle"]').click();
    await page.getByTestId('theme-option-matrix').click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(IMAGES_DIR, 'theme-matrix-zh.png') });

    // 6. Daylight Light Theme (English)
    await page.locator('header [data-testid="lang-toggle"]').click();
    await page.locator('header [data-testid="theme-toggle"]').click();
    await page.getByTestId('theme-option-light').click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(IMAGES_DIR, 'theme-daylight.png') });

    await desktopCtx.close();

    // --- Mobile screenshots (390x844 @ 2x retina) ---
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const mPage = await mobileCtx.newPage();
    await mPage.goto(url, { waitUntil: 'networkidle' });
    await mPage.waitForSelector('[data-testid="roster-session-feat-oauth-pkce"]');
    await mPage.waitForTimeout(350);

    // 7. Mobile Employee Roster
    await mPage.screenshot({ path: path.join(IMAGES_DIR, 'mobile-roster.png') });

    // 8. Mobile Chat Workspace
    await mPage.getByTestId('roster-session-feat-oauth-pkce').click();
    await mPage.waitForTimeout(350);
    await mPage.screenshot({ path: path.join(IMAGES_DIR, 'mobile-chat.png') });

    await mobileCtx.close();
  } finally {
    await browser.close();
    await app.close();
  }
}

run().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
