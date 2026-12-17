import DOMPurify from 'dompurify';
import { marked } from 'marked';
import type {
  SessionStatus,
  SessionSummary,
  TerminalRecord,
  TokenUsage,
} from '@agent-hub/shared';
import { rewriteMarkdownWorkspaceHtml } from './workspace-links.js';

export interface MarkdownWorkspaceContext {
  readonly sessionId: string;
  readonly currentFilePath: string;
}

const STATUS_PRIORITY: Record<SessionStatus, number> = {
  waiting_approval: 0,
  error: 1,
  running: 2,
  idle: 3,
  offline: 4,
};

export function renderSafeMarkdown(
  markdown: string,
  workspace?: MarkdownWorkspaceContext,
): string {
  const rendered = marked.parse(markdown, { async: false, breaks: true, gfm: true });
  const sanitized = DOMPurify.sanitize(typeof rendered === 'string' ? rendered : '');
  if (!workspace) {
    return sanitized;
  }
  return rewriteMarkdownWorkspaceHtml(sanitized, workspace.sessionId, workspace.currentFilePath);
}

export function formatRelativeTime(timestampMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 10) {
    return 'just now';
  }
  if (diffSec < 60) {
    return `${diffSec}s ago`;
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr}h ago`;
  }
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function formatTokenUsage(usage: TokenUsage | null): string | null {
  if (!usage) {
    return null;
  }
  const total = usage.inputTokens + usage.outputTokens;
  if (total === 0) {
    return null;
  }
  const compact = total >= 1000 ? `${(total / 1000).toFixed(1)}k` : `${total}`;
  return `${compact} tok`;
}

export function sortSessionsByUrgency(sessions: readonly SessionSummary[]): SessionSummary[] {
  return [...sessions].sort((a, b) => {
    if (a.needsAttention !== b.needsAttention) {
      return a.needsAttention ? -1 : 1;
    }
    const pa = STATUS_PRIORITY[a.status];
    const pb = STATUS_PRIORITY[b.status];
    if (pa !== pb) {
      return pa - pb;
    }
    return b.lastActivityAt - a.lastActivityAt;
  });
}

export function filterSessions(
  sessions: readonly SessionSummary[],
  query: string,
  statusFilter: SessionStatus | 'all' | 'attention',
): SessionSummary[] {
  const q = query.trim().toLowerCase();
  return sortSessionsByUrgency(
    sessions.filter((s) => {
      if (statusFilter === 'attention' && !s.needsAttention) {
        return false;
      }
      if (statusFilter !== 'all' && statusFilter !== 'attention' && s.status !== statusFilter) {
        return false;
      }
      if (!q) {
        return true;
      }
      const haystack = [
        s.displayName ?? '',
        s.tmuxName,
        s.title ?? '',
        s.cwd,
        s.agentKind,
        s.meta.gitBranch ?? '',
        s.meta.windowName ?? '',
        s.meta.groupName ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    }),
  );
}

export function getRecordDisplayTitle(record: TerminalRecord): string {
  return (
    record.displayName ||
    record.title ||
    (record.tmuxWindowName && record.tmuxWindowName !== record.tmuxSessionName
      ? `${record.tmuxSessionName}:${record.tmuxWindowName}`
      : record.tmuxSessionName)
  );
}

const AGENT_KINDS: ReadonlySet<string> = new Set(['claude', 'dsh', 'codex']);

export interface RecordFilterOptions {
  readonly query: string;
  readonly lifecycle: 'all' | 'recoverable' | 'live' | 'archived';
  readonly nodeId: string;
  readonly group: string;
  readonly kindGroup: 'all' | 'agents' | 'shells';
  readonly pinnedOnly: boolean;
}

export function filterRecords(
  records: readonly TerminalRecord[],
  options: RecordFilterOptions,
): TerminalRecord[] {
  const q = options.query.trim().toLowerCase();
  return records.filter((rec) => {
    if (options.lifecycle === 'recoverable') {
      if (rec.lifecycle !== 'recoverable' && rec.lifecycle !== 'disconnected') {
        return false;
      }
    } else if (options.lifecycle !== 'all' && rec.lifecycle !== options.lifecycle) {
      return false;
    }

    if (options.nodeId !== 'all' && rec.nodeId !== options.nodeId) {
      return false;
    }
    if (options.group !== 'all' && (rec.groupName ?? '') !== options.group) {
      return false;
    }
    if (options.kindGroup === 'agents' && !AGENT_KINDS.has(rec.agentKind)) {
      return false;
    }
    if (options.kindGroup === 'shells' && AGENT_KINDS.has(rec.agentKind)) {
      return false;
    }
    if (options.pinnedOnly && !rec.pinned) {
      return false;
    }

    if (!q) {
      return true;
    }
    const haystack = [
      rec.displayName ?? '',
      rec.title ?? '',
      rec.tmuxSessionName,
      rec.tmuxWindowName,
      rec.groupName ?? '',
      rec.note ?? '',
      rec.cwd,
      rec.gitBranch ?? '',
      rec.externalSessionId ?? '',
      rec.launchCommand ?? '',
      rec.lastRunningCommand ?? '',
      rec.resumeCommand ?? '',
      ...rec.commandHistory.map((c) => c.command),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function formatReviewFeedbackPrompt(params: {
  readonly filePath: string;
  readonly comment: string;
  readonly excerpt?: string;
}): string {
  const lines = [`Review comment on \`${params.filePath}\`:`];
  if (params.excerpt && params.excerpt.trim().length > 0) {
    const trimmed = params.excerpt.trim().slice(0, 600);
    lines.push('```diff', trimmed, '```');
  }
  lines.push('', params.comment.trim());
  return lines.join('\n');
}

export function getDisplayTitle(session: SessionSummary): string {
  return session.displayName || session.title || session.tmuxName;
}

export function shortenCwd(cwd: string): string {
  const parts = cwd.split('/').filter(Boolean);
  if (parts.length <= 2) {
    return cwd;
  }
  return `…/${parts.slice(-2).join('/')}`;
}
