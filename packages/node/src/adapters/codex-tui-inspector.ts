import crypto from 'node:crypto';
import type { StatusSignal, TimelineItem } from '@agent-hub/shared';
import { stripAnsi } from './generic-adapter.js';

const APPROVAL_DEBOUNCE_MS = 6_000;
const BOTTOM_FOOTER_WINDOW_LINES = 14;
const MAX_PROMPT_TO_FOOTER_LINES = 32;

const CODEX_RECONNECT_RE =
  /^\s*[•●]\s*Reconnecting\.\.\.\s*(\d+)\/(\d+)\s*\(([^)]*)\)\s*$/;
const CODEX_RECONNECT_DETAIL_RE = /^\s*[└├]\s*(.+)$/;
const APPROVAL_HEADER_RE = /would you like to (?:run the following command|make the following edits)\??/i;
const APPROVAL_ACTIVE_FOOTER_RE =
  /(?:press enter to confirm|esc to cancel|^\s*[›>]?\s*1\.\s*yes,\s*proceed)/i;

export interface CodexApprovalPrompt {
  readonly requestId: string;
  readonly toolName: string;
  readonly summary: string;
  readonly detail: {
    readonly reason: string;
    readonly command: string;
  };
}

export interface CodexRetryStatus {
  readonly attempt: number;
  readonly text: string;
}

export interface CodexTuiInspection {
  readonly items: readonly TimelineItem[];
  readonly signals: readonly StatusSignal[];
  readonly activeApprovalSummary?: string;
}

interface PaneRetryState {
  readonly attempt: number;
  readonly itemId: string;
  readonly fingerprint: string;
}

interface SessionTuiState {
  retry: PaneRetryState | null;
  awaitingRecoveryNotice: boolean;
  activeApprovalIds: Set<string>;
  recentlyResolved: Map<string, number>;
}

function hashText(value: string, length = 12): string {
  return crypto.createHash('sha1').update(value).digest('hex').slice(0, length);
}

function collectWrappedText(
  lines: readonly string[],
  startIdx: number,
  endIdx: number,
  stopPatterns: readonly RegExp[],
): string {
  const parts: string[] = [];
  for (let i = startIdx; i <= endIdx && i < lines.length; i += 1) {
    const line = (lines[i] ?? '').trim();
    if (!line || stopPatterns.some((re) => re.test(line))) {
      break;
    }
    parts.push(line);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function findLastNonEmptyLineIndex(lines: readonly string[]): number {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if ((lines[i] ?? '').trim().length > 0) {
      return i;
    }
  }
  return -1;
}

/**
 * Detects an *active* Codex sandbox approval prompt near the bottom of the
 * captured TUI screen. Scanning upward from an active footer guarantees older
 * prompts sitting in tmux scrollback never re-trigger `waiting_approval`.
 */
export function detectCodexApprovalPrompt(screen: string): CodexApprovalPrompt | null {
  const lines = stripAnsi(screen)
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trimEnd());

  const lastNonEmpty = findLastNonEmptyLineIndex(lines);
  if (lastNonEmpty < 0) {
    return null;
  }

  const footerFloor = Math.max(0, lastNonEmpty - BOTTOM_FOOTER_WINDOW_LINES);
  let footerIdx = -1;
  for (let i = lastNonEmpty; i >= footerFloor; i -= 1) {
    if (APPROVAL_ACTIVE_FOOTER_RE.test(lines[i] ?? '')) {
      footerIdx = i;
      break;
    }
  }
  if (footerIdx < 0) {
    return null;
  }

  const headerFloor = Math.max(0, footerIdx - MAX_PROMPT_TO_FOOTER_LINES);
  let promptIdx = -1;
  for (let i = footerIdx - 1; i >= headerFloor; i -= 1) {
    if (APPROVAL_HEADER_RE.test(lines[i] ?? '')) {
      promptIdx = i;
      break;
    }
  }
  if (promptIdx < 0) {
    return null;
  }

  let reason = '';
  let reasonIdx = -1;
  for (let i = promptIdx + 1; i < footerIdx; i += 1) {
    if (/^\s*Reason:\s*/i.test(lines[i] ?? '')) {
      reasonIdx = i;
      break;
    }
  }
  if (reasonIdx >= 0) {
    const first = (lines[reasonIdx] ?? '').replace(/^\s*Reason:\s*/i, '').trim();
    const continuation = collectWrappedText(lines, reasonIdx + 1, footerIdx - 1, [
      /^\$\s/,
      /^[›>]?\s*\d+\.\s/,
      /^(Environment|Reason|Would you|Press enter)/i,
    ]);
    reason = [first, continuation].filter(Boolean).join(' ').trim();
  }

  let command = '';
  let dollarIdx = -1;
  for (let i = promptIdx + 1; i < footerIdx; i += 1) {
    if (/^\s*\$\s/.test(lines[i] ?? '')) {
      dollarIdx = i;
      break;
    }
  }
  if (dollarIdx >= 0) {
    const first = (lines[dollarIdx] ?? '').replace(/^\s*\$\s*/, '').trim();
    const continuation = collectWrappedText(lines, dollarIdx + 1, footerIdx - 1, [
      /^[›>]?\s*\d+\.\s/,
      /^(Environment|Reason|Would you|Press enter)/i,
    ]);
    command = [first, continuation].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  if (!reason && !command) {
    return null;
  }
  const summary = reason || `Codex requests to run: ${command.slice(0, 180)}`;
  const requestId = `codex-approval-${hashText(`${reason}\n${command}`, 12)}`;
  return {
    requestId,
    toolName: 'Sandbox Command',
    summary,
    detail: { reason, command },
  };
}

/**
 * Detects Codex's transient "Reconnecting... n/m (...)" status line on the TUI
 * screen, which is never persisted to rollout JSONL.
 */
export function detectCodexRetryStatus(screen: string): CodexRetryStatus | null {
  const lines = stripAnsi(screen)
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trimEnd());

  let matchIndex = -1;
  let match: RegExpExecArray | null = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = CODEX_RECONNECT_RE.exec(lines[i] ?? '');
    if (candidate) {
      match = candidate;
      matchIndex = i;
      break;
    }
  }
  if (!match) {
    return null;
  }

  const attempt = Number.parseInt(match[1] ?? '0', 10) || 0;
  const total = match[2] ?? '?';
  const elapsed = (match[3] ?? '').split('•')[0]?.trim() ?? '';
  const details: string[] = [];
  for (let i = matchIndex + 1; i < lines.length && details.length < 2; i += 1) {
    const line = (lines[i] ?? '').trim();
    if (line.length === 0) {
      continue;
    }
    const detail = CODEX_RECONNECT_DETAIL_RE.exec(lines[i] ?? '');
    if (detail?.[1]) {
      details.push(detail[1].trim());
    } else {
      break;
    }
  }

  const text = `Reconnecting... ${attempt}/${total}${elapsed ? ` (${elapsed})` : ''}${
    details.length > 0 ? ` · ${details.join(' · ')}` : ''
  }`;
  return { attempt, text };
}

