import {
  mergeTimelineItems,
  type StatusSignal,
  type TimelineItem,
  type TokenUsage,
} from '@agent-hub/shared';
import {
  asNumber,
  asString,
  extractMessageText,
  extractToolCallPayload,
  extractToolOutput,
  hashText,
  isRecord,
  MAX_CODEX_TOOL_OUTPUT_CHARS,
  readExitCode,
  sanitizeString,
  sanitizeUnknown,
} from './codex-sanitize.js';
export {
  detectCodexApprovalPrompt,
  type CodexApprovalPrompt,
} from './codex-tui-inspector.js';
export { MAX_CODEX_TOOL_OUTPUT_CHARS };

const MAX_TITLE_CHARS = 80;

type ToolCallItem = Extract<TimelineItem, { kind: 'tool_call' }>;

export interface CodexTailState {
  externalSessionId: string | null;
  cwd: string | null;
  rolloutPath: string | null;
  isZstd: boolean;
  inode: number;
  byteOffset: number;
  partialLine: string;
  lastValidFrameOffset: number;
  processedLines: number;
  cliVersion: string | null;
  model: string | null;
  approvalPolicy: string | null;
  sandboxPolicy: string | null;
  gitBranch: string | null;
  title: string | null;
  currentTurnId: string | null;
  usage: TokenUsage | null;
  lastUsageKey: string | null;
  items: TimelineItem[];
  toolCallByCallId: Map<string, ToolCallItem>;
  codexPids: number[];
  minRolloutMtimeMs: number;
  windowCreatedAtMs: number;
}

export interface CodexLineParseResult {
  readonly items: TimelineItem[];
  readonly signal?: StatusSignal;
}

export function createInitialCodexTailState(): CodexTailState {
  return {
    externalSessionId: null,
    cwd: null,
    rolloutPath: null,
    isZstd: false,
    inode: 0,
    byteOffset: 0,
    partialLine: '',
    lastValidFrameOffset: 0,
    processedLines: 0,
    cliVersion: null,
    model: null,
    approvalPolicy: null,
    sandboxPolicy: null,
    gitBranch: null,
    title: null,
    currentTurnId: null,
    usage: null,
    lastUsageKey: null,
    items: [],
    toolCallByCallId: new Map(),
    codexPids: [],
    minRolloutMtimeMs: 0,
    windowCreatedAtMs: 0,
  };
}

/**
 * Resets all content/offset fields when the adapter binds to a (different or
 * compressed) rollout file. Replays the file from byte 0.
 */
export function resetCodexTailState(
  state: CodexTailState,
  rolloutPath: string | null,
  sessionId?: string | null,
): void {
  state.rolloutPath = rolloutPath;
  state.isZstd = Boolean(rolloutPath && rolloutPath.endsWith('.zst'));
  state.externalSessionId = sessionId ?? null;
  state.inode = 0;
  state.byteOffset = 0;
  state.partialLine = '';
  state.lastValidFrameOffset = 0;
  state.processedLines = 0;
  state.cliVersion = null;
  state.model = null;
  state.approvalPolicy = null;
  state.sandboxPolicy = null;
  state.gitBranch = null;
  state.title = null;
  state.currentTurnId = null;
  state.usage = null;
  state.lastUsageKey = null;
  state.items = [];
  state.toolCallByCallId.clear();
}

function parseTimestamp(value: unknown): number {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? Date.now() : parsed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 10_000_000_000 ? value * 1000 : value;
  }
  return Date.now();
}

function toTitle(text: string): string | null {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return null;
  }
  return collapsed.length > MAX_TITLE_CHARS
    ? `${collapsed.slice(0, MAX_TITLE_CHARS - 1)}…`
    : collapsed;
}

const INJECTED_USER_PREFIXES = [
  '<user_instructions>',
  '<environment_context>',
  '<system-reminder>',
  '<permissions',
  '<collaboration_mode>',
  '<turn_aborted>',
  '<codex_internal_context',
  '# AGENTS.md instructions',
];

