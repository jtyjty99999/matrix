import { z } from 'zod';
import { AgentKindSchema, SessionSummarySchema, type AgentKind } from './session.js';

export const TerminalRecordLifecycleSchema = z.enum([
  'live',
  'disconnected',
  'recoverable',
  'archived',
]);
export type TerminalRecordLifecycle = z.infer<typeof TerminalRecordLifecycleSchema>;

export const CommandHistorySourceSchema = z.enum(['process', 'matrix', 'shell_hook']);
export type CommandHistorySource = z.infer<typeof CommandHistorySourceSchema>;

export const CommandHistoryEntrySchema = z.object({
  command: z.string().min(1).max(2048),
  cwd: z.string(),
  startedAt: z.number().int().nonnegative(),
  source: CommandHistorySourceSchema,
});
export type CommandHistoryEntry = z.infer<typeof CommandHistoryEntrySchema>;

export const TerminalRecordSchema = z.object({
  id: z.string().min(1),
  nodeId: z.string().min(1),
  lifecycle: TerminalRecordLifecycleSchema,
  pinned: z.boolean(),
  tmuxSessionName: z.string().min(1),
  tmuxWindowIndex: z.number().int().nonnegative(),
  tmuxWindowName: z.string(),
  liveSessionId: z.string().nullable(),
  displayName: z.string().nullable(),
  title: z.string().nullable(),
  groupName: z.string().nullable(),
  note: z.string().nullable(),
  agentKind: AgentKindSchema,
  externalSessionId: z.string().nullable(),
  agentProfile: z.string().nullable(),
  agentArgs: z.array(z.string()),
  cwd: z.string(),
  gitBranch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  launchCommand: z.string().nullable(),
  lastRunningCommand: z.string().nullable(),
  commandHistory: z.array(CommandHistoryEntrySchema),
  lastPorts: z.array(z.number().int().min(1024).max(65535)),
  lastSnippet: z.string().nullable(),
  lastOutputSnapshot: z.string().nullable(),
  resumeCommand: z.string().nullable(),
  createdAt: z.number().int().nonnegative(),
  lastSeenAt: z.number().int().nonnegative(),
  stoppedAt: z.number().int().nonnegative().nullable(),
  updatedAt: z.number().int().nonnegative(),
});
export type TerminalRecord = z.infer<typeof TerminalRecordSchema>;

export const UpdateTerminalRecordInputSchema = z.object({
  displayName: z.string().trim().max(120).nullable().optional(),
  groupName: z.string().trim().max(80).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
  pinned: z.boolean().optional(),
  lifecycle: z.enum(['recoverable', 'archived']).optional(),
});
export type UpdateTerminalRecordInput = z.infer<typeof UpdateTerminalRecordInputSchema>;

export const RestoreModeSchema = z.enum(['resume_agent', 'rerun_last', 'shell_only', 'custom']);
export type RestoreMode = z.infer<typeof RestoreModeSchema>;

export const RestoreRecordInputSchema = z.object({
  mode: RestoreModeSchema.default('shell_only'),
  customCommand: z.string().trim().max(1024).optional(),
  cwd: z.string().trim().min(1).optional(),
  targetTmuxSession: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'Session name may only contain letters, digits, ., _, -')
    .optional(),
  windowName: z.string().trim().min(1).max(64).optional(),
  attachExistingSession: z.boolean().optional(),
});
export type RestoreRecordInput = z.infer<typeof RestoreRecordInputSchema>;

export const BatchRestoreInputSchema = z.object({
  recordIds: z.array(z.string().min(1)).min(1).max(50),
  tmuxStrategy: z.enum(['preserve_session', 'separate_sessions']).default('preserve_session'),
  autoRunCommands: z.boolean().default(false),
});
export type BatchRestoreInput = z.infer<typeof BatchRestoreInputSchema>;

export const RestoreRecordResultSchema = z.object({
  recordId: z.string().min(1),
  ok: z.boolean(),
  session: SessionSummarySchema.nullable().optional(),
  record: TerminalRecordSchema.nullable().optional(),
  error: z.string().optional(),
});
export type RestoreRecordResult = z.infer<typeof RestoreRecordResultSchema>;

