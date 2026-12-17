import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSensitiveText, type CommandHistoryEntry } from '@agent-hub/shared';
import type { ProcessInfo } from '../adapters/proc-tree.js';
import { stripAnsi } from '../adapters/generic-adapter.js';

const SHELL_NAMES = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ksh',
  'tcsh',
  'csh',
  'login',
  'tmux',
  'su',
  'sudo',
]);

const IGNORED_HELPERS = [
  /^gitstatusd/i,
  /^starship$/i,
  /^p10k$/i,
  /^oh-my-posh$/i,
  /^direnv$/i,
  /^atuin$/i,
  /^zoxide$/i,
  /^ps$/,
];

const SAFE_AGENT_VALUE_FLAGS = new Set(['--model', '--permission-mode']);
const MAX_GIT_WALK_DEPTH = 16;
const DEFAULT_SNAPSHOT_THROTTLE_MS = 10_000;

interface SessionCommandState {
  lastRunningCommand: string | null;
  lastSnapshotHash: string | null;
  lastSnapshotAt: number;
}

export class CommandTracker {
  private readonly states = new Map<string, SessionCommandState>();
  private readonly snapshotThrottleMs: number;

  public constructor(options: { readonly snapshotThrottleMs?: number } = {}) {
    this.snapshotThrottleMs = options.snapshotThrottleMs ?? DEFAULT_SNAPSHOT_THROTTLE_MS;
  }

  public observeProcessTree(
    sessionId: string,
    panePid: number,
    cwd: string,
    descendants: readonly ProcessInfo[],
    now = Date.now(),
  ): { readonly runningCommand: string | null; readonly newCommand?: CommandHistoryEntry } {
    const runningCommand = extractForegroundCommand(panePid, descendants);
    const state = this.getOrCreateState(sessionId);

    if (runningCommand && runningCommand !== state.lastRunningCommand) {
      state.lastRunningCommand = runningCommand;
      return {
        runningCommand,
        newCommand: {
          command: runningCommand,
          cwd,
          startedAt: now,
          source: 'process',
        },
      };
    }

    if (!runningCommand) {
      state.lastRunningCommand = null;
    }

    return { runningCommand };
  }

  public shouldCaptureSnapshot(sessionId: string, now = Date.now()): boolean {
    const state = this.getOrCreateState(sessionId);
    return state.lastSnapshotAt === 0 || now - state.lastSnapshotAt >= this.snapshotThrottleMs;
  }

  public recordSnapshot(
    sessionId: string,
    rawCapture: string,
    now = Date.now(),
  ): string | null {
    const state = this.getOrCreateState(sessionId);
    state.lastSnapshotAt = now;
    const cleaned = cleanOutputSnapshot(rawCapture);
    if (!cleaned) {
      return null;
    }
    const hash = crypto.createHash('sha1').update(cleaned).digest('hex');
    if (hash === state.lastSnapshotHash) {
      return null;
    }
    state.lastSnapshotHash = hash;
    return cleaned;
  }

  public forget(sessionId: string): void {
    this.states.delete(sessionId);
  }

  private getOrCreateState(sessionId: string): SessionCommandState {
    let state = this.states.get(sessionId);
    if (!state) {
      state = {
        lastRunningCommand: null,
        lastSnapshotHash: null,
        lastSnapshotAt: 0,
      };
      this.states.set(sessionId, state);
    }
    return state;
  }
}

export function extractForegroundCommand(
  panePid: number,
  descendants: readonly ProcessInfo[],
): string | null {
  if (panePid <= 0 || descendants.length === 0) {
    return null;
  }

  const directChildren = descendants.filter(
    (p) => p.ppid === panePid && p.pid !== panePid && !isIgnoredProcess(p),
  );

  let chosen: ProcessInfo | undefined;
  if (directChildren.length > 0) {
    chosen = directChildren.reduce((best, cur) => (cur.pid > best.pid ? cur : best));
  } else {
    const rootProc = descendants.find((p) => p.pid === panePid);
    if (rootProc && !isIgnoredProcess(rootProc)) {
      chosen = rootProc;
    }
  }

  if (!chosen) {
    return null;
  }

  const raw = (chosen.args || chosen.comm).trim();
  if (!raw) {
    return null;
  }
  return redactSensitiveText(raw).slice(0, 1024);
}