function isInjectedUserMessage(text: string): boolean {
  const trimmed = text.trimStart();
  return INJECTED_USER_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

function extractRealUserText(content: unknown): string {
  if (typeof content === 'string') {
    return isInjectedUserMessage(content) ? '' : content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const part of content) {
    const chunk = extractMessageText([part]);
    if (chunk.trim() && !isInjectedUserMessage(chunk)) {
      parts.push(chunk);
    }
  }
  return parts.join('\n');
}

function stringifyPolicy(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  if (value === undefined || value === null) {
    return null;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function handleSessionMeta(payload: Record<string, unknown>, state: CodexTailState): void {
  const id = asString(payload['id']) ?? asString(payload['session_id']);
  if (id) {
    state.externalSessionId = id;
  }
  const cliVersion = asString(payload['cli_version']);
  if (cliVersion) {
    state.cliVersion = cliVersion;
  }
  const git = isRecord(payload['git']) ? payload['git'] : null;
  const branch = git ? asString(git['branch']) : null;
  if (branch) {
    state.gitBranch = branch;
  }
}

function handleTurnContext(payload: Record<string, unknown>, state: CodexTailState): void {
  const turnId = asString(payload['turn_id']);
  if (turnId) {
    state.currentTurnId = turnId;
  }
  const model = asString(payload['model']);
  if (model) {
    state.model = model;
  }
  const approvalPolicy = stringifyPolicy(payload['approval_policy']);
  if (approvalPolicy !== null) {
    state.approvalPolicy = approvalPolicy;
  }
  const sandboxPolicy = stringifyPolicy(payload['sandbox_policy']);
  if (sandboxPolicy !== null) {
    state.sandboxPolicy = sandboxPolicy;
  }
}

function handleMessageItem(
  payload: Record<string, unknown>,
  ts: number,
  line: string,
  state: CodexTailState,
): CodexLineParseResult {
  const role = asString(payload['role']);
  if (role !== 'user' && role !== 'assistant') {
    return { items: [] };
  }
  const text =
    role === 'user'
      ? extractRealUserText(payload['content'])
      : extractMessageText(payload['content']);
  if (!text.trim()) {
    return { items: [] };
  }
  const msgId = asString(payload['id']);
  const id = msgId ? `codex:${role}:${msgId}` : `codex:${role}:${hashText(line)}`;
  if (role === 'user') {
    if (!state.title) {
      state.title = toTitle(text);
    }
    return {
      items: [{ id, ts, kind: 'user_message', text: sanitizeString(text) }],
      signal: { type: 'work_started', ts },
    };
  }
  return {
    items: [{ id, ts, kind: 'assistant_text', text: sanitizeString(text) }],
  };
}

function handleToolCallItem(
  payload: Record<string, unknown>,
  subType: string,
  ts: number,
  state: CodexTailState,
): CodexLineParseResult {
  const extracted = extractToolCallPayload(subType, payload);
  const item: ToolCallItem = {
    id: `codex:tool:${extracted.callId}`,
    ts,
    kind: 'tool_call',
    callId: extracted.callId,
    name: extracted.name,
    input: sanitizeUnknown(extracted.input),
    status: 'running',
  };
  state.toolCallByCallId.set(extracted.callId, item);
  return { items: [item] };
}

function handleToolOutputItem(
  payload: Record<string, unknown>,
  ts: number,
  state: CodexTailState,
): CodexLineParseResult {
  const callId = asString(payload['call_id']) ?? asString(payload['id']);
  if (!callId) {
    return { items: [] };
  }
  const parsed = extractToolOutput(payload['output']);
  const status: ToolCallItem['status'] =
    parsed.exitCode !== null && parsed.exitCode !== 0 ? 'error' : 'done';
  const existing = state.toolCallByCallId.get(callId);
  if (existing) {
    const updated: ToolCallItem = { ...existing, status, output: parsed.text };
    state.toolCallByCallId.set(callId, updated);
    return { items: [updated] };
  }
  const fallback: ToolCallItem = {
    id: `codex:tool:${callId}`,
    ts,
    kind: 'tool_call',
    callId,
    name: asString(payload['name']) ?? 'tool',
    input: null,
    status,
    output: parsed.text,
  };
  state.toolCallByCallId.set(callId, fallback);
  return { items: [fallback] };
}

function handleResponseItem(
  payload: Record<string, unknown>,
  ts: number,
  line: string,
  state: CodexTailState,
): CodexLineParseResult {
  const subType = asString(payload['type']) ?? '';
  switch (subType) {
    case 'message':
      return handleMessageItem(payload, ts, line, state);
    case 'function_call':
    case 'custom_tool_call':
    case 'local_shell_call':
      return handleToolCallItem(payload, subType, ts, state);
    case 'function_call_output':
    case 'custom_tool_call_output':
    case 'local_shell_call_output':
      return handleToolOutputItem(payload, ts, state);
    case 'reasoning':
      // Rollout only stores encrypted reasoning content; never fabricate thinking text.
      return { items: [] };
    default:
      return { items: [] };
  }
}

function buildUsageParseResult(
  state: CodexTailState,
  ts: number,
  inputTokens: number,
  outputTokens: number,
  cacheRead: number | null,
  model: string | undefined,
  turnScope?: string | null,
): CodexLineParseResult {
  if (inputTokens === 0 && outputTokens === 0 && (cacheRead === null || cacheRead === 0)) {
    return { items: [] };
  }
  const usage: TokenUsage = {
    inputTokens,
    outputTokens,
    ...(cacheRead !== null ? { cacheReadTokens: cacheRead } : {}),
    ...(model ? { model } : {}),
  };
  state.usage = usage;

  const scope = turnScope ?? state.currentTurnId ?? '';
  const usageKey = `${scope}:${inputTokens}:${outputTokens}:${cacheRead ?? ''}:${model ?? ''}`;
  if (usageKey === state.lastUsageKey) {
    return { items: [] };
  }
  state.lastUsageKey = usageKey;
  // Keep one updating usage_summary per turn (merged by ID) instead of flooding
  // the timeline with dozens of per-tool-step usage rows inside a single turn.
  const usageId = scope ? `codex:usage:turn:${scope}` : `codex:usage:${hashText(usageKey)}`;
  return {
    items: [
      {
        id: usageId,
        ts,
        kind: 'usage_summary',
        inputTokens,
        outputTokens,
        ...(cacheRead !== null ? { cacheReadTokens: cacheRead } : {}),
        ...(model ? { model } : {}),
      },
    ],
  };
}

function readUsageFields(usageRaw: Record<string, unknown>): {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheRead: number | null;
} {
  return {
    inputTokens: asNumber(usageRaw['input_tokens']) ?? 0,
    outputTokens: asNumber(usageRaw['output_tokens']) ?? 0,
    cacheRead:
      asNumber(usageRaw['cached_input_tokens']) ??
      asNumber(usageRaw['cache_read_input_tokens']),
  };
}

function handleTokenCount(
  payload: Record<string, unknown>,
  ts: number,
  state: CodexTailState,
): CodexLineParseResult {
  const info = isRecord(payload['info']) ? payload['info'] : null;
  const usageRaw =
    info && isRecord(info['last_token_usage']) ? info['last_token_usage'] : null;
  if (!usageRaw) {
    return { items: [] };
  }
  const fields = readUsageFields(usageRaw);
  return buildUsageParseResult(
    state,
    ts,
    fields.inputTokens,
    fields.outputTokens,
    fields.cacheRead,
    state.model ?? undefined,
  );
}

function handleTokenUsageRecord(
  payload: Record<string, unknown>,
  ts: number,
  state: CodexTailState,
): CodexLineParseResult {
  const usageRaw = isRecord(payload['usage']) ? payload['usage'] : null;
  if (!usageRaw) {
    return { items: [] };
  }
  const model = asString(payload['model']) ?? state.model ?? undefined;
  if (model && !state.model) {
    state.model = model;
  }
  const fields = readUsageFields(usageRaw);
  const turnScope = asString(payload['turn_id']) ?? state.currentTurnId;
  return buildUsageParseResult(
    state,
    ts,
    fields.inputTokens,
    fields.outputTokens,
    fields.cacheRead,
    model,
    turnScope,
  );
}

function handleExecCommandEnd(
  payload: Record<string, unknown>,
  ts: number,
  state: CodexTailState,
): CodexLineParseResult {
  const callId = asString(payload['call_id']) ?? asString(payload['id']);
  if (!callId) {
    return { items: [] };
  }
  const existing = state.toolCallByCallId.get(callId);
  if (!existing) {
    return { items: [] };
  }
  const exitCode = readExitCode(payload['exit_code']);
  const outputRaw =
    payload['aggregated_output'] ?? payload['output'] ?? payload['stdout'] ?? '';
  const parsed = extractToolOutput(outputRaw);
  const updated: ToolCallItem = {
    ...existing,
    status: exitCode !== null && exitCode !== 0 ? 'error' : 'done',
    output: parsed.text,
  };
  state.toolCallByCallId.set(callId, updated);
  return { items: [updated] };
}

function handleMcpToolCall(
  payload: Record<string, unknown>,
  phase: 'begin' | 'end',
  ts: number,
  line: string,
  state: CodexTailState,
): CodexLineParseResult {
  const callId =
    asString(payload['call_id']) ??
    asString(payload['id']) ??
    `mcp-${hashText(line)}`;
  const existing = state.toolCallByCallId.get(callId);
  if (phase === 'begin') {
    const item: ToolCallItem = {
      id: `codex:tool:${callId}`,
      ts,
      kind: 'tool_call',
      callId,
      name: asString(payload['tool']) ?? asString(payload['name']) ?? 'mcp_tool',
      input: sanitizeUnknown(payload['arguments'] ?? payload['input'] ?? null),
      status: 'running',
    };
    state.toolCallByCallId.set(callId, item);
    return { items: [item] };
  }
  if (existing) {
    const parsed = extractToolOutput(payload['result'] ?? payload['output'] ?? '');
    const failed = Boolean(payload['error']) || payload['is_error'] === true || payload['isError'] === true;
    const updated: ToolCallItem = {
      ...existing,
      status: failed ? 'error' : 'done',
      output: parsed.text,
    };
    state.toolCallByCallId.set(callId, updated);
    return { items: [updated] };
  }
  return { items: [] };
}

function extractErrorMessage(payload: Record<string, unknown>): string {
  const nested = isRecord(payload['error']) ? payload['error'] : null;
  return (
    asString(nested?.['message']) ??
    asString(payload['message']) ??
    asString(payload['reason']) ??
    'Codex turn failed'
  );
}

function handleEventMsg(
  payload: Record<string, unknown>,
  ts: number,
  line: string,
  state: CodexTailState,
): CodexLineParseResult {
  const subType = asString(payload['type']) ?? '';
  switch (subType) {
    case 'task_started': {
      const turnId = asString(payload['turn_id']);
      if (turnId) {
        state.currentTurnId = turnId;
      }
      return { items: [], signal: { type: 'work_started', ts } };
    }
    case 'task_complete':
      return { items: [], signal: { type: 'work_finished', ts } };
    case 'turn_aborted':
      return {
        items: [
          {
            id: `codex:aborted:${hashText(line)}`,
            ts,
            kind: 'system_notice',
            level: 'warn',
            text: 'Turn aborted',
          },
        ],
        signal: { type: 'work_finished', ts },
      };
    case 'stream_error':
    case 'warning': {
      const base = extractErrorMessage(payload);
      const details = asString(payload['additional_details']) ?? asString(payload['detail']);
      const message = details ? `${base} · ${details}` : base;
      return {
        items: [
          {
            id: `codex:notice:${hashText(line)}`,
            ts,
            kind: 'system_notice',
            level: 'warn',
            text: sanitizeString(message),
          },
        ],
      };
    }
    case 'token_count':
      return handleTokenCount(payload, ts, state);
    case 'thread_settings_applied': {
      const settings = isRecord(payload['thread_settings']) ? payload['thread_settings'] : null;
      if (!settings) {
        return { items: [] };
      }
      const model = asString(settings['model']);
      if (model) {
        state.model = model;
      }
      const approvalPolicy = stringifyPolicy(settings['approval_policy']);
      if (approvalPolicy !== null) {
        state.approvalPolicy = approvalPolicy;
      }
      return { items: [] };
    }
    case 'agent_reasoning': {
      const text = asString(payload['text']) ?? asString(payload['message']);
      if (!text || text.trim().length === 0) {
        return { items: [] };
      }
      return {
        items: [
          {
            id: `codex:think:${hashText(line)}`,
            ts,
            kind: 'thinking',
            text: sanitizeString(text),
            collapsedDefault: true,
          },
        ],
      };
    }
    case 'exec_command_end':
      return handleExecCommandEnd(payload, ts, state);
    case 'mcp_tool_call_begin':
      return handleMcpToolCall(payload, 'begin', ts, line, state);
    case 'mcp_tool_call_end':
      return handleMcpToolCall(payload, 'end', ts, line, state);
    case 'error': {
      const message = extractErrorMessage(payload);
      return {
        items: [
          {
            id: `codex:err:${hashText(line)}`,
            ts,
            kind: 'system_notice',
            level: 'error',
            text: sanitizeString(message),
          },
        ],
        signal: { type: 'error_occurred', message, ts },
      };
    }
    default:
      return { items: [] };
  }
}

function handleErrorRecord(
  payload: Record<string, unknown>,
  ts: number,
  line: string,
): CodexLineParseResult {
  const message = extractErrorMessage(payload);
  const willRetry = payload['willRetry'] === true || payload['will_retry'] === true;
  return {
    items: [
      {
        id: `codex:err:${hashText(line)}`,
        ts,
        kind: 'system_notice',
        level: willRetry ? 'warn' : 'error',
        text: sanitizeString(message),
      },
    ],
    ...(willRetry ? {} : { signal: { type: 'error_occurred' as const, message, ts } }),
  };
}

export function parseCodexRolloutLine(
  line: string,
  state: CodexTailState,
): CodexLineParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { items: [] };
  }
  if (!isRecord(raw)) {
    return { items: [] };
  }
  const type = asString(raw['type']) ?? '';
  const ts = parseTimestamp(raw['timestamp']);
  const payload = isRecord(raw['payload']) ? raw['payload'] : null;

  if (type === 'session_meta') {
    const meta = payload ?? raw;
    handleSessionMeta(meta, state);
    return { items: [] };
  }
  if (!payload) {
    return { items: [] };
  }
  switch (type) {
    case 'turn_context':
      handleTurnContext(payload, state);
      return { items: [] };
    case 'response_item':
      return handleResponseItem(payload, ts, line, state);
    case 'event_msg':
      return handleEventMsg(payload, ts, line, state);
    case 'token_usage_record':
      return handleTokenUsageRecord(payload, ts, state);
    case 'error':
      return handleErrorRecord(payload, ts, line);
    default:
      return { items: [] };
  }
}

export function mergeCodexItems(
  existing: readonly TimelineItem[],
  incoming: readonly TimelineItem[],
): TimelineItem[] {
  return mergeTimelineItems(existing, incoming);
}

export function extractCodexLastSnippet(
  items: readonly TimelineItem[],
): string | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (!item) {
      continue;
    }
    if (item.kind === 'assistant_text' || item.kind === 'user_message') {
      return item.text.trim().slice(0, 140);
    }
    if (item.kind === 'tool_call') {
      return `Tool: ${item.name} (${item.status})`;
    }
  }
  return undefined;
}
