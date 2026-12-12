import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { StatusSignal, TimelineItem, TokenUsage } from '@agent-hub/shared';
import { mergeTimelineItems } from '@agent-hub/shared';
import type { DiscoveredPane } from '../tmux/driver.js';
import { extractAgentCliOptions } from '../history/command-tracker.js';
import type { ProcessInfo } from './proc-tree.js';
import type { AdapterPollResult, AgentAdapter } from './types.js';

type ZstdDecompressFn = (input: Buffer) => Buffer;

const zstdDecompressSync: ZstdDecompressFn | null =
  typeof (zlib as unknown as { zstdDecompressSync?: ZstdDecompressFn }).zstdDecompressSync === 'function'
    ? (zlib as unknown as { zstdDecompressSync: ZstdDecompressFn }).zstdDecompressSync
    : null;

interface DshTailState {
  externalSessionId: string | null;
  sessionFilePath: string | null;
  isZstd: boolean;
  lastSize: number;
  lastValidFrameOffset: number;
  processedLines: number;
  partialLine: string;
  title: string | null;
  usage: TokenUsage | null;
  items: TimelineItem[];
  toolCallByCallId: Map<string, Extract<TimelineItem, { kind: 'tool_call' }>>;
  approvalById: Map<string, Extract<TimelineItem, { kind: 'approval_request' }>>;
}

export class DshAdapter implements AgentAdapter {
  public readonly kind = 'dsh' as const;
  private readonly dshHome: string;
  private readonly states = new Map<string, DshTailState>();

  public constructor(options: { readonly dshHome?: string } = {}) {
    this.dshHome = options.dshHome ?? process.env['DSH_HOME'] ?? path.join(os.homedir(), '.dsh');
  }

