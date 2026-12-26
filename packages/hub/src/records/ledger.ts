import crypto from 'node:crypto';
import {
  appendCommandHistory,
  AppError,
  buildAgentResumeCommand,
  redactSensitiveText,
  toErrorMessage,
  type BatchRestoreInput,
  type CommandHistoryEntry,
  type DiscoveredPort,
  type RestoreRecordInput,
  type RestoreRecordResult,
  type SessionSummary,
  type TerminalRecord,
} from '@agent-hub/shared';
import type { HubDatabase } from '../db/database.js';
import type { HubEventBus } from '../events/event-bus.js';
import type { NodeConnection } from '../nodes/registry.js';

export interface NodeConnectionProvider {
  getConnection(nodeId: string): NodeConnection;
}

export class TerminalLedgerService {
  private readonly db: HubDatabase;
  private readonly eventBus: HubEventBus;
  private connectionProvider: NodeConnectionProvider | null;

  public constructor(
    db: HubDatabase,
    eventBus: HubEventBus,
    connectionProvider?: NodeConnectionProvider,
  ) {
    this.db = db;
    this.eventBus = eventBus;
    this.connectionProvider = connectionProvider ?? null;
  }

  public attachConnectionProvider(provider: NodeConnectionProvider): void {
    this.connectionProvider = provider;
  }

  public markAllLiveDisconnectedOnStartup(now = Date.now()): void {
    this.db.markAllSessionsOffline(now);
    this.db.records.markAllLiveDisconnected(now);
  }

  public syncFromSnapshot(
    nodeId: string,
    sessions: readonly SessionSummary[],
    now = Date.now(),
  ): SessionSummary[] {
    const activeRecordIds: string[] = [];
    const enriched: SessionSummary[] = [];

    for (const session of sessions) {
      const { session: nextSession, record } = this.upsertFromLiveSession(session, now);
      activeRecordIds.push(record.id);
      enriched.push(nextSession);
    }

    const transitioned = this.db.records.markMissingNodeRecordsRecoverable(
      nodeId,
      activeRecordIds,
      now,
    );
    if (transitioned.length > 0 || sessions.length > 0) {
      this.publishRecordsUpdated(nodeId);
    }
    return enriched;
  }

  public syncFromSessionUpdated(
    session: SessionSummary,
    now = Date.now(),
    options: { readonly preferIncomingDisplayName?: boolean } = {},
  ): SessionSummary {
    const { session: nextSession } = this.upsertFromLiveSession(session, now, options);
    this.publishRecordsUpdated(session.nodeId);
    return nextSession;
  }

  public markSessionRemoved(nodeId: string, sessionId: string, now = Date.now()): void {
    const existing = this.db.records.findByLiveSessionId(sessionId);
    if (!existing) {
      return;
    }
    this.db.records.upsert({
      ...existing,
      lifecycle: 'recoverable',
      liveSessionId: null,
      stoppedAt: now,
      updatedAt: now,
    });
    this.publishRecordsUpdated(nodeId);
  }

  public markNodeDisconnected(nodeId: string, now = Date.now()): void {
    const count = this.db.records.markNodeRecordsDisconnected(nodeId, now);
    if (count > 0) {
      this.publishRecordsUpdated(nodeId);
    }
  }

  public recordCommand(
    nodeId: string,
    sessionId: string,
    recordId: string | undefined,
    entry: CommandHistoryEntry,
    now = Date.now(),
  ): TerminalRecord | null {
    const existing =
      (recordId ? this.db.records.findById(recordId) : null) ??
      this.db.records.findByLiveSessionId(sessionId);
    if (!existing) {
      return null;
    }

    const cleanedCmd = redactSensitiveText(entry.command).trim();
    if (!cleanedCmd) {
      return existing;
    }

    const nextHistory = appendCommandHistory(existing.commandHistory, entry);
    const shouldUpdateRunning = entry.source === 'process' || entry.source === 'shell_hook';
    const saved = this.db.records.upsert({
      ...existing,
      lastRunningCommand: shouldUpdateRunning ? cleanedCmd : existing.lastRunningCommand,
      launchCommand: existing.launchCommand ?? (entry.source === 'matrix' ? cleanedCmd : null),
      commandHistory: nextHistory,
      lastSeenAt: Math.max(existing.lastSeenAt, now),
      updatedAt: now,
    });
    this.publishRecordsUpdated(nodeId);
    return saved;
  }

