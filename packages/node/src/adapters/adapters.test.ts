import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DiscoveredPane, TmuxDriver } from '../tmux/driver.js';
import {
  LocalHookServer,
  type CodexHookCallbackPayload,
  type HookEventCallbackPayload,
  type ShellHookCallbackPayload,
} from '../hooks/hook-server.js';
import { ClaudeAdapter, encodeClaudeProjectDir } from './claude-adapter.js';
import { DshAdapter, dshProjectDirName } from './dsh-adapter.js';
import { GenericAdapter, stripAnsi } from './generic-adapter.js';
import { parsePsOutput, ProcessTree } from './proc-tree.js';

type ZstdCompressFn = (input: Buffer) => Buffer;
const zstdCompressSync = (zlib as unknown as { zstdCompressSync: ZstdCompressFn }).zstdCompressSync;

function makePane(overrides: Partial<DiscoveredPane> = {}): DiscoveredPane {
  return {
    tmuxSessionId: '$1',
    tmuxName: 'agent-1',
    sessionCreatedSec: Math.floor(Date.now() / 1000),
    paneId: '%1',
    panePid: 1000,
    cwd: '/tmp/project',
    currentCommand: 'zsh',
    active: true,
    paneDead: false,
    managed: true,
    agentKindHint: null,
    hubSessionIdHint: 'sess-1',
    windowId: '@1',
    windowIndex: 0,
    windowName: 'main',
    windowActive: true,
    paneTitle: '',
    recordIdHint: null,
    ...overrides,
  };
}

describe('ProcessTree', () => {
  it('parses ps output and finds transitive descendants', () => {
    const output = [
      '  100   1 zsh -zsh',
      '  200 100 node /usr/local/bin/claude --verbose',
      '  300 200 rg --files',
      '  400   1 unrelated',
    ].join('\n');
    const tree = new ProcessTree(parsePsOutput(output));
    const descendants = tree.getDescendants(100);
    expect(descendants.map((p) => p.pid)).toEqual([100, 200, 300]);
  });
});

describe('ClaudeAdapter', () => {
  let tmpDir: string;
  let projectDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-claude-'));
    projectDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'sessions'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('correlates PID registry, tails JSONL incrementally, and pairs tool calls', async () => {
    const extId = 'claude-ext-1';
    fs.writeFileSync(
      path.join(tmpDir, 'sessions', '200.json'),
      JSON.stringify({ pid: 200, sessionId: extId, cwd: projectDir, status: 'busy' }),
    );
    const transcriptDir = path.join(tmpDir, 'projects', encodeClaudeProjectDir(projectDir));
    fs.mkdirSync(transcriptDir, { recursive: true });
    const transcriptPath = path.join(transcriptDir, `${extId}.jsonl`);

    const line1 = JSON.stringify({
      type: 'ai-title',
      title: 'Fix auth redirect',
      timestamp: '2026-12-12T00:00:01Z',
    });
    const line2 = JSON.stringify({
      type: 'user',
      uuid: 'u1',
      timestamp: '2026-12-12T00:00:02Z',
      message: { role: 'user', content: 'Please inspect auth.ts' },
    });
    const line3 = JSON.stringify({
      type: 'assistant',
      uuid: 'a1',
      apiBlockIndex: 0,
      timestamp: '2026-12-12T00:00:03Z',
      message: {
        id: 'msg-1',
        model: 'claude-opus-5',
        content: [
          { type: 'thinking', thinking: 'Checking auth module' },
          { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'auth.ts' } },
        ],
        usage: { input_tokens: 1200, output_tokens: 150, cache_read_input_tokens: 800 },
      },
    });
    fs.writeFileSync(transcriptPath, `${line1}\n${line2}\n${line3}\n`);

    const adapter = new ClaudeAdapter({ claudeDir: tmpDir });
    const pane = makePane({ cwd: projectDir, agentKindHint: 'claude' });
    const procs = [{ pid: 200, ppid: 1000, comm: 'claude', args: 'claude' }];

    const poll1 = await adapter.poll('sess-1', pane, procs);
    expect(poll1.matched).toBe(true);
    expect(poll1.externalSessionId).toBe(extId);
    expect(poll1.title).toBe('Fix auth redirect');
    expect(poll1.usage?.inputTokens).toBe(1200);
    expect(poll1.newItems.map((i) => i.kind)).toEqual(['user_message', 'thinking', 'tool_call']);

    // Append tool_result + final assistant text + end_turn
    const line4 = JSON.stringify({
      type: 'user',
      uuid: 'u2',
      timestamp: '2026-12-12T00:00:04Z',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'export const ok = true;' }],
      },
    });
    const line5 = JSON.stringify({
      type: 'assistant',
      uuid: 'a2',
      apiBlockIndex: 1,
      timestamp: '2026-12-12T00:00:05Z',
      message: {
        id: 'msg-1',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Auth module looks solid.' }],
      },
    });
    fs.appendFileSync(transcriptPath, `${line4}\n${line5}\n`);

    const poll2 = await adapter.poll('sess-1', pane, procs);
    expect(poll2.newItems).toHaveLength(2);
    const updatedTool = poll2.newItems[0];
    expect(updatedTool?.kind).toBe('tool_call');
    if (updatedTool?.kind === 'tool_call') {
      expect(updatedTool.status).toBe('done');
      expect(updatedTool.output).toContain('ok = true');
    }
    expect(poll2.statusSignals.some((s) => s.type === 'work_finished')).toBe(true);
    expect(adapter.getTimeline('sess-1')).toHaveLength(4);
  });
});