  public async poll(
    sessionId: string,
    pane: DiscoveredPane,
    descendants: readonly ProcessInfo[],
  ): Promise<AdapterPollResult> {
    const looksLikeDsh =
      pane.agentKindHint === 'dsh' ||
      descendants.some(
        (p) =>
          /\bdsh\b/i.test(p.comm) ||
          /deepseek-harness|@deepseek-ai\/dsh|\bdsh\b/i.test(p.args),
      );

    if (!looksLikeDsh) {
      return {
        matched: false,
        agentKind: 'dsh',
        externalSessionId: null,
        title: null,
        usage: null,
        newItems: [],
        statusSignals: [],
      };
    }

    const state = this.getOrCreateState(sessionId);
    const located = locateLatestDshSessionFile(this.dshHome, pane.cwd);
    if (located && located.filePath !== state.sessionFilePath) {
      state.sessionFilePath = located.filePath;
      state.externalSessionId = located.sessionId;
      state.isZstd = located.filePath.endsWith('.zstd');
      state.lastSize = 0;
      state.lastValidFrameOffset = 0;
      state.processedLines = 0;
      state.partialLine = '';
      state.items = [];
      state.toolCallByCallId.clear();
      state.approvalById.clear();
    }

    const newItems: TimelineItem[] = [];
    const signals: StatusSignal[] = [];

    if (state.sessionFilePath && fs.existsSync(state.sessionFilePath)) {
      const lines = readDshNewLines(state);
      for (const line of lines) {
        const parsed = parseDshEventLine(line, state);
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

    const cliOpts = extractAgentCliOptions('dsh', descendants);

    return {
      matched: true,
      agentKind: 'dsh',
      externalSessionId: state.externalSessionId,
      title: state.title,
      agentProfile: cliOpts.agentProfile,
      agentArgs: cliOpts.agentArgs,
      usage: state.usage,
      newItems,
      statusSignals: signals,
      lastSnippet: extractLastSnippet(state.items),
    };
  }

  public getTimeline(sessionId: string, limit = 200): readonly TimelineItem[] {
    const state = this.states.get(sessionId);
    return state ? state.items.slice(-limit) : [];
  }

  public forget(sessionId: string): void {
    this.states.delete(sessionId);
  }

  private getOrCreateState(sessionId: string): DshTailState {
    let state = this.states.get(sessionId);
    if (!state) {
      state = {
        externalSessionId: null,
        sessionFilePath: null,
        isZstd: false,
        lastSize: 0,
        lastValidFrameOffset: 0,
        processedLines: 0,
        partialLine: '',
        title: null,
        usage: null,
        items: [],
        toolCallByCallId: new Map(),
        approvalById: new Map(),
      };
      this.states.set(sessionId, state);
    }
    return state;
  }
}

/**
 * Computes DeepSeek Harness project directory slug (`--<slug>--`) matching
 * `packages/session/session-persistence-jsonl/src/format.ts`.
 */
export function dshProjectDirName(cwd?: string): string {
  if (!cwd) {
    return '_no-cwd';
  }
  let resolved = cwd;
  try {
    resolved = fs.realpathSync(cwd);
  } catch {
    // Keep original cwd if inaccessible
  }
  const collapsed = resolved.replace(/[/\\:]+/g, '-').replace(/^-+/, '') || 'root';
  let escaped = '';
  for (let i = 0; i < collapsed.length; i++) {
    const ch = collapsed[i] ?? '';
    if (/^[A-Za-z0-9._-]$/.test(ch)) {
      escaped += ch;
    } else {
      escaped += `~${collapsed.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}`;
    }
  }
  return `--${escaped.slice(0, 251)}--`;
}

export function locateLatestDshSessionFile(
  dshHome: string,
  cwd: string,
): { readonly filePath: string; readonly sessionId: string } | null {
  const sessionsRoot = path.join(dshHome, 'sessions');
  const candidateDirs = [
    path.join(sessionsRoot, dshProjectDirName(cwd)),
    path.join(sessionsRoot, dshProjectDirName(path.resolve(cwd))),
  ];

  let best: { filePath: string; sessionId: string; mtimeMs: number } | null = null;
  for (const projectDir of new Set(candidateDirs)) {
    if (!fs.existsSync(projectDir)) {
      continue;
    }
    let sessionDirs: fs.Dirent[];
    try {
      sessionDirs = fs.readdirSync(projectDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dir of sessionDirs) {
      if (!dir.isDirectory()) {
        continue;
      }
      const sessionFolder = path.join(projectDir, dir.name);
      const found = findSessionLogInFolder(sessionFolder);
      if (found && (!best || found.mtimeMs > best.mtimeMs)) {
        best = {
          filePath: found.filePath,
          sessionId: dir.name,
          mtimeMs: found.mtimeMs,
        };
      }
    }
  }
  return best ? { filePath: best.filePath, sessionId: best.sessionId } : null;
}

function findSessionLogInFolder(
  folder: string,
): { readonly filePath: string; readonly mtimeMs: number } | null {
  try {
    let best: { filePath: string; mtimeMs: number } | null = null;
    for (const name of fs.readdirSync(folder)) {
      if (!/^session.*\.jsonl(\.zstd)?$/.test(name)) {
        continue;
      }
      const filePath = path.join(folder, name);
      const stat = fs.statSync(filePath);
      if (!best || stat.mtimeMs > best.mtimeMs) {
        best = { filePath, mtimeMs: stat.mtimeMs };
      }
    }
    return best;
  } catch {
    return null;
  }
}

export function readDshNewLines(state: DshTailState): string[] {
  if (!state.sessionFilePath) {
    return [];
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(state.sessionFilePath);
  } catch {
    return [];
  }

  if (stat.size === state.lastSize) {
    return [];
  }
  if (stat.size < state.lastSize) {
    state.lastSize = 0;
    state.lastValidFrameOffset = 0;
    state.processedLines = 0;
    state.partialLine = '';
  }

  if (!state.isZstd) {
    const fd = fs.openSync(state.sessionFilePath, 'r');
    try {
      const deltaLen = stat.size - state.lastSize;
      const buf = Buffer.alloc(deltaLen);
      const bytesRead = fs.readSync(fd, buf, 0, deltaLen, state.lastSize);
      state.lastSize += bytesRead;
      const text = state.partialLine + buf.subarray(0, bytesRead).toString('utf8');
      const lines = text.split('\n');
      state.partialLine = lines.pop() ?? '';
      const complete = lines.filter((l) => l.trim().length > 0);
      state.processedLines += complete.length;
      return complete;
    } finally {
      fs.closeSync(fd);
    }
  }

  if (!zstdDecompressSync) {
    return [];
  }

  const rawFile = fs.readFileSync(state.sessionFilePath);
  // Fast path: attempt O(delta) decompression of newly appended concatenated zstd frame(s)
  if (state.lastValidFrameOffset > 0 && state.lastValidFrameOffset < rawFile.length) {
    try {
      const deltaSlice = rawFile.subarray(state.lastValidFrameOffset);
      const decompressed = zstdDecompressSync(deltaSlice).toString('utf8');
      const lines = decompressed
        .split('\n')
        .filter((l) => l.trim().length > 0);
      state.lastSize = rawFile.length;
      state.lastValidFrameOffset = rawFile.length;
      state.processedLines += lines.length;
      return lines;
    } catch {
      // Fall through to full-file recovery below
    }
  }

  // Full-file recovery (initial read or mid-frame boundary)
  try {
    const decompressed = zstdDecompressSync(rawFile).toString('utf8');
    const allLines = decompressed
      .split('\n')
      .filter((l) => l.trim().length > 0);
    const fresh = allLines.slice(state.processedLines);
    state.lastSize = rawFile.length;
    state.lastValidFrameOffset = rawFile.length;
    state.processedLines = allLines.length;
    return fresh;
  } catch {
    // Torn concurrent write — wait for next poll cycle cleanly without crashing
    return [];
  }
}

export function parseDshEventLine(
  line: string,
  state: DshTailState,
): { readonly items: TimelineItem[]; readonly signal?: StatusSignal } {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return { items: [] };
  }

  const type = typeof raw['type'] === 'string' ? raw['type'] : '';
  const seq = typeof raw['seq'] === 'number' ? raw['seq'] : state.processedLines;
  const ts = typeof raw['time'] === 'number' ? raw['time'] : Date.now();
  const data = (raw['data'] ?? raw) as Record<string, unknown>;

  switch (type) {
    case 'session':
      if (typeof raw['id'] === 'string') {
        state.externalSessionId = raw['id'];
      }
      return { items: [] };

    case 'session/title':
      if (typeof data['title'] === 'string') {
        state.title = data['title'];
      }
      return { items: [] };

    case 'turn/start':
      return { items: [], signal: { type: 'work_started', ts } };

    case 'turn/end': {
      const reason = data['reason'] as { kind?: string; message?: string } | undefined;
      if (reason?.kind === 'error') {
        return {
          items: [
            {
              id: `dsh:err:${seq}`,
              ts,
              kind: 'system_notice',
              level: 'error',
              text: reason.message ?? 'Turn ended with error',
            },
          ],
          signal: { type: 'error_occurred', message: reason.message ?? 'Turn error', ts },
        };
      }
      return { items: [], signal: { type: 'work_finished', ts } };
    }

    case 'user/message': {
      const text = extractDshText(data['content'] ?? data['text']);
      return {
        items: text ? [{ id: `dsh:user:${seq}`, ts, kind: 'user_message', text }] : [],
        signal: { type: 'work_started', ts },
      };
    }

    case 'assistant/message': {
      const text = extractDshText(data['content'] ?? data['text']);
      const usageRaw = data['usage'] as Record<string, unknown> | undefined;
      if (usageRaw) {
        const inputTokens = Number(usageRaw['inputTokens'] ?? usageRaw['input_tokens'] ?? 0);
        const outputTokens = Number(usageRaw['outputTokens'] ?? usageRaw['output_tokens'] ?? 0);
        if (inputTokens > 0 || outputTokens > 0) {
          state.usage = {
            inputTokens,
            outputTokens,
            cacheReadTokens:
              typeof usageRaw['cacheReadTokens'] === 'number'
                ? usageRaw['cacheReadTokens']
                : undefined,
          };
        }
      }
      return {
        items: text ? [{ id: `dsh:asst:${seq}`, ts, kind: 'assistant_text', text }] : [],
      };
    }

    case 'text-chunks': {
      const chunks = Array.isArray(raw['chunks']) ? raw['chunks'] : [];
      const text = chunks.map((c) => (typeof c === 'string' ? c : String((c as { delta?: string }).delta ?? ''))).join('');
      return {
        items: text.trim() ? [{ id: `dsh:tchunk:${seq}`, ts, kind: 'assistant_text', text }] : [],
      };
    }

    case 'reasoning-chunks': {
      const chunks = Array.isArray(raw['chunks']) ? raw['chunks'] : [];
      const text = chunks.map((c) => (typeof c === 'string' ? c : String((c as { delta?: string }).delta ?? ''))).join('');
      return {
        items: text.trim()
          ? [{ id: `dsh:rchunk:${seq}`, ts, kind: 'thinking', text, collapsedDefault: true }]
          : [],
      };
    }

    case 'tool/call': {
      const callId = String(data['callId'] ?? data['id'] ?? `dsh-call-${seq}`);
      const name = String(data['name'] ?? data['toolName'] ?? 'tool');
      const item: Extract<TimelineItem, { kind: 'tool_call' }> = {
        id: `dsh:tool:${callId}`,
        ts,
        kind: 'tool_call',
        callId,
        name,
        input: data['input'] ?? data['args'],
        status: 'running',
      };
      state.toolCallByCallId.set(callId, item);
      return { items: [item] };
    }

    case 'tool/result': {
      const callId = String(data['callId'] ?? data['id'] ?? '');
      const existing = state.toolCallByCallId.get(callId);
      const isError = data['isError'] === true || data['ok'] === false;
      const output = extractDshText(data['output'] ?? data['result'] ?? data['content']);
      if (existing) {
        const updated: Extract<TimelineItem, { kind: 'tool_call' }> = {
          ...existing,
          status: isError ? 'error' : 'done',
          output: output.slice(0, 4000),
        };
        state.toolCallByCallId.set(callId, updated);
        return { items: [updated] };
      }
      return { items: [] };
    }

    case 'approval/asked': {
      const requestId = String(data['requestId'] ?? data['id'] ?? `dsh-ap-${seq}`);
      const toolName = String(data['toolName'] ?? data['tool'] ?? 'action');
      const summary = String(data['summary'] ?? data['description'] ?? `Approval required for ${toolName}`);
      const item: Extract<TimelineItem, { kind: 'approval_request' }> = {
        id: `dsh:approval:${requestId}`,
        ts,
        kind: 'approval_request',
        requestId,
        toolName,
        summary,
        detail: data,
        source: 'log',
      };
      state.approvalById.set(requestId, item);
      return {
        items: [item],
        signal: { type: 'approval_requested', requestId, ts },
      };
    }

    case 'approval/decided': {
      const requestId = String(data['requestId'] ?? data['id'] ?? '');
      const outcome = String(data['outcome'] ?? data['decision'] ?? '');
      const resolved = outcome.includes('allow') || outcome === 'approved' ? 'approved' : 'denied';
      const existing = state.approvalById.get(requestId);
      const items: TimelineItem[] = existing ? [{ ...existing, resolved }] : [];
      return {
        items,
        signal: { type: 'approval_resolved', requestId, ts },
      };
    }

    default:
      return { items: [] };
  }
}

function extractDshText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') {
          return part;
        }
        if (typeof part === 'object' && part !== null && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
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
    if (item.kind === 'approval_request') {
      return `Approval: ${item.toolName}`;
    }
  }
  return undefined;
}
