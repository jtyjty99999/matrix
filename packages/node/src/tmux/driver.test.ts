import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TmuxDriver, parseListPanesOutput } from './driver.js';
import { PtyManager } from '../pty/manager.js';

describe('TmuxDriver unit parsing', () => {
  it('parses delimited list-panes output including hub metadata options', () => {
    const raw =
      '$0\x1fcc-auth\x1f1700000000\x1f%0\x1f12345\x1f/tmp/repo\x1fclaude\x1f1\x1f0\x1f1\x1fclaude\x1flocal:$0\n' +
      '$1\x1funtracked\x1f1700000010\x1f%1\x1f22222\x1f/tmp\x1fzsh\x1f1\x1f0\x1f\x1f\x1f\n';
    const panes = parseListPanesOutput(raw);
    expect(panes).toHaveLength(2);
    expect(panes[0]).toMatchObject({
      tmuxSessionId: '$0',
      tmuxName: 'cc-auth',
      panePid: 12345,
      managed: true,
      agentKindHint: 'claude',
      hubSessionIdHint: 'local:$0',
    });
    expect(panes[1]).toMatchObject({
      tmuxSessionId: '$1',
      managed: false,
      agentKindHint: null,
    });
  });

  it('parses codex kind hint and @agent_hub_created_at from list-panes output', () => {
    const raw =
      '$0\x1fwork\x1f1700000000\x1f%0\x1f1001\x1f/tmp/a\x1fcodex\x1f1\x1f0\x1f1\x1fcodex\x1fsess_codex\x1f@0\x1f0\x1fcodex\x1f1\x1fCodex\x1frec_123\x1f1797506724672\n';
    const panes = parseListPanesOutput(raw);
    expect(panes).toHaveLength(1);
    expect(panes[0]).toMatchObject({
      agentKindHint: 'codex',
      hubSessionIdHint: 'sess_codex',
      windowCreatedAtMs: 1797506724672,
    });
  });

  it('parses window fields and @agent_hub_record_id from extended list-panes output', () => {
    const raw =
      '$0\x1fwork\x1f1700000000\x1f%0\x1f1001\x1f/tmp/a\x1fnode\x1f1\x1f0\x1f1\x1fclaude\x1fsess_a\x1f@0\x1f0\x1fapi\x1f1\x1fAPI Server\x1frec_111\n' +
      '$0\x1fwork\x1f1700000000\x1f%1\x1f1002\x1f/tmp/b\x1fpython\x1f1\x1f0\x1f1\x1fgeneric\x1fsess_b\x1f@1\x1f1\x1fvllm\x1f0\x1fGPU\x1frec_222\n';
    const panes = parseListPanesOutput(raw);
    expect(panes).toHaveLength(2);
    expect(panes[0]).toMatchObject({
      windowId: '@0',
      windowIndex: 0,
      windowName: 'api',
      windowActive: true,
      paneTitle: 'API Server',
      recordIdHint: 'rec_111',
    });
    expect(panes[1]).toMatchObject({
      windowId: '@1',
      windowIndex: 1,
      windowName: 'vllm',
      windowActive: false,
      recordIdHint: 'rec_222',
    });
  });
});