describe('DshAdapter', () => {
  let tmpDir: string;
  let projectDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-dsh-'));
    projectDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(projectDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('decompresses concatenated zstd frames incrementally and handles torn frames', async () => {
    const slug = dshProjectDirName(projectDir);
    const sessionDir = path.join(tmpDir, 'sessions', slug, 'dsh-s1');
    fs.mkdirSync(sessionDir, { recursive: true });
    const zstdPath = path.join(sessionDir, 'session.jsonl.zstd');

    const frame1 = zstdCompressSync(
      Buffer.from(
        [
          JSON.stringify({ type: 'session', id: 'dsh-s1', cwd: projectDir }),
          JSON.stringify({ type: 'session/title', seq: 1, time: 100, data: { title: 'Refactor parser' } }),
          JSON.stringify({ type: 'user/message', seq: 2, time: 101, data: { content: 'Refactor it' } }),
          JSON.stringify({
            type: 'approval/asked',
            seq: 3,
            time: 102,
            data: { requestId: 'ap-1', toolName: 'bash', summary: 'Run rm -rf dist' },
          }),
        ].join('\n') + '\n',
        'utf8',
      ),
    );
    fs.writeFileSync(zstdPath, frame1);

    const adapter = new DshAdapter({ dshHome: tmpDir });
    const pane = makePane({ cwd: projectDir, agentKindHint: 'dsh' });
    const procs = [{ pid: 300, ppid: 1000, comm: 'node', args: 'node dsh' }];

    const poll1 = await adapter.poll('sess-dsh', pane, procs);
    expect(poll1.matched).toBe(true);
    expect(poll1.title).toBe('Refactor parser');
    expect(poll1.newItems.map((i) => i.kind)).toEqual(['user_message', 'approval_request']);
    expect(poll1.statusSignals.some((s) => s.type === 'approval_requested')).toBe(true);

    // Append truncated garbage bytes (simulating torn concurrent write) -> must not crash
    fs.appendFileSync(zstdPath, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00]));
    const pollTorn = await adapter.poll('sess-dsh', pane, procs);
    expect(pollTorn.newItems).toHaveLength(0);

    // Rewrite cleanly with second concatenated zstd frame
    const frame2 = zstdCompressSync(
      Buffer.from(
        [
          JSON.stringify({
            type: 'approval/decided',
            seq: 4,
            time: 103,
            data: { requestId: 'ap-1', outcome: 'allow_once' },
          }),
          JSON.stringify({
            type: 'assistant/message',
            seq: 5,
            time: 104,
            data: { content: 'Done refactoring!', usage: { inputTokens: 500, outputTokens: 80 } },
          }),
          JSON.stringify({ type: 'turn/end', seq: 6, time: 105, data: { reason: { kind: 'completed' } } }),
        ].join('\n') + '\n',
        'utf8',
      ),
    );
    fs.writeFileSync(zstdPath, Buffer.concat([frame1, frame2]));

    const poll2 = await adapter.poll('sess-dsh', pane, procs);
    expect(poll2.newItems.map((i) => i.kind)).toEqual(['approval_request', 'assistant_text']);
    expect(poll2.usage?.inputTokens).toBe(500);
    expect(poll2.statusSignals.some((s) => s.type === 'approval_resolved')).toBe(true);
    expect(poll2.statusSignals.some((s) => s.type === 'work_finished')).toBe(true);
  });
});

