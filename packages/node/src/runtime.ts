import crypto from 'node:crypto';
import os from 'node:os';
import {
  AppError,
  applyStatusSignal,
  BinaryFrameFlags,
  BinaryFrameKind,
  CreateSessionInputSchema,
  createInitialStatusState,
  mergeTimelineItems,
  redactSensitiveText,
  StreamOpenParamsSchema,
  type AgentKind,
  type BinaryFrameKindValue,
  type DiscoveredPort,
  type NodeEvent,
  type SessionBackendKind,
  type SessionSummary,
  type TimelineItem,
} from '@agent-hub/shared';
import type { z } from 'zod';
import { ClaudeAdapter } from './adapters/claude-adapter.js';
import { CodexAdapter } from './adapters/codex-adapter.js';
import { DshAdapter } from './adapters/dsh-adapter.js';
import { GenericAdapter } from './adapters/generic-adapter.js';
import { snapshotProcessTree, type ProcessInfo } from './adapters/proc-tree.js';
import type { AdapterPollResult } from './adapters/types.js';
import { resolveEffectiveAgentKind } from './adapters/types.js';
import { applyRexNativeProgramState, createNodeBackend } from './backend/factory.js';
import type {
  BackendMode,
  SessionBackendDriver,
  TerminalStreamDriver,
} from './backend/types.js';
import { routeAgentHookEvent, routeShellHookEvent } from './hooks/hook-router.js';
import { LocalHookServer } from './hooks/hook-server.js';
import { CommandTracker, readGitBranchFast } from './history/command-tracker.js';
import {
  discoverListeningPorts,
  LocalProxyForwarder,
  type StreamMetaPayload,
} from './preview/forwarder.js';
import type { PtyFactory } from './pty/manager.js';
import { dispatchNodeRpc, type TrackedSession } from './runtime-rpc.js';
import { resolvePresetCommand, type DiscoveredPane } from './tmux/driver.js';

export interface StreamCtrlPayload {
  readonly action: 'resize' | 'pause' | 'resume' | 'close';
  readonly cols?: number;
  readonly rows?: number;
  readonly code?: number;
  readonly reason?: string;
}

export interface NodeRuntimeSink {
  emitEvent(event: NodeEvent): void;
  sendStreamMeta(streamId: number, meta: StreamMetaPayload): void;
  sendStreamCtrl(streamId: number, ctrl: StreamCtrlPayload): void;
  sendBinaryFrame(
    kind: BinaryFrameKindValue,
    streamId: number,
    flags: number,
    payload: Uint8Array,
  ): void;
}

export interface NodeRuntimeOptions {
  readonly nodeId: string;
  readonly nodeName?: string;
  readonly hubUrl?: string;
  readonly backend?: BackendMode;
  readonly socketName?: string;
  readonly rexBin?: string;
  readonly rexServer?: string;
  readonly rexMetaPath?: string;
  readonly backendDriver?: SessionBackendDriver;
  readonly streamDriver?: TerminalStreamDriver;
  readonly claudeDir?: string;
  readonly dshHome?: string;
  readonly codexHome?: string;
  readonly browseRoots?: readonly string[];
  readonly pollIntervalMs?: number;
  readonly enableHookServer?: boolean;
  readonly ptyFactory?: PtyFactory;
}

export class NodeRuntime {
  public readonly nodeId: string;
  public readonly nodeName: string;
  private readonly hubUrl: string;
  private readonly backend: SessionBackendDriver;
  private readonly streamDriver: TerminalStreamDriver;
  private readonly claudeAdapter: ClaudeAdapter;
  private readonly dshAdapter: DshAdapter;
  private readonly codexAdapter: CodexAdapter;
  private readonly genericAdapter: GenericAdapter;
  private readonly commandTracker: CommandTracker;
  private readonly hookServer: LocalHookServer;
  private readonly browseRoots?: readonly string[];
  private readonly pollIntervalMs: number;
  private readonly enableHookServer: boolean;

  private readonly sessions = new Map<string, TrackedSession>();
  private readonly ptyStreams = new Set<number>();
  private discoveredPorts: DiscoveredPort[] = [];
  private readonly explicitAllowedPorts = new Set<number>();
  private sink: NodeRuntimeSink | null = null;
  private proxyForwarder: LocalProxyForwarder | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private unsubBackendEvents: (() => void) | null = null;
  private activePoll: Promise<void> | null = null;
  private hasEmittedInitialSnapshot = false;
  private stopped = false;

