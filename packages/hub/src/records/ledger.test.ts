import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '@agent-hub/shared';
import { HubDatabase } from '../db/database.js';
import { HubEventBus } from '../events/event-bus.js';
import { TerminalLedgerService } from './ledger.js';

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  const now = 1_700_000_000_000;
  return {
    id: 'local:$0:@0',
    nodeId: 'local',
    tmuxName: 'work',
    tmuxSessionId: '$0',
    displayName: null,
    managed: true,
    agentKind: 'generic',
    cwd: '/tmp/project',
    externalSessionId: null,
    title: null,
    status: 'running',
    needsAttention: false,
    lastActivityAt: now,
    usage: null,
    meta: {
      windowId: '@0',
      windowIndex: 0,
      windowName: 'api-dev',
      paneId: '%0',
      currentCommand: 'node',
      lastRunningCommand: 'pnpm dev',
      gitBranch: 'main',
      lastSnippet: 'Server listening on :8080',
      lastOutputSnapshot: 'Server listening on :8080',
    },
    updatedAt: now,
    ...overrides,
  };
}

function setupDb() {
  const db = new HubDatabase(':memory:');
  db.upsertNode({
    id: 'local',
    name: 'Local Mac',
    kind: 'local',
    tokenHash: null,
    hostname: 'macbook',
    os: 'darwin',
    status: 'online',
    lastSeenAt: 1000,
    createdAt: 1000,
  });
  const eventBus = new HubEventBus(db);
  return { db, eventBus };
}

