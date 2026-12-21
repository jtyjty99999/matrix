import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveredPane } from '../tmux/driver.js';
import { CodexAdapter } from './codex-adapter.js';
import { createInitialCodexTailState, parseCodexRolloutLine } from './codex-parser.js';
import { clearCodexRolloutMetaCache } from './codex-rollout.js';
import { CodexTuiTracker, detectCodexApprovalPrompt } from './codex-tui-inspector.js';

function makePane(overrides: Partial<DiscoveredPane> = {}): DiscoveredPane {
  return {
    tmuxSessionId: '$1',
    tmuxName: 'codex-test',
    sessionCreatedSec: Math.floor(Date.now() / 1000),
    paneId: '%1',
    panePid: 1000,
    cwd: '/tmp/project',
    currentCommand: 'codex',
    active: true,
    paneDead: false,
    managed: true,
    agentKindHint: 'codex',
    hubSessionIdHint: 'sess-1',
    windowId: '@1',
    windowIndex: 0,
    windowName: 'codex',
    windowActive: true,
    paneTitle: '',
    recordIdHint: null,
    ...overrides,
  };
}

describe('CodexTuiTracker & bottom-anchored approval detection (C3)', () => {
  const activePrompt = [
    '  Would you like to run the following command?',
    '  Reason: Allow local preview check?',
    '  $ curl http://127.0.0.1:5173/',
    '› 1. Yes, proceed (y)',
    '  2. No (esc)',
    '  Press enter to confirm or esc to cancel',
  ].join('\n');

  it('ignores stale approval prompts left higher up in tmux scrollback', () => {
    const staleScrollback = [
      '  Would you like to run the following command?',
      '  Reason: Old approved command',
      '  $ npm test',
      ...Array.from({ length: 20 }, (_, i) => `• output line ${i}`),
      '› Ask Codex to do anything',
    ].join('\n');

    expect(detectCodexApprovalPrompt(staleScrollback)).toBeNull();
  });

  it('matches the bottom-most active approval prompt even when an older one is in scrollback', () => {
    const combined = [
      '  Would you like to run the following command?',
      '  Reason: First resolved prompt',
      '  $ echo first',
      '• Ran echo first',
      '',
      '\u001b[1m  Would you like to run the following command?\u001b[0m',
      '  Reason: Second active prompt',
      '  $ echo second',
      '› 1. Yes, proceed (y)',
      '  Press enter to confirm or esc to cancel',
    ].join('\n');

    const prompt = detectCodexApprovalPrompt(combined);
    expect(prompt).not.toBeNull();
    expect(prompt?.summary).toBe('Second active prompt');
    expect(prompt?.detail.command).toBe('echo second');
  });

  it('debounces re-emitting an approval prompt immediately after Matrix approves it', () => {
    const tracker = new CodexTuiTracker();
    const first = tracker.inspect('sess-1', activePrompt, false, 10_000);
    expect(first.items).toHaveLength(1);
    expect(first.signals[0]?.type).toBe('approval_requested');
    const reqId =
      first.signals[0]?.type === 'approval_requested' ? first.signals[0].requestId : '';
    expect(reqId).toMatch(/^codex-approval-/);

    // User clicks Approve -> tracker debounces for 6s while TUI dismisses
    tracker.noteApprovalResolved('sess-1', reqId, 11_000);
    const duringDismiss = tracker.inspect('sess-1', activePrompt, false, 12_000);
    expect(duringDismiss.items).toHaveLength(0);
    expect(duringDismiss.signals).toHaveLength(0);

    // Once TUI clears and later a prompt reappears after debounce expires, it triggers again
    const afterExpiry = tracker.inspect('sess-1', activePrompt, false, 18_000);
    expect(afterExpiry.items).toHaveLength(1);
    expect(afterExpiry.signals[0]?.type).toBe('approval_requested');
  });
});