  public constructor(options: NodeRuntimeOptions) {
    this.nodeId = options.nodeId;
    this.nodeName = options.nodeName ?? os.hostname();
    this.hubUrl = options.hubUrl ?? '';

    const { backend, streamDriver } = createNodeBackend(options);
    this.backend = backend;
    this.streamDriver = streamDriver;
    this.claudeAdapter = new ClaudeAdapter({ claudeDir: options.claudeDir });
    this.dshAdapter = new DshAdapter({ dshHome: options.dshHome });
    this.codexAdapter = new CodexAdapter({
      codexHome: options.codexHome,
      capturePane: (paneId, lines) => this.backend.capturePane(paneId, lines),
    });
    this.genericAdapter = new GenericAdapter(this.backend);
    this.commandTracker = new CommandTracker();
    this.browseRoots = options.browseRoots;
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.enableHookServer = options.enableHookServer ?? true;
    const emit = (event: NodeEvent): void => {
      this.sink?.emitEvent(event);
    };
    this.hookServer = new LocalHookServer({
      onHook: (ev) => routeAgentHookEvent(this.sessions, ev, emit),
      onShellHook: (ev) => routeShellHookEvent(this.sessions, ev, emit),
      onCodexHook: (ev) => routeAgentHookEvent(this.sessions, ev, emit),
    });
  }

  public attachSink(sink: NodeRuntimeSink): void {
    this.sink = sink;
    this.proxyForwarder?.closeAll();
    this.proxyForwarder = new LocalProxyForwarder({
      onStreamMeta: (streamId, meta) => sink.sendStreamMeta(streamId, meta),
      onBinaryFrame: (kind, streamId, flags, payload) =>
        sink.sendBinaryFrame(kind, streamId, flags, payload),
      onStreamClosed: (streamId, reason) =>
        sink.sendStreamCtrl(streamId, { action: 'close', reason }),
    });
  }

  public async getTmuxVersion(): Promise<string | null> {
    return this.backend.getVersion();
  }

  public getAvailableBackends(): SessionBackendKind[] {
    if (this.backend.getAvailableBackends) {
      return [...this.backend.getAvailableBackends()];
    }
    return this.backend.kind === 'rex' ? ['rex'] : ['tmux'];
  }

  public async start(): Promise<void> {
    this.stopped = false;
    if (this.enableHookServer) {
      await this.hookServer.start(0);
    }
    await this.pollOnce(true);
    if (!this.stopped && this.backend.subscribeEvents && !this.unsubBackendEvents) {
      this.unsubBackendEvents = this.backend.subscribeEvents(() => {
        if (!this.stopped) {
          void this.pollOnce(false).catch(() => undefined);
        }
      });
    }
    if (!this.pollTimer && !this.stopped) {
      this.pollTimer = setInterval(() => {
        void this.pollOnce(false).catch((error: unknown) => {
          const msg = error instanceof Error ? error.message : String(error);
          process.stderr.write(`[agent-node:${this.nodeId}] background poll failed: ${msg}\n`);
        });
      }, this.pollIntervalMs);
      this.pollTimer.unref?.();
    }
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.sink = null;
    if (this.unsubBackendEvents) {
      this.unsubBackendEvents();
      this.unsubBackendEvents = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.activePoll) {
      try {
        await this.activePoll;
      } catch {
        // Ignore in-flight poll error during shutdown
      }
    }
    this.streamDriver.closeAll();
    this.ptyStreams.clear();
    this.proxyForwarder?.closeAll();
    await this.hookServer.stop();
  }

  public getHookServerInfo(): {
    readonly url: string;
    readonly shellUrl: string;
    readonly codexUrl: string;
    readonly secret: string;
  } {
    return {
      url: this.hookServer.getHookUrl(),
      shellUrl: this.hookServer.getShellHookUrl(),
      codexUrl: this.hookServer.getCodexHookUrl(),
      secret: this.hookServer.getSecret(),
    };
  }

  public getSessions(): SessionSummary[] {
    return [...this.sessions.values()].map((t) => t.summary);
  }

  public getDiscoveredPorts(): DiscoveredPort[] {
    return [...this.discoveredPorts];
  }

  public allowPreviewPort(port: number): void {
    if (port >= 1024 && port <= 65535) {
      this.explicitAllowedPorts.add(port);
    }
  }

