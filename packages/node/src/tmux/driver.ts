import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AgentKind, CreateSessionInput } from '@agent-hub/shared';
import { AppError } from '@agent-hub/shared';

const execFileAsync = promisify(execFile);

const FIELD_SEP = '\x1f';
const PASTE_THRESHOLD = 240;
const PASTE_SUBMIT_SETTLE_MS = 200;
const ASCII_SUBMIT_SETTLE_MS = 40;
const NON_ASCII_PRINTABLE_RE = /[^\x20-\x7e]/;
const PANE_READY_TIMEOUT_MS = 5_000;
const PANE_READY_POLL_MS = 60;
const PANE_READY_STABLE_MS = 120;

const LIST_PANES_FORMAT = [
  '#{session_id}',
  '#{session_name}',
  '#{session_created}',
  '#{pane_id}',
  '#{pane_pid}',
  '#{pane_current_path}',
  '#{pane_current_command}',
  '#{pane_active}',
  '#{pane_dead}',
  '#{@agent_hub_managed}',
  '#{@agent_hub_kind}',
  '#{@agent_hub_id}',
  '#{window_id}',
  '#{window_index}',
  '#{window_name}',
  '#{window_active}',
  '#{pane_title}',
  '#{@agent_hub_record_id}',
  '#{@agent_hub_created_at}',
].join(FIELD_SEP);

export interface DiscoveredPane {
  readonly tmuxSessionId: string;
  readonly tmuxName: string;
  readonly sessionCreatedSec: number;
  readonly paneId: string;
  readonly panePid: number;
  readonly cwd: string;
  readonly currentCommand: string;
  readonly active: boolean;
  readonly paneDead: boolean;
  readonly managed: boolean;
  readonly agentKindHint: AgentKind | null;
  readonly hubSessionIdHint: string | null;
  readonly windowId: string;
  readonly windowIndex: number;
  readonly windowName: string;
  readonly windowActive: boolean;
  readonly paneTitle: string;
  readonly recordIdHint: string | null;
  readonly windowCreatedAtMs?: number | null;
}

export interface CreatedTmuxWindow {
  readonly tmuxSessionId: string;
  readonly tmuxName: string;
  readonly windowId: string;
  readonly windowIndex: number;
  readonly windowName: string;
  readonly paneId: string;
  readonly cwd: string;
  readonly worktreePath?: string;
}

export interface TmuxDriverOptions {
  readonly socketName?: string;
  readonly tmuxBin?: string;
}

export class TmuxDriver {
  private readonly socketName?: string;
  private readonly tmuxBin: string;

  public constructor(options: TmuxDriverOptions = {}) {
    this.socketName = options.socketName;
    this.tmuxBin = options.tmuxBin ?? 'tmux';
  }

  public getSocketArgs(): string[] {
    return this.socketName ? ['-L', this.socketName] : [];
  }

  private async runTmux(
    args: readonly string[],
    options: { readonly allowNoServer?: boolean; readonly allowMissingTarget?: boolean } = {},
  ): Promise<string> {
    const fullArgs = [...this.getSocketArgs(), ...args];
    try {
      const { stdout } = await execFileAsync(this.tmuxBin, fullArgs, {
        maxBuffer: 8 * 1024 * 1024,
      });
      return stdout;
    } catch (error: unknown) {
      const stderr = getStderr(error);
      if (options.allowNoServer && isNoServerError(stderr)) {
        return '';
      }
      if (options.allowMissingTarget && isTargetMissingError(stderr)) {
        return '';
      }
      throw new AppError('TMUX_ERROR', `tmux ${args[0] ?? ''} failed: ${stderr || String(error)}`);
    }
  }

