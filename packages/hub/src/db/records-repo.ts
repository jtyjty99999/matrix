import type { DatabaseSync } from 'node:sqlite';
import {
  buildAgentResumeCommand,
  CommandHistoryEntrySchema,
  type AgentKind,
  type CommandHistoryEntry,
  type TerminalRecord,
  type TerminalRecordLifecycle,
  type UpdateTerminalRecordInput,
} from '@agent-hub/shared';

export interface ListTerminalRecordsFilter {
  readonly nodeId?: string;
  readonly lifecycle?: TerminalRecordLifecycle;
  readonly group?: string;
  readonly pinned?: boolean;
  readonly q?: string;
}

export class TerminalRecordsRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public upsert(record: TerminalRecord): TerminalRecord {
    const normalized = withComputedResumeCommand(record);
    this.db
      .prepare(
        `INSERT INTO terminal_records (
          id, node_id, lifecycle, pinned,
          tmux_session_name, tmux_window_index, tmux_window_name, live_session_id,
          display_name, title, group_name, note,
          agent_kind, external_session_id, agent_profile, agent_args_json,
          cwd, git_branch, worktree_path,
          launch_command, last_running_command, command_history_json,
          last_ports_json, last_snippet, last_output_snapshot,
          created_at, last_seen_at, stopped_at, updated_at
        ) VALUES (
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?
        )
        ON CONFLICT(id) DO UPDATE SET
          lifecycle = excluded.lifecycle,
          pinned = excluded.pinned,
          tmux_session_name = excluded.tmux_session_name,
          tmux_window_index = excluded.tmux_window_index,
          tmux_window_name = excluded.tmux_window_name,
          live_session_id = excluded.live_session_id,
          display_name = excluded.display_name,
          title = excluded.title,
          group_name = excluded.group_name,
          note = excluded.note,
          agent_kind = excluded.agent_kind,
          external_session_id = excluded.external_session_id,
          agent_profile = excluded.agent_profile,
          agent_args_json = excluded.agent_args_json,
          cwd = excluded.cwd,
          git_branch = excluded.git_branch,
          worktree_path = excluded.worktree_path,
          launch_command = excluded.launch_command,
          last_running_command = excluded.last_running_command,
          command_history_json = excluded.command_history_json,
          last_ports_json = excluded.last_ports_json,
          last_snippet = excluded.last_snippet,
          last_output_snapshot = excluded.last_output_snapshot,
          last_seen_at = excluded.last_seen_at,
          stopped_at = excluded.stopped_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        normalized.id,
        normalized.nodeId,
        normalized.lifecycle,
        normalized.pinned ? 1 : 0,
        normalized.tmuxSessionName,
        normalized.tmuxWindowIndex,
        normalized.tmuxWindowName,
        normalized.liveSessionId,
        normalized.displayName,
        normalized.title,
        normalized.groupName,
        normalized.note,
        normalized.agentKind,
        normalized.externalSessionId,
        normalized.agentProfile,
        JSON.stringify(normalized.agentArgs),
        normalized.cwd,
        normalized.gitBranch,
        normalized.worktreePath,
        normalized.launchCommand,
        normalized.lastRunningCommand,
        JSON.stringify(normalized.commandHistory),
        JSON.stringify(normalized.lastPorts),
        normalized.lastSnippet,
        normalized.lastOutputSnapshot,
        normalized.createdAt,
        normalized.lastSeenAt,
        normalized.stoppedAt,
        normalized.updatedAt,
      );
    return normalized;
  }

  public findById(id: string): TerminalRecord | null {
    const row = this.db.prepare('SELECT * FROM terminal_records WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapRecordRow(row) : null;
  }

  public findByLiveSessionId(sessionId: string): TerminalRecord | null {
    const row = this.db
      .prepare('SELECT * FROM terminal_records WHERE live_session_id = ?')
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ? mapRecordRow(row) : null;
  }

  public findByExternalSessionId(nodeId: string, externalSessionId: string): TerminalRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM terminal_records
         WHERE node_id = ? AND external_session_id = ?
         ORDER BY last_seen_at DESC LIMIT 1`,
      )
      .get(nodeId, externalSessionId) as Record<string, unknown> | undefined;
    return row ? mapRecordRow(row) : null;
  }

  public findMatchingByWindow(
    nodeId: string,
    tmuxSessionName: string,
    tmuxWindowName: string,
    cwd: string,
  ): TerminalRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM terminal_records
         WHERE node_id = ? AND tmux_session_name = ? AND tmux_window_name = ? AND cwd = ?
           AND lifecycle IN ('live', 'disconnected', 'recoverable')
         ORDER BY last_seen_at DESC LIMIT 1`,
      )
      .get(nodeId, tmuxSessionName, tmuxWindowName, cwd) as Record<string, unknown> | undefined;
    return row ? mapRecordRow(row) : null;
  }

  public list(filter: ListTerminalRecordsFilter = {}): TerminalRecord[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];

    if (filter.nodeId) {
      clauses.push('node_id = ?');
      params.push(filter.nodeId);
    }
    if (filter.lifecycle) {
      clauses.push('lifecycle = ?');
      params.push(filter.lifecycle);
    }
    if (filter.group) {
      clauses.push('group_name = ?');
      params.push(filter.group);
    }
    if (filter.pinned !== undefined) {
      clauses.push('pinned = ?');
      params.push(filter.pinned ? 1 : 0);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const sql = `SELECT * FROM terminal_records ${whereSql} ORDER BY pinned DESC, last_seen_at DESC`;
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    const mapped = rows.map(mapRecordRow);

    if (!filter.q || filter.q.trim().length === 0) {
      return mapped;
    }
    const needle = filter.q.trim().toLowerCase();
    return mapped.filter((rec) => matchesSearchQuery(rec, needle));
  }

  public update(id: string, patch: UpdateTerminalRecordInput): TerminalRecord | null {
    const existing = this.findById(id);
    if (!existing) {
      return null;
    }
    const next: TerminalRecord = {
      ...existing,
      displayName: patch.displayName !== undefined ? patch.displayName : existing.displayName,
      groupName: patch.groupName !== undefined ? patch.groupName : existing.groupName,
      note: patch.note !== undefined ? patch.note : existing.note,
      pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
      lifecycle:
        patch.lifecycle !== undefined && existing.lifecycle !== 'live'
          ? patch.lifecycle
          : existing.lifecycle,
      updatedAt: Date.now(),
    };
    return this.upsert(next);
  }

  public markNodeRecordsDisconnected(nodeId: string, now: number): number {
    const res = this.db
      .prepare(
        `UPDATE terminal_records
         SET lifecycle = 'disconnected', updated_at = ?
         WHERE node_id = ? AND lifecycle = 'live'`,
      )
      .run(now, nodeId);
    return Number(res.changes);
  }

  public markAllLiveDisconnected(now: number): number {
    const res = this.db
      .prepare(
        `UPDATE terminal_records
         SET lifecycle = 'disconnected', updated_at = ?
         WHERE lifecycle = 'live'`,
      )
      .run(now);
    return Number(res.changes);
  }

  public markMissingNodeRecordsRecoverable(
    nodeId: string,
    activeRecordIds: readonly string[],
    now: number,
  ): string[] {
    const candidates = this.db
      .prepare(
        `SELECT id FROM terminal_records
         WHERE node_id = ? AND lifecycle IN ('live', 'disconnected')`,
      )
      .all(nodeId) as { id: string }[];
    const activeSet = new Set(activeRecordIds);
    const transitioned: string[] = [];

    for (const row of candidates) {
      if (!activeSet.has(row.id)) {
        this.db
          .prepare(
            `UPDATE terminal_records
             SET lifecycle = 'recoverable', live_session_id = NULL, stopped_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(now, now, row.id);
        transitioned.push(row.id);
      }
    }
    return transitioned;
  }

  public delete(id: string): boolean {
    const res = this.db.prepare('DELETE FROM terminal_records WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }
}

export function withComputedResumeCommand(record: TerminalRecord): TerminalRecord {
  const resumeCommand = buildAgentResumeCommand({
    agentKind: record.agentKind,
    externalSessionId: record.externalSessionId,
    agentProfile: record.agentProfile,
    agentArgs: record.agentArgs,
  });
  return {
    ...record,
    resumeCommand,
  };
}

function matchesSearchQuery(rec: TerminalRecord, needle: string): boolean {
  const haystacks = [
    rec.displayName,
    rec.title,
    rec.groupName,
    rec.note,
    rec.tmuxSessionName,
    rec.tmuxWindowName,
    rec.cwd,
    rec.gitBranch,
    rec.externalSessionId,
    rec.launchCommand,
    rec.lastRunningCommand,
    rec.lastSnippet,
    ...rec.commandHistory.map((c) => c.command),
  ];
  return haystacks.some((item) => typeof item === 'string' && item.toLowerCase().includes(needle));
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapRecordRow(row: Record<string, unknown>): TerminalRecord {
  const rawHistory = safeParseJson<unknown[]>(row['command_history_json'], []);
  const commandHistory: CommandHistoryEntry[] = [];
  for (const item of rawHistory) {
    const parsed = CommandHistoryEntrySchema.safeParse(item);
    if (parsed.success) {
      commandHistory.push(parsed.data);
    }
  }

  const rawArgs = safeParseJson<unknown[]>(row['agent_args_json'], []);
  const agentArgs = rawArgs.filter((v): v is string => typeof v === 'string');

  const rawPorts = safeParseJson<unknown[]>(row['last_ports_json'], []);
  const lastPorts = rawPorts.filter(
    (v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1024 && v <= 65535,
  );

  const base: TerminalRecord = {
    id: String(row['id']),
    nodeId: String(row['node_id']),
    lifecycle: String(row['lifecycle']) as TerminalRecordLifecycle,
    pinned: Number(row['pinned']) === 1,
    tmuxSessionName: String(row['tmux_session_name']),
    tmuxWindowIndex: Number(row['tmux_window_index']),
    tmuxWindowName: String(row['tmux_window_name']),
    liveSessionId: row['live_session_id'] === null ? null : String(row['live_session_id']),
    displayName: row['display_name'] === null ? null : String(row['display_name']),
    title: row['title'] === null ? null : String(row['title']),
    groupName: row['group_name'] === null ? null : String(row['group_name']),
    note: row['note'] === null ? null : String(row['note']),
    agentKind: String(row['agent_kind']) as AgentKind,
    externalSessionId:
      row['external_session_id'] === null ? null : String(row['external_session_id']),
    agentProfile: row['agent_profile'] === null ? null : String(row['agent_profile']),
    agentArgs,
    cwd: String(row['cwd']),
    gitBranch: row['git_branch'] === null ? null : String(row['git_branch']),
    worktreePath: row['worktree_path'] === null ? null : String(row['worktree_path']),
    launchCommand: row['launch_command'] === null ? null : String(row['launch_command']),
    lastRunningCommand:
      row['last_running_command'] === null ? null : String(row['last_running_command']),
    commandHistory,
    lastPorts,
    lastSnippet: row['last_snippet'] === null ? null : String(row['last_snippet']),
    lastOutputSnapshot:
      row['last_output_snapshot'] === null ? null : String(row['last_output_snapshot']),
    resumeCommand: null,
    createdAt: Number(row['created_at']),
    lastSeenAt: Number(row['last_seen_at']),
    stoppedAt: row['stopped_at'] === null ? null : Number(row['stopped_at']),
    updatedAt: Number(row['updated_at']),
  };
  return withComputedResumeCommand(base);
}