  public isPortAllowed(port: number): boolean {
    if (port < 1024 || port > 65535) {
      return false;
    }
    if (this.explicitAllowedPorts.has(port)) {
      return true;
    }
    if (this.discoveredPorts.some((p) => p.port === port)) {
      return true;
    }
    for (const session of this.sessions.values()) {
      if (session.allowedPorts.includes(port)) {
        return true;
      }
    }
    return false;
  }

  public async handleRpc(method: string, params: unknown): Promise<unknown> {
    return dispatchNodeRpc(
      {
        backend: this.backend,
        codexAdapter: this.codexAdapter,
        sessions: this.sessions,
        browseRoots: this.browseRoots,
        emitEvent: (event) => this.sink?.emitEvent(event),
        pollOnce: (force) => this.pollOnce(force),
        getSessions: () => this.getSessions(),
        requireSession: (sessionId) => this.requireSession(sessionId),
        createManagedWindow: (input, options) => this.createManagedWindow(input, options),
        getMergedTimeline: (tracked, limit) => this.getMergedTimeline(tracked, limit),
        refreshPorts: () => this.refreshPorts(),
        getDiscoveredPorts: () => this.getDiscoveredPorts(),
        allowPreviewPort: (port) => this.allowPreviewPort(port),
      },
      method,
      params,
    );
  }

  public openStream(streamId: number, rawParams: unknown): void {
    const params = StreamOpenParamsSchema.parse(rawParams);
    if (params.kind === 'pty') {
      this.ptyStreams.add(streamId);
      this.streamDriver.attach({
        streamId,
        backend: params.backend,
        tmuxSessionId: params.tmuxSessionId,
        tmuxWindowId: params.tmuxWindowId,
        paneId: params.paneId,
        cols: params.cols,
        rows: params.rows,
        onData: (chunk) => {
          this.sink?.sendBinaryFrame(
            BinaryFrameKind.PTY_DATA,
            streamId,
            BinaryFrameFlags.NONE,
            chunk,
          );
        },
        onClose: (reason) => {
          this.ptyStreams.delete(streamId);
          this.sink?.sendStreamCtrl(streamId, { action: 'close', reason });
        },
      });
      return;
    }

    if (params.kind === 'proxy.http') {
      if (!this.isPortAllowed(params.port)) {
        this.sink?.sendStreamMeta(streamId, {
          ok: false,
          status: 403,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
          error: `Port ${params.port} is not an active preview port`,
        });
        this.sink?.sendBinaryFrame(
          BinaryFrameKind.PROXY_HTTP_RES,
          streamId,
          BinaryFrameFlags.FIN,
          new Uint8Array(Buffer.from(`Port ${params.port} is not an active preview port`, 'utf8')),
        );
        this.sink?.sendStreamCtrl(streamId, { action: 'close', reason: 'port_forbidden' });
        return;
      }
      this.proxyForwarder?.openHttp({
        streamId,
        port: params.port,
        method: params.method,
        path: params.path,
        headers: params.headers,
      });
      return;
    }

    if (params.kind === 'proxy.ws') {
      if (!this.isPortAllowed(params.port)) {
        this.sink?.sendStreamCtrl(streamId, { action: 'close', reason: 'port_forbidden' });
        return;
      }
      this.proxyForwarder?.openWebSocket({
        streamId,
        port: params.port,
        path: params.path,
        protocols: params.protocols,
      });
    }
  }

  public handleStreamCtrl(streamId: number, ctrl: StreamCtrlPayload): void {
    if (ctrl.action === 'resize' && this.ptyStreams.has(streamId) && ctrl.cols && ctrl.rows) {
      this.streamDriver.resize(streamId, ctrl.cols, ctrl.rows);
      return;
    }
    if (ctrl.action === 'close') {
      if (this.ptyStreams.has(streamId)) {
        this.ptyStreams.delete(streamId);
        this.streamDriver.close(streamId);
      } else {
        this.proxyForwarder?.closeStream(streamId);
      }
    }
  }