export function readGitBranchFast(cwd: string): string | null {
  if (!cwd) {
    return null;
  }
  let current = path.resolve(cwd);
  for (let depth = 0; depth < MAX_GIT_WALK_DEPTH; depth += 1) {
    const dotGit = path.join(current, '.git');
    try {
      const stat = fs.statSync(dotGit);
      const gitDir = stat.isDirectory()
        ? dotGit
        : resolveWorktreeGitDir(current, dotGit);
      if (gitDir) {
        return parseGitHeadFile(path.join(gitDir, 'HEAD'));
      }
    } catch {
      // Not at this level; walk up
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

export function cleanOutputSnapshot(
  raw: string,
  maxLines = 20,
  maxChars = 4000,
): string | null {
  if (!raw) {
    return null;
  }
  const plain = stripAnsi(raw).replace(/\r\n/g, '\n');
  const lines = plain.split('\n').map((line) => line.trimEnd());
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  if (lines.length === 0) {
    return null;
  }
  const tail = lines.slice(-maxLines).join('\n');
  const redacted = redactSensitiveText(tail);
  return redacted.length > maxChars ? redacted.slice(-maxChars) : redacted;
}

const CODEX_SAFE_VALUE_FLAGS = new Set([
  '--model',
  '-m',
  '--sandbox',
  '-s',
  '--ask-for-approval',
  '-a',
  '--profile',
  '-p',
  '--cd',
  '-C',
]);

const CODEX_SAFE_BOOLEAN_FLAGS = new Set([
  '--search',
  '--full-auto',
  '--no-alt-screen',
  '--skip-git-repo-check',
]);

export function extractAgentCliOptions(
  agentKind: 'claude' | 'dsh' | 'codex',
  descendants: readonly ProcessInfo[],
): { readonly agentProfile?: string; readonly agentArgs?: string[] } {
  const matcher =
    agentKind === 'claude'
      ? (p: ProcessInfo) => /\bclaude\b/i.test(p.comm) || /\bclaude\b/i.test(p.args)
      : agentKind === 'codex'
        ? (p: ProcessInfo) =>
            /\bcodex\b/i.test(p.comm) ||
            /@openai\/codex\b/i.test(p.args) ||
            /(?:^|\/|\s)codex(?:\.js)?(?:\s|$)/i.test(p.args)
        : (p: ProcessInfo) =>
            /\bdsh\b/i.test(p.comm) || /deepseek-harness|@deepseek-ai\/dsh|\bdsh\b/i.test(p.args);

  const proc = descendants.find(matcher);
  if (!proc || !proc.args) {
    return {};
  }

  const tokens = splitArgsSimple(proc.args);
  if (agentKind === 'codex') {
    return extractCodexCliOptions(tokens);
  }
  let agentProfile: string | undefined;
  const agentArgs: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? '';
    if (agentKind === 'dsh' && (tok === '--profile' || tok === '-p')) {
      const val = tokens[i + 1];
      if (val && !val.startsWith('-')) {
        agentProfile = val;
        i += 1;
      }
      continue;
    }
    if (agentKind === 'dsh' && tok.startsWith('--profile=')) {
      const val = tok.slice('--profile='.length);
      if (val) {
        agentProfile = val;
      }
      continue;
    }

    if (SAFE_AGENT_VALUE_FLAGS.has(tok)) {
      const val = tokens[i + 1];
      if (val && !val.startsWith('-')) {
        agentArgs.push(tok, val);
        i += 1;
      }
      continue;
    }

    for (const flag of SAFE_AGENT_VALUE_FLAGS) {
      if (tok.startsWith(`${flag}=`)) {
        const val = tok.slice(flag.length + 1);
        if (val) {
          agentArgs.push(flag, val);
        }
      }
    }
  }

  return {
    agentProfile,
    agentArgs: agentArgs.length > 0 ? agentArgs : undefined,
  };
}

function extractCodexCliOptions(tokens: readonly string[]): {
  readonly agentProfile?: string;
  readonly agentArgs?: string[];
} {
  let agentProfile: string | undefined;
  const agentArgs: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? '';
    if (!tok.startsWith('-')) {
      continue;
    }
    if (CODEX_SAFE_BOOLEAN_FLAGS.has(tok)) {
      agentArgs.push(tok);
      continue;
    }
    const eqIdx = tok.indexOf('=');
    const flagName = eqIdx > 0 ? tok.slice(0, eqIdx) : tok;
    if (!CODEX_SAFE_VALUE_FLAGS.has(flagName)) {
      continue;
    }
    let value: string | undefined;
    if (eqIdx > 0) {
      value = tok.slice(eqIdx + 1);
      agentArgs.push(`${flagName}=${value}`);
    } else {
      const next = tokens[i + 1];
      if (next && !next.startsWith('-')) {
        value = next;
        agentArgs.push(flagName, next);
        i += 1;
      }
    }
    if (value && (flagName === '--profile' || flagName === '-p')) {
      agentProfile = value;
    }
  }

  return {
    agentProfile,
    agentArgs: agentArgs.length > 0 ? agentArgs : undefined,
  };
}

function isIgnoredProcess(proc: ProcessInfo): boolean {
  const base = path.basename(proc.comm.replace(/^-/, '')).toLowerCase();
  if (!base || SHELL_NAMES.has(base)) {
    return true;
  }
  return IGNORED_HELPERS.some((re) => re.test(base));
}

function resolveWorktreeGitDir(baseDir: string, dotGitFile: string): string | null {
  try {
    const text = fs.readFileSync(dotGitFile, 'utf8').trim();
    const match = /^gitdir:\s*(.+)$/i.exec(text);
    if (!match?.[1]) {
      return null;
    }
    return path.resolve(baseDir, match[1].trim());
  } catch {
    return null;
  }
}

function parseGitHeadFile(headPath: string): string | null {
  try {
    const text = fs.readFileSync(headPath, 'utf8').trim();
    const refPrefix = 'ref: refs/heads/';
    if (text.startsWith(refPrefix)) {
      return text.slice(refPrefix.length).trim() || null;
    }
    if (/^[0-9a-f]{7,40}$/i.test(text)) {
      return `detached:${text.slice(0, 8)}`;
    }
    return null;
  } catch {
    return null;
  }
}

function splitArgsSimple(cmdline: string): string[] {
  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cmdline)) !== null) {
    const token = match[1] ?? match[2] ?? match[3];
    if (token !== undefined) {
      tokens.push(token);
    }
  }
  return tokens;
}
