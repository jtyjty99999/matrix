import fs from 'node:fs';
import path from 'node:path';
import {
  mergeTimelineItems,
  type StatusSignal,
  type TimelineItem,
} from '@agent-hub/shared';
import type { DiscoveredPane } from '../tmux/driver.js';
import { extractAgentCliOptions } from '../history/command-tracker.js';
import type { ProcessInfo } from './proc-tree.js';
import type { AdapterPollResult, AgentAdapter } from './types.js';
import {
  createInitialCodexTailState,
  extractCodexLastSnippet,
  parseCodexRolloutLine,
  resetCodexTailState,
  type CodexTailState,
} from './codex-parser.js';
import {
  locateLatestCodexRollout,
  normalizeCodexCwd,
  readCodexNewLines,
  resolveCodexHome,
  type LocatedCodexRollout,
} from './codex-rollout.js';
import { CodexTuiTracker } from './codex-tui-inspector.js';

export interface CodexAdapterOptions {
  readonly codexHome?: string;
  readonly capturePane?: (paneId: string, lines?: number) => Promise<string>;
}

const ROLLOUT_MTIME_SLACK_MS = 1_000;
const PENDING_INPUT_TTL_MS = 5 * 60_000;
const PENDING_INPUT_FUTURE_SKEW_MS = 250;
const TUI_CAPTURE_LINES = 80;
const CODEX_RESUME_THREAD_RE =
  /\bresume\b\s+['"]?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})['"]?/i;

export class CodexAdapter implements AgentAdapter {
  public readonly kind = 'codex' as const;
  private readonly codexHome: string;
  private readonly capturePane: CodexAdapterOptions['capturePane'];
  private readonly states = new Map<string, CodexTailState>();
  private readonly pendingInputs = new Map<string, number>();
  private readonly tuiTracker = new CodexTuiTracker();

  public constructor(options: CodexAdapterOptions = {}) {
    this.codexHome = resolveCodexHome(options.codexHome);
    this.capturePane = options.capturePane;
  }

  /** Records that a prompt submitted at `ts` is waiting for its rollout to appear. */
  public noteInput(sessionId: string, ts = Date.now()): void {
    this.pendingInputs.set(sessionId, ts);
  }

  /** Debounces re-detecting a TUI approval prompt right after Matrix approves/denies it. */
  public noteApprovalResolved(sessionId: string, requestId: string, ts = Date.now()): void {
    this.tuiTracker.noteApprovalResolved(sessionId, requestId, ts);
  }

  public async poll(
    sessionId: string,
    pane: DiscoveredPane,
    descendants: readonly ProcessInfo[],
  ): Promise<AdapterPollResult> {
    const looksLikeCodex =
      pane.agentKindHint === 'codex' || descendants.some((proc) => isCodexProcess(proc));

    if (!looksLikeCodex) {
      return {
        matched: false,
        agentKind: 'codex',
        externalSessionId: null,
        title: null,
        usage: null,
        newItems: [],
        statusSignals: [],
      };
    }

    const state = this.getOrCreateState(sessionId);
    this.syncRolloutBinding(sessionId, state, pane, descendants);

    const newItems: TimelineItem[] = [];
    const signals: StatusSignal[] = [];

    if (state.rolloutPath && fs.existsSync(state.rolloutPath)) {
      const lines = readCodexNewLines(state);
      for (const line of lines) {
        const parsed = parseCodexRolloutLine(line, state);
        if (parsed.items.length > 0) {
          newItems.push(...parsed.items);
        }
        if (parsed.signal) {
          signals.push(parsed.signal);
        }
      }
    }

    let capturedScreen: string | undefined;
    let activeApprovalSummary: string | undefined;

    if (this.capturePane) {
      try {
        capturedScreen = await this.capturePane(pane.paneId, TUI_CAPTURE_LINES);
      } catch {
        // Pane may have just exited; non-fatal.
      }
    }

    if (capturedScreen !== undefined) {
      const hasAssistantReply = newItems.some((item) => item.kind === 'assistant_text');
      const inspection = this.tuiTracker.inspect(
        sessionId,
        capturedScreen,
        hasAssistantReply,
        Date.now(),
      );
      if (inspection.items.length > 0) {
        newItems.push(...inspection.items);
      }
      if (inspection.signals.length > 0) {
        signals.push(...inspection.signals);
      }
      activeApprovalSummary = inspection.activeApprovalSummary;
    }

    if (newItems.length > 0) {
      state.items = mergeTimelineItems(state.items, newItems);
    }

    const cliOpts = extractAgentCliOptions('codex', descendants);

    return {
      matched: true,
      agentKind: 'codex',
      externalSessionId: state.externalSessionId,
      title: state.title,
      permissionMode: formatCodexPolicy(state.approvalPolicy, state.sandboxPolicy),
      approvalPolicy: state.approvalPolicy ?? undefined,
      sandboxPolicy: state.sandboxPolicy ?? undefined,
      agentProfile: cliOpts.agentProfile,
      agentArgs: cliOpts.agentArgs,
      usage: state.usage,
      newItems,
      statusSignals: signals,
      lastSnippet: activeApprovalSummary ?? extractCodexLastSnippet(state.items),
      capturedScreen,
    };
  }

  public getTimeline(sessionId: string, limit = 200): readonly TimelineItem[] {
    const state = this.states.get(sessionId);
    return state ? state.items.slice(-limit) : [];
  }

  public forget(sessionId: string): void {
    this.states.delete(sessionId);
    this.pendingInputs.delete(sessionId);
    this.tuiTracker.forget(sessionId);
  }

  private syncRolloutBinding(
    sessionId: string,
    state: CodexTailState,
    pane: DiscoveredPane,
    descendants: readonly ProcessInfo[],
  ): void {
    state.windowCreatedAtMs = pane.windowCreatedAtMs ?? 0;
    state.cwd = pane.cwd ? normalizeCodexCwd(pane.cwd) : null;
    this.trackCodexProcesses(state, descendants);

    if (state.rolloutPath && fs.existsSync(state.rolloutPath)) {
      this.pendingInputs.delete(sessionId);
      const compressedPath = resolveCompressedReplacement(state.rolloutPath);
      if (compressedPath) {
        resetCodexTailState(state, compressedPath, state.externalSessionId);
      }
      return;
    }

    const claimedPaths = new Set<string>();
    for (const [id, other] of this.states) {
      if (id !== sessionId && other.rolloutPath && fs.existsSync(other.rolloutPath)) {
        claimedPaths.add(other.rolloutPath);
      }
    }

    const resumeThreadId = extractCodexResumeThreadId(descendants);
    const preferredSessionId = resumeThreadId ?? state.externalSessionId;
    const windowFloorMs = rolloutFloorMs(state.windowCreatedAtMs);
    const minMtimeMs = preferredSessionId
      ? 0
      : Math.max(windowFloorMs, state.minRolloutMtimeMs);

    const located = locateLatestCodexRollout(this.codexHome, pane.cwd, {
      excludePaths: claimedPaths,
      preferredSessionId,
      minMtimeMs,
    });
    if (!located) {
      return;
    }
    if (!preferredSessionId && !this.isRolloutOwner(sessionId, located)) {
      return;
    }
    this.pendingInputs.delete(sessionId);
    resetCodexTailState(state, located.filePath, located.sessionId || null);
    if (!state.cliVersion && located.cliVersion) {
      state.cliVersion = located.cliVersion;
    }
  }

  /**
   * Decides which unbound session in the *same cwd* owns a newly created rollout.
   * Prefers the session with the most recent submitted input around the rollout's
   * mtime; otherwise falls back to the most recently created tmux window.
   */
  private isRolloutOwner(sessionId: string, located: LocatedCodexRollout): boolean {
    interface Candidate {
      readonly id: string;
      readonly windowCreatedAtMs: number;
      readonly pendingAt: number | null;
    }
    const targetCwd = normalizeCodexCwd(located.cwd);
    const candidates: Candidate[] = [];
    for (const [id, state] of this.states) {
      if (state.rolloutPath && fs.existsSync(state.rolloutPath)) {
        continue;
      }
      if (state.cwd && state.cwd !== targetCwd) {
        continue;
      }
      if (rolloutFloorMs(state.windowCreatedAtMs) > located.mtimeMs) {
        continue;
      }
      const pendingAt = this.pendingInputs.get(id);
      const isPendingRecent =
        pendingAt !== undefined &&
        pendingAt <= located.mtimeMs + PENDING_INPUT_FUTURE_SKEW_MS &&
        located.mtimeMs - pendingAt <= PENDING_INPUT_TTL_MS;
      candidates.push({
        id,
        windowCreatedAtMs: state.windowCreatedAtMs,
        pendingAt: isPendingRecent ? (pendingAt ?? null) : null,
      });
    }
    if (candidates.length === 0) {
      return true;
    }
    const pendingCandidates = candidates.filter((c) => c.pendingAt !== null);
    const pool = pendingCandidates.length > 0 ? pendingCandidates : candidates;
    let best = pool[0] as Candidate;
    for (const candidate of pool) {
      const candidateKey =
        pendingCandidates.length > 0
          ? (candidate.pendingAt ?? 0)
          : candidate.windowCreatedAtMs;
      const bestKey =
        pendingCandidates.length > 0 ? (best.pendingAt ?? 0) : best.windowCreatedAtMs;
      if (candidateKey > bestKey) {
        best = candidate;
      }
    }
    return best.id === sessionId;
  }

  private trackCodexProcesses(
    state: CodexTailState,
    descendants: readonly ProcessInfo[],
  ): void {
    const currentPids = [
      ...new Set(descendants.filter(isCodexProcess).map((proc) => proc.pid)),
    ].sort((a, b) => a - b);
    if (currentPids.length === 0) {
      return;
    }
    const processRestarted =
      state.codexPids.length > 0 &&
      !currentPids.some((pid) => state.codexPids.includes(pid));
    state.codexPids = currentPids;
    if (processRestarted) {
      resetCodexTailState(state, null, null);
      state.minRolloutMtimeMs = Math.max(0, Date.now() - ROLLOUT_MTIME_SLACK_MS);
    }
  }

  private getOrCreateState(sessionId: string): CodexTailState {
    let state = this.states.get(sessionId);
    if (!state) {
      state = createInitialCodexTailState();
      this.states.set(sessionId, state);
    }
    return state;
  }
}

export function extractCodexResumeThreadId(
  descendants: readonly ProcessInfo[],
): string | null {
  for (const proc of descendants) {
    if (!isCodexProcess(proc)) {
      continue;
    }
    const match = CODEX_RESUME_THREAD_RE.exec(proc.args ?? '');
    if (match?.[1]) {
      return match[1].toLowerCase();
    }
  }
  return null;
}

function rolloutFloorMs(windowCreatedAtMs: number): number {
  return windowCreatedAtMs > 0
    ? Math.max(0, windowCreatedAtMs - ROLLOUT_MTIME_SLACK_MS)
    : 0;
}

function resolveCompressedReplacement(rolloutPath: string): string | null {
  if (rolloutPath.endsWith('.zst')) {
    return null;
  }
  const compressedPath = `${rolloutPath}.zst`;
  try {
    if (!fs.existsSync(compressedPath)) {
      return null;
    }
    const plainStat = fs.statSync(rolloutPath);
    const compressedStat = fs.statSync(compressedPath);
    return compressedStat.mtimeMs > plainStat.mtimeMs ? compressedPath : null;
  } catch {
    return null;
  }
}

export function isCodexProcess(proc: ProcessInfo): boolean {
  const commBase = path.basename(proc.comm.replace(/^-/, '')).toLowerCase();
  if (commBase === 'codex' || commBase === 'codex.exe' || commBase.startsWith('codex-')) {
    return true;
  }
  const args = proc.args ?? '';
  if (!args) {
    return false;
  }
  if (/@openai\/codex\b/i.test(args)) {
    return true;
  }
  const tokens = args.trim().split(/\s+/);
  for (let i = 0; i < Math.min(tokens.length, 4); i += 1) {
    const token = tokens[i] ?? '';
    const base = path.basename(token).toLowerCase();
    if (base === 'codex' || base === 'codex.exe' || base === 'codex.js') {
      return true;
    }
  }
  return false;
}

export function formatCodexPolicy(
  approvalPolicy: string | null,
  sandboxPolicy: string | null,
): string | undefined {
  const parts: string[] = [];
  if (approvalPolicy) {
    parts.push(`approval=${approvalPolicy}`);
  }
  if (sandboxPolicy) {
    parts.push(`sandbox=${sandboxPolicy}`);
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}
