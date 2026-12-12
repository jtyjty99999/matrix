import DOMPurify from 'dompurify';
import { marked } from 'marked';
import type { SessionStatus, SessionSummary, TokenUsage } from '@agent-hub/shared';

const STATUS_PRIORITY: Record<SessionStatus, number> = {
  waiting_approval: 0,
  error: 1,
  running: 2,
  idle: 3,
  offline: 4,
};

export function renderSafeMarkdown(markdown: string): string {
  const rendered = marked.parse(markdown, { async: false, breaks: true, gfm: true });
  return DOMPurify.sanitize(typeof rendered === 'string' ? rendered : '');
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
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    }),
  );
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
