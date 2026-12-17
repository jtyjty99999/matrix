import crypto from 'node:crypto';
import {
  mergeTimelineItems,
  redactSensitiveText,
  type StatusSignal,
  type TimelineItem,
  type TokenUsage,
} from '@agent-hub/shared';

export const MAX_CODEX_TOOL_OUTPUT_CHARS = 32_000;
const MAX_TITLE_CHARS = 80;
const MAX_SANITIZE_DEPTH = 4;
const MAX_SANITIZE_STRING = 8_000;

type ToolCallItem = Extract<TimelineItem, { kind: 'tool_call' }>;
type ApprovalItem = Extract<TimelineItem, { kind: 'approval_request' }>;

export interface CodexTailState {
  externalSessionId: string | null;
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
  usage: TokenUsage | null;
  lastUsageKey: string | null;
  items: TimelineItem[];
  toolCallByCallId: Map<string, ToolCallItem>;
  approvalByRequestId: Map<string, ApprovalItem>;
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
    usage: null,
    lastUsageKey: null,
    items: [],
    toolCallByCallId: new Map(),
    approvalByRequestId: new Map(),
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
  state.usage = null;
  state.lastUsageKey = null;
  state.items = [];
  state.toolCallByCallId.clear();
  state.approvalByRequestId.clear();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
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

function hashText(value: string, maxLen = 16): string {
  return crypto.createHash('sha1').update(value).digest('hex').slice(0, maxLen);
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
  '# AGENTS.md instructions',
];

function isInjectedUserMessage(text: string): boolean {
  const trimmed = text.trimStart();
  return INJECTED_USER_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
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

function sanitizeString(value: string): string {
  const redacted = redactSensitiveText(value);
  return redacted.length > MAX_SANITIZE_STRING
    ? `${redacted.slice(0, MAX_SANITIZE_STRING)}\n... [truncated]`
    : redacted;
}

function sanitizeUnknown(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return sanitizeString(value);
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (depth >= MAX_SANITIZE_DEPTH) {
    return '[nested data omitted]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeUnknown(item, depth + 1));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, item] of Object.entries(value)) {
      if (count >= 80) {
        break;
      }
      out[key] = sanitizeUnknown(item, depth + 1);
      count += 1;
    }
    return out;
  }
  return undefined;
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === 'string') {
      parts.push(part);
      continue;
    }
    if (!isRecord(part)) {
      continue;
    }
    const blockType = asString(part['type']);
    if (blockType === 'input_text' || blockType === 'output_text' || blockType === 'text') {
      const text = asString(part['text']);
      if (text && text.trim().length > 0) {
        parts.push(text);
      }
    }
  }
  return parts.join('\n');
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
  const text = extractMessageText(payload['content']);
  if (!text.trim()) {
    return { items: [] };
  }
  const id = `codex:${role}:${hashText(line)}`;
  if (role === 'user') {
    if (isInjectedUserMessage(text)) {
      return { items: [] };
    }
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

function extractToolCallPayload(
  subType: string,
  payload: Record<string, unknown>,
): { readonly callId: string; readonly name: string; readonly input: unknown } {
  const callId =
    asString(payload['call_id']) ??
    asString(payload['id']) ??
    `call-${hashText(JSON.stringify(payload))}`;
  if (subType === 'local_shell_call') {
    const action = isRecord(payload['action']) ? payload['action'] : null;
    const command = action ? action['command'] : undefined;
    const rendered = Array.isArray(command)
      ? command.map((c) => String(c)).join(' ')
      : typeof command === 'string'
        ? command
        : '';
    return { callId, name: 'local_shell', input: { command: rendered } };
  }
  if (subType === 'custom_tool_call') {
    return {
      callId,
      name: asString(payload['name']) ?? 'apply_patch',
      input: payload['input'] ?? payload['arguments'] ?? null,
    };
  }
  const name = asString(payload['name']) ?? 'tool';
  const rawArgs = payload['arguments'];
  let parsedArgs: unknown = rawArgs ?? payload['input'] ?? null;
  if (typeof rawArgs === 'string') {
    try {
      parsedArgs = JSON.parse(rawArgs) as unknown;
    } catch {
      parsedArgs = rawArgs;
    }
  }
  return { callId, name, input: parsedArgs };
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

function stripCodexOutputHeader(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  while (start < lines.length && start < 14) {
    const line = (lines[start] ?? '').trim();
    if (
      /^Chunk ID:/i.test(line) ||
      /^Wall time:/i.test(line) ||
      /^Script completed$/i.test(line) ||
      /^Script running with cell ID/i.test(line) ||
      /^Process exited with code/i.test(line) ||
      /^Original token count:/i.test(line) ||
      /^Output:$/i.test(line) ||
      line === ''
    ) {
      start += 1;
      continue;
    }
    break;
  }
  const rest = lines.slice(start).join('\n');
  return rest.trim().length > 0 ? rest : text;
}

function readExitCode(value: unknown): number | null {
  const direct = asNumber(value);
  if (direct !== null) {
    return direct;
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return null;
}

function extractOutputText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((part) => extractOutputText(part))
      .filter((text) => text.length > 0)
      .join('\n');
  }
  if (isRecord(value)) {
    if (typeof value['text'] === 'string') {
      return value['text'];
    }
    if (typeof value['output'] === 'string') {
      return value['output'];
    }
    return JSON.stringify(value);
  }
  return '';
}

function extractToolOutput(output: unknown): { readonly text: string; readonly exitCode: number | null } {
  let rawText = '';
  let exitCode: number | null = null;

  if (typeof output === 'string') {
    const trimmed = output.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (isRecord(parsed) && typeof parsed['output'] === 'string') {
          rawText = parsed['output'];
          const metadata = isRecord(parsed['metadata']) ? parsed['metadata'] : null;
          exitCode = readExitCode(metadata?.['exit_code'] ?? parsed['exit_code']);
        } else {
          rawText = output;
        }
      } catch {
        rawText = output;
      }
    } else {
      rawText = output;
    }
  } else if (isRecord(output)) {
    rawText =
      typeof output['output'] === 'string' ? output['output'] : JSON.stringify(output);
    const metadata = isRecord(output['metadata']) ? output['metadata'] : null;
    exitCode = readExitCode(metadata?.['exit_code'] ?? output['exit_code']);
  } else if (Array.isArray(output)) {
    rawText = extractOutputText(output);
  }

  const cleaned = stripCodexOutputHeader(rawText);
  const redacted = redactSensitiveText(cleaned);
  const limited =
    redacted.length > MAX_CODEX_TOOL_OUTPUT_CHARS
      ? `${redacted.slice(0, MAX_CODEX_TOOL_OUTPUT_CHARS)}\n... [truncated]`
      : redacted;
  return { text: limited, exitCode };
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

  const usageKey = `${inputTokens}:${outputTokens}:${cacheRead ?? ''}:${model ?? ''}`;
  if (usageKey === state.lastUsageKey) {
    return { items: [] };
  }
  state.lastUsageKey = usageKey;
  return {
    items: [
      {
        id: `codex:usage:${hashText(usageKey)}`,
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
  return buildUsageParseResult(
    state,
    ts,
    fields.inputTokens,
    fields.outputTokens,
    fields.cacheRead,
    model,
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
    case 'task_started':
      return { items: [], signal: { type: 'work_started', ts } };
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

export interface CodexApprovalPrompt {
  readonly requestId: string;
  readonly toolName: string;
  readonly summary: string;
  readonly detail: {
    readonly reason: string;
    readonly command: string;
  };
}

function collectWrappedText(
  lines: readonly string[],
  startIdx: number,
  stopPatterns: readonly RegExp[],
): string {
  const parts: string[] = [];
  for (let i = startIdx; i < lines.length; i += 1) {
    const line = (lines[i] ?? '').trim();
    if (!line || stopPatterns.some((re) => re.test(line))) {
      break;
    }
    parts.push(line);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Codex 0.178 sandbox escalation prompts live only in the TUI screen (they are
 * not written into the rollout JSONL). Detects them from `tmux capture-pane`
 * output so Matrix can surface `waiting_approval` and Approve/Deny controls.
 */
export function detectCodexApprovalPrompt(screen: string): CodexApprovalPrompt | null {
  const lines = screen.replace(/\r/g, '').split('\n').map((line) => line.trimEnd());
  const promptIdx = lines.findIndex((line) =>
    /would you like to run the following command\??/i.test(line),
  );
  if (promptIdx < 0) {
    return null;
  }

  let reason = '';
  const reasonIdx = lines.findIndex(
    (line, idx) => idx > promptIdx && /^\s*Reason:\s*/i.test(line),
  );
  if (reasonIdx >= 0) {
    const first = (lines[reasonIdx] ?? '').replace(/^\s*Reason:\s*/i, '').trim();
    const continuation = collectWrappedText(lines, reasonIdx + 1, [
      /^\$\s/,
      /^[›>]?\s*\d+\.\s/,
      /^(Environment|Reason|Would you|Press enter)/i,
    ]);
    reason = [first, continuation].filter(Boolean).join(' ').trim();
  }

  let command = '';
  const dollarIdx = lines.findIndex((line, idx) => idx > promptIdx && /^\s*\$\s/.test(line));
  if (dollarIdx >= 0) {
    const first = (lines[dollarIdx] ?? '').replace(/^\s*\$\s*/, '').trim();
    const continuation = collectWrappedText(lines, dollarIdx + 1, [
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