/**
 * Stateful tracker that turns a single captured Codex pane screen into retry
 * notices, recovery notices, and debounced sandbox approval signals.
 */
export class CodexTuiTracker {
  private readonly sessions = new Map<string, SessionTuiState>();

  public noteApprovalResolved(sessionId: string, requestId: string, now = Date.now()): void {
    const state = this.getOrCreate(sessionId);
    state.activeApprovalIds.delete(requestId);
    state.recentlyResolved.set(requestId, now + APPROVAL_DEBOUNCE_MS);
  }

  public inspect(
    sessionId: string,
    screen: string,
    hasAssistantReply: boolean,
    now = Date.now(),
  ): CodexTuiInspection {
    const state = this.getOrCreate(sessionId);
    const items: TimelineItem[] = [];
    const signals: StatusSignal[] = [];

    this.pruneExpiredResolutions(state, now);

    // 1. Transient retry / reconnect banner
    const retry = detectCodexRetryStatus(screen);
    if (retry) {
      signals.push({ type: 'work_started', ts: now });
      const itemId = `codex:retry:${sessionId}:${retry.attempt}`;
      if (!state.retry || state.retry.fingerprint !== retry.text) {
        state.retry = { attempt: retry.attempt, itemId, fingerprint: retry.text };
        items.push({
          id: itemId,
          ts: now,
          kind: 'system_notice',
          level: 'warn',
          text: retry.text,
        });
      }
    } else if (state.retry) {
      state.retry = null;
      state.awaitingRecoveryNotice = true;
    }

    if (state.awaitingRecoveryNotice && hasAssistantReply) {
      state.awaitingRecoveryNotice = false;
      items.push({
        id: `codex:recovered:${sessionId}:${now}`,
        ts: now,
        kind: 'system_notice',
        level: 'info',
        text: 'Connection restored — Codex responded after retrying.',
      });
    }

    // 2. Active sandbox escalation approval prompt
    const approval = detectCodexApprovalPrompt(screen);
    let activeApprovalSummary: string | undefined;

    if (approval) {
      const debouncedUntil = state.recentlyResolved.get(approval.requestId);
      if (debouncedUntil === undefined || debouncedUntil <= now) {
        activeApprovalSummary = approval.summary;
        signals.push({
          type: 'approval_requested',
          requestId: approval.requestId,
          ts: now,
        });
        if (!state.activeApprovalIds.has(approval.requestId)) {
          state.activeApprovalIds.add(approval.requestId);
          items.push({
            id: `approval:${approval.requestId}`,
            ts: now,
            kind: 'approval_request',
            requestId: approval.requestId,
            toolName: approval.toolName,
            summary: approval.summary,
            detail: approval.detail,
            source: 'terminal',
          });
        }
      }
    } else if (state.activeApprovalIds.size > 0) {
      for (const requestId of state.activeApprovalIds) {
        signals.push({ type: 'approval_resolved', requestId, ts: now });
      }
      state.activeApprovalIds.clear();
    }

    return { items, signals, activeApprovalSummary };
  }

  public forget(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  private pruneExpiredResolutions(state: SessionTuiState, now: number): void {
    for (const [id, expiresAt] of state.recentlyResolved) {
      if (expiresAt <= now) {
        state.recentlyResolved.delete(id);
      }
    }
  }

  private getOrCreate(sessionId: string): SessionTuiState {
    let state = this.sessions.get(sessionId);
    if (!state) {
      state = {
        retry: null,
        awaitingRecoveryNotice: false,
        activeApprovalIds: new Set(),
        recentlyResolved: new Map(),
      };
      this.sessions.set(sessionId, state);
    }
    return state;
  }
}
