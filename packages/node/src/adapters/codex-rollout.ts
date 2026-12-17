import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { CodexTailState } from './codex-parser.js';

type ZstdDecompressFn = (input: Buffer) => Buffer;

const zstdDecompressSync: ZstdDecompressFn | null =
  typeof (zlib as unknown as { zstdDecompressSync?: ZstdDecompressFn }).zstdDecompressSync ===
  'function'
    ? (zlib as unknown as { zstdDecompressSync: ZstdDecompressFn }).zstdDecompressSync
    : null;

const MAX_SCAN_DEPTH = 5;
const MAX_CANDIDATES = 60;
const MAX_META_CACHE_ENTRIES = 256;
const FIRST_LINE_CHUNK_BYTES = 64 * 1024;
const MAX_FIRST_LINE_BYTES = 1024 * 1024;
const ROLLOUT_FILENAME_RE = /^rollout-.*\.jsonl(?:\.zst)?$/;
const UUID_IN_FILENAME_RE =
  /rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i;

interface CachedRolloutMeta {
  readonly mtimeMs: number;
  readonly size: number;
  readonly meta: ParsedCodexMeta | null;
}

const rolloutMetaCache = new Map<string, CachedRolloutMeta>();

export function clearCodexRolloutMetaCache(): void {
  rolloutMetaCache.clear();
}

export interface LocatedCodexRollout {
  readonly filePath: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly mtimeMs: number;
  readonly isZstd: boolean;
  readonly cliVersion: string | null;
}

export interface LocateCodexRolloutOptions {
  readonly excludePaths?: ReadonlySet<string>;
  readonly preferredSessionId?: string | null;
  readonly includeArchived?: boolean;
  readonly minMtimeMs?: number;
}

export function resolveCodexHome(explicit?: string): string {
  return (
    explicit ??
    (process.env['CODEX_HOME'] && process.env['CODEX_HOME'].trim().length > 0
      ? process.env['CODEX_HOME']
      : path.join(os.homedir(), '.codex'))
  );
}

