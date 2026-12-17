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
import {
  CodexAdapter,
  extractCodexResumeThreadId,
  formatCodexPolicy,
  isCodexProcess,
} from './codex-adapter.js';
import {
  createInitialCodexTailState,
  detectCodexApprovalPrompt,
  parseCodexRolloutLine,
} from './codex-parser.js';
import { DshAdapter, dshProjectDirName } from './dsh-adapter.js';
import { GenericAdapter, stripAnsi } from './generic-adapter.js';
import { locateLatestCodexRollout } from './codex-rollout.js';
import { parsePsOutput, ProcessTree } from './proc-tree.js';
import { resolveEffectiveAgentKind } from './types.js';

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

describe('CodexAdapter', () => {
  const threadId = '0196a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
  const rolloutName = `rollout-2026-12-17T00-00-00-${threadId}.jsonl`;
  let tmpDir: string;
  let projectDir: string;
  let rolloutPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-codex-'));
    projectDir = path.join(tmpDir, 'workspace');
    const dayDir = path.join(tmpDir, 'sessions', '2026', '12', '17');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(dayDir, { recursive: true });
    rolloutPath = path.join(dayDir, rolloutName);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function sessionMetaLine(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      timestamp: '2026-12-17T00:00:00.000Z',
      type: 'session_meta',
      payload: {
        id: threadId,
        cwd: projectDir,
        originator: 'codex_cli_rs',
        source: 'cli',
        cli_version: '0.159.2',
        git: { branch: 'feat/codex' },
        ...overrides,
      },
    });
  }

  function coreLines(): string[] {
    return [
      sessionMetaLine(),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:01.000Z',
        type: 'turn_context',
        payload: {
          turn_id: 'turn-1',
          cwd: projectDir,
          model: 'gpt-5.1-codex',
          approval_policy: 'on-request',
          sandbox_policy: 'workspace-write',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:02.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>x</cwd>\n</environment_context>' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:03.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Fix failing tests' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:04.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: 'pnpm test' }),
          call_id: 'call_1',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:05.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'call_1',
          output: JSON.stringify({
            output: 'Chunk ID: abc\nWall time: 0.1 seconds\nOutput:\nall green\n',
            metadata: { exit_code: 0 },
          }),
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:06.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Tests pass now.' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:07.000Z',
        type: 'response_item',
        payload: { type: 'reasoning', encrypted_content: 'encrypted-blob' },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:08.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: {
              input_tokens: 100,
              cached_input_tokens: 20,
              output_tokens: 30,
              reasoning_output_tokens: 5,
              total_tokens: 155,
            },
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:09.000Z',
        type: 'event_msg',
        payload: { type: 'task_started' },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:10.000Z',
        type: 'event_msg',
        payload: { type: 'task_complete' },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T00:00:11.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'Fix failing tests' },
      }),
    ];
  }

  it('tails rollout JSONL, maps messages/tools/usage, dedupes event_msg, and completes on append', async () => {
    fs.writeFileSync(rolloutPath, `${coreLines().join('\n')}\n`);
    const adapter = new CodexAdapter({ codexHome: tmpDir });
    const pane = makePane({ cwd: projectDir, agentKindHint: 'codex' });
    const procs = [
      {
        pid: 500,
        ppid: 1000,
        comm: 'codex',
        args: 'codex --model gpt-5.1-codex --sandbox workspace-write --search',
      },
    ];

    const poll1 = await adapter.poll('sess-codex', pane, procs);
    expect(poll1.matched).toBe(true);
    expect(poll1.agentKind).toBe('codex');
    expect(poll1.externalSessionId).toBe(threadId);
    expect(poll1.title).toBe('Fix failing tests');
    expect(poll1.permissionMode).toBe('approval=on-request · sandbox=workspace-write');
    expect(poll1.approvalPolicy).toBe('on-request');
    expect(poll1.sandboxPolicy).toBe('workspace-write');
    expect(poll1.usage).toEqual({
      inputTokens: 100,
      outputTokens: 30,
      cacheReadTokens: 20,
      model: 'gpt-5.1-codex',
    });
    expect(poll1.agentArgs).toEqual(['--model', 'gpt-5.1-codex', '--sandbox', 'workspace-write', '--search']);
    expect(poll1.newItems.map((i) => i.kind)).toEqual([
      'user_message',
      'tool_call',
      'tool_call',
      'assistant_text',
      'usage_summary',
    ]);
    const doneTool = poll1.newItems[2];
    expect(doneTool?.kind).toBe('tool_call');
    if (doneTool?.kind === 'tool_call') {
      expect(doneTool.status).toBe('done');
      expect(doneTool.output).toContain('all green');
      expect(doneTool.output).not.toContain('Chunk ID:');
    }
    expect(poll1.statusSignals.some((s) => s.type === 'work_started')).toBe(true);
    expect(poll1.statusSignals.some((s) => s.type === 'work_finished')).toBe(true);
    expect(adapter.getTimeline('sess-codex').map((i) => i.kind)).toEqual([
      'user_message',
      'tool_call',
      'assistant_text',
      'usage_summary',
    ]);

    // Partial trailing line is buffered until completed
    const nextLine = JSON.stringify({
      timestamp: '2026-12-17T00:00:12.000Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Second reply' }],
      },
    });
    const cut = Math.floor(nextLine.length / 2);
    fs.appendFileSync(rolloutPath, nextLine.slice(0, cut));
    const pollPartial = await adapter.poll('sess-codex', pane, procs);
    expect(pollPartial.newItems).toHaveLength(0);
    fs.appendFileSync(rolloutPath, `${nextLine.slice(cut)}\n`);
    const poll2 = await adapter.poll('sess-codex', pane, procs);
    expect(poll2.newItems).toHaveLength(1);
    expect(poll2.newItems[0]?.kind).toBe('assistant_text');
    if (poll2.newItems[0]?.kind === 'assistant_text') {
      expect(poll2.newItems[0].text).toBe('Second reply');
    }
  });

  it('maps failed tool exits and redacts sensitive values in tool input/output', async () => {
    fs.writeFileSync(rolloutPath, `${sessionMetaLine()}\n`);
    fs.appendFileSync(
      rolloutPath,
      `${[
        JSON.stringify({
          timestamp: '2026-12-17T00:01:00.000Z',
          type: 'response_item',
          payload: {
            type: 'function_call',
            name: 'shell',
            arguments: JSON.stringify({ cmd: 'echo OPENAI_API_KEY=sk-secret-1234567890' }),
            call_id: 'call_fail',
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-17T00:01:01.000Z',
          type: 'response_item',
          payload: {
            type: 'function_call_output',
            call_id: 'call_fail',
            output: JSON.stringify({
              output: 'Authorization: Bearer supersecret.token.abc',
              metadata: { exit_code: 2 },
            }),
          },
        }),
      ].join('\n')}\n`,
    );
    const adapter = new CodexAdapter({ codexHome: tmpDir });
    const pane = makePane({ cwd: projectDir, agentKindHint: 'codex' });
    const poll = await adapter.poll('sess-codex', pane, []);
    const call = poll.newItems[0];
    expect(call?.kind).toBe('tool_call');
    if (call?.kind === 'tool_call') {
      expect(JSON.stringify(call.input)).not.toContain('sk-secret-1234567890');
    }
    const output = poll.newItems[1];
    expect(output?.kind).toBe('tool_call');
    if (output?.kind === 'tool_call') {
      expect(output.status).toBe('error');
      expect(output.output).not.toContain('supersecret.token.abc');
    }
  });

  it('filters subagent/fork rollouts, matches cwd, and reads zstd-compressed rollouts', async () => {
    fs.writeFileSync(rolloutPath, `${sessionMetaLine()}\n`);
    const older = new Date(Date.now() - 60_000);
    fs.utimesSync(rolloutPath, older, older);

    const subDir = path.join(tmpDir, 'sessions', '2026', '12', '17');
    const subPath = path.join(
      subDir,
      'rollout-2026-12-17T00-00-01-11111111-1111-7111-8111-111111111111.jsonl',
    );
    fs.writeFileSync(
      subPath,
      `${sessionMetaLine({
        id: '11111111-1111-7111-8111-111111111111',
        source: { subagent: 'worker' },
        parent_thread_id: threadId,
      })}\n`,
    );
    const newer = new Date(Date.now() + 5_000);
    fs.utimesSync(subPath, newer, newer);

    const located = locateLatestCodexRollout(tmpDir, projectDir);
    expect(located?.sessionId).toBe(threadId);
    expect(located?.filePath).toBe(rolloutPath);
    expect(locateLatestCodexRollout(tmpDir, path.join(tmpDir, 'other-cwd'))).toBeNull();

    // Replace with a zstd-compressed rollout
    fs.rmSync(rolloutPath);
    fs.rmSync(subPath);
    const zstPath = `${rolloutPath}.zst`;
    const frame1 = zstdCompressSync(
      Buffer.from(
        [
          sessionMetaLine(),
          JSON.stringify({
            timestamp: '2026-12-17T00:02:00.000Z',
            type: 'response_item',
            payload: {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: 'Compressed prompt' }],
            },
          }),
        ].join('\n') + '\n',
        'utf8',
      ),
    );
    fs.writeFileSync(zstPath, frame1);
    const adapter = new CodexAdapter({ codexHome: tmpDir });
    const pane = makePane({ cwd: projectDir, agentKindHint: 'codex' });
    const poll1 = await adapter.poll('sess-zst', pane, []);
    expect(poll1.title).toBe('Compressed prompt');
    expect(poll1.newItems.map((i) => i.kind)).toContain('user_message');

    // Torn trailing bytes must not crash the adapter
    fs.appendFileSync(zstPath, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00]));
    expect((await adapter.poll('sess-zst', pane, [])).newItems).toHaveLength(0);

    const frame2 = zstdCompressSync(
      Buffer.from(
        JSON.stringify({
          timestamp: '2026-12-17T00:02:01.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Compressed answer' }],
          },
        }) + '\n',
        'utf8',
      ),
    );
    fs.writeFileSync(zstPath, Buffer.concat([frame1, frame2]));
    const poll2 = await adapter.poll('sess-zst', pane, []);
    expect(poll2.newItems.map((i) => i.kind)).toEqual(['assistant_text']);
  });

  it('parses codex-cli 0.178 rollout format with thread_settings_applied and token_usage_record', async () => {
    const lines = [
      JSON.stringify({
        timestamp: '2026-12-17T09:51:12.322Z',
        ordinal: 0,
        type: 'session_meta',
        payload: {
          session_id: threadId,
          id: threadId,
          cwd: projectDir,
          originator: 'codex-tui',
          cli_version: '0.178.0',
          source: 'vscode',
          thread_source: 'user',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:51:12.323Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 'turn-1' },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:51:12.338Z',
        type: 'response_item',
        payload: {
          type: 'message',
          id: 'msg_dev',
          role: 'developer',
          content: [{ type: 'input_text', text: 'You are Codex' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:51:12.338Z',
        type: 'response_item',
        payload: {
          type: 'message',
          id: 'msg_env',
          role: 'user',
          content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>x</cwd>\n</environment_context>' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:51:12.339Z',
        type: 'turn_context',
        payload: { turn_id: 'turn-1', cwd: projectDir, approval_policy: 'on-request' },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:51:12.339Z',
        type: 'event_msg',
        payload: {
          type: 'thread_settings_applied',
          thread_settings: {
            model: 'gpt-6.3-astra',
            approval_policy: 'on-request',
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:51:12.341Z',
        type: 'response_item',
        payload: {
          type: 'message',
          id: 'msg_user',
          role: 'user',
          content: [{ type: 'input_text', text: '测试一下连通性' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:51:12.341Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            type: 'UserMessage',
            id: 'item_u',
            content: [{ type: 'text', text: '测试一下连通性' }],
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:52:52.241Z',
        type: 'response_item',
        payload: {
          type: 'message',
          status: 'completed',
          id: 'msg_asst',
          role: 'assistant',
          content: [{ type: 'output_text', text: '连通正常，消息已收到，可以正常对话。' }],
          phase: 'final_answer',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:52:52.239Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            type: 'AgentMessage',
            id: 'msg_asst',
            content: [{ type: 'Text', text: '连通正常，消息已收到，可以正常对话。' }],
            phase: 'final_answer',
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:52:52.252Z',
        type: 'token_usage_record',
        payload: {
          thread_id: threadId,
          model: 'gpt-6.3-astra',
          usage: {
            input_tokens: 14489,
            cached_input_tokens: 11392,
            output_tokens: 16,
            reasoning_output_tokens: 0,
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:52:52.253Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: {
              input_tokens: 14489,
              cached_input_tokens: 11392,
              output_tokens: 16,
              reasoning_output_tokens: 0,
            },
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T09:52:52.260Z',
        type: 'event_msg',
        payload: { type: 'task_complete' },
      }),
    ];
    fs.writeFileSync(rolloutPath, `${lines.join('\n')}\n`);
    const adapter = new CodexAdapter({ codexHome: tmpDir });
    const pane = makePane({ cwd: projectDir, agentKindHint: 'codex' });
    const poll = await adapter.poll('sess-0178', pane, [
      { pid: 600, ppid: 1000, comm: 'codex', args: 'codex' },
    ]);
    expect(poll.externalSessionId).toBe(threadId);
    expect(poll.title).toBe('测试一下连通性');
    expect(poll.newItems.map((i) => i.kind)).toEqual([
      'user_message',
      'assistant_text',
      'usage_summary',
    ]);
    const assistant = poll.newItems[1];
    if (assistant?.kind === 'assistant_text') {
      expect(assistant.text).toContain('连通正常');
    }
    expect(poll.usage).toEqual({
      inputTokens: 14489,
      outputTokens: 16,
      cacheReadTokens: 11392,
      model: 'gpt-6.3-astra',
    });
    expect(poll.permissionMode).toBe('approval=on-request');
    expect(poll.statusSignals.some((s) => s.type === 'work_finished')).toBe(true);
  });

  it('ignores stale rollouts predating the tmux window and binds the pane own new rollout', async () => {
    const oldThreadId = '0196a1b2-c3d4-7e5f-8a9b-000000000099';
    const oldRolloutPath = path.join(
      path.dirname(rolloutPath),
      `rollout-2026-12-17T09-00-00-${oldThreadId}.jsonl`,
    );
    fs.writeFileSync(
      oldRolloutPath,
      `${[
        JSON.stringify({
          timestamp: '2026-12-17T09:00:00.000Z',
          type: 'session_meta',
          payload: { id: oldThreadId, cwd: projectDir },
        }),
        JSON.stringify({
          timestamp: '2026-12-17T09:00:01.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'stale question' }],
          },
        }),
      ].join('\n')}\n`,
    );
    const oldTime = new Date(Date.now() - 60_000);
    fs.utimesSync(oldRolloutPath, oldTime, oldTime);

    const adapter = new CodexAdapter({ codexHome: tmpDir });
    const windowCreatedAtMs = Date.now();
    const pane = makePane({ cwd: projectDir, agentKindHint: 'codex', windowCreatedAtMs });
    const procs = [{ pid: 500, ppid: 1000, comm: 'codex', args: 'codex' }];

    const pollStale = await adapter.poll('sess-new', pane, procs);
    expect(pollStale.externalSessionId).toBeNull();
    expect(pollStale.newItems).toHaveLength(0);

    fs.writeFileSync(
      rolloutPath,
      `${[
        sessionMetaLine(),
        JSON.stringify({
          timestamp: new Date().toISOString(),
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'fresh prompt' }],
          },
        }),
        JSON.stringify({
          timestamp: new Date().toISOString(),
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'fresh reply' }],
          },
        }),
      ].join('\n')}\n`,
    );

    const pollFresh = await adapter.poll('sess-new', pane, procs);
    expect(pollFresh.externalSessionId).toBe(threadId);
    expect(pollFresh.title).toBe('fresh prompt');
    expect(pollFresh.newItems.map((i) => i.kind)).toEqual(['user_message', 'assistant_text']);
  });

  it('keeps separate rollouts for concurrent sessions in the same cwd', async () => {
    const adapter = new CodexAdapter({ codexHome: tmpDir });
    const createdAt = Date.now();
    const paneA = makePane({ cwd: projectDir, agentKindHint: 'codex', windowCreatedAtMs: createdAt });
    const paneB = makePane({ cwd: projectDir, agentKindHint: 'codex', windowCreatedAtMs: createdAt });
    const procsA = [{ pid: 501, ppid: 1000, comm: 'codex', args: 'codex' }];
    const procsB = [{ pid: 502, ppid: 1000, comm: 'codex', args: 'codex' }];

    fs.writeFileSync(
      rolloutPath,
      `${sessionMetaLine()}\n${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'from A' }],
        },
      })}\n`,
    );
    const pollA1 = await adapter.poll('sess-a', paneA, procsA);
    expect(pollA1.title).toBe('from A');

    const threadB = '0196a1b2-c3d4-7e5f-8a9b-0000000000bb';
    const pathB = path.join(
      path.dirname(rolloutPath),
      `rollout-2026-12-17T00-00-01-${threadB}.jsonl`,
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
    fs.writeFileSync(
      pathB,
      `${sessionMetaLine({ id: threadB })}\n${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'from B' }],
        },
      })}\n`,
    );
    const pollB1 = await adapter.poll('sess-b', paneB, procsB);
    expect(pollB1.externalSessionId).toBe(threadB);
    expect(pollB1.title).toBe('from B');

    const pollA2 = await adapter.poll('sess-a', paneA, procsA);
    expect(pollA2.externalSessionId).toBe(threadId);
    expect(pollA2.newItems).toHaveLength(0);
  });

  it('rebinds to a new rollout after the codex process restarts in the same pane', async () => {
    fs.writeFileSync(
      rolloutPath,
      `${sessionMetaLine()}\n${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'first thread' }],
        },
      })}\n`,
    );
    const adapter = new CodexAdapter({ codexHome: tmpDir });
    const pane = makePane({ cwd: projectDir, agentKindHint: 'codex', windowCreatedAtMs: Date.now() });
    const firstProcs = [{ pid: 700, ppid: 1000, comm: 'codex', args: 'codex' }];
    const poll1 = await adapter.poll('sess-restart', pane, firstProcs);
    expect(poll1.externalSessionId).toBe(threadId);

    const nextThreadId = '0196a1b2-c3d4-7e5f-8a9b-0000000000cc';
    const nextPath = path.join(
      path.dirname(rolloutPath),
      `rollout-2026-12-17T00-00-02-${nextThreadId}.jsonl`,
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
    fs.writeFileSync(
      nextPath,
      `${sessionMetaLine({ id: nextThreadId })}\n${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'restarted reply' }],
        },
      })}\n`,
    );

    const pollSameProcess = await adapter.poll('sess-restart', pane, firstProcs);
    expect(pollSameProcess.externalSessionId).toBe(threadId);
    expect(pollSameProcess.newItems).toHaveLength(0);

    const restartedProcs = [{ pid: 701, ppid: 1000, comm: 'codex', args: 'codex' }];
    const pollRestarted = await adapter.poll('sess-restart', pane, restartedProcs);
    expect(pollRestarted.externalSessionId).toBe(nextThreadId);
    expect(pollRestarted.newItems.map((i) => i.kind)).toEqual(['assistant_text']);
  });

  it('binds an explicitly resumed codex thread even when its rollout predates the window', async () => {
    fs.writeFileSync(
      rolloutPath,
      `${sessionMetaLine()}\n${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'resumed prompt' }],
        },
      })}\n`,
    );
    const oldTime = new Date(Date.now() - 60_000);
    fs.utimesSync(rolloutPath, oldTime, oldTime);

    const resumeProcs = [
      {
        pid: 800,
        ppid: 1000,
        comm: 'codex',
        args: `codex resume '${threadId}' --model gpt-5.1-codex`,
      },
    ];
    expect(extractCodexResumeThreadId(resumeProcs)).toBe(threadId);

    const adapter = new CodexAdapter({ codexHome: tmpDir });
    const pane = makePane({ cwd: projectDir, agentKindHint: 'codex', windowCreatedAtMs: Date.now() });
    const poll = await adapter.poll('sess-resume', pane, resumeProcs);
    expect(poll.externalSessionId).toBe(threadId);
    expect(poll.newItems.map((i) => i.kind)).toEqual(['user_message']);
  });

  it('assigns a new rollout to the session that submitted input, not another idle session in the same cwd', async () => {
    const adapter = new CodexAdapter({ codexHome: tmpDir });
    const paneOld = makePane({
      cwd: projectDir,
      agentKindHint: 'codex',
      windowCreatedAtMs: Date.now() - 60_000,
    });
    const paneNew = makePane({
      cwd: projectDir,
      agentKindHint: 'codex',
      windowCreatedAtMs: Date.now(),
    });
    const procsOld = [{ pid: 901, ppid: 1000, comm: 'codex', args: 'codex' }];
    const procsNew = [{ pid: 902, ppid: 1000, comm: 'codex', args: 'codex' }];

    await adapter.poll('sess-old', paneOld, procsOld);
    await adapter.poll('sess-new', paneNew, procsNew);

    adapter.noteInput('sess-new');
    fs.writeFileSync(
      rolloutPath,
      `${sessionMetaLine()}\n${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'from new session' }],
        },
      })}\n`,
    );

    const pollOld = await adapter.poll('sess-old', paneOld, procsOld);
    expect(pollOld.externalSessionId).toBeNull();
    expect(pollOld.newItems).toHaveLength(0);

    const pollNew = await adapter.poll('sess-new', paneNew, procsNew);
    expect(pollNew.externalSessionId).toBe(threadId);
    expect(pollNew.newItems.map((i) => i.kind)).toEqual(['user_message']);
  });

  it('falls back to the most recently created window when no pending input was recorded', async () => {
    const adapter = new CodexAdapter({ codexHome: tmpDir });
    const paneOld = makePane({
      cwd: projectDir,
      agentKindHint: 'codex',
      windowCreatedAtMs: Date.now() - 60_000,
    });
    const paneNew = makePane({
      cwd: projectDir,
      agentKindHint: 'codex',
      windowCreatedAtMs: Date.now(),
    });
    const procsOld = [{ pid: 911, ppid: 1000, comm: 'codex', args: 'codex' }];
    const procsNew = [{ pid: 912, ppid: 1000, comm: 'codex', args: 'codex' }];

    await adapter.poll('sess-old', paneOld, procsOld);
    await adapter.poll('sess-new', paneNew, procsNew);
    fs.writeFileSync(
      rolloutPath,
      `${sessionMetaLine()}\n${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'manual prompt' }],
        },
      })}\n`,
    );

    expect((await adapter.poll('sess-old', paneOld, procsOld)).externalSessionId).toBeNull();
    expect((await adapter.poll('sess-new', paneNew, procsNew)).externalSessionId).toBe(threadId);
  });

  it('mirrors Codex TUI Reconnecting retry notices into the timeline and marks recovery', async () => {
    fs.writeFileSync(
      rolloutPath,
      `${sessionMetaLine()}\n${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'network test' }],
        },
      })}\n`,
    );
    let paneText = [
      '› network test',
      '',
      '• Reconnecting... 2/5 (35s • esc to interrupt)',
      '  └ Request timed out',
      '  └ Tip: Type @ to mention a skill, plugin, or other artifact inline.',
      '────────────────────────',
      '› Ask Codex to do anything',
    ].join('\n');
    const adapter = new CodexAdapter({
      codexHome: tmpDir,
      capturePane: async () => paneText,
    });
    const pane = makePane({ cwd: projectDir, agentKindHint: 'codex' });
    const procs = [{ pid: 950, ppid: 1000, comm: 'codex', args: 'codex' }];

    const pollRetry = await adapter.poll('sess-retry', pane, procs);
    expect(pollRetry.newItems.map((i) => i.kind)).toEqual(['user_message', 'system_notice']);
    const notice = pollRetry.newItems[1];
    expect(notice?.kind).toBe('system_notice');
    if (notice?.kind === 'system_notice') {
      expect(notice.level).toBe('warn');
      expect(notice.text).toContain('Reconnecting... 2/5 (35s)');
      expect(notice.text).toContain('Request timed out');
    }

    const pollSame = await adapter.poll('sess-retry', pane, procs);
    expect(pollSame.newItems).toHaveLength(0);

    paneText = [
      '› network test',
      '',
      '• Reconnecting... 3/5 (1m 5s • esc to interrupt)',
      '  └ Request timed out',
      '› Ask Codex to do anything',
    ].join('\n');
    const pollAttempt3 = await adapter.poll('sess-retry', pane, procs);
    expect(pollAttempt3.newItems.map((i) => i.kind)).toEqual(['system_notice']);
    if (pollAttempt3.newItems[0]?.kind === 'system_notice') {
      expect(pollAttempt3.newItems[0].text).toContain('Reconnecting... 3/5 (1m 5s)');
    }

    paneText = '› network test\n\n• pong\n\n› Ask Codex to do anything';
    fs.appendFileSync(
      rolloutPath,
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'pong' }],
        },
      })}\n`,
    );
    const pollRecovered = await adapter.poll('sess-retry', pane, procs);
    expect(pollRecovered.newItems.map((i) => i.kind)).toEqual(['assistant_text', 'system_notice']);
    const recovered = pollRecovered.newItems[1];
    expect(recovered?.kind).toBe('system_notice');
    if (recovered?.kind === 'system_notice') {
      expect(recovered.level).toBe('info');
      expect(recovered.text).toContain('Connection restored');
    }
  });

  it('detects Codex processes and formats policy metadata', () => {
    expect(isCodexProcess({ pid: 1, ppid: 0, comm: 'codex', args: 'codex' })).toBe(true);
    expect(
      isCodexProcess({ pid: 2, ppid: 0, comm: 'node', args: 'node /usr/lib/@openai/codex/bin/codex.js' }),
    ).toBe(true);
    expect(isCodexProcess({ pid: 3, ppid: 0, comm: 'zsh', args: 'zsh' })).toBe(false);
    expect(formatCodexPolicy('never', null)).toBe('approval=never');
    expect(formatCodexPolicy(null, null)).toBeUndefined();
  });

  it('upgrades a generic tmux hint when a real agent process is detected', () => {
    expect(resolveEffectiveAgentKind('generic', 'codex')).toBe('codex');
    expect(resolveEffectiveAgentKind('generic', 'claude')).toBe('claude');
    expect(resolveEffectiveAgentKind(null, 'codex')).toBe('codex');
    expect(resolveEffectiveAgentKind('claude', 'codex')).toBe('claude');
    expect(resolveEffectiveAgentKind('codex', 'generic')).toBe('codex');
  });
});

describe('Codex sandbox approval prompt detection', () => {
  const promptScreen = [
    '  Would you like to run the following command?',
    '',
    '  Environment: local',
    '',
    '  Reason: 是否允许 Sites 联网同步源码并打包，以发布私有投票网站？',
    '',
    '  $ node',
    '  /Users/admin/.codex/plugins/cache/openai-curated-remote/sites/1.1.7/scripts/',
    '  site-workflow.mjs --project-id appgprj_6b23df1d2e9c8191b54b09a21bcdf34f',
    '',
    '› 1. Yes, proceed (y)',
    "  2. Yes, and don't ask again for commands that start with `node /Users/",
    '     admin/.codex/plugins/cache/openai-curated-remote/sites/1.1.7/scripts/site-',
    '     workflow.mjs --project-id appgprj_6b23df1d2e9c8191b54b09a21bcdf34f` (p)',
    '  3. No, and tell Codex what to do differently (esc)',
    '',
    '  Press enter to confirm or esc to cancel',
  ].join('\n');

  it('extracts stable request id, reason, and wrapped command from the Codex TUI prompt', () => {
    const first = detectCodexApprovalPrompt(promptScreen);
    const second = detectCodexApprovalPrompt(promptScreen);
    expect(first).not.toBeNull();
    expect(first?.requestId).toMatch(/^codex-approval-[0-9a-f]{12}$/);
    expect(first?.requestId).toBe(second?.requestId);
    expect(first?.summary).toBe('是否允许 Sites 联网同步源码并打包，以发布私有投票网站？');
    expect(first?.detail.reason).toBe('是否允许 Sites 联网同步源码并打包，以发布私有投票网站？');
    expect(first?.detail.command).toContain('node /Users/admin/.codex/plugins/');
    expect(first?.detail.command).toContain('site-workflow.mjs --project-id appgprj_');
    expect(first?.toolName).toBe('Sandbox Command');
  });

  it('returns null for normal Codex output and handles prompts without a Reason line', () => {
    expect(detectCodexApprovalPrompt('› hello\n\n• working\n')).toBeNull();
    const bare = detectCodexApprovalPrompt(
      'Would you like to run the following command?\n$ pnpm test\n› 1. Yes, proceed (y)\n',
    );
    expect(bare?.summary).toContain('pnpm test');
    expect(bare?.detail.command).toBe('pnpm test');
  });

  it('extracts text blocks from array-shaped codex 0.178 tool outputs', () => {
    const state = createInitialCodexTailState();
    parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-17T15:56:39.462Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_exec',
          name: 'exec',
          input: 'await tools.exec_command({cmd:"npm test"})',
        },
      }),
      state,
    );
    const parsed = parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-17T15:56:40.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_exec',
          output: [
            { type: 'input_text', text: 'Script completed\nWall time 0.1 seconds\nOutput:\n' },
            { type: 'input_text', text: 'all tests passed' },
          ],
        },
      }),
      state,
    );
    const updated = parsed.items[0];
    expect(updated?.kind).toBe('tool_call');
    if (updated?.kind === 'tool_call') {
      expect(updated.status).toBe('done');
      expect(updated.output).toContain('all tests passed');
      expect(updated.output).not.toContain('Script completed');
    }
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
