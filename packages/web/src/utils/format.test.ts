// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { SessionSummary } from '@agent-hub/shared';
import {
  filterSessions,
  formatReviewFeedbackPrompt,
  formatTokenUsage,
  renderSafeMarkdown,
  sortSessionsByUrgency,
} from './format.js';

function makeSession(overrides: Partial<SessionSummary>): SessionSummary {
  return {
    id: 's1',
    nodeId: 'local',
    tmuxName: 'alpha',
    tmuxSessionId: '$1',
    displayName: 'Alpha',
    managed: true,
    agentKind: 'claude',
    cwd: '/tmp/repo',
    externalSessionId: null,
    title: null,
    status: 'idle',
    needsAttention: false,
    lastActivityAt: 1000,
    usage: null,
    meta: {},
    updatedAt: 1000,
    ...overrides,
  };
}

describe('web format utilities', () => {
  it('sorts sessions with needsAttention and waiting_approval first', () => {
    const list = [
      makeSession({ id: 'idle', status: 'idle', lastActivityAt: 5000 }),
      makeSession({ id: 'running', status: 'running', lastActivityAt: 4000 }),
      makeSession({
        id: 'approval',
        status: 'waiting_approval',
        needsAttention: true,
        lastActivityAt: 1000,
      }),
    ];
    const sorted = sortSessionsByUrgency(list);
    expect(sorted.map((s) => s.id)).toEqual(['approval', 'running', 'idle']);
  });

  it('filters sessions by query and status', () => {
    const list = [
      makeSession({ id: 'a', displayName: 'Auth Bot', status: 'running', meta: { gitBranch: 'feat/auth' } }),
      makeSession({ id: 'b', displayName: 'UI Bot', status: 'idle', meta: { gitBranch: 'main' } }),
    ];
    expect(filterSessions(list, 'auth', 'all').map((s) => s.id)).toEqual(['a']);
    expect(filterSessions(list, '', 'idle').map((s) => s.id)).toEqual(['b']);
  });

  it('sanitizes XSS vectors from rendered markdown', () => {
    const html = renderSafeMarkdown('Hello <script>alert(1)</script>**world**');
    expect(html).not.toContain('<script>');
    expect(html).toContain('<strong>world</strong>');
  });

  it('formats review feedback prompts cleanly for sending to chat', () => {
    const prompt = formatReviewFeedbackPrompt({
      filePath: 'src/auth.ts',
      comment: 'Please use timingSafeEqual here.',
      excerpt: '+ if (a === b) return true;',
    });
    expect(prompt).toContain('`src/auth.ts`');
    expect(prompt).toContain('```diff');
    expect(prompt).toContain('Please use timingSafeEqual here.');
  });

  it('formats token usage compactly', () => {
    expect(formatTokenUsage(null)).toBeNull();
    expect(formatTokenUsage({ inputTokens: 1500, outputTokens: 500 })).toBe('2.0k tok');
  });
});