  public syncNodePorts(nodeId: string, ports: readonly DiscoveredPort[], now = Date.now()): void {
    const bySession = new Map<string, Set<number>>();
    for (const p of ports) {
      if (!p.sessionId) {
        continue;
      }
      const set = bySession.get(p.sessionId) ?? new Set<number>();
      set.add(p.port);
      bySession.set(p.sessionId, set);
    }

    let changed = false;
    for (const [sessionId, portSet] of bySession.entries()) {
      const existing = this.db.records.findByLiveSessionId(sessionId);
      if (!existing) {
        continue;
      }
      const merged = Array.from(new Set([...existing.lastPorts, ...portSet])).sort((a, b) => a - b);
      if (merged.length !== existing.lastPorts.length) {
        this.db.records.upsert({
          ...existing,
          lastPorts: merged,
          updatedAt: now,
        });
        changed = true;
      }
    }
    if (changed) {
      this.publishRecordsUpdated(nodeId);
    }
  }

  public async restoreRecord(
    recordId: string,
    input: RestoreRecordInput,
  ): Promise<RestoreRecordResult> {
    const record = this.db.records.findById(recordId);
    if (!record) {
      throw new AppError('NOT_FOUND', `Terminal record ${recordId} not found`);
    }
    if (record.lifecycle === 'live' && record.liveSessionId) {
      const existingLive = this.db.findSessionById(record.liveSessionId);
      if (existingLive && existingLive.status !== 'offline') {
        return { recordId: record.id, ok: true, session: existingLive, record };
      }
    }
    if (!this.connectionProvider) {
      throw new AppError('INTERNAL_ERROR', 'Node connection provider is not configured');
    }

    const conn = this.connectionProvider.getConnection(record.nodeId);
    const resolvedCommand = resolveRestoreCommand(record, input);
    const targetSession = sanitizeTmuxName(input.targetTmuxSession ?? record.tmuxSessionName);
    const windowName = input.windowName ?? (record.tmuxWindowName || record.displayName || undefined);
    const cwd = input.cwd ?? record.cwd;

    const restoredSession = await conn.callRpc<SessionSummary | null>('records.restore', {
      recordId: record.id,
      name: targetSession,
      windowName,
      cwd,
      agentKind: record.agentKind,
      command: resolvedCommand,
      shellOnly: input.mode === 'shell_only',
      displayName: record.displayName ?? undefined,
      groupName: record.groupName ?? undefined,
      attachExistingSession: input.attachExistingSession ?? true,
    });

    const now = Date.now();
    if (restoredSession) {
      const enriched = this.syncFromSessionUpdated(
        {
          ...restoredSession,
          meta: {
            ...restoredSession.meta,
            recordId: record.id,
          },
        },
        now,
      );
      this.db.upsertSession(enriched);
      const updatedRecord = this.db.records.findById(record.id);
      return {
        recordId: record.id,
        ok: true,
        session: enriched,
        record: updatedRecord,
      };
    }

    return {
      recordId: record.id,
      ok: true,
      session: null,
      record: this.db.records.findById(record.id),
    };
  }