  public handleBinaryFrame(
    kind: BinaryFrameKindValue,
    streamId: number,
    flags: number,
    payload: Uint8Array,
  ): void {
    if (kind === BinaryFrameKind.PTY_DATA) {
      this.streamDriver.write(streamId, payload);
    } else if (kind === BinaryFrameKind.PROXY_HTTP_REQ) {
      this.proxyForwarder?.writeHttpBody(
        streamId,
        payload,
        (flags & BinaryFrameFlags.FIN) !== 0,
      );
    } else if (kind === BinaryFrameKind.PROXY_WS_DATA) {
      this.proxyForwarder?.writeWebSocket(
        streamId,
        payload,
        (flags & BinaryFrameFlags.WS_BINARY) !== 0,
      );
    }
  }

  public async pollOnce(forceRefresh = false): Promise<void> {
    if (this.stopped) {
      return;
    }
    if (this.activePoll) {
      try {
        await this.activePoll;
      } catch {
        // Prior in-flight poll failed; allow a forced refresh to proceed cleanly
      }
      if (!forceRefresh || this.stopped) {
        return;
      }
    }
    const run = this.executePoll();
    this.activePoll = run;
    try {
      await run;
    } finally {
      if (this.activePoll === run) {
        this.activePoll = null;
      }
    }
  }

