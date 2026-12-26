import { z } from 'zod';

export const AgentKindSchema = z.enum(['claude', 'dsh', 'codex', 'generic', 'daemon']);
export type AgentKind = z.infer<typeof AgentKindSchema>;

export const SessionBackendKindSchema = z.enum(['tmux', 'rex']);
export type SessionBackendKind = z.infer<typeof SessionBackendKindSchema>;

export const TerminalModeSchema = z.enum(['native', 'snapshot']);
export type TerminalMode = z.infer<typeof TerminalModeSchema>;

export const SessionStatusSchema = z.enum([
  'running',
  'waiting_approval',
  'idle',
  'error',
  'offline',
]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const NodeKindSchema = z.enum(['local', 'remote']);
export type NodeKind = z.infer<typeof NodeKindSchema>;

export const NodeStatusSchema = z.enum(['online', 'offline']);
export type NodeStatus = z.infer<typeof NodeStatusSchema>;

export const TokenUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheCreationTokens: z.number().int().nonnegative().optional(),
  model: z.string().optional(),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const SessionMetaSchema = z.object({
  backend: SessionBackendKindSchema.optional(),
  terminalMode: TerminalModeSchema.optional(),
  nativeProgramState: z.string().optional(),
  nativeResumeCommand: z.string().optional(),
  gitBranch: z.string().optional(),
  worktreePath: z.string().optional(),
  permissionMode: z.string().optional(),
  paneId: z.string().optional(),
  panePid: z.number().int().positive().optional(),
  paneDead: z.boolean().optional(),
  currentCommand: z.string().optional(),
  lastSnippet: z.string().optional(),
  allowedPorts: z.array(z.number().int().min(1024).max(65535)).optional(),
  windowId: z.string().optional(),
  windowIndex: z.number().int().nonnegative().optional(),
  windowName: z.string().optional(),
  paneTitle: z.string().optional(),
  recordId: z.string().optional(),
  groupName: z.string().optional(),
  lastRunningCommand: z.string().optional(),
  lastOutputSnapshot: z.string().optional(),
  agentProfile: z.string().optional(),
  approvalPolicy: z.string().optional(),
  sandboxPolicy: z.string().optional(),
  agentArgs: z.array(z.string()).optional(),
});
export type SessionMeta = z.infer<typeof SessionMetaSchema>;

export const SessionSummarySchema = z.object({
  id: z.string().min(1),
  nodeId: z.string().min(1),
  tmuxName: z.string().min(1),
  tmuxSessionId: z.string().min(1),
  displayName: z.string().nullable(),
  managed: z.boolean(),
  agentKind: AgentKindSchema,
  cwd: z.string(),
  externalSessionId: z.string().nullable(),
  title: z.string().nullable(),
  status: SessionStatusSchema,
  needsAttention: z.boolean(),
  lastActivityAt: z.number().int().nonnegative(),
  usage: TokenUsageSchema.nullable(),
  meta: SessionMetaSchema,
  updatedAt: z.number().int().nonnegative(),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const NodeSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: NodeKindSchema,
  hostname: z.string().nullable(),
  os: z.string().nullable(),
  status: NodeStatusSchema,
  backends: z.array(SessionBackendKindSchema).optional(),
  lastSeenAt: z.number().int().nonnegative().nullable(),
  createdAt: z.number().int().nonnegative(),
});
export type NodeSummary = z.infer<typeof NodeSummarySchema>;

export const CreateSessionInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'Session name may only contain letters, digits, ., _, -'),
  cwd: z.string().trim().min(1),
  agentKind: AgentKindSchema,
  backend: SessionBackendKindSchema.optional(),
  command: z.string().trim().max(1024).optional(),
  displayName: z.string().trim().max(120).optional(),
  groupName: z.string().trim().max(80).optional(),
  windowName: z.string().trim().max(64).optional(),
  recordId: z.string().trim().min(1).max(120).optional(),
  attachExistingSession: z.boolean().optional(),
  worktree: z
    .object({
      branch: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .regex(/^[A-Za-z0-9._/-]+$/, 'Invalid git branch name'),
      baseRef: z.string().trim().min(1).max(120).optional(),
      directory: z.string().trim().min(1).optional(),
    })
    .optional(),
});
export type CreateSessionInput = z.infer<typeof CreateSessionInputSchema>;

export const UpdateSessionInputSchema = z.object({
  displayName: z.string().trim().max(120).nullable().optional(),
  managed: z.boolean().optional(),
  agentKind: AgentKindSchema.optional(),
  needsAttention: z.boolean().optional(),
  allowedPorts: z.array(z.number().int().min(1024).max(65535)).optional(),
});
export type UpdateSessionInput = z.infer<typeof UpdateSessionInputSchema>;

export const SessionInputSchema = z.object({
  text: z.string().min(1).max(65_536),
  submit: z.boolean().default(true),
});
export type SessionInput = z.infer<typeof SessionInputSchema>;

export const SessionActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('approve'), requestId: z.string().optional() }),
  z.object({ kind: z.literal('deny'), requestId: z.string().optional() }),
  z.object({ kind: z.literal('interrupt') }),
  z.object({ kind: z.literal('focus') }),
  z.object({ kind: z.literal('send_key'), key: z.enum(['Enter', 'Escape', 'Tab', 'Up', 'Down', 'C-c', 'y', 'n']) }),
]);
export type SessionAction = z.infer<typeof SessionActionSchema>;

export const DiscoveredPortSchema = z.object({
  port: z.number().int().min(1024).max(65535),
  pid: z.number().int().positive().optional(),
  processName: z.string().optional(),
  address: z.string(),
  sessionId: z.string().optional(),
});
export type DiscoveredPort = z.infer<typeof DiscoveredPortSchema>;

export const FileEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(['file', 'directory', 'symlink']),
  size: z.number().int().nonnegative(),
  modifiedAt: z.number().int().nonnegative(),
});
export type FileEntry = z.infer<typeof FileEntrySchema>;

export const FileContentSchema = z.object({
  path: z.string(),
  mimeType: z.string(),
  encoding: z.enum(['utf8', 'base64']),
  content: z.string(),
  size: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type FileContent = z.infer<typeof FileContentSchema>;

export const DirBrowseEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
});
export type DirBrowseEntry = z.infer<typeof DirBrowseEntrySchema>;

export const DirBrowseResultSchema = z.object({
  path: z.string(),
  parent: z.string().nullable(),
  home: z.string(),
  entries: z.array(DirBrowseEntrySchema),
});
export type DirBrowseResult = z.infer<typeof DirBrowseResultSchema>;

export const GitFileChangeSchema = z.object({
  path: z.string(),
  oldPath: z.string().optional(),
  indexStatus: z.string(),
  worktreeStatus: z.string(),
  category: z.enum(['staged', 'unstaged', 'untracked', 'conflicted']),
});
export type GitFileChange = z.infer<typeof GitFileChangeSchema>;

export const GitStatusResultSchema = z.object({
  isRepo: z.boolean(),
  branch: z.string().nullable(),
  changes: z.array(GitFileChangeSchema),
});
export type GitStatusResult = z.infer<typeof GitStatusResultSchema>;

export const GitDiffResultSchema = z.object({
  path: z.string().nullable(),
  mode: z.enum(['unstaged', 'staged', 'untracked']),
  diff: z.string(),
  truncated: z.boolean(),
});
export type GitDiffResult = z.infer<typeof GitDiffResultSchema>;