describe('TerminalLedgerService & MIGRATION_V2', () => {
  it('persists multi-window sessions, transitions vanished windows to recoverable on reboot snapshot, and never deletes them', () => {
    const { db, eventBus } = setupDb();
    const ledger = new TerminalLedgerService(db, eventBus);

    const win0 = makeSession({
      id: 'local:$0:@0',
      tmuxName: 'work',
      agentKind: 'daemon',
      cwd: '/tmp/api',
      meta: {
        windowId: '@0',
        windowIndex: 0,
        windowName: 'api-dev',
        lastRunningCommand: 'pnpm dev',
        gitBranch: 'feat/auth',
        lastOutputSnapshot: 'Listening on :4000',
      },
    });
    const win1 = makeSession({
      id: 'local:$0:@1',
      tmuxName: 'work',
      agentKind: 'claude',
      cwd: '/tmp/api',
      externalSessionId: '550e8400-e29b-41d4-a716-446655440000',
      title: 'Refactor auth middleware',
      meta: {
        windowId: '@1',
        windowIndex: 1,
        windowName: 'claude',
        agentArgs: ['--model', 'claude-opus-4-6'],
      },
    });

    const synced = ledger.syncFromSnapshot('local', [win0, win1], 2000);
    expect(synced).toHaveLength(2);
    expect(synced[0]?.meta.recordId).toBeTruthy();
    expect(synced[1]?.meta.recordId).toBeTruthy();
    expect(synced[0]?.meta.recordId).not.toBe(synced[1]?.meta.recordId);

    // User customizes display name, group, note, and pins the record
    const rec0Id = synced[0]!.meta.recordId!;
    db.records.update(rec0Id, {
      displayName: 'Core API Server',
      groupName: 'backend-stack',
      note: 'Run before frontend',
      pinned: true,
    });

    // Simulate machine reboot: node comes back online with 0 tmux windows
    ledger.syncFromSnapshot('local', [], 5000);

    const allRecords = db.records.list({ nodeId: 'local' });
    expect(allRecords).toHaveLength(2);
    expect(allRecords.every((r) => r.lifecycle === 'recoverable')).toBe(true);
    expect(allRecords.every((r) => r.liveSessionId === null)).toBe(true);

    const apiRec = db.records.findById(rec0Id)!;
    expect(apiRec.displayName).toBe('Core API Server');
    expect(apiRec.groupName).toBe('backend-stack');
    expect(apiRec.note).toBe('Run before frontend');
    expect(apiRec.pinned).toBe(true);
    expect(apiRec.lastRunningCommand).toBe('pnpm dev');
    expect(apiRec.gitBranch).toBe('feat/auth');
    expect(apiRec.stoppedAt).toBe(5000);

    const claudeRec = db.records.findById(synced[1]!.meta.recordId!)!;
    expect(claudeRec.externalSessionId).toBe('550e8400-e29b-41d4-a716-446655440000');
    expect(claudeRec.resumeCommand).toBe(
      "claude --resume '550e8400-e29b-41d4-a716-446655440000' --model 'claude-opus-4-6'",
    );

    db.close();
  });

  it('distinguishes temporary node disconnect from reboot and rebinds without duplicate records on restore', async () => {
    const { db, eventBus } = setupDb();
    const callRpc = vi.fn();
    const ledger = new TerminalLedgerService(db, eventBus, {
      getConnection: () => ({ callRpc }) as never,
    });

    const s1 = makeSession({
      id: 'local:$0:@0',
      agentKind: 'dsh',
      externalSessionId: 'dsh_sess_99',
      cwd: '/tmp/llm',
      meta: {
        windowId: '@0',
        windowIndex: 0,
        windowName: 'dsh-coder',
        agentProfile: 'tui',
      },
    });

    const [enriched] = ledger.syncFromSnapshot('local', [s1], 1000);
    const recordId = enriched!.meta.recordId!;

    // Temporary disconnect -> disconnected (not recoverable yet)
    ledger.markNodeDisconnected('local', 2000);
    expect(db.records.findById(recordId)?.lifecycle).toBe('disconnected');

    // Node reconnects after reboot with empty snapshot -> recoverable
    ledger.syncFromSnapshot('local', [], 3000);
    expect(db.records.findById(recordId)?.lifecycle).toBe('recoverable');

    // Restore via ledger -> invokes node RPC with recordId and rebinds back to live
    const restoredLive = makeSession({
      id: recordId,
      tmuxSessionId: '$0',
      agentKind: 'dsh',
      externalSessionId: 'dsh_sess_99',
      cwd: '/tmp/llm',
      meta: {
        recordId,
        windowId: '@0',
        windowIndex: 0,
        windowName: 'dsh-coder',
        agentProfile: 'tui',
      },
    });
    callRpc.mockResolvedValueOnce(restoredLive);

    const res = await ledger.restoreRecord(recordId, { mode: 'resume_agent' });
    expect(res.ok).toBe(true);
    expect(callRpc).toHaveBeenCalledWith(
      'records.restore',
      expect.objectContaining({
        recordId,
        cwd: '/tmp/llm',
        command: "dsh --profile 'tui' --resume 'dsh_sess_99'",
        shellOnly: false,
      }),
    );

    // Confirm zero duplicates and record is live again
    const records = db.records.list({ nodeId: 'local' });
    expect(records).toHaveLength(1);
    expect(records[0]?.id).toBe(recordId);
    expect(records[0]?.lifecycle).toBe('live');

    db.close();
  });

  it('records redacted command history and supports batch restore with per-record error isolation', async () => {
    const { db, eventBus } = setupDb();
    const callRpc = vi.fn();
    const ledger = new TerminalLedgerService(db, eventBus, {
      getConnection: () => ({ callRpc }) as never,
    });

    const [s1, s2] = ledger.syncFromSnapshot(
      'local',
      [
        makeSession({
          id: 'local:$0:@0',
          tmuxName: 'dev',
          cwd: '/tmp/a',
          meta: { windowId: '@0', windowIndex: 0, windowName: 'a', lastRunningCommand: 'pnpm dev' },
        }),
        makeSession({
          id: 'local:$0:@1',
          tmuxName: 'dev',
          cwd: '/tmp/missing',
          meta: { windowId: '@1', windowIndex: 1, windowName: 'b' },
        }),
      ],
      1000,
    );

    const recA = s1!.meta.recordId!;
    const recB = s2!.meta.recordId!;

    ledger.recordCommand(
      'local',
      'local:$0:@0',
      recA,
      {
        command: 'API_KEY=sk-proj-supersecret1234567890 node server.js',
        cwd: '/tmp/a',
        startedAt: 1500,
        source: 'shell_hook',
      },
      1500,
    );

    const updatedA = db.records.findById(recA)!;
    expect(updatedA.commandHistory.at(-1)?.command).toBe('API_KEY=[REDACTED] node server.js');

    // Reboot
    ledger.syncFromSnapshot('local', [], 2000);

    // Batch restore: recA succeeds, recB fails (missing dir)
    callRpc
      .mockResolvedValueOnce(
        makeSession({
          id: recA,
          tmuxName: 'dev',
          cwd: '/tmp/a',
          meta: { recordId: recA, windowId: '@0', windowIndex: 0, windowName: 'a' },
        }),
      )
      .mockRejectedValueOnce(new Error('Working directory does not exist: /tmp/missing'));

    const batchResults = await ledger.restoreBatch({
      recordIds: [recA, recB],
      tmuxStrategy: 'preserve_session',
      autoRunCommands: false,
    });

    expect(batchResults).toHaveLength(2);
    expect(batchResults[0]?.ok).toBe(true);
    expect(batchResults[1]?.ok).toBe(false);
    expect(batchResults[1]?.error).toContain('/tmp/missing');
    expect(db.records.findById(recA)?.lifecycle).toBe('live');
    expect(db.records.findById(recB)?.lifecycle).toBe('recoverable');

    db.close();
  });
});