  private async executePoll(): Promise<void> {
    if (this.stopped) {
      return;
    }
    const [panes, procTree] = await Promise.all([
      this.backend.listPanes(),
      snapshotProcessTree(),
    ]);
    if (this.stopped) {
      return;
    }

    // Rex natively tiles multiple independent terminal blocks inside one tab;
    // tmux conventionally tracks one primary pane per window.
    const byUnit = new Map<string, DiscoveredPane>();
    for (const pane of panes) {
      const unitKey =
        pane.backend === 'rex'
          ? `${pane.tmuxSessionId}:${pane.paneId}`
          : pane.windowId
            ? `${pane.tmuxSessionId}:${pane.windowId}`
            : pane.tmuxSessionId;
      const existing = byUnit.get(unitKey);
      if (!existing || (pane.active && !existing.active)) {
        byUnit.set(unitKey, pane);
      }
    }

    const activeIds = new Set<string>();
    const pidToSession = new Map<number, string>();
    let snapshotChanged = !this.hasEmittedInitialSnapshot;

    for (const pane of byUnit.values()) {
      const sessionId =
        pane.hubSessionIdHint ??
        (pane.backend === 'rex'
          ? `${this.nodeId}:${pane.paneId}`
          : pane.windowId
            ? `${this.nodeId}:${pane.tmuxSessionId}:${pane.windowId}`
            : `${this.nodeId}:${pane.tmuxSessionId}`);
      activeIds.add(sessionId);

      const descendants = procTree.getDescendants(pane.panePid);
      for (const proc of descendants) {
        pidToSession.set(proc.pid, sessionId);
      }

      let tracked = this.sessions.get(sessionId);
      const now = Date.now();
      if (!tracked) {
        snapshotChanged = true;
        tracked = {
          pane,
          statusState: createInitialStatusState(now),
          extraItems: [],
          displayName: null,
          recordId: pane.recordIdHint ?? undefined,
          allowedPorts: [],
          usage: null,
          summary: {
            id: sessionId,
            nodeId: this.nodeId,
            tmuxName: pane.tmuxName,
            tmuxSessionId: pane.tmuxSessionId,
            displayName: null,
            managed: pane.managed,
            agentKind: pane.agentKindHint ?? 'generic',
            cwd: pane.cwd,
            externalSessionId: null,
            title: null,
            status: 'idle',
            needsAttention: false,
            lastActivityAt: now,
            usage: null,
            meta: {
              paneId: pane.paneId,
              panePid: pane.panePid,
              paneDead: pane.paneDead,
              currentCommand: pane.currentCommand,
              windowId: pane.windowId || undefined,
              windowIndex: pane.windowIndex,
              windowName: pane.windowName || pane.tmuxName,
              paneTitle: pane.paneTitle || undefined,
              recordId: pane.recordIdHint ?? undefined,
            },
            updatedAt: now,
          },
        };
        this.sessions.set(sessionId, tracked);
      } else {
        tracked.pane = pane;
        if (pane.recordIdHint) {
          tracked.recordId = pane.recordIdHint;
        }
      }

      let pollRes: AdapterPollResult;
      try {
        pollRes = await this.pollPaneAdapters(sessionId, pane, descendants);
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        process.stderr.write(
          `[agent-node:${this.nodeId}] poll error for pane ${pane.paneId}: ${msg}\n`,
        );
        continue;
      }

      const cmdObserved = this.commandTracker.observeProcessTree(
        sessionId,
        pane.panePid,
        pane.cwd,
        descendants,
        now,
      );
      if (cmdObserved.runningCommand) {
        tracked.lastRunningCommand = cmdObserved.runningCommand;
      }
      if (cmdObserved.newCommand) {
        this.sink?.emitEvent({
          kind: 'command.recorded',
          sessionId,
          recordId: tracked.recordId ?? pane.recordIdHint ?? undefined,
          entry: cmdObserved.newCommand,
        });
      }

      if (this.commandTracker.shouldCaptureSnapshot(sessionId, now)) {
        try {
          const rawCapture =
            pollRes.capturedScreen ??
            (await this.backend.capturePane(pane.paneId, 25, pane.tmuxSessionId));
          const cleaned = this.commandTracker.recordSnapshot(sessionId, rawCapture, now);
          if (cleaned) {
            tracked.lastOutputSnapshot = cleaned;
          }
        } catch {
          // Non-fatal: pane may have just closed
        }
      }

      const gitBranch = readGitBranchFast(pane.cwd) ?? undefined;

      let nextState = applyStatusSignal(tracked.statusState, {
        type: 'session_presence',
        alive: true,
        paneDead: pane.paneDead,
        ts: now,
      });
      for (const signal of pollRes.statusSignals) {
        nextState = applyStatusSignal(nextState, signal);
      }
      // Leverage Rex's native OSC 7501 program_status when log adapters had no transition.
      if (pollRes.statusSignals.length === 0 && pane.nativeProgramState) {
        nextState = applyRexNativeProgramState(nextState, pane.nativeProgramState, pane.paneId, now);
      }

      const nextKind: AgentKind = resolveEffectiveAgentKind(
        pane.agentKindHint,
        pollRes.agentKind,
      );
      tracked.statusState = nextState;

      if (pollRes.usage) {
        tracked.usage = pollRes.usage;
      }
      if (pollRes.lastSnippet) {
        tracked.lastSnippet = pollRes.lastSnippet;
      }

      const effectiveBackend = pane.backend ?? 'tmux';
      const terminalMode = effectiveBackend === 'rex' ? 'snapshot' : 'native';

      const nextSummary: SessionSummary = {
        ...tracked.summary,
        tmuxName: pane.tmuxName,
        displayName: tracked.displayName,
        managed: pane.managed,
        agentKind: nextKind,
        cwd: pane.cwd,
        externalSessionId: pollRes.externalSessionId ?? tracked.summary.externalSessionId,
        title: pollRes.title ?? (pane.paneTitle || tracked.summary.title),
        status: nextState.status,
        needsAttention: nextState.needsAttention,
        lastActivityAt:
          pollRes.newItems.length > 0 || pollRes.statusSignals.length > 0
            ? now
            : tracked.summary.lastActivityAt,
        usage: tracked.usage,
        meta: {
          ...tracked.summary.meta,
          backend: effectiveBackend,
          terminalMode,
          nativeProgramState: pane.nativeProgramState,
          nativeResumeCommand:
            pane.nativeResumeCommand ?? tracked.summary.meta.nativeResumeCommand,
          paneId: pane.paneId,
          panePid: pane.panePid,
          paneDead: pane.paneDead,
          currentCommand: pane.currentCommand,
          windowId: pane.windowId || undefined,
          windowIndex: pane.windowIndex,
          windowName: pane.windowName || pane.tmuxName,
          paneTitle: pane.paneTitle || undefined,
          recordId: tracked.recordId ?? pane.recordIdHint ?? tracked.summary.meta.recordId,
          groupName: tracked.groupName ?? tracked.summary.meta.groupName,
          gitBranch: gitBranch ?? tracked.summary.meta.gitBranch,
          permissionMode: pollRes.permissionMode ?? tracked.summary.meta.permissionMode,
          approvalPolicy: pollRes.approvalPolicy ?? tracked.summary.meta.approvalPolicy,
          sandboxPolicy: pollRes.sandboxPolicy ?? tracked.summary.meta.sandboxPolicy,
          agentProfile: pollRes.agentProfile ?? tracked.summary.meta.agentProfile,
          agentArgs: pollRes.agentArgs ? [...pollRes.agentArgs] : tracked.summary.meta.agentArgs,
          lastRunningCommand: tracked.lastRunningCommand ?? tracked.summary.meta.lastRunningCommand,
          lastOutputSnapshot: tracked.lastOutputSnapshot ?? tracked.summary.meta.lastOutputSnapshot,
          lastSnippet: tracked.lastSnippet,
          worktreePath: tracked.worktreePath,
          allowedPorts: tracked.allowedPorts.length > 0 ? tracked.allowedPorts : undefined,
        },
        updatedAt: now,
      };

      const changed = hasSummaryChanged(tracked.summary, nextSummary);
      tracked.summary = nextSummary;

      if (pollRes.newItems.length > 0) {
        this.sink?.emitEvent({
          kind: 'timeline.append',
          sessionId,
          items: [...pollRes.newItems],
        });
      }

      if (changed) {
        this.sink?.emitEvent({ kind: 'session.updated', session: nextSummary });
      }
    }

    for (const existingId of [...this.sessions.keys()]) {
      if (!activeIds.has(existingId)) {
        this.sessions.delete(existingId);
        this.claudeAdapter.forget(existingId);
        this.dshAdapter.forget(existingId);
        this.codexAdapter.forget(existingId);
        this.genericAdapter.forget(existingId);
        this.commandTracker.forget(existingId);
        this.sink?.emitEvent({ kind: 'session.removed', sessionId: existingId });
        snapshotChanged = true;
      }
    }

    if (snapshotChanged && !this.stopped) {
      this.hasEmittedInitialSnapshot = true;
      this.sink?.emitEvent({ kind: 'sessions.snapshot', sessions: this.getSessions() });
    }

    if (!this.stopped) {
      try {
        await this.refreshPorts(pidToSession);
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        process.stderr.write(`[agent-node:${this.nodeId}] port discovery failed: ${msg}\n`);
      }
    }
  }

