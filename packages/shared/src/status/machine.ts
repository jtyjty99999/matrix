import type { SessionStatus } from '../domain/session.js';

export interface StatusState {
  readonly nodeOnline: boolean;
  readonly sessionAlive: boolean;
  readonly paneDead: boolean;
  readonly pendingApprovalIds: readonly string[];
  readonly fatalError: string | null;
  readonly activeWork: boolean;
  readonly lastActivityAt: number;
  readonly status: SessionStatus;
  readonly needsAttention: boolean;
}

export type StatusSignal =
  | { readonly type: 'node_connectivity'; readonly online: boolean; readonly ts: number }
  | { readonly type: 'session_presence'; readonly alive: boolean; readonly paneDead: boolean; readonly ts: number }
  | { readonly type: 'approval_requested'; readonly requestId: string; readonly ts: number }
  | { readonly type: 'approval_resolved'; readonly requestId: string; readonly ts: number }
  | { readonly type: 'work_started'; readonly ts: number }
  | { readonly type: 'work_finished'; readonly ts: number; readonly notifyIdle?: boolean }
  | { readonly type: 'error_occurred'; readonly message: string; readonly ts: number }
  | { readonly type: 'error_cleared'; readonly ts: number }
  | { readonly type: 'attention_acknowledged'; readonly ts: number };

export function createInitialStatusState(now = Date.now()): StatusState {
  return {
    nodeOnline: true,
    sessionAlive: true,
    paneDead: false,
    pendingApprovalIds: [],
    fatalError: null,
    activeWork: false,
    lastActivityAt: now,
    status: 'idle',
    needsAttention: false,
  };
}

export function resolveStatus(state: Omit<StatusState, 'status'>): SessionStatus {
  if (!state.nodeOnline || !state.sessionAlive) {
    return 'offline';
  }
  if (state.pendingApprovalIds.length > 0) {
    return 'waiting_approval';
  }
  if (state.paneDead || state.fatalError !== null) {
    return 'error';
  }
  if (state.activeWork) {
    return 'running';
  }
  return 'idle';
}

export function applyStatusSignal(prev: StatusState, signal: StatusSignal): StatusState {
  const base = nextRawState(prev, signal);
  const status = resolveStatus(base);
  const needsAttention =
    status === 'waiting_approval' || status === 'error'
      ? true
      : base.needsAttention;

  return {
    ...base,
    status,
    needsAttention,
  };
}

function nextRawState(
  prev: StatusState,
  signal: StatusSignal,
): Omit<StatusState, 'status'> {
  switch (signal.type) {
    case 'node_connectivity':
      return { ...prev, nodeOnline: signal.online, lastActivityAt: Math.max(prev.lastActivityAt, signal.ts) };

    case 'session_presence':
      return {
        ...prev,
        sessionAlive: signal.alive,
        paneDead: signal.paneDead,
        lastActivityAt: Math.max(prev.lastActivityAt, signal.ts),
      };

    case 'approval_requested': {
      const exists = prev.pendingApprovalIds.includes(signal.requestId);
      const pendingApprovalIds = exists
        ? prev.pendingApprovalIds
        : [...prev.pendingApprovalIds, signal.requestId];
      return {
        ...prev,
        pendingApprovalIds,
        needsAttention: true,
        lastActivityAt: Math.max(prev.lastActivityAt, signal.ts),
      };
    }

    case 'approval_resolved': {
      const pendingApprovalIds = prev.pendingApprovalIds.filter((id) => id !== signal.requestId);
      return {
        ...prev,
        pendingApprovalIds,
        activeWork: true,
        needsAttention: pendingApprovalIds.length > 0 ? prev.needsAttention : false,
        lastActivityAt: Math.max(prev.lastActivityAt, signal.ts),
      };
    }

    case 'work_started':
      return {
        ...prev,
        activeWork: true,
        fatalError: null,
        pendingApprovalIds: [],
        lastActivityAt: Math.max(prev.lastActivityAt, signal.ts),
      };

    case 'work_finished':
      return {
        ...prev,
        activeWork: false,
        pendingApprovalIds: [],
        needsAttention: signal.notifyIdle ? true : prev.needsAttention,
        lastActivityAt: Math.max(prev.lastActivityAt, signal.ts),
      };

    case 'error_occurred':
      return {
        ...prev,
        activeWork: false,
        fatalError: signal.message,
        needsAttention: true,
        lastActivityAt: Math.max(prev.lastActivityAt, signal.ts),
      };

    case 'error_cleared':
      return {
        ...prev,
        fatalError: null,
        lastActivityAt: Math.max(prev.lastActivityAt, signal.ts),
      };

    case 'attention_acknowledged':
      return {
        ...prev,
        needsAttention: false,
      };
  }
}
