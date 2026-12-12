import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StatusSignal, TimelineItem, TokenUsage } from '@agent-hub/shared';
import { mergeTimelineItems } from '@agent-hub/shared';
import type { DiscoveredPane } from '../tmux/driver.js';
import { extractAgentCliOptions } from '../history/command-tracker.js';
import type { ProcessInfo } from './proc-tree.js';
import type { AdapterPollResult, AgentAdapter } from './types.js';

interface ClaudeSessionRegistryEntry {
  readonly pid: number;
  readonly sessionId: string;
  readonly cwd: string;
  readonly name?: string;
  readonly status?: string;
  readonly updatedAt?: number;
}

interface ClaudeTailState {
  externalSessionId: string | null;
  transcriptPath: string | null;
  inode: number;
  byteOffset: number;
  partialLine: string;
  title: string | null;
  permissionMode?: string;
  usage: TokenUsage | null;
  items: TimelineItem[];
  toolCallByCallId: Map<string, Extract<TimelineItem, { kind: 'tool_call' }>>;
  lastKnownStatus?: string;
}

export class ClaudeAdapter implements AgentAdapter {
  public readonly kind = 'claude' as const;
  private readonly claudeDir: string;
  private readonly states = new Map<string, ClaudeTailState>();

  public constructor(options: { readonly claudeDir?: string } = {}) {
    this.claudeDir = options.claudeDir ?? path.join(os.homedir(), '.claude');
  }

  public async poll(
    sessionId: string,
    pane: DiscoveredPane,
    descendants: readonly ProcessInfo[],
  ): Promise<AdapterPollResult> {
    const regEntry = this.findRegistryEntry(descendants);
    const looksLikeClaude =
      regEntry !== null ||
      pane.agentKindHint === 'claude' ||
      descendants.some((p) => /\bclaude\b/i.test(p.comm) || /\bclaude\b/i.test(p.args));

    if (!looksLikeClaude) {
      return {
        matched: false,
        agentKind: 'claude',
        externalSessionId: null,
        title: null,
        usage: null,
        newItems: [],
        statusSignals: [],
      };
    }

    const state = this.getOrCreateState(sessionId);
    const signals: StatusSignal[] = [];
    const now = Date.now();

    if (regEntry) {
      state.externalSessionId = regEntry.sessionId;
      if (regEntry.name && !state.title) {
        state.title = regEntry.name;
      }
      const transcriptPath = resolveClaudeTranscriptPath(
        this.claudeDir,
        regEntry.cwd || pane.cwd,
        regEntry.sessionId,
      );
      if (transcriptPath !== state.transcriptPath) {
        state.transcriptPath = transcriptPath;
        state.byteOffset = 0;
        state.inode = 0;
        state.partialLine = '';
      }
      if (regEntry.status && regEntry.status !== state.lastKnownStatus) {
        state.lastKnownStatus = regEntry.status;
        if (regEntry.status === 'busy' || regEntry.status === 'running') {
          signals.push({ type: 'work_started', ts: now });
        } else if (regEntry.status === 'idle') {
          signals.push({ type: 'work_finished', ts: now });
        }
      }
    } else if (!state.transcriptPath && pane.cwd) {
      const latest = findLatestProjectTranscript(this.claudeDir, pane.cwd);
      if (latest) {
        state.transcriptPath = latest.filePath;
        state.externalSessionId = latest.sessionId;
      }
    }

    const newItems: TimelineItem[] = [];
    if (state.transcriptPath && fs.existsSync(state.transcriptPath)) {
      const lines = readIncrementalLines(state);
      for (const line of lines) {
        const parsed = parseClaudeJsonlLine(line, state);
        if (parsed.items.length > 0) {
          newItems.push(...parsed.items);
        }
        if (parsed.signal) {
          signals.push(parsed.signal);
        }
      }
      if (newItems.length > 0) {
        state.items = mergeTimelineItems(state.items, newItems);
      }
    }

    const cliOpts = extractAgentCliOptions('claude', descendants);

    return {
      matched: true,
      agentKind: 'claude',
      externalSessionId: state.externalSessionId,
      title: state.title,
      permissionMode: state.permissionMode,
      agentArgs: cliOpts.agentArgs,
      usage: state.usage,
      newItems,
      statusSignals: signals,
      lastSnippet: extractLastSnippet(state.items),
    };
  }

  public getTimeline(sessionId: string, limit = 200): readonly TimelineItem[] {
    const state = this.states.get(sessionId);
    if (!state) {
      return [];
    }
    return state.items.slice(-limit);
  }

  public forget(sessionId: string): void {
    this.states.delete(sessionId);
  }

  private getOrCreateState(sessionId: string): ClaudeTailState {
    let state = this.states.get(sessionId);
    if (!state) {
      state = {
        externalSessionId: null,
        transcriptPath: null,
        inode: 0,
        byteOffset: 0,
        partialLine: '',
        title: null,
        usage: null,
        items: [],
        toolCallByCallId: new Map(),
      };
      this.states.set(sessionId, state);
    }
    return state;
  }