  private async createManagedWindow(
    input: z.infer<typeof CreateSessionInputSchema>,
    options: { readonly shellOnly: boolean },
  ): Promise<SessionSummary | null> {
    if (input.backend) {
      const available = this.getAvailableBackends();
      if (!available.includes(input.backend)) {
        throw new AppError(
          'BAD_REQUEST',
          `Backend "${input.backend}" is not enabled on node ${this.nodeId} (available: ${available.join(', ')})`,
        );
      }
    }
    const hubSessionId = `sess_${crypto.randomBytes(6).toString('hex')}`;
    const env: Record<string, string> = {
      AGENT_HUB_URL: this.hubUrl,
      AGENT_NODE_ID: this.nodeId,
      AGENT_SESSION_ID: hubSessionId,
    };
    if (input.recordId) {
      env['AGENT_RECORD_ID'] = input.recordId;
    }
    if (this.enableHookServer) {
      env['AGENT_HUB_HOOK_URL'] = `${this.hookServer.getHookUrl()}?sessionId=${hubSessionId}`;
      env['AGENT_HUB_SHELL_HOOK_URL'] = `${this.hookServer.getShellHookUrl()}?sessionId=${hubSessionId}${
        input.recordId ? `&recordId=${encodeURIComponent(input.recordId)}` : ''
      }`;
      env['AGENT_HUB_CODEX_HOOK_URL'] = `${this.hookServer.getCodexHookUrl()}?sessionId=${hubSessionId}`;
      env['AGENT_HUB_HOOK_SECRET'] = this.hookServer.getSecret();
    }

    const created = await this.backend.createOrAttachWindow(input, {
      env,
      hubSessionId,
      recordId: input.recordId,
      shellOnly: options.shellOnly,
    });
    await this.pollOnce(true);

    const tracked = this.sessions.get(hubSessionId);
    const launchCmd = options.shellOnly ? null : resolvePresetCommand(input.agentKind, input.command);

    if (tracked) {
      if (input.displayName) {
        tracked.displayName = input.displayName;
      }
      if (input.groupName) {
        tracked.groupName = input.groupName;
      }
      if (input.recordId) {
        tracked.recordId = input.recordId;
      }
      if (created.worktreePath) {
        tracked.worktreePath = created.worktreePath;
      }
      if (launchCmd) {
        tracked.lastRunningCommand = redactSensitiveText(launchCmd).slice(0, 1024);
      }
      tracked.summary = {
        ...tracked.summary,
        displayName: tracked.displayName,
        meta: {
          ...tracked.summary.meta,
          recordId: tracked.recordId ?? tracked.summary.meta.recordId,
          groupName: tracked.groupName ?? tracked.summary.meta.groupName,
          worktreePath: tracked.worktreePath,
          lastRunningCommand: tracked.lastRunningCommand ?? tracked.summary.meta.lastRunningCommand,
        },
      };
      this.sink?.emitEvent({ kind: 'session.updated', session: tracked.summary });
      if (launchCmd) {
        this.sink?.emitEvent({
          kind: 'command.recorded',
          sessionId: tracked.summary.id,
          recordId: tracked.recordId,
          entry: {
            command: redactSensitiveText(launchCmd).slice(0, 1024),
            cwd: created.cwd,
            startedAt: Date.now(),
            source: 'matrix',
          },
        });
      }
      return tracked.summary;
    }

    return (
      this.getSessions().find(
        (s) => s.tmuxSessionId === created.tmuxSessionId && s.meta.windowId === created.windowId,
      ) ?? null
    );
  }

