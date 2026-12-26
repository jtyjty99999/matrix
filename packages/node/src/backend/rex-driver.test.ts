import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompositeBackendDriver, CompositeStreamDriver } from './composite.js';
import { NodeBackendMetaStore } from './meta-store.js';
import {
  inferAgentKindFromRexApp,
  isRexId,
  mapRexKeyName,
  normalizeRexProgramState,
  RexDriver,
} from './rex-driver.js';
import { parseXtermInputForRex, RexTerminalStreamDriver } from './rex-stream.js';
import type { SessionBackendDriver, TerminalStreamDriver } from './types.js';

describe('RexDriver & Rex 1.0.1 JSON protocol', () => {
  let tmpDir: string;
  let metaPath: string;
  let repoDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-rex-test-'));
    metaPath = path.join(tmpDir, 'rex-meta.json');
    repoDir = path.join(tmpDir, 'project');
    fs.mkdirSync(repoDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('discovers multiple tiled terminal blocks in one Rex window and maps OSC 7501/7577 metadata', async () => {
    const calls: Array<{ readonly args: readonly string[]; readonly stdin?: string }> = [];
    const driver = new RexDriver({
      metaStorePath: metaPath,
      execRunner: async (args, stdin) => {
        calls.push({ args, stdin });
        const cmd = args.filter((a) => !a.startsWith('--autostart'));
        if (cmd[0] === 'ls') {
          return JSON.stringify({
            sessions: [{ session_id: 'session:s1', label: 'Onboarding' }],
          });
        }
        if (cmd[0] === 'session' && cmd[1] === 'inspect') {
          return JSON.stringify({
            session_id: 'session:s1',
            label: 'Onboarding',
            active_window_id: 'window:w1',
            windows: [
              {
                window_id: 'window:w1',
                label: 'Workspace',
                focused_block_id: 'block:b1',
              },
            ],
          });
        }
        if (cmd[0] === 'block' && cmd[1] === 'ls') {
          return JSON.stringify({
            blocks: [
              {
                block_id: 'block:b1',
                label: 'shell',
                creator_name: 'com.superlogical.terminal',
                window_id: 'window:w1',
              },
              {
                block_id: 'block:b2',
                label: 'logs',
                creator_name: 'com.superlogical.terminal',
                window_id: 'window:w1',
              },
              {
                block_id: 'block:nonterm',
                label: 'browser',
                creator_name: 'com.superlogical.webview',
                window_id: 'window:w1',
              },
            ],
          });
        }
        if (cmd[0] === 'block' && cmd[1] === 'call') {
          const blockId = cmd[cmd.indexOf('-b') + 1];
          const method = cmd[cmd.length - 1];
          if (method === 'process') {
            return JSON.stringify(
              blockId === 'block:b1'
                ? {
                    last_exit: null,
                    child: { pid: 29900, name: 'claude', cwd: repoDir },
                    foreground: { pid: 29900, name: 'claude', cwd: repoDir },
                    home: tmpDir,
                  }
                : {
                    last_exit: null,
                    child: { pid: 30100, name: 'zsh', cwd: repoDir },
                    foreground: { pid: 30101, name: 'vite', cwd: repoDir },
                    home: tmpDir,
                  },
            );
          }
          if (method === 'title') {
            return JSON.stringify({
              title: blockId === 'block:b1' ? 'Rex terminal migration' : 'Dev server',
            });
          }
          if (method === 'program_status') {
            return JSON.stringify(
              blockId === 'block:b1'
                ? {
                    records: [
                      {
                        state: 'working',
                        app: 'claude-code',
                        effective_app: 'claude-code',
                      },
                    ],
                  }
                : { records: [] },
            );
          }
          if (method === 'program_resume_records') {
            return JSON.stringify(
              blockId === 'block:b1'
                ? {
                    records: [
                      {
                        chosen: true,
                        command: ['claude', '--resume', '9414098c-093f-4f58-bebc-0351f6bc298f'],
                      },
                    ],
                  }
                : { records: [] },
            );
          }
        }
        return '{}';
      },
    });

    const panes = await driver.listPanes();
    // Both terminal blocks discovered; non-terminal block ignored.
    expect(panes).toHaveLength(2);
    expect(calls.every((c) => c.args.includes('--autostart=false'))).toBe(true);

    const claudePane = panes.find((p) => p.paneId === 'block:b1');
    const vitePane = panes.find((p) => p.paneId === 'block:b2');
    expect(claudePane?.backend).toBe('rex');
    expect(claudePane?.panePid).toBe(29900);
    expect(claudePane?.agentKindHint).toBe('claude');
    expect(claudePane?.nativeProgramState).toBe('working');
    expect(claudePane?.nativeResumeCommand).toBe(
      'claude --resume 9414098c-093f-4f58-bebc-0351f6bc298f',
    );
    expect(claudePane?.paneTitle).toBe('Rex terminal migration');
    expect(claudePane?.active).toBe(true);

    expect(vitePane?.currentCommand).toBe('vite');
    expect(vitePane?.active).toBe(false);
  });

  it('creates Rex session without leaking hook secrets into persisted --env and sends bracketed paste for CJK', async () => {
    const calls: Array<{ readonly args: readonly string[]; readonly stdin?: string }> = [];
    const driver = new RexDriver({
      metaStorePath: metaPath,
      execRunner: async (args, stdin) => {
        calls.push({ args, stdin });
        if (args.includes('new')) {
          return JSON.stringify({
            session_id: 'session:new-1',
            initial_windows: [{ window_id: 'window:w-1', block_ids: ['block:b-new'] }],
          });
        }
        return '';
      },
    });

    const created = await driver.createOrAttachWindow(
      { name: 'work', cwd: repoDir, agentKind: 'claude', windowName: 'Agent' },
      {
        hubSessionId: 'sess_abc',
        recordId: 'rec_1',
        env: {
          AGENT_SESSION_ID: 'sess_abc',
          AGENT_RECORD_ID: 'rec_1',
          AGENT_HUB_HOOK_SECRET: 'super-secret-must-not-persist',
        },
        shellOnly: true,
      },
    );

    expect(created.tmuxSessionId).toBe('session:new-1');
    expect(created.paneId).toBe('block:b-new');
    const createCall = calls.find((c) => c.args.includes('new'));
    expect(createCall?.args).toContain('AGENT_SESSION_ID=sess_abc');
    expect(createCall?.args.join(' ')).not.toContain('super-secret-must-not-persist');

    // Persisted in local meta store
    const store = new NodeBackendMetaStore(metaPath);
    expect(store.get('block:b-new')?.managed).toBe(true);
    expect(store.get('block:b-new')?.recordId).toBe('rec_1');

    // Send CJK text -> wrapped in bracketed paste via stdin + send-key enter
    await driver.sendInput('block:b-new', '测试多行\n输入', true, 'session:new-1');
    const sendCall = calls.find((c) => c.args.includes('send'));
    expect(sendCall?.stdin).toBe('\x1b[200~测试多行\n输入\x1b[201~');
    const enterCall = calls.find((c) => c.args.includes('send-key'));
    expect(enterCall?.args).toContain('enter');
  });

  it('maps key names, program states, app hints, and xterm keystrokes accurately', () => {
    expect(mapRexKeyName('C-c')).toBe('ctrl+c');
    expect(mapRexKeyName('Escape')).toBe('escape');
    expect(normalizeRexProgramState('working')).toBe('working');
    expect(normalizeRexProgramState('blocked')).toBe('blocked');
    expect(normalizeRexProgramState('done')).toBe('done');
    expect(inferAgentKindFromRexApp('claude-code')).toBe('claude');
    expect(inferAgentKindFromRexApp('codex')).toBe('codex');
    expect(isRexId('block:01a2')).toBe(true);
    expect(isRexId('%1')).toBe(false);

    expect(parseXtermInputForRex('ls\r\x03\x1b[A\x1b')).toEqual([
      { kind: 'raw', text: 'ls' },
      { kind: 'key', key: 'Enter' },
      { kind: 'key', key: 'C-c' },
      { kind: 'key', key: 'Up' },
      { kind: 'key', key: 'Escape' },
    ]);
  });

  it('streams VT snapshots in RexTerminalStreamDriver and forwards write/resize cleanly', async () => {
    const writes: string[] = [];
    const keys: string[] = [];
    const resizes: string[] = [];
    const driver = new RexDriver({
      metaStorePath: metaPath,
      execRunner: async (args, stdin) => {
        if (args.includes('capture')) {
          return '\x1b[32mready>\x1b[0m';
        }
        if (args.includes('send') && stdin !== undefined) {
          writes.push(stdin);
        }
        if (args.includes('send-key')) {
          keys.push(args[args.length - 1] ?? '');
        }
        if (args.includes('resize')) {
          resizes.push(args[args.length - 1] ?? '');
        }
        return '';
      },
    });

    const stream = new RexTerminalStreamDriver(driver, { pollIntervalMs: 60_000 });
    const received: string[] = [];
    stream.attach({
      streamId: 7,
      backend: 'rex',
      tmuxSessionId: 'session:s1',
      paneId: 'block:b1',
      cols: 120,
      rows: 40,
      onData: (chunk) => received.push(Buffer.from(chunk).toString('utf8')),
      onClose: vi.fn(),
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(received.length).toBe(1);
    expect(received[0]).toContain('\x1b[32mready>\x1b[0m');

    stream.write(7, new Uint8Array(Buffer.from('hi\r', 'utf8')));
    stream.resize(7, 100, 30);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(writes).toEqual(['hi']);
    expect(keys).toEqual(['enter']);
    expect(resizes).toEqual(['{"cols":100,"rows":30}']);

    stream.close(7);
    expect(stream.activeCount()).toBe(0);
  });

  it('routes operations by ID prefix in CompositeBackendDriver & CompositeStreamDriver', async () => {
    const tmuxSend = vi.fn(async () => undefined);
    const rexSend = vi.fn(async () => undefined);
    const tmuxMock = {
      kind: 'tmux',
      capabilities: {
        interactivePty: 'native',
        unitGranularity: 'window',
        nativeEvents: false,
        nativeProcessState: false,
        nativeResumeRecords: false,
        nativeFocus: false,
      },
      getVersion: async () => 'tmux 3.5a',
      listPanes: async () => [],
      hasSession: async () => false,
      createOrAttachWindow: vi.fn(),
      adoptSession: vi.fn(),
      renameSession: vi.fn(),
      killWindow: vi.fn(),
      killSession: vi.fn(),
      sendInput: tmuxSend,
      sendKey: vi.fn(),
      capturePane: vi.fn(async () => ''),
    } as unknown as SessionBackendDriver;

    const rexMock = {
      kind: 'rex',
      capabilities: {
        interactivePty: 'snapshot',
        unitGranularity: 'block',
        nativeEvents: true,
        nativeProcessState: true,
        nativeResumeRecords: true,
        nativeFocus: true,
      },
      getVersion: async () => 'rex 1.0.1',
      listPanes: async () => [],
      hasSession: async () => false,
      createOrAttachWindow: vi.fn(),
      adoptSession: vi.fn(),
      focusUnit: vi.fn(),
      renameSession: vi.fn(),
      killWindow: vi.fn(),
      killSession: vi.fn(),
      sendInput: rexSend,
      sendKey: vi.fn(),
      capturePane: vi.fn(async () => ''),
      subscribeEvents: () => () => undefined,
    } as unknown as RexDriver;

    const composite = new CompositeBackendDriver({ tmux: tmuxMock, rex: rexMock });
    expect(composite.getAvailableBackends()).toEqual(['rex', 'tmux']);
    expect(await composite.getVersion()).toBe('tmux 3.5a + rex 1.0.1');
    await composite.sendInput('block:123', 'hello', true, 'session:abc');
    await composite.sendInput('%1', 'world', true, '$0');
    expect(rexSend).toHaveBeenCalledTimes(1);
    expect(tmuxSend).toHaveBeenCalledTimes(1);

    await composite.createOrAttachWindow({
      name: 'rex-demo',
      cwd: '/tmp',
      agentKind: 'claude',
      backend: 'rex',
      attachExistingSession: false,
    });
    await composite.createOrAttachWindow({
      name: 'tmux-demo',
      cwd: '/tmp',
      agentKind: 'claude',
      backend: 'tmux',
      attachExistingSession: false,
    });
    expect(rexMock.createOrAttachWindow).toHaveBeenCalledTimes(1);
    expect(tmuxMock.createOrAttachWindow).toHaveBeenCalledTimes(1);

    const tmuxStream: TerminalStreamDriver = {
      attach: vi.fn(),
      write: vi.fn(),
      resize: vi.fn(),
      close: vi.fn(),
      closeAll: vi.fn(),
      activeCount: () => 0,
    };
    const rexStream: TerminalStreamDriver = {
      attach: vi.fn(),
      write: vi.fn(),
      resize: vi.fn(),
      close: vi.fn(),
      closeAll: vi.fn(),
      activeCount: () => 0,
    };
    const compStream = new CompositeStreamDriver(tmuxStream, rexStream);
    compStream.attach({
      streamId: 1,
      backend: 'rex',
      tmuxSessionId: 'session:abc',
      paneId: 'block:123',
      cols: 80,
      rows: 24,
      onData: vi.fn(),
      onClose: vi.fn(),
    });
    compStream.attach({
      streamId: 2,
      backend: 'tmux',
      tmuxSessionId: '$0',
      cols: 80,
      rows: 24,
      onData: vi.fn(),
      onClose: vi.fn(),
    });
    expect(rexStream.attach).toHaveBeenCalledTimes(1);
    expect(tmuxStream.attach).toHaveBeenCalledTimes(1);
  });
});
