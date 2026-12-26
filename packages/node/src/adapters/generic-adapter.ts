import crypto from 'node:crypto';
import type { StatusSignal, TimelineItem } from '@agent-hub/shared';
import type { SessionBackendDriver } from '../backend/types.js';
import type { DiscoveredPane } from '../tmux/driver.js';
import type { ProcessInfo } from './proc-tree.js';
import type { AdapterPollResult, AgentAdapter } from './types.js';

const IDLE_THRESHOLD_MS = 3500;
const ANSI_REGEX =
  // eslint-disable-next-line no-control-regex
  /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g;

interface GenericPaneState {
  readonly lastHash: string;
  readonly lastChangedAt: number;
  readonly lastLines: readonly string[];
  readonly wasRunning: boolean;
}

export class GenericAdapter implements AgentAdapter {
  public readonly kind = 'generic' as const;
  private readonly backend: Pick<SessionBackendDriver, 'capturePane'>;
  private readonly states = new Map<string, GenericPaneState>();

  public constructor(backend: Pick<SessionBackendDriver, 'capturePane'>) {
    this.backend = backend;
  }

  public async poll(
    sessionId: string,
    pane: DiscoveredPane,
    _descendants: readonly ProcessInfo[],
  ): Promise<AdapterPollResult> {
    const now = Date.now();
    let raw: string;
    try {
      raw = await this.backend.capturePane(pane.paneId, 40, pane.tmuxSessionId);
    } catch {
      return {
        matched: true,
        agentKind: pane.agentKindHint === 'daemon' ? 'daemon' : 'generic',
        externalSessionId: null,
        title: null,
        usage: null,
        newItems: [],
        statusSignals: [],
      };
    }

    const clean = stripAnsi(raw);
    const nonEmptyLines = clean
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    const hash = crypto.createHash('sha1').update(clean).digest('hex');

    const prevState = this.states.get(sessionId);
    const signals: StatusSignal[] = [];

    if (!prevState) {
      this.states.set(sessionId, {
        lastHash: hash,
        lastChangedAt: now - IDLE_THRESHOLD_MS,
        lastLines: nonEmptyLines.slice(-20),
        wasRunning: false,
      });
    } else if (hash !== prevState.lastHash) {
      const startedRunning = !prevState.wasRunning;
      this.states.set(sessionId, {
        lastHash: hash,
        lastChangedAt: now,
        lastLines: nonEmptyLines.slice(-20),
        wasRunning: true,
      });
      if (startedRunning) {
        signals.push({ type: 'work_started', ts: now });
      }
    } else if (prevState.wasRunning && now - prevState.lastChangedAt >= IDLE_THRESHOLD_MS) {
      this.states.set(sessionId, {
        ...prevState,
        wasRunning: false,
      });
      signals.push({ type: 'work_finished', ts: now });
    }

    if (pane.paneDead) {
      signals.push({ type: 'session_presence', alive: true, paneDead: true, ts: now });
    }

    const lastLine = nonEmptyLines[nonEmptyLines.length - 1];
    return {
      matched: true,
      agentKind: pane.agentKindHint === 'daemon' ? 'daemon' : 'generic',
      externalSessionId: null,
      title: null,
      usage: null,
      newItems: [],
      statusSignals: signals,
      lastSnippet: lastLine ? lastLine.slice(0, 140) : undefined,
    };
  }

  public getTimeline(sessionId: string): readonly TimelineItem[] {
    const state = this.states.get(sessionId);
    if (!state || state.lastLines.length === 0) {
      return [];
    }
    return [
      {
        id: `generic:snapshot:${sessionId}`,
        ts: state.lastChangedAt,
        kind: 'system_notice',
        level: 'info',
        text: `Recent terminal output:\n${state.lastLines.join('\n')}`,
      },
    ];
  }

  public forget(sessionId: string): void {
    this.states.delete(sessionId);
  }
}

export function stripAnsi(input: string): string {
  return input.replace(ANSI_REGEX, '');
}
