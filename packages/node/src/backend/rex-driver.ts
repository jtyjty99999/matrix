import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AgentKind, CreateSessionInput } from '@agent-hub/shared';
import { AppError } from '@agent-hub/shared';
import {
  resolvePresetCommand,
  type CreatedTmuxWindow,
  type DiscoveredPane,
} from '../tmux/driver.js';
import { NodeBackendMetaStore } from './meta-store.js';
import { resolveRexBinary } from './rex-binary.js';
import {
  formatResumeCommand,
  getStderr,
  inferAgentKindFromRexApp,
  isMissingRexTargetError,
  isNoRexServerError,
  isRexId,
  mapRexKeyName,
  normalizeRexProgramState,
  parseJsonSafe,
  SAFE_PERSISTED_ENV_KEYS,
  TERMINAL_CREATOR,
  type RexBlockSummary,
  type RexNativeProgramState,
  type RexSessionSummary,
  type RexWindowInfo,
} from './rex-protocol.js';
import type {
  BackendCapabilities,
  CreateUnitOptions,
  SessionBackendDriver,
} from './types.js';
import { createGitWorktree } from './worktree.js';
export {
  inferAgentKindFromRexApp,
  isRexId,
  mapRexKeyName,
  normalizeRexProgramState,
  type RexNativeProgramState,
};

const execFileAsync = promisify(execFile);

const BLOCK_ENRICH_CONCURRENCY = 6;
const PASTE_THRESHOLD = 240;
const SUBMIT_SETTLE_MS = 120;
const NON_ASCII_PRINTABLE_RE = /[^\x20-\x7e]/;
const EVENTS_DEBOUNCE_MS = 180;
const EVENTS_RECONNECT_BASE_MS = 1_000;
const EVENTS_RECONNECT_MAX_MS = 15_000;