describe('TmuxDriver + PtyManager real tmux integration (isolated socket)', () => {
  let socketName: string;
  let driver: TmuxDriver;
  let tmpDir: string;

  beforeEach(() => {
    socketName = `ahub-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    driver = new TmuxDriver({ socketName });
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-tmux-'));
  });

  afterEach(() => {
    try {
      execFileSync('tmux', ['-L', socketName, 'kill-server'], { stdio: 'ignore' });
    } catch {
      // Already dead
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates, discovers, sends multiline input, attaches/detaches PTY safely, and kills session', async () => {
    const version = await driver.getVersion();
    expect(version).toMatch(/^tmux /);

    const created = await driver.createSession(
      { name: 'worker-1', cwd: tmpDir, agentKind: 'generic' },
      { env: { AGENT_SESSION_ID: 'test-sess-1' }, hubSessionId: 'test-sess-1' },
    );
    expect(created.tmuxName).toBe('worker-1');

    const panes = await driver.listPanes();
    expect(panes).toHaveLength(1);
    expect(panes[0]?.managed).toBe(true);
    expect(panes[0]?.hubSessionIdHint).toBe('test-sess-1');

    // Wait for interactive shell initialization before sending bracketed-paste multiline input
    await waitForAsync(async () => (await driver.capturePane(created.paneId, 5)).trim().length > 0, 8000);

    // Multiline input via bracketed paste buffer
    const markerFile = path.join(tmpDir, 'out.txt');
    await driver.sendInput(
      created.tmuxSessionId,
      `cat <<'EOF' > "${markerFile}"\nline-alpha\nline-beta\nEOF`,
      true,
    );

    await waitFor(
      () => fs.existsSync(markerFile) && fs.readFileSync(markerFile, 'utf8').includes('line-beta'),
      8000,
    );
    expect(fs.readFileSync(markerFile, 'utf8').trim()).toBe('line-alpha\nline-beta');

    // Attach PTY, receive output, resize, detach — tmux session MUST survive
    const ptyManager = new PtyManager({ socketArgs: driver.getSocketArgs() });
    const received: string[] = [];
    ptyManager.attach({
      streamId: 1,
      tmuxSessionId: created.tmuxSessionId,
      cols: 100,
      rows: 30,
      onData: (chunk) => received.push(Buffer.from(chunk).toString('utf8')),
      onClose: () => {},
    });

    ptyManager.resize(1, 120, 35);
    ptyManager.write(1, new TextEncoder().encode('echo PTY_LIVE_OK\r'));
    await waitFor(() => received.join('').includes('PTY_LIVE_OK'));

    ptyManager.close(1);
    expect(ptyManager.activeCount()).toBe(0);

    // Session still alive after PTY client detach!
    const panesAfterDetach = await driver.listPanes();
    expect(panesAfterDetach).toHaveLength(1);

    await driver.killSession(created.tmuxSessionId);
    const panesAfterKill = await driver.listPanes();
    expect(panesAfterKill).toHaveLength(0);

    // Vanished pane capture and repeated kill must not throw
    await expect(driver.capturePane('%99999', 40)).resolves.toBe('');
    await expect(driver.killSession(created.tmuxSessionId)).resolves.toBeUndefined();
  });

  it('returns empty string when capturing a pane that vanished while another session is alive', async () => {
    const first = await driver.createSession(
      { name: 'keeper', cwd: tmpDir, agentKind: 'generic' },
      { hubSessionId: 'keeper-sess' },
    );
    const second = await driver.createSession(
      { name: 'ephemeral', cwd: tmpDir, agentKind: 'generic' },
      { hubSessionId: 'ephemeral-sess' },
    );

    const panes = await driver.listPanes();
    const ephemeralPane = panes.find((p) => p.tmuxSessionId === second.tmuxSessionId);
    expect(ephemeralPane).toBeDefined();

    await driver.killSession(second.tmuxSessionId);
    // Server is still running because `keeper` is alive, so tmux returns "can't find pane"
    await expect(driver.capturePane(ephemeralPane!.paneId, 40)).resolves.toBe('');
    await expect(driver.killSession(second.tmuxSessionId)).resolves.toBeUndefined();

    await driver.killSession(first.tmuxSessionId);
  });

  it('creates multiple windows inside one tmux session with independent record IDs and kills only one window', async () => {
    const dirA = path.join(tmpDir, 'svc-a');
    const dirB = path.join(tmpDir, 'svc-b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });

    const w1 = await driver.createOrAttachWindow(
      {
        name: 'work-stack',
        windowName: 'api',
        cwd: dirA,
        agentKind: 'generic',
        attachExistingSession: true,
      },
      { hubSessionId: 'sess-w1', recordId: 'rec_w1', shellOnly: true },
    );
    const w2 = await driver.createOrAttachWindow(
      {
        name: 'work-stack',
        windowName: 'worker',
        cwd: dirB,
        agentKind: 'claude',
        attachExistingSession: true,
      },
      { hubSessionId: 'sess-w2', recordId: 'rec_w2', shellOnly: true },
    );

    expect(w1.tmuxSessionId).toBe(w2.tmuxSessionId);
    expect(w1.windowId).not.toBe(w2.windowId);

    const panes = await driver.listPanes();
    expect(panes).toHaveLength(2);
    const p1 = panes.find((p) => p.windowId === w1.windowId);
    const p2 = panes.find((p) => p.windowId === w2.windowId);
    expect(p1?.recordIdHint).toBe('rec_w1');
    expect(p1?.hubSessionIdHint).toBe('sess-w1');
    expect(p1?.windowName).toBe('api');
    expect(p2?.recordIdHint).toBe('rec_w2');
    expect(p2?.hubSessionIdHint).toBe('sess-w2');
    expect(p2?.windowName).toBe('worker');

    // Attach PTY specifically to window 2
    const ptyManager = new PtyManager({ socketArgs: driver.getSocketArgs() });
    const received: string[] = [];
    ptyManager.attach({
      streamId: 2,
      tmuxSessionId: w2.tmuxSessionId,
      tmuxWindowId: w2.windowId,
      cols: 100,
      rows: 30,
      onData: (chunk) => received.push(Buffer.from(chunk).toString('utf8')),
      onClose: () => {},
    });
    ptyManager.write(2, new TextEncoder().encode('pwd\r'));
    await waitFor(() => received.join('').includes('svc-b'));
    ptyManager.close(2);

    // Kill only window 2 -> window 1 must survive
    await driver.killWindow(w2.windowId);
    const remaining = await driver.listPanes();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.windowId).toBe(w1.windowId);
  });

  it('records codex hints, window creation time, and waits for a ready shell before launching', async () => {
    const markerFile = path.join(tmpDir, 'launched.txt');
    const created = await driver.createOrAttachWindow(
      {
        name: 'codex-launch',
        cwd: tmpDir,
        agentKind: 'codex',
        command: `echo launched > "${markerFile}"`,
        attachExistingSession: true,
      },
      { hubSessionId: 'sess-codex-launch' },
    );

    await waitFor(
      () => fs.existsSync(markerFile) && fs.readFileSync(markerFile, 'utf8').trim() === 'launched',
      4000,
    );
    const panes = await driver.listPanes();
    const pane = panes.find((p) => p.windowId === created.windowId);
    expect(pane?.agentKindHint).toBe('codex');
    expect(pane?.windowCreatedAtMs).toEqual(expect.any(Number));
  });
});

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('Timed out waiting for condition');
}

async function waitForAsync(predicate: () => Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for async condition');
}
