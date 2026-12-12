import { DatabaseSync } from 'node:sqlite';
import type {
  AgentKind,
  NodeKind,
  NodeStatus,
  NodeSummary,
  SessionMeta,
  SessionStatus,
  SessionSummary,
  TokenUsage,
} from '@agent-hub/shared';
import { SessionMetaSchema, TokenUsageSchema } from '@agent-hub/shared';
import { TerminalRecordsRepository } from './records-repo.js';

export interface UserRecord {
  readonly id: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly role: 'admin';
  readonly createdAt: number;
}

export interface AuthSessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly csrfToken: string;
  readonly expiresAt: number;
  readonly lastSeenAt: number;
  readonly userAgent: string | null;
}

export interface NodeRecord extends NodeSummary {
  readonly tokenHash: string | null;
}

export interface EventLogRecord {
  readonly seq: number;
  readonly ts: number;
  readonly topic: string;
  readonly nodeId: string | null;
  readonly sessionId: string | null;
  readonly payload: unknown;
}

const MIGRATION_V1 = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  token_hash TEXT,
  hostname TEXT,
  os TEXT,
  status TEXT NOT NULL DEFAULT 'offline',
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  tmux_name TEXT NOT NULL,
  tmux_session_id TEXT NOT NULL,
  display_name TEXT,
  managed INTEGER NOT NULL DEFAULT 0,
  agent_kind TEXT NOT NULL,
  cwd TEXT NOT NULL,
  external_session_id TEXT,
  title TEXT,
  status TEXT NOT NULL,
  needs_attention INTEGER NOT NULL DEFAULT 0,
  last_activity_at INTEGER NOT NULL,
  usage_json TEXT,
  meta_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS event_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  topic TEXT NOT NULL,
  node_id TEXT,
  session_id TEXT,
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_event_log_topic_ts ON event_log(topic, ts);
CREATE INDEX IF NOT EXISTS idx_sessions_node_managed ON sessions(node_id, managed);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
`;

const MIGRATION_V2 = `
CREATE TABLE IF NOT EXISTS terminal_records (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  lifecycle TEXT NOT NULL DEFAULT 'live',
  pinned INTEGER NOT NULL DEFAULT 0,
  tmux_session_name TEXT NOT NULL,
  tmux_window_index INTEGER NOT NULL DEFAULT 0,
  tmux_window_name TEXT NOT NULL DEFAULT '',
  live_session_id TEXT,
  display_name TEXT,
  title TEXT,
  group_name TEXT,
  note TEXT,
  agent_kind TEXT NOT NULL,
  external_session_id TEXT,
  agent_profile TEXT,
  agent_args_json TEXT NOT NULL DEFAULT '[]',
  cwd TEXT NOT NULL,
  git_branch TEXT,
  worktree_path TEXT,
  launch_command TEXT,
  last_running_command TEXT,
  command_history_json TEXT NOT NULL DEFAULT '[]',
  last_ports_json TEXT NOT NULL DEFAULT '[]',
  last_snippet TEXT,
  last_output_snapshot TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  stopped_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_terminal_records_node_lifecycle
  ON terminal_records(node_id, lifecycle);
CREATE INDEX IF NOT EXISTS idx_terminal_records_group
  ON terminal_records(group_name);
CREATE INDEX IF NOT EXISTS idx_terminal_records_live
  ON terminal_records(live_session_id);
`;

export class HubDatabase {
  private readonly db: DatabaseSync;
  public readonly records: TerminalRecordsRepository;

  public constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
    this.records = new TerminalRecordsRepository(this.db);
  }

  private migrate(): void {
    this.db.exec(MIGRATION_V1);
    this.ensureMigrationVersion(1);
    this.db.exec(MIGRATION_V2);
    this.ensureMigrationVersion(2);
  }

  private ensureMigrationVersion(version: number): void {
    const existing = this.db
      .prepare('SELECT version FROM schema_migrations WHERE version = ?')
      .get(version) as { version: number } | undefined;
    if (!existing) {
      this.db
        .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(version, Date.now());
    }
  }

  public close(): void {
    this.db.close();
  }

  // --- Users ---
  public createUser(user: UserRecord): void {
    this.db
      .prepare(
        'INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(user.id, user.username, user.passwordHash, user.role, user.createdAt);
  }

  public findUserByUsername(username: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT id, username, password_hash, role, created_at FROM users WHERE username = ?')
      .get(username) as Record<string, unknown> | undefined;
    return row ? mapUserRow(row) : null;
  }

  public findUserById(id: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT id, username, password_hash, role, created_at FROM users WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapUserRow(row) : null;
  }

  public countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
    return Number(row.count);
  }

  // --- Auth Sessions ---
  public createAuthSession(session: AuthSessionRecord): void {
    this.db
      .prepare(
        'INSERT INTO auth_sessions (id, user_id, csrf_token, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        session.id,
        session.userId,
        session.csrfToken,
        session.expiresAt,
        session.lastSeenAt,
        session.userAgent,
      );
  }

  public findAuthSession(id: string): AuthSessionRecord | null {
    const row = this.db
      .prepare(
        'SELECT id, user_id, csrf_token, expires_at, last_seen_at, user_agent FROM auth_sessions WHERE id = ?',
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) {
      return null;
    }
    return {
      id: String(row['id']),
      userId: String(row['user_id']),
      csrfToken: String(row['csrf_token']),
      expiresAt: Number(row['expires_at']),
      lastSeenAt: Number(row['last_seen_at']),
      userAgent: row['user_agent'] === null ? null : String(row['user_agent']),
    };
  }

  public touchAuthSession(id: string, now: number): void {
    this.db.prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?').run(now, id);
  }

  public deleteAuthSession(id: string): void {
    this.db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(id);
  }

  public pruneExpiredAuthSessions(now: number): number {
    const res = this.db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now);
    return Number(res.changes);
  }

  // --- Nodes ---
  public upsertNode(node: NodeRecord): void {
    this.db
      .prepare(
        `INSERT INTO nodes (id, name, kind, token_hash, hostname, os, status, last_seen_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           kind = excluded.kind,
           token_hash = COALESCE(excluded.token_hash, nodes.token_hash),
           hostname = COALESCE(excluded.hostname, nodes.hostname),
           os = COALESCE(excluded.os, nodes.os),
           status = excluded.status,
           last_seen_at = COALESCE(excluded.last_seen_at, nodes.last_seen_at)`,
      )
      .run(
        node.id,
        node.name,
        node.kind,
        node.tokenHash,
        node.hostname,
        node.os,
        node.status,
        node.lastSeenAt,
        node.createdAt,
      );
  }

  public listNodes(): NodeRecord[] {
    const rows = this.db
      .prepare(
        'SELECT id, name, kind, token_hash, hostname, os, status, last_seen_at, created_at FROM nodes ORDER BY created_at ASC',
      )
      .all() as Record<string, unknown>[];
    return rows.map(mapNodeRow);
  }

  public findNodeById(id: string): NodeRecord | null {
    const row = this.db
      .prepare(
        'SELECT id, name, kind, token_hash, hostname, os, status, last_seen_at, created_at FROM nodes WHERE id = ?',
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapNodeRow(row) : null;
  }

  public setNodeStatus(
    id: string,
    status: NodeStatus,
    lastSeenAt: number,
    hostname?: string,
    os?: string,
  ): void {
    this.db
      .prepare(
        `UPDATE nodes SET status = ?, last_seen_at = ?,
         hostname = COALESCE(?, hostname),
         os = COALESCE(?, os)
         WHERE id = ?`,
      )
      .run(status, lastSeenAt, hostname ?? null, os ?? null, id);
  }

  public deleteNode(id: string): boolean {
    const res = this.db.prepare('DELETE FROM nodes WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  // --- Sessions ---
  public upsertSession(session: SessionSummary): void {
    const existing = this.findSessionById(session.id);
    const mergedMeta: SessionMeta = existing
      ? {
          ...existing.meta,
          ...stripUndefinedMeta(session.meta),
        }
      : session.meta;

    this.db
      .prepare(
        `INSERT INTO sessions (
          id, node_id, tmux_name, tmux_session_id, display_name, managed,
          agent_kind, cwd, external_session_id, title, status, needs_attention,
          last_activity_at, usage_json, meta_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          tmux_name = excluded.tmux_name,
          tmux_session_id = excluded.tmux_session_id,
          display_name = COALESCE(excluded.display_name, sessions.display_name),
          managed = excluded.managed,
          agent_kind = excluded.agent_kind,
          cwd = excluded.cwd,
          external_session_id = COALESCE(excluded.external_session_id, sessions.external_session_id),
          title = COALESCE(excluded.title, sessions.title),
          status = excluded.status,
          needs_attention = excluded.needs_attention,
          last_activity_at = excluded.last_activity_at,
          usage_json = COALESCE(excluded.usage_json, sessions.usage_json),
          meta_json = excluded.meta_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        session.id,
        session.nodeId,
        session.tmuxName,
        session.tmuxSessionId,
        session.displayName,
        session.managed ? 1 : 0,
        session.agentKind,
        session.cwd,
        session.externalSessionId,
        session.title,
        session.status,
        session.needsAttention ? 1 : 0,
        session.lastActivityAt,
        session.usage ? JSON.stringify(session.usage) : null,
        JSON.stringify(mergedMeta),
        session.updatedAt,
      );
  }

  public listSessions(nodeId?: string): SessionSummary[] {
    const sql = nodeId
      ? 'SELECT * FROM sessions WHERE node_id = ? ORDER BY last_activity_at DESC'
      : 'SELECT * FROM sessions ORDER BY needs_attention DESC, last_activity_at DESC';
    const rows = (
      nodeId ? this.db.prepare(sql).all(nodeId) : this.db.prepare(sql).all()
    ) as Record<string, unknown>[];
    return rows.map(mapSessionRow);
  }

  public findSessionById(id: string): SessionSummary | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapSessionRow(row) : null;
  }

  public updateSessionMetadata(
    id: string,
    patch: {
      readonly displayName?: string | null;
      readonly managed?: boolean;
      readonly agentKind?: AgentKind;
      readonly needsAttention?: boolean;
      readonly meta?: SessionMeta;
    },
  ): SessionSummary | null {
    const existing = this.findSessionById(id);
    if (!existing) {
      return null;
    }
    const updated: SessionSummary = {
      ...existing,
      displayName: patch.displayName !== undefined ? patch.displayName : existing.displayName,
      managed: patch.managed !== undefined ? patch.managed : existing.managed,
      agentKind: patch.agentKind !== undefined ? patch.agentKind : existing.agentKind,
      needsAttention:
        patch.needsAttention !== undefined ? patch.needsAttention : existing.needsAttention,
      meta: patch.meta !== undefined ? patch.meta : existing.meta,
      updatedAt: Date.now(),
    };
    this.db
      .prepare(
        `UPDATE sessions
         SET display_name = ?, managed = ?, agent_kind = ?, needs_attention = ?, meta_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        updated.displayName,
        updated.managed ? 1 : 0,
        updated.agentKind,
        updated.needsAttention ? 1 : 0,
        JSON.stringify(updated.meta),
        updated.updatedAt,
        id,
      );
    return updated;
  }

  public markNodeSessionsOffline(nodeId: string, now: number): void {
    this.db
      .prepare('UPDATE sessions SET status = ?, updated_at = ? WHERE node_id = ?')
      .run('offline', now, nodeId);
  }

  public markAllSessionsOffline(now: number): void {
    this.db.prepare('UPDATE sessions SET status = ?, updated_at = ?').run('offline', now);
  }

  public deleteSession(id: string): boolean {
    const res = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public pruneMissingNodeSessions(nodeId: string, activeIds: readonly string[]): string[] {
    const existing = this.listSessions(nodeId);
    const activeSet = new Set(activeIds);
    const removed: string[] = [];
    for (const s of existing) {
      if (!activeSet.has(s.id)) {
        this.deleteSession(s.id);
        removed.push(s.id);
      }
    }
    return removed;
  }

  // --- Event Log ---
  public appendEvent(entry: {
    readonly ts: number;
    readonly topic: string;
    readonly nodeId?: string | null;
    readonly sessionId?: string | null;
    readonly payload: unknown;
  }): number {
    const res = this.db
      .prepare(
        'INSERT INTO event_log (ts, topic, node_id, session_id, payload_json) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        entry.ts,
        entry.topic,
        entry.nodeId ?? null,
        entry.sessionId ?? null,
        JSON.stringify(entry.payload),
      );
    return Number(res.lastInsertRowid);
  }

  public listRecentEvents(limit = 50, topic?: string): EventLogRecord[] {
    const sql = topic
      ? 'SELECT seq, ts, topic, node_id, session_id, payload_json FROM event_log WHERE topic = ? ORDER BY seq DESC LIMIT ?'
      : 'SELECT seq, ts, topic, node_id, session_id, payload_json FROM event_log ORDER BY seq DESC LIMIT ?';
    const rows = (
      topic ? this.db.prepare(sql).all(topic, limit) : this.db.prepare(sql).all(limit)
    ) as Record<string, unknown>[];
    return rows.map((row) => ({
      seq: Number(row['seq']),
      ts: Number(row['ts']),
      topic: String(row['topic']),
      nodeId: row['node_id'] === null ? null : String(row['node_id']),
      sessionId: row['session_id'] === null ? null : String(row['session_id']),
      payload: JSON.parse(String(row['payload_json'])),
    }));
  }
}

function mapUserRow(row: Record<string, unknown>): UserRecord {
  return {
    id: String(row['id']),
    username: String(row['username']),
    passwordHash: String(row['password_hash']),
    role: 'admin',
    createdAt: Number(row['created_at']),
  };
}

function mapNodeRow(row: Record<string, unknown>): NodeRecord {
  return {
    id: String(row['id']),
    name: String(row['name']),
    kind: String(row['kind']) as NodeKind,
    tokenHash: row['token_hash'] === null ? null : String(row['token_hash']),
    hostname: row['hostname'] === null ? null : String(row['hostname']),
    os: row['os'] === null ? null : String(row['os']),
    status: String(row['status']) as NodeStatus,
    lastSeenAt: row['last_seen_at'] === null ? null : Number(row['last_seen_at']),
    createdAt: Number(row['created_at']),
  };
}

function mapSessionRow(row: Record<string, unknown>): SessionSummary {
  const usageRaw = row['usage_json'];
  let usage: TokenUsage | null = null;
  if (typeof usageRaw === 'string') {
    const parsed = TokenUsageSchema.safeParse(JSON.parse(usageRaw));
    if (parsed.success) {
      usage = parsed.data;
    }
  }
  const metaParsed = SessionMetaSchema.safeParse(JSON.parse(String(row['meta_json'])));
  return {
    id: String(row['id']),
    nodeId: String(row['node_id']),
    tmuxName: String(row['tmux_name']),
    tmuxSessionId: String(row['tmux_session_id']),
    displayName: row['display_name'] === null ? null : String(row['display_name']),
    managed: Number(row['managed']) === 1,
    agentKind: String(row['agent_kind']) as AgentKind,
    cwd: String(row['cwd']),
    externalSessionId:
      row['external_session_id'] === null ? null : String(row['external_session_id']),
    title: row['title'] === null ? null : String(row['title']),
    status: String(row['status']) as SessionStatus,
    needsAttention: Number(row['needs_attention']) === 1,
    lastActivityAt: Number(row['last_activity_at']),
    usage,
    meta: metaParsed.success ? metaParsed.data : {},
    updatedAt: Number(row['updated_at']),
  };
}

function stripUndefinedMeta(meta: SessionMeta): SessionMeta {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result as SessionMeta;
}
