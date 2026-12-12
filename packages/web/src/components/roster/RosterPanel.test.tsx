// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NodeSummary, SessionSummary, TerminalRecord } from '@agent-hub/shared';
import { PreferencesProvider } from '../../preferences/context.js';
import { RosterPanel } from './RosterPanel.js';

afterEach(() => {
  cleanup();
});

const NODES: NodeSummary[] = [
  {
    id: 'local',
    name: 'Local Workstation',
    kind: 'local',
    hostname: 'macbook',
    os: 'darwin',
    status: 'online',
    lastSeenAt: 1000,
    createdAt: 1000,
  },
];

const SESSIONS: SessionSummary[] = [
  {
    id: 's1',
    nodeId: 'local',
    tmuxName: 'dev-stack',
    tmuxSessionId: '$0',
    displayName: 'Core API',
    managed: true,
    agentKind: 'generic',
    cwd: '/tmp/api',
    externalSessionId: null,
    title: null,
    status: 'running',
    needsAttention: false,
    lastActivityAt: 2000,
    usage: null,
    meta: { windowName: 'api', groupName: 'Backend Services', recordId: 'rec_1' },
    updatedAt: 2000,
  },
];

const RECORDS: TerminalRecord[] = [
  {
    id: 'rec_1',
    nodeId: 'local',
    lifecycle: 'live',
    pinned: true,
    tmuxSessionName: 'dev-stack',
    tmuxWindowIndex: 0,
    tmuxWindowName: 'api',
    liveSessionId: 's1',
    displayName: 'Core API',
    title: null,
    groupName: 'Backend Services',
    note: null,
    agentKind: 'generic',
    externalSessionId: null,
    agentProfile: null,
    agentArgs: [],
    cwd: '/tmp/api',
    gitBranch: 'main',
    worktreePath: null,
    launchCommand: null,
    lastRunningCommand: 'pnpm dev',
    commandHistory: [],
    lastPorts: [3000],
    lastSnippet: null,
    lastOutputSnapshot: null,
    resumeCommand: null,
    createdAt: 1000,
    lastSeenAt: 2000,
    stoppedAt: null,
    updatedAt: 2000,
  },
];

describe('RosterPanel', () => {
  it('displays recoverable count badge and switches between By Node and By Group views', () => {
    const onOpenRecovery = vi.fn();

    render(
      <PreferencesProvider>
        <RosterPanel
          nodes={NODES}
          sessions={SESSIONS}
          records={RECORDS}
          recoverableCount={4}
          selectedSessionId={null}
          wsConnected={true}
          onSelectSession={vi.fn()}
          onOpenCreate={vi.fn()}
          onOpenNodes={vi.fn()}
          onOpenRecovery={onOpenRecovery}
          onEditSessionMeta={vi.fn()}
          onAdoptSession={vi.fn()}
        />
      </PreferencesProvider>,
    );

    expect(screen.getByTestId('recovery-count-badge').textContent).toBe('4');
    fireEvent.click(screen.getByTestId('roster-recoverable-chip'));
    expect(onOpenRecovery).toHaveBeenCalledTimes(1);

    // Default mode groups by Node name
    expect(screen.getByText('Local Workstation')).toBeDefined();

    // Switch to By Group mode
    fireEvent.click(screen.getByTestId('roster-group-group'));
    expect(screen.getByText('Backend Services')).toBeDefined();
    expect(screen.queryByText('Local Workstation')).toBeNull();
  });
});