  private async pollPaneAdapters(
    sessionId: string,
    pane: DiscoveredPane,
    descendants: readonly ProcessInfo[],
  ): Promise<AdapterPollResult> {
    const claudeRes = await this.claudeAdapter.poll(sessionId, pane, descendants);
    if (claudeRes.matched) {
      return claudeRes;
    }
    const dshRes = await this.dshAdapter.poll(sessionId, pane, descendants);
    if (dshRes.matched) {
      return dshRes;
    }
    const codexRes = await this.codexAdapter.poll(sessionId, pane, descendants);
    if (codexRes.matched) {
      return codexRes;
    }
    return this.genericAdapter.poll(sessionId, pane, descendants);
  }

  private async refreshPorts(pidToSession?: ReadonlyMap<number, string>): Promise<void> {
    const ports = await discoverListeningPorts(pidToSession);
    if (this.stopped) {
      return;
    }
    const prevKey = this.discoveredPorts.map((p) => `${p.port}:${p.sessionId ?? ''}`).join(',');
    const nextKey = ports.map((p) => `${p.port}:${p.sessionId ?? ''}`).join(',');
    this.discoveredPorts = ports;
    if (prevKey !== nextKey) {
      this.sink?.emitEvent({ kind: 'ports.updated', ports });
    }
  }

  private getMergedTimeline(tracked: TrackedSession, limit: number): TimelineItem[] {
    const id = tracked.summary.id;
    let base: readonly TimelineItem[];
    if (tracked.summary.agentKind === 'claude') {
      base = this.claudeAdapter.getTimeline(id, limit);
    } else if (tracked.summary.agentKind === 'dsh') {
      base = this.dshAdapter.getTimeline(id, limit);
    } else if (tracked.summary.agentKind === 'codex') {
      base = this.codexAdapter.getTimeline(id, limit);
    } else {
      base = this.genericAdapter.getTimeline(id);
    }
    return mergeTimelineItems(base, tracked.extraItems, limit);
  }

  private requireSession(sessionId: string): TrackedSession {
    const found = this.sessions.get(sessionId);
    if (!found) {
      throw new AppError('NOT_FOUND', `Session not found on node ${this.nodeId}: ${sessionId}`);
    }
    return found;
  }
}

function hasSummaryChanged(a: SessionSummary, b: SessionSummary): boolean {
  return (
    a.status !== b.status ||
    a.needsAttention !== b.needsAttention ||
    a.displayName !== b.displayName ||
    a.title !== b.title ||
    a.managed !== b.managed ||
    a.agentKind !== b.agentKind ||
    a.cwd !== b.cwd ||
    a.meta.lastSnippet !== b.meta.lastSnippet ||
    a.meta.windowId !== b.meta.windowId ||
    a.meta.windowName !== b.meta.windowName ||
    a.meta.gitBranch !== b.meta.gitBranch ||
    a.meta.lastRunningCommand !== b.meta.lastRunningCommand ||
    a.meta.lastOutputSnapshot !== b.meta.lastOutputSnapshot ||
    a.meta.agentProfile !== b.meta.agentProfile ||
    a.meta.approvalPolicy !== b.meta.approvalPolicy ||
    a.meta.sandboxPolicy !== b.meta.sandboxPolicy ||
    a.meta.recordId !== b.meta.recordId ||
    a.meta.groupName !== b.meta.groupName ||
    a.meta.backend !== b.meta.backend ||
    a.meta.nativeProgramState !== b.meta.nativeProgramState ||
    a.externalSessionId !== b.externalSessionId
  );
}
