import type { AgentKind, CreateSessionInput, SessionBackendKind } from '@agent-hub/shared';
import type { CreatedTmuxWindow, DiscoveredPane } from '../tmux/driver.js';
import { isRexId, type RexDriver } from './rex-driver.js';
import type {
  AttachTerminalStreamOptions,
  BackendCapabilities,
  CreateUnitOptions,
  SessionBackendDriver,
  TerminalStreamDriver,
} from './types.js';

/**
 * Runs both `tmux` and `Rex` backends simultaneously on the same machine,
 * routing every operation by native ID prefix (`session:`/`window:`/`block:` →
 * Rex; `$`/`@`/`%` → tmux) so users can seamlessly manage both side by side.
 */
export class CompositeBackendDriver implements SessionBackendDriver {
  public readonly kind = 'composite' as const;
  public readonly capabilities: BackendCapabilities;

  private readonly primary: SessionBackendDriver;
  private readonly rex: RexDriver;
  private readonly tmux: SessionBackendDriver;

  public constructor(options: {
    readonly tmux: SessionBackendDriver;
    readonly rex: RexDriver;
    readonly primary?: 'tmux' | 'rex';
  }) {
    this.tmux = options.tmux;
    this.rex = options.rex;
    this.primary = options.primary === 'rex' ? options.rex : options.tmux;
    this.capabilities = {
      interactivePty: this.primary.capabilities.interactivePty,
      unitGranularity: this.primary.capabilities.unitGranularity,
      nativeEvents: true,
      nativeProcessState: true,
      nativeResumeRecords: true,
      nativeFocus: true,
    };
  }

  public getAvailableBackends(): readonly SessionBackendKind[] {
    return ['rex', 'tmux'];
  }

  public async getVersion(): Promise<string | null> {
    const [tmuxVer, rexVer] = await Promise.all([
      this.tmux.getVersion().catch(() => null),
      this.rex.getVersion().catch(() => null),
    ]);
    const parts = [tmuxVer, rexVer].filter((v): v is string => Boolean(v));
    return parts.length > 0 ? parts.join(' + ') : null;
  }

  public async listPanes(): Promise<DiscoveredPane[]> {
    const [tmuxPanes, rexPanes] = await Promise.all([
      this.tmux.listPanes().catch(() => [] as DiscoveredPane[]),
      this.rex.listPanes().catch(() => [] as DiscoveredPane[]),
    ]);
    return [...rexPanes, ...tmuxPanes];
  }

  public async hasSession(target: string): Promise<boolean> {
    if (isRexId(target)) {
      return this.rex.hasSession(target);
    }
    if (target.startsWith('$')) {
      return this.tmux.hasSession(target);
    }
    return (await this.primary.hasSession(target)) || (await this.otherDriver().hasSession(target));
  }

  public async createOrAttachWindow(
    input: CreateSessionInput,
    options?: CreateUnitOptions,
  ): Promise<CreatedTmuxWindow> {
    if (input.backend === 'rex') {
      return this.rex.createOrAttachWindow(input, options);
    }
    if (input.backend === 'tmux') {
      return this.tmux.createOrAttachWindow(input, options);
    }
    if (input.attachExistingSession) {
      if (await this.rex.hasSession(input.name)) {
        return this.rex.createOrAttachWindow(input, options);
      }
      if (await this.tmux.hasSession(input.name)) {
        return this.tmux.createOrAttachWindow(input, options);
      }
    }
    return this.primary.createOrAttachWindow(input, options);
  }

  public async adoptSession(target: string, managed: boolean, agentKind?: AgentKind): Promise<void> {
    return this.routeById(target).adoptSession(target, managed, agentKind);
  }

  public async focusUnit(sessionId: string, paneId: string): Promise<void> {
    if (isRexId(sessionId) || isRexId(paneId)) {
      await this.rex.focusUnit(sessionId, paneId);
    }
  }

  public async renameSession(target: string, newName: string): Promise<void> {
    return this.routeById(target).renameSession(target, newName);
  }

  public async killWindow(windowId: string, paneId?: string, sessionId?: string): Promise<void> {
    const driver = this.routeById(paneId ?? windowId ?? sessionId ?? '');
    return driver.killWindow(windowId, paneId, sessionId);
  }

  public async killSession(target: string): Promise<void> {
    return this.routeById(target).killSession(target);
  }

  public async sendInput(
    target: string,
    text: string,
    submit = true,
    sessionId?: string,
  ): Promise<void> {
    return this.routeById(target, sessionId).sendInput(target, text, submit, sessionId);
  }

  public async sendKey(target: string, key: string, sessionId?: string): Promise<void> {
    return this.routeById(target, sessionId).sendKey(target, key, sessionId);
  }

  public async capturePane(target: string, lines = 40, sessionId?: string): Promise<string> {
    return this.routeById(target, sessionId).capturePane(target, lines, sessionId);
  }

  public subscribeEvents(onEvent: () => void): () => void {
    const unsubRex = this.rex.subscribeEvents(onEvent);
    const unsubTmux = this.tmux.subscribeEvents?.(onEvent);
    return () => {
      unsubRex();
      unsubTmux?.();
    };
  }

  private routeById(id: string, fallbackSessionId?: string): SessionBackendDriver {
    if (isRexId(id) || isRexId(fallbackSessionId)) {
      return this.rex;
    }
    return this.tmux;
  }

  private otherDriver(): SessionBackendDriver {
    return this.primary === this.rex ? this.tmux : this.rex;
  }
}

export class CompositeStreamDriver implements TerminalStreamDriver {
  private readonly tmuxStream: TerminalStreamDriver;
  private readonly rexStream: TerminalStreamDriver;
  private readonly owners = new Map<number, TerminalStreamDriver>();

  public constructor(tmuxStream: TerminalStreamDriver, rexStream: TerminalStreamDriver) {
    this.tmuxStream = tmuxStream;
    this.rexStream = rexStream;
  }

  public attach(options: AttachTerminalStreamOptions): void {
    this.close(options.streamId);
    const useRex =
      options.backend === 'rex' ||
      isRexId(options.paneId) ||
      isRexId(options.tmuxSessionId) ||
      isRexId(options.tmuxWindowId);
    const owner = useRex ? this.rexStream : this.tmuxStream;
    this.owners.set(options.streamId, owner);
    owner.attach({
      ...options,
      onClose: (reason) => {
        this.owners.delete(options.streamId);
        options.onClose(reason);
      },
    });
  }

  public write(streamId: number, data: Uint8Array): void {
    this.owners.get(streamId)?.write(streamId, data);
  }

  public resize(streamId: number, cols: number, rows: number): void {
    this.owners.get(streamId)?.resize(streamId, cols, rows);
  }

  public close(streamId: number): void {
    const owner = this.owners.get(streamId);
    this.owners.delete(streamId);
    owner?.close(streamId);
  }

  public closeAll(): void {
    this.owners.clear();
    this.tmuxStream.closeAll();
    this.rexStream.closeAll();
  }

  public activeCount(): number {
    return this.tmuxStream.activeCount() + this.rexStream.activeCount();
  }
}