export interface RexDriverOptions {
  readonly rexBin?: string;
  readonly server?: string;
  readonly metaStorePath?: string;
  /** Injectable command runner for deterministic unit testing. */
  readonly execRunner?: (args: readonly string[], stdin?: string) => Promise<string>;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class RexDriver implements SessionBackendDriver {
  public readonly kind = 'rex' as const;
  public readonly capabilities: BackendCapabilities = {
    interactivePty: 'snapshot',
    unitGranularity: 'block',
    nativeEvents: true,
    nativeProcessState: true,
    nativeResumeRecords: true,
    nativeFocus: true,
  };

  private readonly rexBin: string | null;
  private readonly server?: string;
  private readonly metaStore: NodeBackendMetaStore;
  private readonly execRunner?: (args: readonly string[], stdin?: string) => Promise<string>;
  private readonly blockToSession = new Map<string, string>();
  private readonly windowToSession = new Map<string, string>();

  public constructor(options: RexDriverOptions = {}) {
    this.rexBin = options.execRunner ? (options.rexBin ?? 'rex') : resolveRexBinary(options.rexBin);
    this.server = options.server;
    this.metaStore = new NodeBackendMetaStore(options.metaStorePath);
    this.execRunner = options.execRunner;
  }

  public getBinaryPath(): string | null {
    return this.rexBin;
  }

  public getGlobalArgs(autostart = false): string[] {
    const args: string[] = [];
    if (this.server) {
      args.push('-S', this.server);
    }
    if (!autostart) {
      args.push('--autostart=false');
    }
    return args;
  }

  private async runRex(
    args: readonly string[],
    options: {
      readonly autostart?: boolean;
      readonly allowNoServer?: boolean;
      readonly allowMissingTarget?: boolean;
      readonly stdin?: string;
    } = {},
  ): Promise<string> {
    if (!this.rexBin) {
      if (options.allowNoServer) {
        return '';
      }
      throw new AppError('REX_ERROR', 'Rex CLI binary not found (install Rex.app or set REX_BIN)');
    }
    const fullArgs = [...this.getGlobalArgs(options.autostart ?? false), ...args];

    try {
      if (this.execRunner) {
        return await this.execRunner(fullArgs, options.stdin);
      }
      if (options.stdin !== undefined) {
        return await this.spawnWithStdin(this.rexBin, fullArgs, options.stdin);
      }
      const { stdout } = await execFileAsync(this.rexBin, fullArgs, {
        maxBuffer: 16 * 1024 * 1024,
      });
      return stdout;
    } catch (error: unknown) {
      const stderr = getStderr(error);
      if (options.allowNoServer && isNoRexServerError(stderr)) {
        return '';
      }
      if (options.allowMissingTarget && isMissingRexTargetError(stderr)) {
        return '';
      }
      throw new AppError('REX_ERROR', `rex ${args[0] ?? ''} failed: ${stderr || String(error)}`);
    }
  }

  private spawnWithStdin(bin: string, args: readonly string[], input: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        reject(new AppError('REX_ERROR', `rex spawn failed: ${err.message}`));
      });
      child.on('close', (code) => {
        if (code === 0) {
          resolve(stdout);
        } else {
          const err = new Error(stderr.trim() || `rex exited ${String(code)}`) as Error & {
            stderr?: string;
          };
          err.stderr = stderr.trim();
          reject(err);
        }
      });
      child.stdin.end(input, 'utf8');
    });
  }

  public async getVersion(): Promise<string | null> {
    if (!this.rexBin) {
      return null;
    }
    try {
      const out = await this.runRex(['version']);
      const firstLine = out.split('\n')[0]?.trim();
      return firstLine || null;
    } catch {
      return null;
    }
  }

  public async isServerReachable(): Promise<boolean> {
    if (!this.rexBin) {
      return false;
    }
    try {
      const out = await this.runRex(['server', 'status', '--json'], { allowNoServer: true });
      return out.trim().length > 0;
    } catch {
      return false;
    }
  }

  public async listPanes(): Promise<DiscoveredPane[]> {
    const lsOut = await this.runRex(['ls', '--json'], { allowNoServer: true });
    if (!lsOut.trim()) {
      return [];
    }
    const lsJson = parseJsonSafe<{ readonly sessions?: readonly RexSessionSummary[] }>(lsOut);
    const sessions = lsJson?.sessions ?? [];
    if (sessions.length === 0) {
      return [];
    }

    const discovered: DiscoveredPane[] = [];
    const activeBlockIds = new Set<string>();

    for (const session of sessions) {
      const sessionId = session.session_id;
      if (!sessionId) {
        continue;
      }
      const sessionLabel = session.label?.trim() || sessionId;
      const [inspectOut, blockLsOut] = await Promise.all([
        this.runRex(['session', 'inspect', sessionId, '--json'], { allowMissingTarget: true }),
        this.runRex(['block', 'ls', '-s', sessionId, '--json'], { allowMissingTarget: true }),
      ]);
      const inspect = parseJsonSafe<{
        readonly active_window_id?: string;
        readonly windows?: readonly RexWindowInfo[];
      }>(inspectOut);
      const blockLs = parseJsonSafe<{ readonly blocks?: readonly RexBlockSummary[] }>(blockLsOut);

      const windowMap = new Map<string, { readonly info: RexWindowInfo; readonly index: number }>();
      for (const [idx, win] of (inspect?.windows ?? []).entries()) {
        windowMap.set(win.window_id, { info: win, index: idx });
        this.windowToSession.set(win.window_id, sessionId);
      }

      const terminalBlocks = (blockLs?.blocks ?? []).filter(
        (b) => !b.creator_name || b.creator_name === TERMINAL_CREATOR,
      );

      for (let i = 0; i < terminalBlocks.length; i += BLOCK_ENRICH_CONCURRENCY) {
        const batch = terminalBlocks.slice(i, i + BLOCK_ENRICH_CONCURRENCY);
        const enriched = await Promise.all(
          batch.map((block) =>
            this.enrichBlock(
              sessionId,
              sessionLabel,
              inspect?.active_window_id ?? null,
              windowMap,
              block,
            ),
          ),
        );
        for (const pane of enriched) {
          if (pane) {
            this.blockToSession.set(pane.paneId, sessionId);
            activeBlockIds.add(pane.paneId);
            discovered.push(pane);
          }
        }
      }
    }

    this.metaStore.prune(activeBlockIds);
    return discovered;
  }

  private async enrichBlock(
    sessionId: string,
    sessionLabel: string,
    activeWindowId: string | null,
    windowMap: ReadonlyMap<string, { readonly info: RexWindowInfo; readonly index: number }>,
    block: RexBlockSummary,
  ): Promise<DiscoveredPane | null> {
    const blockId = block.block_id;
    const windowId = block.window_id ?? '';
    const winEntry = windowMap.get(windowId);

    const [procOut, titleOut, statusOut, resumeOut] = await Promise.all([
      this.runRex(['block', 'call', '-s', sessionId, '-b', blockId, 'process'], {
        allowMissingTarget: true,
      }),
      this.runRex(['block', 'call', '-s', sessionId, '-b', blockId, 'title'], {
        allowMissingTarget: true,
      }),
      this.runRex(['block', 'call', '-s', sessionId, '-b', blockId, 'program_status'], {
        allowMissingTarget: true,
      }),
      this.runRex(['block', 'call', '-s', sessionId, '-b', blockId, 'program_resume_records'], {
        allowMissingTarget: true,
      }),
    ]);

    const proc = parseJsonSafe<{
      readonly last_exit?: unknown;
      readonly child?: { readonly pid?: number; readonly name?: string; readonly cwd?: string };
      readonly foreground?: { readonly pid?: number; readonly name?: string; readonly cwd?: string };
      readonly home?: string;
    }>(procOut);

    const titleJson = parseJsonSafe<{ readonly title?: string }>(titleOut);
    const statusJson = parseJsonSafe<{
      readonly records?: ReadonlyArray<{
        readonly state?: string;
        readonly app?: string;
        readonly effective_app?: string;
      }>;
    }>(statusOut);
    const resumeJson = parseJsonSafe<{
      readonly records?: ReadonlyArray<{
        readonly chosen?: boolean;
        readonly command?: readonly unknown[];
      }>;
    }>(resumeOut);

    const fg = proc?.foreground;
    const child = proc?.child;
    const panePid = child?.pid ?? fg?.pid ?? 0;
    const cwd = fg?.cwd || child?.cwd || proc?.home || '';
    const currentCommand = fg?.name || child?.name || block.label || 'shell';
    const paneDead = Boolean(proc && proc.last_exit !== null && proc.last_exit !== undefined && !child);

    const latestStatus = statusJson?.records?.[statusJson.records.length - 1];
    const nativeProgramState = normalizeRexProgramState(latestStatus?.state);
    const nativeAppHint = latestStatus?.effective_app ?? latestStatus?.app;
    const chosenResume =
      resumeJson?.records?.find((r) => r.chosen) ?? resumeJson?.records?.[0];
    const nativeResumeCommand = chosenResume?.command
      ? formatResumeCommand(chosenResume.command)
      : undefined;

    const meta = this.metaStore.get(blockId);
    const inferredKind = meta?.agentKind ?? inferAgentKindFromRexApp(nativeAppHint);
    const windowName = winEntry?.info.label?.trim() || block.label?.trim() || sessionLabel;
    const paneTitle = titleJson?.title?.trim() || block.label?.trim() || '';

    return {
      backend: 'rex',
      tmuxSessionId: sessionId,
      tmuxName: sessionLabel,
      sessionCreatedSec: Math.floor((meta?.createdAtMs ?? Date.now()) / 1000),
      paneId: blockId,
      panePid,
      cwd,
      currentCommand,
      active: winEntry ? winEntry.info.focused_block_id === blockId : true,
      paneDead,
      managed: meta?.managed ?? false,
      agentKindHint: inferredKind,
      hubSessionIdHint: meta?.hubSessionId ?? null,
      windowId: windowId || blockId,
      windowIndex: winEntry?.index ?? 0,
      windowName,
      windowActive: activeWindowId ? windowId === activeWindowId : true,
      paneTitle,
      recordIdHint: meta?.recordId ?? null,
      windowCreatedAtMs: meta?.createdAtMs ?? null,
      nativeProgramState,
      nativeAppHint,
      nativeResumeCommand,
    };
  }

  public async hasSession(target: string): Promise<boolean> {
    return (await this.findSessionId(target)) !== null;
  }

  private async findSessionId(target: string): Promise<string | null> {
    const lsOut = await this.runRex(['ls', '--json'], { allowNoServer: true });
    const lsJson = parseJsonSafe<{ readonly sessions?: readonly RexSessionSummary[] }>(lsOut);
    const sessions = lsJson?.sessions ?? [];
    const lower = target.toLowerCase();
    const match = sessions.find(
      (s) => s.session_id === target || (s.label?.toLowerCase() ?? '') === lower,
    );
    return match?.session_id ?? null;
  }

  public async createOrAttachWindow(
    input: CreateSessionInput,
    options: CreateUnitOptions = {},
  ): Promise<CreatedTmuxWindow> {
    let targetCwd = path.resolve(input.cwd);
    let worktreePath: string | undefined;

    if (!fs.existsSync(targetCwd)) {
      throw new AppError('BAD_REQUEST', `Working directory does not exist: ${targetCwd}`);
    }

    if (input.worktree) {
      worktreePath = await createGitWorktree(targetCwd, input.worktree);
      targetCwd = worktreePath;
    }

    const envArgs: string[] = [];
    if (options.env) {
      for (const [key, val] of Object.entries(options.env)) {
        if (SAFE_PERSISTED_ENV_KEYS.has(key) && val) {
          envArgs.push('--env', `${key}=${val}`);
        }
      }
    }

    const requestedWindowName = input.windowName?.trim() || input.displayName?.trim() || input.name;
    const existingSessionId = input.attachExistingSession
      ? await this.findSessionId(input.name)
      : null;

    let sessionId: string;
    let windowId: string;
    let blockId: string;

    if (existingSessionId) {
      const out = await this.runRex(
        [
          'window',
          'new',
          '-s',
          existingSessionId,
          requestedWindowName,
          '-c',
          targetCwd,
          '--focus=false',
          ...envArgs,
          '--json',
        ],
        { autostart: true },
      );
      const parsed = parseJsonSafe<{
        readonly session_id?: string;
        readonly window_id?: string;
        readonly block_ids?: readonly string[];
      }>(out);
      sessionId = parsed?.session_id ?? existingSessionId;
      windowId = parsed?.window_id ?? '';
      blockId = parsed?.block_ids?.[0] ?? '';
    } else {
      const out = await this.runRex(
        [
          'new',
          input.name,
          '--window',
          requestedWindowName,
          '-c',
          targetCwd,
          ...envArgs,
          '--json',
        ],
        { autostart: true },
      );
      const parsed = parseJsonSafe<{
        readonly session_id?: string;
        readonly initial_windows?: ReadonlyArray<{
          readonly window_id?: string;
          readonly block_ids?: readonly string[];
        }>;
      }>(out);
      sessionId = parsed?.session_id ?? '';
      windowId = parsed?.initial_windows?.[0]?.window_id ?? '';
      blockId = parsed?.initial_windows?.[0]?.block_ids?.[0] ?? '';
    }

    if (!sessionId || !blockId) {
      throw new AppError('REX_ERROR', 'Unexpected Rex creation output (missing session or block ID)');
    }

    const createdAtMs = Date.now();
    this.blockToSession.set(blockId, sessionId);
    if (windowId) {
      this.windowToSession.set(windowId, sessionId);
    }

    this.metaStore.upsert(
      blockId,
      {
        managed: true,
        agentKind: input.agentKind,
        hubSessionId: options.hubSessionId,
        recordId: options.recordId ?? input.recordId,
        createdAtMs,
      },
      createdAtMs,
    );

    const launchCmd = options.shellOnly ? null : resolvePresetCommand(input.agentKind, input.command);
    if (launchCmd) {
      await delay(150);
      await this.sendInput(blockId, launchCmd, true, sessionId);
    }

    return {
      tmuxSessionId: sessionId,
      tmuxName: input.name,
      windowId: windowId || blockId,
      windowIndex: 0,
      windowName: requestedWindowName,
      paneId: blockId,
      cwd: targetCwd,
      worktreePath,
    };
  }

  public async adoptSession(target: string, managed: boolean, agentKind?: AgentKind): Promise<void> {
    if (target.startsWith('block:')) {
      this.metaStore.upsert(target, { managed, agentKind });
      return;
    }
    // Session-level adopt: mark all terminal blocks belonging to that session.
    const blockLsOut = await this.runRex(['block', 'ls', '-s', target, '--json'], {
      allowMissingTarget: true,
    });
    const blockLs = parseJsonSafe<{ readonly blocks?: readonly RexBlockSummary[] }>(blockLsOut);
    for (const block of blockLs?.blocks ?? []) {
      if (!block.creator_name || block.creator_name === TERMINAL_CREATOR) {
        this.metaStore.upsert(block.block_id, { managed, agentKind });
      }
    }
  }

  public async focusUnit(sessionId: string, paneId: string): Promise<void> {
    await this.runRex(['focus', '-s', sessionId, paneId], {
      allowNoServer: true,
      allowMissingTarget: true,
    });
  }

  public async renameSession(target: string, newName: string): Promise<void> {
    await this.runRex(['session', 'rename', target, newName]);
  }

  public async killWindow(windowId: string, paneId?: string, sessionId?: string): Promise<void> {
    const targetBlock = paneId?.startsWith('block:') ? paneId : windowId.startsWith('block:') ? windowId : null;
    if (targetBlock) {
      const sid = sessionId ?? this.blockToSession.get(targetBlock);
      const args = sid ? ['block', 'close', '-s', sid, targetBlock] : ['block', 'close', targetBlock];
      await this.runRex(args, { allowNoServer: true, allowMissingTarget: true });
      this.metaStore.delete(targetBlock);
      this.blockToSession.delete(targetBlock);
      return;
    }
    const sid = sessionId ?? this.windowToSession.get(windowId);
    const args = sid ? ['window', 'close', '-s', sid, windowId] : ['window', 'close', windowId];
    await this.runRex(args, { allowNoServer: true, allowMissingTarget: true });
  }

  public async killSession(target: string): Promise<void> {
    await this.runRex(['kill', target], { allowNoServer: true, allowMissingTarget: true });
  }

  public async sendInput(
    target: string,
    text: string,
    submit = true,
    sessionId?: string,
  ): Promise<void> {
    const normalized = text.replace(/\r\n/g, '\n');
    const sid = sessionId ?? this.blockToSession.get(target);
    const targetArgs = sid ? ['-s', sid, '-b', target] : ['-b', target];
    const useBracketedPaste =
      normalized.includes('\n') ||
      normalized.length > PASTE_THRESHOLD ||
      NON_ASCII_PRINTABLE_RE.test(normalized);
    const payload = useBracketedPaste ? `\x1b[200~${normalized}\x1b[201~` : normalized;

    await this.runRex(['send', ...targetArgs], { stdin: payload });
    if (submit) {
      await delay(SUBMIT_SETTLE_MS);
      await this.runRex(['send-key', ...targetArgs, 'enter']);
    }
  }

  public async sendRawBytes(target: string, text: string, sessionId?: string): Promise<void> {
    const sid = sessionId ?? this.blockToSession.get(target);
    const targetArgs = sid ? ['-s', sid, '-b', target] : ['-b', target];
    await this.runRex(['send', ...targetArgs], { stdin: text });
  }

  public async sendKey(target: string, key: string, sessionId?: string): Promise<void> {
    const sid = sessionId ?? this.blockToSession.get(target);
    const targetArgs = sid ? ['-s', sid, '-b', target] : ['-b', target];
    await this.runRex(['send-key', ...targetArgs, mapRexKeyName(key)]);
  }

  public async resizeBlock(
    target: string,
    cols: number,
    rows: number,
    sessionId?: string,
  ): Promise<void> {
    const sid = sessionId ?? this.blockToSession.get(target);
    const targetArgs = sid ? ['-s', sid, '-b', target] : ['-b', target];
    await this.runRex(
      ['block', 'call', ...targetArgs, 'resize', JSON.stringify({ cols, rows })],
      { allowNoServer: true, allowMissingTarget: true },
    );
  }

  public async capturePane(
    target: string,
    lines = 40,
    sessionId?: string,
    format: 'plain' | 'vt' = 'plain',
  ): Promise<string> {
    const clamped = Math.max(10, Math.min(500, Math.floor(lines)));
    const sid = sessionId ?? this.blockToSession.get(target);
    const targetArgs = sid ? ['-s', sid, '-b', target] : ['-b', target];
    const formatArgs = format === 'vt' ? ['--format=vt'] : [];
    const out = await this.runRex(['capture', ...targetArgs, '--trim', ...formatArgs], {
      allowNoServer: true,
      allowMissingTarget: true,
    });
    if (!out) {
      return '';
    }
    const split = out.split('\n');
    return split.length > clamped ? split.slice(-clamped).join('\n') : out;
  }

  /**
   * Streams real-time server & block events via `rex events --json` so Matrix
   * reacts in ~200ms instead of waiting for periodic polling.
   */
  public subscribeEvents(onEvent: () => void): () => void {
    if (!this.rexBin || this.execRunner) {
      return () => undefined;
    }

    let disposed = false;
    let child: ChildProcess | null = null;
    let debounceTimer: NodeJS.Timeout | null = null;
    let reconnectTimer: NodeJS.Timeout | null = null;
    let backoffMs = EVENTS_RECONNECT_BASE_MS;

    const trigger = (): void => {
      if (disposed || debounceTimer) {
        return;
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!disposed) {
          onEvent();
        }
      }, EVENTS_DEBOUNCE_MS);
    };

    const connect = (): void => {
      if (disposed || !this.rexBin) {
        return;
      }
      const args = [...this.getGlobalArgs(false), 'events', '--json'];
      child = spawn(this.rexBin, args, { stdio: ['ignore', 'pipe', 'ignore'] });

      child.stdout?.on('data', (chunk: Buffer) => {
        backoffMs = EVENTS_RECONNECT_BASE_MS;
        const text = chunk.toString('utf8');
        if (text.trim().length > 0) {
          trigger();
        }
      });

      const scheduleReconnect = (): void => {
        child = null;
        if (disposed) {
          return;
        }
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, backoffMs);
        reconnectTimer.unref?.();
        backoffMs = Math.min(EVENTS_RECONNECT_MAX_MS, backoffMs * 2);
      };

      child.on('error', scheduleReconnect);
      child.on('close', scheduleReconnect);
    };

    connect();

    return () => {
      disposed = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (child) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Process already exited
        }
        child = null;
      }
    };
  }
}