  public async restoreBatch(input: BatchRestoreInput): Promise<RestoreRecordResult[]> {
    const results: RestoreRecordResult[] = [];
    const seenSessionNames = new Set<string>();

    for (const recordId of input.recordIds) {
      const record = this.db.records.findById(recordId);
      if (!record) {
        results.push({ recordId, ok: false, error: `Record ${recordId} not found` });
        continue;
      }

      const mode = chooseBatchRestoreMode(record, input.autoRunCommands);
      const isPreserve = input.tmuxStrategy === 'preserve_session';
      const targetTmuxSession = isPreserve
        ? sanitizeTmuxName(record.tmuxSessionName)
        : allocateUniqueSessionName(record, seenSessionNames);

      try {
        const res = await this.restoreRecord(recordId, {
          mode,
          targetTmuxSession,
          windowName: record.tmuxWindowName || undefined,
          attachExistingSession: isPreserve,
        });
        results.push(res);
      } catch (err) {
        results.push({
          recordId,
          ok: false,
          record,
          error: toErrorMessage(err),
        });
      }
    }

    return results;
  }

  private upsertFromLiveSession(
    session: SessionSummary,
    now: number,
    options: { readonly preferIncomingDisplayName?: boolean } = {},
  ): { readonly session: SessionSummary; readonly record: TerminalRecord } {
    const existing = this.resolveExistingRecord(session);
    const recordId = existing?.id ?? session.meta.recordId ?? `rec_${crypto.randomBytes(8).toString('hex')}`;
    const windowName = session.meta.windowName ?? existing?.tmuxWindowName ?? session.tmuxName;
    const windowIndex = session.meta.windowIndex ?? existing?.tmuxWindowIndex ?? 0;

    const nextRunningCmd = session.meta.lastRunningCommand
      ? redactSensitiveText(session.meta.lastRunningCommand).trim()
      : null;

    let commandHistory = existing?.commandHistory ?? [];
    if (nextRunningCmd) {
      commandHistory = appendCommandHistory(commandHistory, {
        command: nextRunningCmd,
        cwd: session.cwd,
        startedAt: now,
        source: 'process',
      });
    }

    const nextSnapshot = session.meta.lastOutputSnapshot
      ? redactSensitiveText(session.meta.lastOutputSnapshot)
      : existing?.lastOutputSnapshot ?? null;
    const nextSnippet = session.meta.lastSnippet
      ? redactSensitiveText(session.meta.lastSnippet)
      : existing?.lastSnippet ?? null;

    const record: TerminalRecord = {
      id: recordId,
      nodeId: session.nodeId,
      lifecycle: 'live',
      pinned: existing?.pinned ?? false,
      tmuxSessionName: session.tmuxName,
      tmuxWindowIndex: windowIndex,
      tmuxWindowName: windowName,
      liveSessionId: session.id,
      displayName: options.preferIncomingDisplayName
        ? session.displayName
        : (existing?.displayName ?? session.displayName),
      title: session.title ?? existing?.title ?? null,
      groupName: existing?.groupName ?? session.meta.groupName ?? session.tmuxName,
      note: existing?.note ?? null,
      agentKind: session.agentKind,
      externalSessionId: session.externalSessionId ?? existing?.externalSessionId ?? null,
      agentProfile: session.meta.agentProfile ?? existing?.agentProfile ?? null,
      agentArgs:
        session.meta.agentArgs && session.meta.agentArgs.length > 0
          ? [...session.meta.agentArgs]
          : existing?.agentArgs ?? [],
      cwd: session.cwd,
      gitBranch: session.meta.gitBranch ?? existing?.gitBranch ?? null,
      worktreePath: session.meta.worktreePath ?? existing?.worktreePath ?? null,
      launchCommand: existing?.launchCommand ?? nextRunningCmd,
      lastRunningCommand: nextRunningCmd ?? existing?.lastRunningCommand ?? null,
      commandHistory,
      lastPorts: existing?.lastPorts ?? [],
      lastSnippet: nextSnippet,
      lastOutputSnapshot: nextSnapshot,
      resumeCommand: session.meta.nativeResumeCommand
        ? redactSensitiveText(session.meta.nativeResumeCommand)
        : null,
      createdAt: existing?.createdAt ?? now,
      lastSeenAt: now,
      stoppedAt: null,
      updatedAt: now,
    };

    const saved = this.db.records.upsert(record);
    const enrichedSession: SessionSummary = {
      ...session,
      displayName: saved.displayName ?? session.displayName,
      meta: {
        ...session.meta,
        recordId: saved.id,
        groupName: saved.groupName ?? session.meta.groupName,
      },
    };
    return { session: enrichedSession, record: saved };
  }