  private runTmuxWithStdin(args: readonly string[], input: string): Promise<void> {
    const fullArgs = [...this.getSocketArgs(), ...args];
    return new Promise((resolve, reject) => {
      const child = spawn(this.tmuxBin, fullArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        reject(new AppError('TMUX_ERROR', `tmux spawn failed: ${err.message}`));
      });
      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new AppError('TMUX_ERROR', `tmux ${args[0] ?? ''} exited ${String(code)}: ${stderr.trim()}`));
        }
      });
      child.stdin.end(input, 'utf8');
    });
  }

  public async getVersion(): Promise<string | null> {
    try {
      const out = await this.runTmux(['-V']);
      return out.trim();
    } catch {
      return null;
    }
  }

  public async listPanes(): Promise<DiscoveredPane[]> {
    const out = await this.runTmux(['list-panes', '-a', '-F', LIST_PANES_FORMAT], {
      allowNoServer: true,
    });
    return parseListPanesOutput(out);
  }

  public async hasSession(target: string): Promise<boolean> {
    try {
      await this.runTmux(['has-session', '-t', target]);
      return true;
    } catch {
      return false;
    }
  }

  public async createSession(
    input: CreateSessionInput,
    options: {
      readonly env?: Record<string, string>;
      readonly hubSessionId?: string;
      readonly recordId?: string;
      readonly shellOnly?: boolean;
    } = {},
  ): Promise<CreatedTmuxWindow> {
    return this.createOrAttachWindow(input, options);
  }

  public async createOrAttachWindow(
    input: CreateSessionInput,
    options: {
      readonly env?: Record<string, string>;
      readonly hubSessionId?: string;
      readonly recordId?: string;
      readonly shellOnly?: boolean;
    } = {},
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

    const createFmt = [
      '#{session_id}',
      '#{session_name}',
      '#{window_id}',
      '#{window_index}',
      '#{window_name}',
      '#{pane_id}',
    ].join(FIELD_SEP);

    const attachExisting = Boolean(input.attachExistingSession) && (await this.hasSession(input.name));
    const args: string[] = attachExisting
      ? ['new-window', '-d', '-P', '-F', createFmt, '-t', input.name, '-c', targetCwd]
      : ['new-session', '-d', '-P', '-F', createFmt, '-s', input.name, '-c', targetCwd];

    const requestedWindowName = input.windowName?.trim();
    if (requestedWindowName) {
      args.push('-n', requestedWindowName);
    }

    if (options.env) {
      for (const [key, val] of Object.entries(options.env)) {
        args.push('-e', `${key}=${val}`);
      }
    }

    const createdOut = await this.runTmux(args);
    const [tmuxSessionId, tmuxName, windowId, windowIndexRaw, windowName, paneId] = createdOut
      .trim()
      .split(FIELD_SEP);
    if (!tmuxSessionId || !tmuxName || !windowId || !paneId) {
      throw new AppError('TMUX_ERROR', `Unexpected tmux creation output: ${createdOut}`);
    }

    await this.runTmux(['set-option', '-t', tmuxSessionId, 'window-size', 'latest']);
    await this.runTmux(['set-window-option', '-t', windowId, 'aggressive-resize', 'on']);
    await this.runTmux(['set-window-option', '-t', windowId, '@agent_hub_managed', '1']);
    await this.runTmux(['set-window-option', '-t', windowId, '@agent_hub_kind', input.agentKind]);
    await this.runTmux([
      'set-window-option',
      '-t',
      windowId,
      '@agent_hub_created_at',
      String(Date.now()),
    ]);
    if (options.hubSessionId) {
      await this.runTmux(['set-window-option', '-t', windowId, '@agent_hub_id', options.hubSessionId]);
    }
    const effectiveRecordId = options.recordId ?? input.recordId;
    if (effectiveRecordId) {
      await this.runTmux([
        'set-window-option',
        '-t',
        windowId,
        '@agent_hub_record_id',
        effectiveRecordId,
      ]);
    }

    const launchCmd = options.shellOnly ? null : resolvePresetCommand(input.agentKind, input.command);
    if (launchCmd) {
      // Wait for the fresh shell's prompt to settle before typing, otherwise slow
      // rc files (nvm/oh-my-zsh) can wipe the launch command before it executes.
      await this.waitForPaneReady(paneId);
      await this.sendInput(paneId, launchCmd, true);
    }

    return {
      tmuxSessionId,
      tmuxName,
      windowId,
      windowIndex: Number.parseInt(windowIndexRaw ?? '0', 10) || 0,
      windowName: windowName || requestedWindowName || tmuxName,
      paneId,
      cwd: targetCwd,
      worktreePath,
    };
  }

  public async adoptSession(target: string, managed: boolean, agentKind?: AgentKind): Promise<void> {
    const isWindowTarget = target.startsWith('@');
    const setCmd = isWindowTarget ? 'set-window-option' : 'set-option';
    await this.runTmux([setCmd, '-t', target, '@agent_hub_managed', managed ? '1' : '0']);
    if (agentKind) {
      await this.runTmux([setCmd, '-t', target, '@agent_hub_kind', agentKind]);
    }
    if (managed && !isWindowTarget) {
      await this.runTmux(['set-option', '-t', target, 'window-size', 'latest']);
    }
  }

  private async waitForPaneReady(paneId: string): Promise<void> {
    const deadline = Date.now() + PANE_READY_TIMEOUT_MS;
    let lastOutput: string | null = null;
    let stableSince = 0;
    while (Date.now() < deadline) {
      let output = '';
      try {
        output = (await this.capturePane(paneId, 5)).trim();
      } catch {
        // Pane may still be initializing; keep polling until timeout.
      }
      if (output.length > 0 && output === lastOutput) {
        if (Date.now() - stableSince >= PANE_READY_STABLE_MS) {
          return;
        }
      } else {
        lastOutput = output;
        stableSince = Date.now();
      }
      await delay(PANE_READY_POLL_MS);
    }
  }

  public async selectWindow(windowId: string): Promise<void> {
    await this.runTmux(['select-window', '-t', windowId], {
      allowNoServer: true,
      allowMissingTarget: true,
    });
  }

  public async renameSession(target: string, newName: string): Promise<void> {
    await this.runTmux(['rename-session', '-t', target, newName]);
  }

  public async killWindow(windowId: string): Promise<void> {
    await this.runTmux(['kill-window', '-t', windowId], {
      allowNoServer: true,
      allowMissingTarget: true,
    });
  }

  public async killSession(target: string): Promise<void> {
    await this.runTmux(['kill-session', '-t', target], {
      allowNoServer: true,
      allowMissingTarget: true,
    });
  }

  public async sendInput(target: string, text: string, submit = true): Promise<void> {
    const normalized = text.replace(/\r\n/g, '\n');
    // Use bracketed paste for multiline, long, or non-ASCII/CJK text so TUI
    // prompts (e.g. Codex Ratatui) receive text atomically and don't drop Enter.
    const usePaste =
      normalized.includes('\n') ||
      normalized.length > PASTE_THRESHOLD ||
      NON_ASCII_PRINTABLE_RE.test(normalized);

    if (usePaste) {
      const bufName = `ahub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await this.runTmuxWithStdin(['load-buffer', '-b', bufName, '-'], normalized);
      await this.runTmux(['paste-buffer', '-p', '-d', '-b', bufName, '-t', target]);
      if (submit) {
        await delay(PASTE_SUBMIT_SETTLE_MS);
        await this.runTmux(['send-keys', '-t', target, 'Enter']);
      }
      return;
    }

    await this.runTmux(['send-keys', '-t', target, '-l', '--', normalized]);
    if (submit) {
      await delay(ASCII_SUBMIT_SETTLE_MS);
      await this.runTmux(['send-keys', '-t', target, 'Enter']);
    }
  }

  public async sendKey(target: string, key: string): Promise<void> {
    await this.runTmux(['send-keys', '-t', target, key]);
  }

  public async capturePane(target: string, lines = 40): Promise<string> {
    const clamped = Math.max(10, Math.min(500, Math.floor(lines)));
    return this.runTmux(['capture-pane', '-p', '-t', target, '-S', `-${clamped}`], {
      allowNoServer: true,
      allowMissingTarget: true,
    });
  }
}

export function parseListPanesOutput(stdout: string): DiscoveredPane[] {
  const panes: DiscoveredPane[] = [];
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trimEnd();
    if (!line) {
      continue;
    }
    const parts = line.split(FIELD_SEP);
    if (parts.length < 9) {
      continue;
    }
    const kindHint = parts[10];
    const validKind: AgentKind | null =
      kindHint === 'claude' ||
      kindHint === 'dsh' ||
      kindHint === 'codex' ||
      kindHint === 'generic' ||
      kindHint === 'daemon'
        ? kindHint
        : null;

    panes.push({
      tmuxSessionId: parts[0] ?? '',
      tmuxName: parts[1] ?? '',
      sessionCreatedSec: Number.parseInt(parts[2] ?? '0', 10) || 0,
      paneId: parts[3] ?? '',
      panePid: Number.parseInt(parts[4] ?? '0', 10) || 0,
      cwd: parts[5] ?? '',
      currentCommand: parts[6] ?? '',
      active: parts[7] === '1',
      paneDead: parts[8] === '1',
      managed: parts[9] === '1',
      agentKindHint: validKind,
      hubSessionIdHint: parts[11] ? parts[11] : null,
      windowId: parts[12] ?? '',
      windowIndex: Number.parseInt(parts[13] ?? '0', 10) || 0,
      windowName: parts[14] || parts[1] || '',
      windowActive: parts[15] !== undefined ? parts[15] === '1' : parts[7] === '1',
      paneTitle: parts[16] ?? '',
      recordIdHint: parts[17] ? parts[17] : null,
      windowCreatedAtMs: parts[18] ? Number.parseInt(parts[18], 10) || null : null,
    });
  }
  return panes;
}

export function resolvePresetCommand(agentKind: AgentKind, customCommand?: string): string | null {
  if (customCommand && customCommand.trim().length > 0) {
    return customCommand.trim();
  }
  switch (agentKind) {
    case 'claude':
      return 'claude';
    case 'dsh':
      return 'dsh --profile tui';
    case 'codex':
      return 'codex';
    case 'generic':
    case 'daemon':
      return null;
  }
}

async function createGitWorktree(
  repoDir: string,
  worktree: { readonly branch: string; readonly baseRef?: string; readonly directory?: string },
): Promise<string> {
  let repoRoot: string;
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoDir, 'rev-parse', '--show-toplevel']);
    repoRoot = stdout.trim();
  } catch {
    throw new AppError('BAD_REQUEST', `Not a git repository: ${repoDir}`);
  }

  const sanitizedSlug = worktree.branch.replace(/[^A-Za-z0-9._-]/g, '-');
  const destDir = worktree.directory
    ? path.resolve(repoDir, worktree.directory)
    : path.join(path.dirname(repoRoot), `${path.basename(repoRoot)}-wt-${sanitizedSlug}`);

  const args = ['-C', repoRoot, 'worktree', 'add', '-b', worktree.branch, destDir];
  if (worktree.baseRef) {
    args.push(worktree.baseRef);
  }
  try {
    await execFileAsync('git', args);
  } catch (error: unknown) {
    throw new AppError('BAD_REQUEST', `git worktree add failed: ${getStderr(error) || String(error)}`);
  }
  return destDir;
}

function isNoServerError(stderr: string): boolean {
  return (
    stderr.includes('no server running') ||
    stderr.includes('No such file or directory') ||
    stderr.includes('failed to connect to server')
  );
}

export function isTargetMissingError(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return (
    isNoServerError(stderr) ||
    lower.includes("can't find pane") ||
    lower.includes("can't find session") ||
    lower.includes("can't find window") ||
    lower.includes('session not found') ||
    lower.includes('pane not found')
  );
}

function getStderr(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'stderr' in error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    return typeof stderr === 'string' ? stderr.trim() : '';
  }
  return '';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
