import type { AgentKind } from '@agent-hub/shared';

export const TERMINAL_CREATOR = 'com.superlogical.terminal';

export const SAFE_PERSISTED_ENV_KEYS = new Set([
  'AGENT_HUB_URL',
  'AGENT_NODE_ID',
  'AGENT_SESSION_ID',
  'AGENT_RECORD_ID',
]);

const REX_KEY_MAP: Record<string, string> = {
  'C-c': 'ctrl+c',
  'C-d': 'ctrl+d',
  'C-z': 'ctrl+z',
  'C-l': 'ctrl+l',
  Enter: 'enter',
  Escape: 'escape',
  Tab: 'tab',
  Up: 'up',
  Down: 'down',
  Left: 'left',
  Right: 'right',
  BSpace: 'backspace',
};

export interface RexSessionSummary {
  readonly session_id: string;
  readonly label?: string;
}

export interface RexWindowInfo {
  readonly window_id: string;
  readonly label?: string;
  readonly focused_block_id?: string;
}

export interface RexBlockSummary {
  readonly block_id: string;
  readonly label?: string;
  readonly creator_name?: string;
  readonly flavor?: string;
  readonly window_id?: string;
}

export type RexNativeProgramState = 'working' | 'blocked' | 'done' | 'idle' | 'error';

export function mapRexKeyName(key: string): string {
  return REX_KEY_MAP[key] ?? key.toLowerCase();
}

export function normalizeRexProgramState(
  raw: string | undefined,
): RexNativeProgramState | undefined {
  if (!raw) {
    return undefined;
  }
  const lower = raw.trim().toLowerCase();
  if (lower === 'working' || lower === 'running' || lower === 'busy' || lower === 'active') {
    return 'working';
  }
  if (
    lower === 'blocked' ||
    lower === 'waiting' ||
    lower === 'approval' ||
    lower === 'needs_input' ||
    lower === 'attention'
  ) {
    return 'blocked';
  }
  if (lower === 'error' || lower === 'failed') {
    return 'error';
  }
  if (lower === 'done' || lower === 'finished' || lower === 'completed') {
    return 'done';
  }
  if (lower === 'idle' || lower === 'ready') {
    return 'idle';
  }
  return undefined;
}

export function inferAgentKindFromRexApp(appName: string | undefined): AgentKind | null {
  if (!appName) {
    return null;
  }
  const lower = appName.toLowerCase();
  if (lower.includes('claude')) {
    return 'claude';
  }
  if (lower.includes('codex')) {
    return 'codex';
  }
  if (lower === 'dsh' || lower.includes('deepseek')) {
    return 'dsh';
  }
  return null;
}

export function formatResumeCommand(command: readonly unknown[]): string | undefined {
  const parts = command.filter((c): c is string => typeof c === 'string' && c.length > 0);
  if (parts.length === 0) {
    return undefined;
  }
  return parts
    .map((part) => (/^[A-Za-z0-9._/:=-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`))
    .join(' ');
}

export function parseJsonSafe<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function getStderr(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'stderr' in error) {
    return String((error as { stderr?: unknown }).stderr ?? '').trim();
  }
  return '';
}

export function isNoRexServerError(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return (
    lower.includes('not found') ||
    lower.includes('no such file') ||
    lower.includes('connection refused') ||
    lower.includes('not running') ||
    lower.includes('autostart')
  );
}

export function isMissingRexTargetError(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return (
    lower.includes('not found') ||
    lower.includes('no such') ||
    lower.includes('unknown session') ||
    lower.includes('unknown block') ||
    lower.includes('unknown window')
  );
}

export function isRexId(id: string | undefined): boolean {
  if (!id) {
    return false;
  }
  return id.startsWith('session:') || id.startsWith('window:') || id.startsWith('block:');
}
