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

    // Multiline input via bracketed paste buffer
    const markerFile = path.join(tmpDir, 'out.txt');
    await driver.sendInput(
      created.tmuxSessionId,
      `cat <<'EOF' > "${markerFile}"\nline-alpha\nline-beta\nEOF`,
      true,
    );

    await waitFor(() => fs.existsSync(markerFile) && fs.readFileSync(markerFile, 'utf8').includes('line-beta'));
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