describe('CodexAdapter multi-cwd isolation, single capturePane, and 0.178 parsing (H1/H3/H4)', () => {
  let tmpDir: string;
  let repoA: string;
  let repoB: string;

  beforeEach(() => {
    clearCodexRolloutMetaCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-codex-reg-'));
    repoA = path.join(tmpDir, 'repo-a');
    repoB = path.join(tmpDir, 'repo-b');
    fs.mkdirSync(repoA, { recursive: true });
    fs.mkdirSync(repoB, { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'sessions', '2026', '12', '18'), { recursive: true });
  });

  afterEach(() => {
    clearCodexRolloutMetaCache();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('does not let an unbound session in repo-b block repo-a from claiming its own rollout (H1)', async () => {
    const capturePane = vi.fn(async () => '› Ask Codex to do anything');
    const adapter = new CodexAdapter({ codexHome: tmpDir, capturePane });
    const now = Date.now();
    const paneA = makePane({ cwd: repoA, paneId: '%1', windowCreatedAtMs: now - 5_000 });
    const paneB = makePane({ cwd: repoB, paneId: '%2', windowCreatedAtMs: now - 1_000 });
    const procA = [{ pid: 101, ppid: 1, comm: 'codex', args: 'codex' }];
    const procB = [{ pid: 202, ppid: 1, comm: 'codex', args: 'codex' }];

    await adapter.poll('sess-a', paneA, procA);
    await adapter.poll('sess-b', paneB, procB);

    // User submits in A first, then in B slightly later (B has newer pendingAt and newer window)
    adapter.noteInput('sess-a', now);
    adapter.noteInput('sess-b', now + 500);

    const threadA = 'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa';
    const fileA = path.join(tmpDir, 'sessions', '2026', '12', '18', `rollout-a-${threadA}.jsonl`);
    fs.writeFileSync(
      fileA,
      `${JSON.stringify({
        timestamp: new Date(now + 200).toISOString(),
        type: 'session_meta',
        payload: { id: threadA, cwd: repoA, cli_version: '0.178.0' },
      })}\n`,
    );

    const resA = await adapter.poll('sess-a', paneA, procA);
    expect(resA.externalSessionId).toBe(threadA);
    // Single capturePane per poll and screen is forwarded for snapshot reuse (H3)
    expect(capturePane).toHaveBeenCalledTimes(3);
    expect(resA.capturedScreen).toContain('Ask Codex');
  });

  it('unwraps nested JSON tool outputs with ANSI codes and scopes usage_summary per turn (H4)', () => {
    const state = createInitialCodexTailState();

    parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-18T00:00:01.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          id: 'msg_stable_1',
          role: 'user',
          content: [{ type: 'input_text', text: 'Run preview' }],
        },
      }),
      state,
    );
    const msgRes = parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-18T00:00:02.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          id: 'msg_stable_2',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Starting' }],
        },
      }),
      state,
    );
    expect(msgRes.items[0]?.id).toBe('codex:assistant:msg_stable_2');

    parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-18T00:00:03.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          call_id: 'call_nested',
          name: 'exec_command',
          arguments: '{"cmd":"wrangler dev"}',
        },
      }),
      state,
    );
    const outRes = parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-18T00:00:04.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'call_nested',
          output: [
            { type: 'input_text', text: 'Script completed\nWall time 0.1 seconds\nOutput:\n' },
            {
              type: 'input_text',
              text: JSON.stringify({
                chunk_id: '7ffd2e',
                output: '\r\n\u001b[38;2;255;136;0mwrangler failed\u001b[39m\r\n',
                exit_code: 1,
              }),
            },
          ],
        },
      }),
      state,
    );
    const tool = outRes.items[0];
    expect(tool?.kind).toBe('tool_call');
    if (tool?.kind === 'tool_call') {
      expect(tool.status).toBe('error');
      expect(tool.output).toContain('wrangler failed');
      expect(tool.output).not.toContain('\u001b[');
      expect(tool.output).not.toContain('"chunk_id"');
    }

    // Two distinct turns with identical token counts produce two distinct usage items
    const usageTurn1 = parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-18T00:00:05.000Z',
        type: 'token_usage_record',
        payload: {
          turn_id: 'turn-1',
          model: 'gpt-6.3-astra',
          usage: { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 20 },
        },
      }),
      state,
    );
    const usageTurn2 = parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-18T00:00:06.000Z',
        type: 'token_usage_record',
        payload: {
          turn_id: 'turn-2',
          model: 'gpt-6.3-astra',
          usage: { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 20 },
        },
      }),
      state,
    );
    expect(usageTurn1.items).toHaveLength(1);
    expect(usageTurn2.items).toHaveLength(1);
    expect(usageTurn1.items[0]?.id).toBe('codex:usage:turn:turn-1');
    expect(usageTurn2.items[0]?.id).toBe('codex:usage:turn:turn-2');
    expect(usageTurn1.items[0]?.id).not.toBe(usageTurn2.items[0]?.id);

    // Multiple usage updates inside the same turn share one stable ID so they update in place
    const usageTurn2Step2 = parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-18T00:00:07.000Z',
        type: 'token_usage_record',
        payload: {
          turn_id: 'turn-2',
          model: 'gpt-6.3-astra',
          usage: { input_tokens: 1500, cached_input_tokens: 700, output_tokens: 45 },
        },
      }),
      state,
    );
    expect(usageTurn2Step2.items[0]?.id).toBe('codex:usage:turn:turn-2');

    // Harness-injected <codex_internal_context> is filtered, while real user text alongside an
    // injected <environment_context> block is preserved.
    const internalRecovery = parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-18T00:00:08.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          id: 'msg_daemon_recovery',
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: '<codex_internal_context source="daemon_recovery">\nThe server restarted',
            },
          ],
        },
      }),
      state,
    );
    expect(internalRecovery.items).toHaveLength(0);

    const mixedBlocks = parseCodexRolloutLine(
      JSON.stringify({
        timestamp: '2026-12-18T00:00:09.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          id: 'msg_mixed_user',
          role: 'user',
          content: [
            { type: 'input_text', text: '<environment_context><cwd>/work</cwd></environment_context>' },
            { type: 'input_text', text: 'Real user prompt' },
          ],
        },
      }),
      state,
    );
    expect(mixedBlocks.items).toHaveLength(1);
    expect(mixedBlocks.items[0]?.kind).toBe('user_message');
    if (mixedBlocks.items[0]?.kind === 'user_message') {
      expect(mixedBlocks.items[0].text).toBe('Real user prompt');
    }
  });
});
