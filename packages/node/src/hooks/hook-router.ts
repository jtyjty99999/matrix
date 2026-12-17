import {
  applyStatusSignal,
  mergeTimelineItems,
  redactSensitiveText,
  type NodeEvent,
  type SessionSummary,
  type StatusState,
  type TimelineItem,
} from '@agent-hub/shared';
import type { DiscoveredPane } from '../tmux/driver.js';
import type {
  CodexHookCallbackPayload,
  HookEventCallbackPayload,
  ShellHookCallbackPayload,
} from './hook-server.js';

export interface HookableSession {
  summary: SessionSummary;
  pane: DiscoveredPane;
  statusState: StatusState;
  extraItems: TimelineItem[];
  recordId?: string;
  lastRunningCommand?: string;
}

export type AgentHookEvent = HookEventCallbackPayload | CodexHookCallbackPayload;

function findSessionForAgentHook(
  sessions: ReadonlyMap<string, HookableSession>,
  ev: AgentHookEvent,
): HookableSession | null {
  if (ev.hubSessionId && sessions.has(ev.hubSessionId)) {
    return sessions.get(ev.hubSessionId) ?? null;
  }
  if (ev.externalSessionId) {
    for (const session of sessions.values()) {
      if (session.summary.externalSessionId === ev.externalSessionId) {
        return session;
      }
    }
  }
  if (ev.cwd) {
    for (const session of sessions.values()) {
      if (session.pane.cwd === ev.cwd) {
        return session;
      }
    }
  }
  return null;
}

function findSessionForShellHook(
  sessions: ReadonlyMap<string, HookableSession>,
  ev: ShellHookCallbackPayload,
): HookableSession | null {
  if (ev.hubSessionId && sessions.has(ev.hubSessionId)) {
    return sessions.get(ev.hubSessionId) ?? null;
  }
  if (ev.recordId) {
    for (const session of sessions.values()) {
      if (session.recordId === ev.recordId || session.pane.recordIdHint === ev.recordId) {
        return session;
      }
    }
  }
  if (ev.paneId) {
    for (const session of sessions.values()) {
      if (session.pane.paneId === ev.paneId) {
        return session;
      }
    }
  }
  if (ev.cwd) {
    for (const session of sessions.values()) {
      if (session.pane.cwd === ev.cwd) {
        return session;
      }
    }
  }
  return null;
}

function applyAgentHookTransition(
  prev: StatusState,
  ev: AgentHookEvent,
): { readonly nextState: StatusState; readonly newItems: TimelineItem[] } {
  const ts = ev.ts;
  let nextState = prev;
  const newItems: TimelineItem[] = [];
  const prefix = ev.source === 'codex' ? 'codex-hook' : 'hook';
  const payload = ev.payload;

  switch (ev.eventName) {
    case 'UserPromptSubmit':
    case 'PreToolUse':
      nextState = applyStatusSignal(nextState, { type: 'work_started', ts });
      break;

    case 'PermissionRequest': {
      const requestId = `${prefix}-${ts}`;
      const toolName = payload.tool_name ?? 'Tool';
      const rawReason = 'reason' in payload ? payload.reason : undefined;
      const reason = typeof rawReason === 'string' ? rawReason : undefined;
      const summary = payload.message ?? reason ?? `Permission requested for ${toolName}`;
      nextState = applyStatusSignal(nextState, {
        type: 'approval_requested',
        requestId,
        ts,
      });
      newItems.push({
        id: `approval:${requestId}`,
        ts,
        kind: 'approval_request',
        requestId,
        toolName,
        summary,
        detail: payload.tool_input,
        source: 'hook',
      });
      break;
    }

    case 'Notification':
      if (payload.notification_type === 'permission_prompt') {
        const requestId = `notif-${ts}`;
        nextState = applyStatusSignal(nextState, {
          type: 'approval_requested',
          requestId,
          ts,
        });
        newItems.push({
          id: `approval:${requestId}`,
          ts,
          kind: 'approval_request',
          requestId,
          toolName: 'Permission',
          summary: payload.message ?? 'Agent is waiting for approval',
          source: 'hook',
        });
      }
      break;

    case 'PostToolUse':
      for (const requestId of prev.pendingApprovalIds) {
        nextState = applyStatusSignal(nextState, { type: 'approval_resolved', requestId, ts });
      }
      break;

    case 'Stop':
    case 'SessionEnd':
      for (const requestId of prev.pendingApprovalIds) {
        nextState = applyStatusSignal(nextState, { type: 'approval_resolved', requestId, ts });
      }
      nextState = applyStatusSignal(nextState, { type: 'work_finished', ts });
      break;

    case 'StopFailure':
    case 'Error':
      nextState = applyStatusSignal(nextState, {
        type: 'error_occurred',
        message: payload.error ?? payload.message ?? 'Agent stopped with an error',
        ts,
      });
      break;

    default:
      break;
  }

  return { nextState, newItems };
}

/**
 * Unified router for Claude, Codex, and Shell loopback hook events.
 */
export function routeAgentHookEvent(
  sessions: ReadonlyMap<string, HookableSession>,
  ev: AgentHookEvent,
  emit: (event: NodeEvent) => void,
): void {
  const tracked = findSessionForAgentHook(sessions, ev);
  if (!tracked) {
    return;
  }

  const { nextState, newItems } = applyAgentHookTransition(tracked.statusState, ev);
  tracked.statusState = nextState;

  if (newItems.length > 0) {
    tracked.extraItems = mergeTimelineItems(tracked.extraItems, newItems);
    emit({
      kind: 'timeline.append',
      sessionId: tracked.summary.id,
      items: newItems,
    });
  }

  tracked.summary = {
    ...tracked.summary,
    externalSessionId: tracked.summary.externalSessionId ?? ev.externalSessionId,
    status: nextState.status,
    needsAttention: nextState.needsAttention,
    lastActivityAt: ev.ts,
    updatedAt: ev.ts,
  };
  emit({ kind: 'session.updated', session: tracked.summary });
}

export function routeShellHookEvent(
  sessions: ReadonlyMap<string, HookableSession>,
  ev: ShellHookCallbackPayload,
  emit: (event: NodeEvent) => void,
): void {
  const tracked = findSessionForShellHook(sessions, ev);
  if (!tracked) {
    return;
  }
  const redacted = redactSensitiveText(ev.command).trim().slice(0, 1024);
  if (!redacted) {
    return;
  }
  tracked.lastRunningCommand = redacted;
  emit({
    kind: 'command.recorded',
    sessionId: tracked.summary.id,
    recordId: ev.recordId ?? tracked.recordId ?? tracked.pane.recordIdHint ?? undefined,
    entry: {
      command: redacted,
      cwd: ev.cwd ?? tracked.pane.cwd,
      startedAt: ev.ts,
      source: 'shell_hook',
    },
  });
}