  private findRegistryEntry(descendants: readonly ProcessInfo[]): ClaudeSessionRegistryEntry | null {
    const sessionsDir = path.join(this.claudeDir, 'sessions');
    for (const proc of descendants) {
      const file = path.join(sessionsDir, `${proc.pid}.json`);
      if (!fs.existsSync(file)) {
        continue;
      }
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        if (typeof raw['sessionId'] === 'string') {
          return {
            pid: proc.pid,
            sessionId: raw['sessionId'],
            cwd: typeof raw['cwd'] === 'string' ? raw['cwd'] : '',
            name: typeof raw['name'] === 'string' ? raw['name'] : undefined,
            status: typeof raw['status'] === 'string' ? raw['status'] : undefined,
            updatedAt: typeof raw['updatedAt'] === 'number' ? raw['updatedAt'] : undefined,
          };
        }
      } catch {
        // Ignore transient half-written file
      }
    }
    return null;
  }
}

export function encodeClaudeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9-]/g, '-');
}

export function resolveClaudeTranscriptPath(
  claudeDir: string,
  cwd: string,
  sessionId: string,
): string {
  return path.join(claudeDir, 'projects', encodeClaudeProjectDir(cwd), `${sessionId}.jsonl`);
}

function findLatestProjectTranscript(
  claudeDir: string,
  cwd: string,
): { readonly filePath: string; readonly sessionId: string } | null {
  const dir = path.join(claudeDir, 'projects', encodeClaudeProjectDir(cwd));
  if (!fs.existsSync(dir)) {
    return null;
  }
  try {
    let newest: { filePath: string; sessionId: string; mtimeMs: number } | null = null;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) {
        continue;
      }
      const filePath = path.join(dir, name);
      const stat = fs.statSync(filePath);
      if (!newest || stat.mtimeMs > newest.mtimeMs) {
        newest = { filePath, sessionId: name.slice(0, -6), mtimeMs: stat.mtimeMs };
      }
    }
    return newest ? { filePath: newest.filePath, sessionId: newest.sessionId } : null;
  } catch {
    return null;
  }
}

function readIncrementalLines(state: ClaudeTailState): string[] {
  if (!state.transcriptPath) {
    return [];
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(state.transcriptPath);
  } catch {
    return [];
  }

  if (stat.ino !== state.inode || stat.size < state.byteOffset) {
    state.inode = stat.ino;
    state.byteOffset = 0;
    state.partialLine = '';
    state.items = [];
    state.toolCallByCallId.clear();
  }

  const bytesToRead = stat.size - state.byteOffset;
  if (bytesToRead <= 0) {
    return [];
  }

  const fd = fs.openSync(state.transcriptPath, 'r');
  try {
    const buffer = Buffer.alloc(bytesToRead);
    const bytesRead = fs.readSync(fd, buffer, 0, bytesToRead, state.byteOffset);
    state.byteOffset += bytesRead;
    const chunk = state.partialLine + buffer.subarray(0, bytesRead).toString('utf8');
    const split = chunk.split('\n');
    state.partialLine = split.pop() ?? '';
    return split.filter((line) => line.trim().length > 0);
  } finally {
    fs.closeSync(fd);
  }
}

export function parseClaudeJsonlLine(
  line: string,
  state: ClaudeTailState,
): { readonly items: TimelineItem[]; readonly signal?: StatusSignal } {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return { items: [] };
  }

  const type = raw['type'];
  const ts = typeof raw['timestamp'] === 'string' ? Date.parse(raw['timestamp']) || Date.now() : Date.now();
  const uuid = typeof raw['uuid'] === 'string' ? raw['uuid'] : `cl-${ts}-${Math.random().toString(36).slice(2, 6)}`;

  if (type === 'ai-title') {
    const title = typeof raw['title'] === 'string' ? raw['title'] : typeof raw['aiTitle'] === 'string' ? raw['aiTitle'] : null;
    if (title) {
      state.title = title;
    }
    return { items: [] };
  }

  if (type === 'permission-mode' && typeof raw['permissionMode'] === 'string') {
    state.permissionMode = raw['permissionMode'];
    return { items: [] };
  }

  if (type === 'user') {
    return parseClaudeUserRecord(raw, uuid, ts, state);
  }

  if (type === 'assistant') {
    return parseClaudeAssistantRecord(raw, uuid, ts, state);
  }

  if (type === 'system' && raw['subtype'] === 'turn_duration') {
    return { items: [], signal: { type: 'work_finished', ts } };
  }

  return { items: [] };
}

