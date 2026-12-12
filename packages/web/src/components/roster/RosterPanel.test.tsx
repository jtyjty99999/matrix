// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NodeSummary, SessionSummary } from '@agent-hub/shared';
import { RosterPanel } from './RosterPanel.js';

afterEach(() => {
  cleanup();
});

describe('RosterPanel', () => {
  const nodes: NodeSummary[] = [
    {
      id: 'local',
      name: 'MacBook-Pro',
      kind: 'local',
      hostname: 'MacBook-Pro',
      os: 'darwin',
      status: 'online',
      lastSeenAt: Date.now(),
      createdAt: Date.now(),
    },
  ];

  const sessions: SessionSummary[] = [
    {
      id: 's1',
      nodeId: 'local',
      tmuxName: 'agent-auth',
      tmuxSessionId: '$1',
      displayName: 'Auth Engineer',
      managed: true,
      agentKind: 'claude',
      cwd: '/work/backend',
      externalSessionId: null,
      title: null,
      status: 'waiting_approval',
      needsAttention: true,
      lastActivityAt: Date.now(),
      usage: { inputTokens: 1200, outputTokens: 800 },
      meta: { gitBranch: 'feat/oauth', lastSnippet: 'Allow Bash(rm -rf)?' },
      updatedAt: Date.now(),
    },
    {
      id: 's2',
      nodeId: 'local',
      tmuxName: 'manual-shell',
      tmuxSessionId: '$2',
      displayName: null,
      managed: false,
      agentKind: 'generic',
      cwd: '/work/scripts',
      externalSessionId: null,
      title: null,
      status: 'idle',
      needsAttention: false,
      lastActivityAt: Date.now(),
      usage: null,
      meta: {},
      updatedAt: Date.now(),
    },
  ];

  it('displays Needs Attention bar, filters sessions, and triggers Adopt on unmanaged tmux', () => {
    const onSelect = vi.fn();
    const onAdopt = vi.fn();
    render(
      <RosterPanel
        nodes={nodes}
        sessions={sessions}
        selectedSessionId={null}
        wsConnected={true}
        onSelectSession={onSelect}
        onOpenCreate={vi.fn()}
        onOpenNodes={vi.fn()}
        onAdoptSession={onAdopt}
      />,
    );

    expect(screen.getByText('Needs Attention (1)')).toBeTruthy();
    expect(screen.getByText('MacBook-Pro')).toBeTruthy();

    fireEvent.click(screen.getByText('Adopt'));
    expect(onAdopt).toHaveBeenCalledWith(sessions[1]);

    const search = screen.getByPlaceholderText('Search agents, repos, branches...');
    fireEvent.change(search, { target: { value: 'oauth' } });
    expect(screen.queryByText('manual-shell')).toBeNull();
    expect(screen.getAllByText('Auth Engineer').length).toBeGreaterThan(0);
  });
});