  private resolveExistingRecord(session: SessionSummary): TerminalRecord | null {
    if (session.meta.recordId) {
      const byRecordId = this.db.records.findById(session.meta.recordId);
      if (byRecordId) {
        return byRecordId;
      }
    }
    const byLiveId = this.db.records.findByLiveSessionId(session.id);
    if (byLiveId) {
      return byLiveId;
    }
    if (session.externalSessionId) {
      const byExt = this.db.records.findByExternalSessionId(
        session.nodeId,
        session.externalSessionId,
      );
      if (byExt) {
        return byExt;
      }
    }
    const windowName = session.meta.windowName ?? session.tmuxName;
    return this.db.records.findMatchingByWindow(
      session.nodeId,
      session.tmuxName,
      windowName,
      session.cwd,
    );
  }

  private publishRecordsUpdated(nodeId: string): void {
    this.eventBus.publish({
      topic: 'records.updated',
      nodeId,
      payload: { nodeId },
      persist: false,
    });
  }
}

function resolveRestoreCommand(record: TerminalRecord, input: RestoreRecordInput): string | undefined {
  switch (input.mode) {
    case 'shell_only':
      return undefined;
    case 'resume_agent': {
      const resume =
        record.resumeCommand ??
        buildAgentResumeCommand({
          agentKind: record.agentKind,
          externalSessionId: record.externalSessionId,
          agentProfile: record.agentProfile,
          agentArgs: record.agentArgs,
        });
      if (!resume) {
        throw new AppError('BAD_REQUEST', 'No resumable agent session ID is stored for this record');
      }
      return resume;
    }
    case 'rerun_last': {
      const cmd =
        record.lastRunningCommand ??
        record.launchCommand ??
        record.commandHistory[record.commandHistory.length - 1]?.command;
      if (!cmd) {
        throw new AppError('BAD_REQUEST', 'No previous command is recorded for this terminal');
      }
      return cmd;
    }
    case 'custom': {
      const trimmed = input.customCommand?.trim();
      if (!trimmed) {
        throw new AppError('BAD_REQUEST', 'Custom restore mode requires a non-empty command');
      }
      return trimmed;
    }
  }
}

function chooseBatchRestoreMode(
  record: TerminalRecord,
  autoRunCommands: boolean,
): RestoreRecordInput['mode'] {
  if (
    (record.agentKind === 'claude' ||
      record.agentKind === 'dsh' ||
      record.agentKind === 'codex') &&
    record.resumeCommand
  ) {
    return 'resume_agent';
  }
  if (autoRunCommands && (record.lastRunningCommand || record.launchCommand)) {
    return 'rerun_last';
  }
  return 'shell_only';
}

function sanitizeTmuxName(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return (cleaned || 'restored').slice(0, 64);
}

function allocateUniqueSessionName(record: TerminalRecord, seen: Set<string>): string {
  const suffix = record.tmuxWindowName || `w${record.tmuxWindowIndex}`;
  const base = sanitizeTmuxName(`${record.tmuxSessionName}-${suffix}`);
  if (!seen.has(base)) {
    seen.add(base);
    return base;
  }
  let idx = 2;
  while (seen.has(`${base}-${idx}`)) {
    idx += 1;
  }
  const unique = sanitizeTmuxName(`${base}-${idx}`);
  seen.add(unique);
  return unique;
}