describe('GenericAdapter', () => {
  it('strips ANSI and detects pane output activity', async () => {
    let output = '\u001b[32mready>\u001b[0m\n';
    const fakeTmux = {
      capturePane: async () => output,
    } as unknown as TmuxDriver;

    expect(stripAnsi('\u001b[31mERROR\u001b[0m')).toBe('ERROR');
    const adapter = new GenericAdapter(fakeTmux);
    const pane = makePane({ agentKindHint: 'generic' });

    const r1 = await adapter.poll('gen-1', pane, []);
    expect(r1.lastSnippet).toBe('ready>');
    expect(r1.statusSignals).toHaveLength(0);

    output = '\u001b[32mcompiling...\u001b[0m\n';
    const r2 = await adapter.poll('gen-1', pane, []);
    expect(r2.statusSignals.some((s) => s.type === 'work_started')).toBe(true);
  });

  it('handles vanished pane errors from capturePane without throwing', async () => {
    const fakeTmux = {
      capturePane: async () => {
        throw new Error("tmux capture-pane failed: can't find pane: %2");
      },
    } as unknown as TmuxDriver;

    const adapter = new GenericAdapter(fakeTmux);
    const pane = makePane({ agentKindHint: 'generic' });

    const res = await adapter.poll('gen-vanished', pane, []);
    expect(res.matched).toBe(true);
    expect(res.statusSignals).toEqual([]);
    expect(res.newItems).toEqual([]);
  });
});

describe('LocalHookServer', () => {
  let server: LocalHookServer;
  const received: HookEventCallbackPayload[] = [];
  const receivedShell: ShellHookCallbackPayload[] = [];
  const receivedCodex: CodexHookCallbackPayload[] = [];

  beforeEach(async () => {
    received.length = 0;
    receivedShell.length = 0;
    receivedCodex.length = 0;
    server = new LocalHookServer({
      secret: 'test-hook-secret',
      onHook: (ev) => received.push(ev),
      onShellHook: (ev) => receivedShell.push(ev),
      onCodexHook: (ev) => receivedCodex.push(ev),
    });
    await server.start(0);
  });

  afterEach(async () => {
    await server.stop();
  });

  it('rejects unauthenticated requests and delivers authenticated Claude and Shell hook events', async () => {
    const resUnauthorized = await fetch(server.getHookUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agent-hook-secret': 'wrong' },
      body: JSON.stringify({ hook_event_name: 'Stop' }),
    });
    expect(resUnauthorized.status).toBe(401);

    const resOk = await fetch(`${server.getHookUrl()}?sessionId=sess-99`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agent-hook-secret': 'test-hook-secret' },
      body: JSON.stringify({
        hook_event_name: 'PermissionRequest',
        session_id: 'claude-ext-99',
        tool_name: 'Bash',
        message: 'Allow npm test?',
      }),
    });
    expect(resOk.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]?.hubSessionId).toBe('sess-99');
    expect(received[0]?.eventName).toBe('PermissionRequest');
    expect(received[0]?.payload.tool_name).toBe('Bash');

    const resShellUnauth = await fetch(server.getShellHookUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agent-hook-secret': 'wrong' },
      body: JSON.stringify({ command: 'git status' }),
    });
    expect(resShellUnauth.status).toBe(401);

    const resShellOk = await fetch(`${server.getShellHookUrl()}?sessionId=sess-99&recordId=rec_abc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agent-hook-secret': 'test-hook-secret' },
      body: JSON.stringify({ command: 'git status -s', cwd: '/tmp/repo' }),
    });
    expect(resShellOk.status).toBe(200);
    expect(receivedShell).toHaveLength(1);
    expect(receivedShell[0]?.command).toBe('git status -s');
    expect(receivedShell[0]?.recordId).toBe('rec_abc');
    expect(receivedShell[0]?.hubSessionId).toBe('sess-99');

    const resCodex = await fetch(`${server.getCodexHookUrl()}?sessionId=sess-codex`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agent-hook-secret': 'test-hook-secret' },
      body: JSON.stringify({
        hook_event_name: 'PermissionRequest',
        session_id: 'codex-thread-9',
        cwd: '/tmp/repo',
        tool_name: 'Bash',
        reason: 'Allow codex command?',
      }),
    });
    expect(resCodex.status).toBe(200);
    expect(receivedCodex).toHaveLength(1);
    expect(receivedCodex[0]?.eventName).toBe('PermissionRequest');
    expect(receivedCodex[0]?.externalSessionId).toBe('codex-thread-9');
    expect(receivedCodex[0]?.hubSessionId).toBe('sess-codex');
    expect(receivedCodex[0]?.payload.tool_name).toBe('Bash');

    const resCodexAlt = await fetch(server.getCodexHookUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agent-hook-secret': 'test-hook-secret' },
      body: JSON.stringify({ event_name: 'Stop', thread_id: 'codex-thread-9' }),
    });
    expect(resCodexAlt.status).toBe(200);
    expect(receivedCodex[1]?.eventName).toBe('Stop');
    expect(receivedCodex[1]?.externalSessionId).toBe('codex-thread-9');
  });
});