function parseClaudeUserRecord(
  raw: Record<string, unknown>,
  uuid: string,
  ts: number,
  state: ClaudeTailState,
): { readonly items: TimelineItem[]; readonly signal?: StatusSignal } {
  const message = raw['message'] as { content?: unknown } | undefined;
  const content = message?.content;
  const items: TimelineItem[] = [];

  if (typeof content === 'string' && content.trim().length > 0) {
    items.push({ id: `user:${uuid}`, ts, kind: 'user_message', text: content });
    return { items, signal: { type: 'work_started', ts } };
  }

  if (!Array.isArray(content)) {
    return { items };
  }

  let hasHumanText = false;
  for (let i = 0; i < content.length; i++) {
    const block = content[i] as Record<string, unknown> | undefined;
    if (!block) {
      continue;
    }
    if (block['type'] === 'text' && typeof block['text'] === 'string' && block['text'].trim().length > 0) {
      hasHumanText = true;
      items.push({ id: `user:${uuid}:${i}`, ts, kind: 'user_message', text: block['text'] });
    } else if (block['type'] === 'tool_result' && typeof block['tool_use_id'] === 'string') {
      const callId = block['tool_use_id'];
      const isError = block['is_error'] === true;
      const output = stringifyBlockContent(block['content']);
      const existing = state.toolCallByCallId.get(callId);
      if (existing) {
        const updated: Extract<TimelineItem, { kind: 'tool_call' }> = {
          ...existing,
          status: isError ? 'error' : 'done',
          output: truncateOutput(output),
        };
        state.toolCallByCallId.set(callId, updated);
        items.push(updated);
      }
    }
  }

  return { items, signal: hasHumanText ? { type: 'work_started', ts } : undefined };
}

function parseClaudeAssistantRecord(
  raw: Record<string, unknown>,
  uuid: string,
  ts: number,
  state: ClaudeTailState,
): { readonly items: TimelineItem[]; readonly signal?: StatusSignal } {
  const message = raw['message'] as Record<string, unknown> | undefined;
  if (!message) {
    return { items: [] };
  }

  const items: TimelineItem[] = [];
  const msgId = typeof message['id'] === 'string' ? message['id'] : uuid;
  const blockIndex = typeof raw['apiBlockIndex'] === 'number' ? raw['apiBlockIndex'] : 0;
  const content = message['content'];

  if (Array.isArray(content)) {
    for (let i = 0; i < content.length; i++) {
      const block = content[i] as Record<string, unknown> | undefined;
      if (!block) {
        continue;
      }
      if (block['type'] === 'text' && typeof block['text'] === 'string' && block['text'].trim().length > 0) {
        items.push({
          id: `asst:${msgId}:text:${blockIndex}:${i}`,
          ts,
          kind: 'assistant_text',
          text: block['text'],
        });
      } else if (block['type'] === 'thinking' && typeof block['thinking'] === 'string' && block['thinking'].trim().length > 0) {
        items.push({
          id: `asst:${msgId}:thinking:${blockIndex}:${i}`,
          ts,
          kind: 'thinking',
          text: block['thinking'],
          collapsedDefault: true,
        });
      } else if (block['type'] === 'tool_use' && typeof block['id'] === 'string' && typeof block['name'] === 'string') {
        const callItem: Extract<TimelineItem, { kind: 'tool_call' }> = {
          id: `tool:${block['id']}`,
          ts,
          kind: 'tool_call',
          callId: block['id'],
          name: block['name'],
          input: block['input'],
          status: 'running',
        };
        state.toolCallByCallId.set(block['id'], callItem);
        items.push(callItem);
      }
    }
  }

  const usageRaw = message['usage'] as Record<string, unknown> | undefined;
  if (usageRaw && typeof usageRaw['input_tokens'] === 'number' && typeof usageRaw['output_tokens'] === 'number') {
    state.usage = {
      inputTokens: usageRaw['input_tokens'],
      outputTokens: usageRaw['output_tokens'],
      cacheReadTokens:
        typeof usageRaw['cache_read_input_tokens'] === 'number'
          ? usageRaw['cache_read_input_tokens']
          : undefined,
      cacheCreationTokens:
        typeof usageRaw['cache_creation_input_tokens'] === 'number'
          ? usageRaw['cache_creation_input_tokens']
          : undefined,
      model: typeof message['model'] === 'string' ? message['model'] : undefined,
    };
  }

  const stopReason = message['stop_reason'];
  const signal: StatusSignal | undefined =
    raw['isApiErrorMessage'] === true
      ? { type: 'error_occurred', message: String(raw['error'] ?? 'API error'), ts }
      : stopReason === 'end_turn'
        ? { type: 'work_finished', ts }
        : undefined;

  return { items, signal };
}

function stringifyBlockContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === 'string') {
          return item;
        }
        if (typeof item === 'object' && item !== null && 'text' in item) {
          return String((item as { text?: unknown }).text ?? '');
        }
        return JSON.stringify(item);
      })
      .join('\n');
  }
  return content === undefined ? '' : JSON.stringify(content);
}

function truncateOutput(output: string, maxChars = 4000): string {
  return output.length > maxChars ? `${output.slice(0, maxChars)}\n... [truncated]` : output;
}

function extractLastSnippet(items: readonly TimelineItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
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