export function normalizeCodexCwd(cwd: string): string {
  let resolved = cwd;
  try {
    resolved = fs.realpathSync(cwd);
  } catch {
    resolved = path.resolve(cwd);
  }
  return process.platform === 'linux' ? resolved : resolved.toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface ScannedRolloutFile {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly size: number;
}

function collectRolloutFiles(rootDir: string): ScannedRolloutFile[] {
  const files: ScannedRolloutFile[] = [];
  const stack: Array<{ readonly dir: string; readonly depth: number }> = [
    { dir: rootDir, depth: 0 },
  ];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || current.depth > MAX_SCAN_DEPTH) {
      continue;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        stack.push({ dir: fullPath, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile() || !ROLLOUT_FILENAME_RE.test(entry.name)) {
        continue;
      }
      try {
        const stat = fs.statSync(fullPath);
        files.push({ filePath: fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
      } catch {
        // Ignore transient files
      }
    }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_CANDIDATES);
}

function readFirstLinePlain(filePath: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const chunks: Buffer[] = [];
    let position = 0;
    while (position < MAX_FIRST_LINE_BYTES) {
      const buf = Buffer.alloc(FIRST_LINE_CHUNK_BYTES);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, position);
      if (bytesRead <= 0) {
        break;
      }
      const slice = buf.subarray(0, bytesRead);
      const newlineIdx = slice.indexOf(0x0a);
      if (newlineIdx >= 0) {
        chunks.push(slice.subarray(0, newlineIdx));
        return Buffer.concat(chunks).toString('utf8');
      }
      chunks.push(slice);
      position += bytesRead;
    }
    if (chunks.length === 0) {
      return null;
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
  }
}

function readFirstJsonLine(filePath: string): Record<string, unknown> | null {
  let line: string | null;
  if (filePath.endsWith('.zst')) {
    if (!zstdDecompressSync) {
      return null;
    }
    try {
      const decompressed = zstdDecompressSync(fs.readFileSync(filePath)).toString('utf8');
      const newlineIdx = decompressed.indexOf('\n');
      line = newlineIdx >= 0 ? decompressed.slice(0, newlineIdx) : decompressed;
    } catch {
      return null;
    }
  } else {
    line = readFirstLinePlain(filePath);
  }
  if (!line) {
    return null;
  }
  try {
    const parsed = JSON.parse(line) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

interface ParsedCodexMeta {
  readonly sessionId: string | null;
  readonly cwd: string;
  readonly cliVersion: string | null;
  readonly isSubagent: boolean;
}

function parseMetaRecord(record: Record<string, unknown>, filePath: string): ParsedCodexMeta | null {
  const payload = isRecord(record['payload']) ? record['payload'] : record;
  const type = record['type'];
  const isSessionMeta =
    type === 'session_meta' ||
    (type === undefined &&
      typeof payload['id'] === 'string' &&
      typeof payload['cwd'] === 'string');
  if (!isSessionMeta) {
    return null;
  }
  const cwd = typeof payload['cwd'] === 'string' ? payload['cwd'] : '';
  if (!cwd) {
    return null;
  }
  const id =
    (typeof payload['id'] === 'string' && payload['id']) ||
    (typeof payload['session_id'] === 'string' && payload['session_id']) ||
    UUID_IN_FILENAME_RE.exec(path.basename(filePath))?.[1] ||
    null;
  const parent =
    (typeof payload['parent_thread_id'] === 'string' && payload['parent_thread_id']) ||
    (typeof payload['forked_from_id'] === 'string' && payload['forked_from_id']) ||
    null;
  const source = payload['source'];
  const sourceIsSubagent =
    typeof source === 'object' && source !== null && !Array.isArray(source);
  const sourceStringSubagent =
    typeof source === 'string' && /subagent/i.test(source);
  const cliVersion =
    typeof payload['cli_version'] === 'string' ? payload['cli_version'] : null;
  return {
    sessionId: id,
    cwd,
    cliVersion,
    isSubagent: Boolean(parent) || sourceIsSubagent || sourceStringSubagent,
  };
}

function readCachedRolloutMeta(candidate: ScannedRolloutFile): ParsedCodexMeta | null {
  const cached = rolloutMetaCache.get(candidate.filePath);
  if (cached && cached.mtimeMs === candidate.mtimeMs && cached.size === candidate.size) {
    return cached.meta;
  }
  const record = readFirstJsonLine(candidate.filePath);
  const meta = record ? parseMetaRecord(record, candidate.filePath) : null;
  if (rolloutMetaCache.size >= MAX_META_CACHE_ENTRIES) {
    const oldestKey = rolloutMetaCache.keys().next().value;
    if (oldestKey !== undefined) {
      rolloutMetaCache.delete(oldestKey);
    }
  }
  rolloutMetaCache.set(candidate.filePath, {
    mtimeMs: candidate.mtimeMs,
    size: candidate.size,
    meta,
  });
  return meta;
}

export function locateLatestCodexRollout(
  codexHome: string,
  cwd: string,
  options: LocateCodexRolloutOptions = {},
): LocatedCodexRollout | null {
  if (!cwd) {
    return null;
  }
  const targetCwd = normalizeCodexCwd(cwd);
  const roots = [path.join(codexHome, 'sessions')];
  if (options.includeArchived) {
    roots.push(path.join(codexHome, 'archived_sessions'));
  }

  const candidates: ScannedRolloutFile[] = [];
  const seenPaths = new Set<string>();
  for (const root of roots) {
    for (const candidate of collectRolloutFiles(root)) {
      if (seenPaths.has(candidate.filePath)) {
        continue;
      }
      seenPaths.add(candidate.filePath);
      candidates.push(candidate);
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  let fallback: LocatedCodexRollout | null = null;
  for (const candidate of candidates) {
    if (options.excludePaths?.has(candidate.filePath)) {
      continue;
    }
    const meta = readCachedRolloutMeta(candidate);
    if (!meta || meta.isSubagent) {
      continue;
    }
    if (normalizeCodexCwd(meta.cwd) !== targetCwd) {
      continue;
    }
    const located: LocatedCodexRollout = {
      filePath: candidate.filePath,
      sessionId: meta.sessionId ?? '',
      cwd: meta.cwd,
      mtimeMs: candidate.mtimeMs,
      isZstd: candidate.filePath.endsWith('.zst'),
      cliVersion: meta.cliVersion,
    };
    if (options.preferredSessionId && located.sessionId === options.preferredSessionId) {
      return located;
    }
    if (options.minMtimeMs !== undefined && located.mtimeMs < options.minMtimeMs) {
      continue;
    }
    if (!fallback) {
      fallback = located;
    }
  }
  return fallback;
}

function clearCodexContent(state: CodexTailState): void {
  state.usage = null;
  state.lastUsageKey = null;
  state.currentTurnId = null;
  state.items = [];
  state.toolCallByCallId.clear();
}

function splitLinesWithPartial(state: CodexTailState, chunk: string): string[] {
  const text = state.partialLine + chunk;
  const split = text.split('\n');
  state.partialLine = split.pop() ?? '';
  return split.filter((line) => line.trim().length > 0);
}

export function readCodexNewLines(state: CodexTailState): string[] {
  if (!state.rolloutPath) {
    return [];
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(state.rolloutPath);
  } catch {
    return [];
  }

  if (stat.size === state.byteOffset) {
    return [];
  }
  const inodeChanged = state.inode !== 0 && stat.ino !== state.inode;
  const truncated = stat.size < state.byteOffset;
  if (inodeChanged || truncated) {
    state.inode = stat.ino;
    state.byteOffset = 0;
    state.partialLine = '';
    state.lastValidFrameOffset = 0;
    state.processedLines = 0;
    clearCodexContent(state);
  } else if (state.inode === 0) {
    state.inode = stat.ino;
  }

  if (!state.isZstd) {
    const deltaLen = stat.size - state.byteOffset;
    const fd = fs.openSync(state.rolloutPath, 'r');
    try {
      const buffer = Buffer.alloc(deltaLen);
      const bytesRead = fs.readSync(fd, buffer, 0, deltaLen, state.byteOffset);
      state.byteOffset += bytesRead;
      const lines = splitLinesWithPartial(
        state,
        buffer.subarray(0, bytesRead).toString('utf8'),
      );
      state.processedLines += lines.length;
      return lines;
    } finally {
      fs.closeSync(fd);
    }
  }

  if (!zstdDecompressSync) {
    return [];
  }

  const rawFile = fs.readFileSync(state.rolloutPath);
  if (state.lastValidFrameOffset > 0 && state.lastValidFrameOffset < rawFile.length) {
    try {
      const deltaSlice = rawFile.subarray(state.lastValidFrameOffset);
      const decompressed = zstdDecompressSync(deltaSlice).toString('utf8');
      const lines = splitLinesWithPartial(state, decompressed);
      state.byteOffset = rawFile.length;
      state.lastValidFrameOffset = rawFile.length;
      state.processedLines += lines.length;
      return lines;
    } catch {
      // Torn or mid-frame delta: fall back to full-file recovery below.
    }
  }

  try {
    const decompressed = zstdDecompressSync(rawFile).toString('utf8');
    const allLines = decompressed.split('\n').filter((line) => line.trim().length > 0);
    const fresh = allLines.slice(state.processedLines);
    state.byteOffset = rawFile.length;
    state.lastValidFrameOffset = rawFile.length;
    state.processedLines = allLines.length;
    state.partialLine = '';
    return fresh;
  } catch {
    // Concurrent torn write; wait for next poll cycle.
    return [];
  }
}
