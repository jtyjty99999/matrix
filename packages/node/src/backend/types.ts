import type {
  AgentKind,
  CreateSessionInput,
  SessionBackendKind,
  TerminalMode,
} from '@agent-hub/shared';
import type { CreatedTmuxWindow, DiscoveredPane } from '../tmux/driver.js';

export type BackendMode = 'tmux' | 'rex' | 'auto' | 'all';

export interface BackendCapabilities {
  readonly interactivePty: TerminalMode;
  readonly unitGranularity: 'window' | 'block';
  readonly nativeEvents: boolean;
  readonly nativeProcessState: boolean;
  readonly nativeResumeRecords: boolean;
  readonly nativeFocus: boolean;
}

export interface CreateUnitOptions {
  readonly env?: Record<string, string>;
  readonly hubSessionId?: string;
  readonly recordId?: string;
  readonly shellOnly?: boolean;
}

/**
 * Backend-agnostic session container contract implemented by `TmuxDriver`,
 * `RexDriver`, and `CompositeBackendDriver`.
 *
 * Designed so each backend keeps its native model instead of forcing Rex into
 * tmux assumptions: tmux discovers window-level units, while Rex discovers
 * every tiled terminal block and enriches units with OSC 7501/7577 metadata
 * and push events (`rex events --json`).
 */
export interface SessionBackendDriver {
  readonly kind: SessionBackendKind | 'composite';
  readonly capabilities: BackendCapabilities;

  getAvailableBackends?(): readonly SessionBackendKind[];
  getVersion(): Promise<string | null>;
  listPanes(): Promise<DiscoveredPane[]>;
  hasSession(target: string): Promise<boolean>;
  createOrAttachWindow(
    input: CreateSessionInput,
    options?: CreateUnitOptions,
  ): Promise<CreatedTmuxWindow>;
  adoptSession(target: string, managed: boolean, agentKind?: AgentKind): Promise<void>;
  focusUnit?(sessionId: string, paneId: string): Promise<void>;
  selectWindow?(windowId: string): Promise<void>;
  renameSession(target: string, newName: string): Promise<void>;
  killWindow(windowId: string, paneId?: string, sessionId?: string): Promise<void>;
  killSession(target: string): Promise<void>;
  sendInput(target: string, text: string, submit?: boolean, sessionId?: string): Promise<void>;
  sendKey(target: string, key: string, sessionId?: string): Promise<void>;
  capturePane(target: string, lines?: number, sessionId?: string): Promise<string>;
  subscribeEvents?(onEvent: () => void): () => void;
}

export interface AttachTerminalStreamOptions {
  readonly streamId: number;
  readonly backend?: SessionBackendKind;
  readonly tmuxSessionId: string;
  readonly tmuxWindowId?: string;
  readonly paneId?: string;
  readonly cols: number;
  readonly rows: number;
  readonly onData: (chunk: Uint8Array) => void;
  readonly onClose: (reason: string) => void;
}

export interface TerminalStreamDriver {
  attach(options: AttachTerminalStreamOptions): void;
  write(streamId: number, data: Uint8Array): void;
  resize(streamId: number, cols: number, rows: number): void;
  close(streamId: number): void;
  closeAll(): void;
  activeCount(): number;
}
