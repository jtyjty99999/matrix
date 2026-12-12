// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NodeSummary, TerminalRecord } from '@agent-hub/shared';
import { PreferencesProvider } from '../../preferences/context.js';
import { RecoveryModal } from './RecoveryModal.js';

afterEach(() => {
  cleanup();
});

const NODES: NodeSummary[] = [
  {
    id: 'local',
    name: 'MacBook Studio',
    kind: 'local',
    hostname: 'macbook',
    os: 'darwin',
    status: 'online',
    lastSeenAt: 1000,
    createdAt: 1000,
  },
];

function makeRecord(overrides: Partial<TerminalRecord>): TerminalRecord {
  return {
    id: 'rec_1',
    nodeId: 'local',
    lifecycle: 'recoverable',
    pinned: false,
    tmuxSessionName: 'work',
    tmuxWindowIndex: 0,
    tmuxWindowName: 'api',
    liveSessionId: null,
    displayName: 'Core API',
    title: null,
    groupName: 'Backend',
    note: 'Start before web',
    agentKind: 'generic',
    externalSessionId: null,
    agentProfile: null,
    agentArgs: [],
    cwd: '/Users/dev/repos/api',
    gitBranch: 'main',
    worktreePath: null,
    launchCommand: 'pnpm dev',
    lastRunningCommand: 'pnpm dev --port 8080',
    commandHistory: [
      {
        command: 'pnpm db:migrate',
        cwd: '/Users/dev/repos/api',
        startedAt: 1000,
        source: 'shell_hook',
      },
      {
        command: 'pnpm dev --port 8080',
        cwd: '/Users/dev/repos/api',
        startedAt: 2000,
        source: 'process',
      },
    ],
    lastPorts: [8080],
    lastSnippet: 'Server listening on :8080',
    lastOutputSnapshot: 'Ready in 420ms\nListening on http://127.0.0.1:8080',
    resumeCommand: null,
    createdAt: 1000,
    lastSeenAt: 2000,
    stoppedAt: 3000,
    updatedAt: 3000,
    ...overrides,
  };
}

describe('RecoveryModal', () => {
  it('filters records, expands command history + snapshot, and restores single or batch records', async () => {
    const apiRec = makeRecord({ id: 'rec_api' });
    const claudeRec = makeRecord({
      id: 'rec_claude',
      tmuxWindowIndex: 1,
      tmuxWindowName: 'agent',
      displayName: 'Auth Agent',
      groupName: 'Agents',
      agentKind: 'claude',
      externalSessionId: 'cc-sess-123',
      resumeCommand: "claude --resume 'cc-sess-123'",
      cwd: '/Users/dev/repos/auth',
      commandHistory: [],
      lastPorts: [],
    });
    const archivedRec = makeRecord({
      id: 'rec_old',
      lifecycle: 'archived',
      displayName: 'Old Scratch',
    });

    const onRestoreRecord = vi.fn().mockResolvedValue({ recordId: 'rec_claude', ok: true });
    const onRestoreBatch = vi.fn().mockResolvedValue([
      { recordId: 'rec_api', ok: true },
      { recordId: 'rec_claude', ok: true },
    ]);
    const onUpdateRecord = vi.fn().mockResolvedValue(undefined);
    const onDeleteRecord = vi.fn().mockResolvedValue(undefined);

    render(
      <PreferencesProvider>
        <RecoveryModal
          nodes={NODES}
          records={[apiRec, claudeRec, archivedRec]}
          onClose={vi.fn()}
          onRestoreRecord={onRestoreRecord}
          onRestoreBatch={onRestoreBatch}
          onUpdateRecord={onUpdateRecord}
          onDeleteRecord={onDeleteRecord}
          onEditMeta={vi.fn()}
          onEditBeforeRestore={vi.fn()}
        />
      </PreferencesProvider>,
    );

    // Recoverable tab shows 2 records, not archived
    expect(screen.getByTestId('recovery-card-rec_api')).toBeDefined();
    expect(screen.getByTestId('recovery-card-rec_claude')).toBeDefined();
    expect(screen.queryByTestId('recovery-card-rec_old')).toBeNull();

    // Search by command history content filters to api record
    fireEvent.change(screen.getByTestId('recovery-search-input'), {
      target: { value: 'db:migrate' },
    });
    expect(screen.getByTestId('recovery-card-rec_api')).toBeDefined();
    expect(screen.queryByTestId('recovery-card-rec_claude')).toBeNull();

    // Expand command history + output snapshot
    fireEvent.click(screen.getByTestId('recovery-toggle-details-rec_api'));
    expect(screen.getByText('pnpm db:migrate')).toBeDefined();
    expect(screen.getByText(/Listening on http:\/\/127\.0\.0\.1:8080/)).toBeDefined();

    // Clear search and trigger single Claude resume_agent restore
    fireEvent.change(screen.getByTestId('recovery-search-input'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('restore-agent-rec_claude'));
    await waitFor(() => {
      expect(onRestoreRecord).toHaveBeenCalledWith('rec_claude', {
        mode: 'resume_agent',
        attachExistingSession: true,
      });
    });

    // Batch select both recoverable records and restore with safe default (autoRunCommands: false)
    fireEvent.click(screen.getByTestId('recovery-select-rec_api'));
    fireEvent.click(screen.getByTestId('recovery-select-rec_claude'));
    expect(screen.getByTestId('recovery-batch-bar')).toBeDefined();

    fireEvent.click(screen.getByTestId('recovery-batch-submit'));
    await waitFor(() => {
      expect(onRestoreBatch).toHaveBeenCalledWith({
        recordIds: ['rec_api', 'rec_claude'],
        tmuxStrategy: 'preserve_session',
        autoRunCommands: false,
      });
    });
    expect(screen.getByTestId('recovery-feedback').textContent).toContain('2');
  });
});
