import type { AgentKind, StatusSignal, TimelineItem, TokenUsage } from '@agent-hub/shared';
import type { DiscoveredPane } from '../tmux/driver.js';
import type { ProcessInfo } from './proc-tree.js';

export interface AdapterPollResult {
  readonly matched: boolean;
  readonly agentKind: AgentKind;
  readonly externalSessionId: string | null;
  readonly title: string | null;
  readonly permissionMode?: string;
  readonly approvalPolicy?: string;
  readonly sandboxPolicy?: string;
  readonly agentProfile?: string;
  readonly agentArgs?: readonly string[];
  readonly usage: TokenUsage | null;
  readonly newItems: readonly TimelineItem[];
  readonly statusSignals: readonly StatusSignal[];
  readonly lastSnippet?: string;
}

export interface AgentAdapter {
  readonly kind: AgentKind;
  poll(
    sessionId: string,
    pane: DiscoveredPane,
    descendants: readonly ProcessInfo[],
  ): Promise<AdapterPollResult>;
  getTimeline(sessionId: string, limit?: number): readonly TimelineItem[];
  forget(sessionId: string): void;
}