export const MAX_COMMAND_HISTORY_ITEMS = 50;

const SAFE_SHELL_ARG_PATTERN = /^[A-Za-z0-9._/:=-]+$/;

function quoteShellArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildAgentResumeCommand(params: {
  readonly agentKind: AgentKind;
  readonly externalSessionId: string | null;
  readonly agentProfile: string | null;
  readonly agentArgs: readonly string[];
}): string | null {
  const { agentKind, externalSessionId, agentProfile, agentArgs } = params;
  if (!externalSessionId || externalSessionId.trim().length === 0) {
    return null;
  }
  const trimmedId = externalSessionId.trim();
  const formattedArgs = formatExtraResumeArgs(agentArgs);

  if (agentKind === 'claude') {
    const parts = ['claude', '--resume', quoteShellArg(trimmedId), ...formattedArgs];
    return parts.join(' ');
  }
  if (agentKind === 'dsh') {
    const profile = agentProfile && agentProfile.trim().length > 0 ? agentProfile.trim() : 'tui';
    const parts = [
      'dsh',
      '--profile',
      quoteShellArg(profile),
      '--resume',
      quoteShellArg(trimmedId),
      ...formattedArgs,
    ];
    return parts.join(' ');
  }
  if (agentKind === 'codex') {
    const parts = ['codex', 'resume', quoteShellArg(trimmedId), ...formattedArgs];
    return parts.join(' ');
  }
  return null;
}

function formatExtraResumeArgs(agentArgs: readonly string[]): string[] {
  const result: string[] = [];
  for (const arg of agentArgs) {
    const trimmed = arg.trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed.startsWith('--') && SAFE_SHELL_ARG_PATTERN.test(trimmed)) {
      result.push(trimmed);
    } else {
      result.push(quoteShellArg(trimmed));
    }
  }
  return result;
}

const SENSITIVE_PATTERNS: readonly [RegExp, string][] = [
  // Key-value env assignments like OPENAI_API_KEY=xxx, DB_PASSWORD="xxx"
  [
    /\b([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY|CREDENTIAL)[A-Z0-9_]*)=("[^"]*"|'[^']*'|\S+)/gi,
    '$1=[REDACTED]',
  ],
  // Bearer / Basic authorization tokens
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]'],
  // CLI flags like --token xxx, --password=xxx, -p xxx (only long secret flags)
  [
    /(--(?:api[-_]?key|token|secret|password|passwd|auth[-_]?token|access[-_]?key))(\s+|=)("[^"]*"|'[^']*'|\S+)/gi,
    '$1$2[REDACTED]',
  ],
  // Basic auth credentials inside URLs: https://user:pass@host
  [/(https?:\/\/[^/\s:@]+):([^/\s@]+)@/gi, '$1:[REDACTED]@'],
  // Well-known secret key prefixes
  [/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED]'],
];

export function redactSensitiveText(text: string): string {
  let result = text;
  for (const [pattern, replacement] of SENSITIVE_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

export function appendCommandHistory(
  history: readonly CommandHistoryEntry[],
  entry: CommandHistoryEntry,
  maxItems = MAX_COMMAND_HISTORY_ITEMS,
): CommandHistoryEntry[] {
  const cleanedCommand = redactSensitiveText(entry.command).trim();
  if (!cleanedCommand) {
    return [...history];
  }
  const normalized: CommandHistoryEntry = {
    command: cleanedCommand.slice(0, 2048),
    cwd: entry.cwd,
    startedAt: entry.startedAt,
    source: entry.source,
  };
  const last = history[history.length - 1];
  if (last && last.command === normalized.command && last.cwd === normalized.cwd) {
    return [...history.slice(0, -1), { ...last, startedAt: normalized.startedAt }];
  }
  const next = [...history, normalized];
  return next.length > maxItems ? next.slice(next.length - maxItems) : next;
}
