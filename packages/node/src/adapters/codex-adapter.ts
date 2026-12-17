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
  readCodexNewLines,
  resolveCodexHome,
} from './codex-rollout.js';

export interface CodexAdapterOptions {
  readonly codexHome?: string;
}

export class CodexAdapter implements AgentAdapter {
  public readonly kind = 'codex' as const;
  private readonly codexHome: string;
  private readonly states = new Map<string, CodexTailState>();

  public constructor(options: CodexAdapterOptions = {}) {
    this.codexHome = resolveCodexHome(options.codexHome);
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
    this.syncRolloutBinding(sessionId, state, pane.cwd);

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
      if (newItems.length > 0) {
        state.items = mergeTimelineItems(state.items, newItems);
      }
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
      lastSnippet: extractCodexLastSnippet(state.items),
    };
  }

  public getTimeline(sessionId: string, limit = 200): readonly TimelineItem[] {
    const state = this.states.get(sessionId);
    return state ? state.items.slice(-limit) : [];
  }

  public forget(sessionId: string): void {
    this.states.delete(sessionId);
  }

  private syncRolloutBinding(sessionId: string, state: CodexTailState, cwd: string): void {
    const claimedPaths = new Set<string>();
    for (const [id, other] of this.states) {
      if (id !== sessionId && other.rolloutPath) {
        claimedPaths.add(other.rolloutPath);
      }
    }
    const located = locateLatestCodexRollout(this.codexHome, cwd, {
      excludePaths: claimedPaths,
      preferredSessionId: state.externalSessionId,
    });
    if (!located) {
      return;
    }
    const currentExists = Boolean(state.rolloutPath && fs.existsSync(state.rolloutPath));
    const sameThreadCompressed =
      Boolean(state.externalSessionId) && located.sessionId === state.externalSessionId;
    const shouldBind =
      located.filePath !== state.rolloutPath &&
      (!state.rolloutPath || !currentExists || sameThreadCompressed);
    if (shouldBind) {
      resetCodexTailState(state, located.filePath, located.sessionId || null);
    }
    if (!state.cliVersion && located.cliVersion) {
      state.cliVersion = located.cliVersion;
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
