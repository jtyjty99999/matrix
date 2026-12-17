import { describe, expect, it } from 'vitest';
import { createInitialStatusState, type NodeEvent } from '@agent-hub/shared';
import {
  routeAgentHookEvent,
  routeShellHookEvent,
  type HookableSession,
} from './hook-router.js';

function makeSession(id: string, cwd: string): HookableSession {
  return {
    summary: {
      id,
      nodeId: 'local',
      tmuxName: 'work',
      tmuxSessionId: '$1',
      displayName: null,
      managed: true,
      agentKind: 'codex',
      cwd,
      externalSessionId: null,
      title: null,
      status: 'idle',
      needsAttention: false,
      lastActivityAt: 1000,
      usage: null,
      meta: {},
      updatedAt: 1000,
    },
    pane: {
      tmuxSessionId: '$1',
      tmuxName: 'work',
      sessionCreatedSec: 1,
      paneId: '%1',
      panePid: 100,
      cwd,
      currentCommand: 'codex',
      active: true,
      paneDead: false,
      managed: true,
      agentKindHint: 'codex',
      hubSessionIdHint: id,
      windowId: '@1',
      windowIndex: 0,
      windowName: 'main',
      windowActive: true,
      paneTitle: '',
      recordIdHint: 'rec_1',
    },
    statusState: createInitialStatusState(1000),
    extraItems: [],
    recordId: 'rec_1',
  };
}

describe('hook-router', () => {
  it('routes Claude and Codex PermissionRequest and Stop events uniformly', () => {
    const session = makeSession('sess-1', '/repo/a');
    const sessions = new Map([['sess-1', session]]);
    const events: NodeEvent[] = [];

    routeAgentHookEvent(
      sessions,
      {
        source: 'codex',
        hubSessionId: 'sess-1',
        externalSessionId: 'thread-abc',
        cwd: '/repo/a',
        eventName: 'PermissionRequest',
        payload: { tool_name: 'Bash', reason: 'Allow deploy?' },
        ts: 2000,
      },
      (e) => events.push(e),
    );

    expect(session.summary.status).toBe('waiting_approval');
    expect(session.summary.externalSessionId).toBe('thread-abc');
    expect(events.some((e) => e.kind === 'timeline.append')).toBe(true);

    routeAgentHookEvent(
      sessions,
      {
        source: 'codex',
        hubSessionId: null,
        externalSessionId: 'thread-abc',
        cwd: null,
        eventName: 'Stop',
        payload: {},
        ts: 3000,
      },
      (e) => events.push(e),
    );
    expect(session.summary.status).toBe('idle');
    expect(session.statusState.pendingApprovalIds).toEqual([]);
  });

  it('redacts sensitive tokens in shell hook commands and emits command.recorded', () => {
    const session = makeSession('sess-1', '/repo/a');
    const sessions = new Map([['sess-1', session]]);
    const events: NodeEvent[] = [];

    routeShellHookEvent(
      sessions,
      {
        source: 'shell',
        hubSessionId: null,
        recordId: 'rec_1',
        paneId: null,
        command: 'OPENAI_API_KEY=sk-secret-9999999999 npm test',
        cwd: '/repo/a',
        ts: 4000,
      },
      (e) => events.push(e),
    );

    expect(events).toHaveLength(1);
    const recorded = events[0];
    expect(recorded?.kind).toBe('command.recorded');
    if (recorded?.kind === 'command.recorded') {
      expect(recorded.entry.command).toContain('OPENAI_API_KEY=[REDACTED]');
      expect(recorded.entry.command).not.toContain('sk-secret-9999999999');
    }
  });
});
