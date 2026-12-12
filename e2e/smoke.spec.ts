import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { createHubServer, type HubServerInstance } from '../packages/hub/dist/index.js';

const execFileAsync = promisify(execFile);

test.describe('Agent Hub End-to-End Smoke', () => {
  const socketName = `agent-hub-pw-${process.pid}-${Date.now()}`;
  let tempRepo: string;
  let hub: HubServerInstance;
  let baseUrl: string;
  let previewServer: http.Server;
  let previewPort = 0;

  test.beforeAll(async () => {
    tempRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-pw-repo-'));
    await execFileAsync('git', ['init'], { cwd: tempRepo });
    await execFileAsync('git', ['config', 'user.email', 'test@agent-hub.local'], { cwd: tempRepo });
    await execFileAsync('git', ['config', 'user.name', 'Agent Hub Test'], { cwd: tempRepo });
    fs.writeFileSync(path.join(tempRepo, 'app.ts'), 'export const version = 1;\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: tempRepo });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: tempRepo });

    // Start a tiny localhost web server to verify Live Web Preview Proxy
    previewServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><body><h1 id="preview-ok">Live Preview Proxy Works!</h1></body></html>');
    });
    await new Promise<void>((resolve) => previewServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = previewServer.address();
    if (addr && typeof addr === 'object') {
      previewPort = addr.port;
    }

    hub = await createHubServer({
      dbPath: ':memory:',
      adminUsername: 'admin',
      adminPassword: 'e2e-password-123',
      webDistDir: path.resolve(process.cwd(), 'packages/web/dist'),
      embeddedNode: {
        nodeId: 'local',
        nodeName: 'e2e-machine',
        socketName,
        pollIntervalMs: 500,
        enableHookServer: false,
      },
    });
    baseUrl = await hub.start('127.0.0.1', 0);
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve) => previewServer.close(() => resolve()));
    await hub.stop();
    try {
      await execFileAsync('tmux', ['-L', socketName, 'kill-server']);
    } catch {
      // Ignore
    }
    fs.rmSync(tempRepo, { recursive: true, force: true });
  });

  test('login -> create tmux session -> terminal survive reload -> git diff comment -> live preview', async ({
    page,
  }) => {
    // 1. Login via UI
    await page.goto(baseUrl);
    await page.getByTestId('login-username').fill('admin');
    await page.getByTestId('login-password').fill('e2e-password-123');
    await page.getByTestId('login-submit').click();

    await expect(page.getByTestId('new-session-btn')).toBeVisible();

    // 2. Create managed tmux session
    await page.getByTestId('new-session-btn').click();
    await page.getByTestId('create-session-name').fill('smoke-worker');
    await page.getByTestId('create-session-cwd').fill(tempRepo);
    await page.getByTestId('create-session-command').fill('');
    await page.getByTestId('create-session-submit').click();

    await expect(page.getByTestId('roster-session-smoke-worker')).toBeVisible();

    // 3. Open Web Terminal and verify reload preserves tmux session
    await page.getByTestId('tab-terminal').click();
    await expect(page.getByTestId('xterm-container')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('roster-session-smoke-worker')).toBeVisible();
    await page.getByTestId('roster-session-smoke-worker').click();

    // 4. Modify file in repo, inspect Git Diff, and Comment -> Send to Chat
    fs.writeFileSync(path.join(tempRepo, 'app.ts'), 'export const version = 2;\n', 'utf8');
    await page.getByTestId('tab-review').click();
    await expect(page.getByTestId('git-file-app.ts')).toBeVisible();
    await page.getByTestId('git-file-app.ts').click();
    await expect(page.getByTestId('git-diff-content')).toContainText('version = 2');

    await page.getByTestId('diff-comment-input').fill('Please add unit tests for version 2');
    await page.getByTestId('diff-comment-send').click();
    await expect(page.getByTestId('chat-input')).toHaveValue(/Please add unit tests for version 2/);

    // 5. Open Live Web Preview Proxy for localhost preview server
    await page.getByTestId('tab-review').click();
    await page.getByTestId('review-subtab-preview').click();
    await page.getByTestId('preview-port-input').fill(String(previewPort));
    await page.getByTestId('preview-port-open').click();

    const frame = page.frameLocator('[data-testid="preview-iframe"]');
    await expect(frame.locator('#preview-ok')).toHaveText('Live Preview Proxy Works!');
  });
});
