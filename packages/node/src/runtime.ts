import crypto from 'node:crypto';
import os from 'node:os';
import {
  AgentKindSchema,
  AppError,
  applyStatusSignal,
  BinaryFrameFlags,
  BinaryFrameKind,
  CreateSessionInputSchema,
  createInitialStatusState,
  mergeTimelineItems,
  redactSensitiveText,
  SessionActionSchema,
  SessionInputSchema,
  StreamOpenParamsSchema,
  UpdateSessionInputSchema,
  type AgentKind,
  type BinaryFrameKindValue,
  type DiscoveredPort,
  type NodeEvent,
  type SessionAction,
  type SessionSummary,
  type StatusState,
  type TimelineItem,
  type TokenUsage,
} from '@agent-hub/shared';
import { z } from 'zod';
import { ClaudeAdapter } from './adapters/claude-adapter.js';
import { CodexAdapter } from './adapters/codex-adapter.js';
import { detectCodexApprovalPrompt } from './adapters/codex-parser.js';
import { DshAdapter } from './adapters/dsh-adapter.js';
import { GenericAdapter } from './adapters/generic-adapter.js';
import { snapshotProcessTree, type ProcessInfo } from './adapters/proc-tree.js';
import type { AdapterPollResult } from './adapters/types.js';
import { resolveEffectiveAgentKind } from './adapters/types.js';
import {
  LocalHookServer,
  type CodexHookCallbackPayload,
  type HookEventCallbackPayload,
  type ShellHookCallbackPayload,
} from './hooks/hook-server.js';
import { CommandTracker, readGitBranchFast } from './history/command-tracker.js';
import {
  discoverListeningPorts,
  LocalProxyForwarder,
  type StreamMetaPayload,
} from './preview/forwarder.js';
import { PtyManager, type PtyFactory } from './pty/manager.js';
import { resolvePresetCommand, TmuxDriver, type DiscoveredPane } from './tmux/driver.js';
import { listNodeDirectories } from './workspace/dir-browser.js';
import { listWorkspaceTree, readWorkspaceFile } from './workspace/file-service.js';
import { getGitDiff, getGitStatus } from './workspace/git-service.js';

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
  readonly socketName?: string;
  readonly claudeDir?: string;
  readonly dshHome?: string;
  readonly codexHome?: string;
  readonly pollIntervalMs?: number;
  readonly enableHookServer?: boolean;
  readonly ptyFactory?: PtyFactory;
}

const RestoreRpcParamsSchema = z.object({
  recordId: z.string().min(1),
  name: z.string().min(1).max(64),
  windowName: z.string().max(64).optional(),
  cwd: z.string().min(1),
  agentKind: AgentKindSchema.default('generic'),
  command: z.string().max(1024).optional(),
  shellOnly: z.boolean().default(false),
  displayName: z.string().max(120).optional(),
  groupName: z.string().max(120).optional(),
  attachExistingSession: z.boolean().default(true),
});

interface TrackedSession {
  summary: SessionSummary;
  pane: DiscoveredPane;
  statusState: StatusState;
  extraItems: TimelineItem[];
  displayName: string | null;
  groupName?: string;
  recordId?: string;
  worktreePath?: string;
  allowedPorts: number[];
  lastSnippet?: string;
  lastRunningCommand?: string;
  lastOutputSnapshot?: string;
  usage: TokenUsage | null;
}

export class NodeRuntime {
  public readonly nodeId: string;
  public readonly nodeName: string;
  private readonly hubUrl: string;
  private readonly tmux: TmuxDriver;
  private readonly ptyManager: PtyManager;
  private readonly claudeAdapter: ClaudeAdapter;
  private readonly dshAdapter: DshAdapter;
  private readonly codexAdapter: CodexAdapter;
  private readonly genericAdapter: GenericAdapter;
  private readonly commandTracker: CommandTracker;
  private readonly hookServer: LocalHookServer;
  private readonly pollIntervalMs: number;
  private readonly enableHookServer: boolean;

  private readonly sessions = new Map<string, TrackedSession>();
  private readonly ptyStreams = new Set<number>();
  private discoveredPorts: DiscoveredPort[] = [];
  private readonly explicitAllowedPorts = new Set<number>();
  private sink: NodeRuntimeSink | null = null;
  private proxyForwarder: LocalProxyForwarder | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private activePoll: Promise<void> | null = null;
  private hasEmittedInitialSnapshot = false;
  private stopped = false;

  public constructor(options: NodeRuntimeOptions) {
    this.nodeId = options.nodeId;
    this.nodeName = options.nodeName ?? os.hostname();
    this.hubUrl = options.hubUrl ?? '';
    this.tmux = new TmuxDriver({ socketName: options.socketName });
    this.ptyManager = new PtyManager({
      factory: options.ptyFactory,
      socketArgs: this.tmux.getSocketArgs(),
    });
    this.claudeAdapter = new ClaudeAdapter({ claudeDir: options.claudeDir });
    this.dshAdapter = new DshAdapter({ dshHome: options.dshHome });
    this.codexAdapter = new CodexAdapter({
      codexHome: options.codexHome,
      capturePane: (paneId, lines) => this.tmux.capturePane(paneId, lines),
    });
    this.genericAdapter = new GenericAdapter(this.tmux);
    this.commandTracker = new CommandTracker();
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.enableHookServer = options.enableHookServer ?? true;
    this.hookServer = new LocalHookServer({
      onHook: (ev) => this.handleHookEvent(ev),
      onShellHook: (ev) => this.handleShellHookEvent(ev),
      onCodexHook: (ev) => this.handleCodexHookEvent(ev),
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
    return this.tmux.getVersion();
  }

  public async start(): Promise<void> {
    this.stopped = false;
    if (this.enableHookServer) {
      await this.hookServer.start(0);
    }
    await this.pollOnce(true);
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
    this.ptyManager.closeAll();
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
    switch (method) {
      case 'sessions.list':
        await this.pollOnce(true);
        return this.getSessions();

      case 'sessions.create': {
        const input = CreateSessionInputSchema.parse(params);
        return this.createManagedWindow(input, { shellOnly: false });
      }

      case 'records.restore': {
        const req = RestoreRpcParamsSchema.parse(params);
        return this.createManagedWindow(
          {
            name: req.name,
            windowName: req.windowName,
            cwd: req.cwd,
            agentKind: req.agentKind,
            command: req.command,
            displayName: req.displayName,
            groupName: req.groupName,
            recordId: req.recordId,
            attachExistingSession: req.attachExistingSession,
          },
          { shellOnly: req.shellOnly },
        );
      }

      case 'sessions.adopt': {
        const { tmuxSessionId, agentKind, displayName } = z
          .object({
            tmuxSessionId: z.string().min(1),
            agentKind: AgentKindSchema.optional(),
            displayName: z.string().max(120).optional(),
          })
          .parse(params);
        await this.tmux.adoptSession(tmuxSessionId, true, agentKind);
        await this.pollOnce(true);
        const tracked = [...this.sessions.values()].find(
          (s) => s.pane.tmuxSessionId === tmuxSessionId,
        );
        if (tracked && displayName) {
          tracked.displayName = displayName;
          tracked.summary = { ...tracked.summary, displayName };
          this.sink?.emitEvent({ kind: 'session.updated', session: tracked.summary });
        }
        return tracked?.summary ?? null;
      }

      case 'sessions.update': {
        const { sessionId, patch } = z
          .object({ sessionId: z.string().min(1), patch: UpdateSessionInputSchema })
          .parse(params);
        const tracked = this.requireSession(sessionId);
        if (patch.displayName !== undefined) {
          tracked.displayName = patch.displayName;
        }
        if (patch.allowedPorts !== undefined) {
          tracked.allowedPorts = [...patch.allowedPorts];
        }
        if (patch.managed !== undefined || patch.agentKind !== undefined) {
          await this.tmux.adoptSession(
            tracked.pane.tmuxSessionId,
            patch.managed ?? tracked.summary.managed,
            patch.agentKind,
          );
        }
        const nextSummary: SessionSummary = {
          ...tracked.summary,
          displayName: tracked.displayName,
          agentKind: patch.agentKind ?? tracked.summary.agentKind,
          managed: patch.managed ?? tracked.summary.managed,
          needsAttention: patch.needsAttention ?? tracked.summary.needsAttention,
          meta: {
            ...tracked.summary.meta,
            allowedPorts: tracked.allowedPorts.length > 0 ? tracked.allowedPorts : undefined,
          },
          updatedAt: Date.now(),
        };
        tracked.summary = nextSummary;
        this.sink?.emitEvent({ kind: 'session.updated', session: nextSummary });
        return nextSummary;
      }

      case 'sessions.kill': {
        const { sessionId } = z.object({ sessionId: z.string().min(1) }).parse(params);
        const tracked = this.requireSession(sessionId);
        if (tracked.pane.windowId) {
          await this.tmux.killWindow(tracked.pane.windowId);
        } else {
          await this.tmux.killSession(tracked.pane.tmuxSessionId);
        }
        await this.pollOnce(true);
        return { killed: true };
      }

      case 'sessions.sendInput': {
        const { sessionId, input } = z
          .object({ sessionId: z.string().min(1), input: SessionInputSchema })
          .parse(params);
        const tracked = this.requireSession(sessionId);
        this.codexAdapter.noteInput(sessionId);
        await this.tmux.sendInput(tracked.pane.paneId, input.text, input.submit);
        if (
          input.submit &&
          (tracked.summary.agentKind === 'generic' || tracked.summary.agentKind === 'daemon')
        ) {
          const singleLine = input.text.trim();
          if (singleLine.length > 0 && !singleLine.includes('\n')) {
            const redacted = redactSensitiveText(singleLine).slice(0, 1024);
            this.sink?.emitEvent({
              kind: 'command.recorded',
              sessionId: tracked.summary.id,
              recordId: tracked.recordId ?? tracked.pane.recordIdHint ?? undefined,
              entry: {
                command: redacted,
                cwd: tracked.pane.cwd,
                startedAt: Date.now(),
                source: 'matrix',
              },
            });
          }
        }
        return { sent: true };
      }

      case 'sessions.action': {
        const { sessionId, action } = z
          .object({ sessionId: z.string().min(1), action: SessionActionSchema })
          .parse(params);
        const tracked = this.requireSession(sessionId);
        await this.executeSessionAction(tracked, action);
        return { ok: true };
      }

      case 'sessions.timeline': {
        const { sessionId, limit } = z
          .object({
            sessionId: z.string().min(1),
            limit: z.number().int().min(1).max(500).default(200),
          })
          .parse(params);
        const tracked = this.requireSession(sessionId);
        const items = this.getMergedTimeline(tracked, limit);
        return { items, hasMore: false };
      }

      case 'fs.dirs': {
        const { path: requestedPath } = z
          .object({ path: z.string().max(4096).optional() })
          .parse(params ?? {});
        return listNodeDirectories(requestedPath);
      }

      case 'files.tree': {
        const { sessionId, path: relPath } = z
          .object({ sessionId: z.string().min(1), path: z.string().default('.') })
          .parse(params);
        const tracked = this.requireSession(sessionId);
        return listWorkspaceTree(tracked.pane.cwd, relPath);
      }

      case 'files.read': {
        const { sessionId, path: relPath } = z
          .object({ sessionId: z.string().min(1), path: z.string().min(1) })
          .parse(params);
        const tracked = this.requireSession(sessionId);
        return readWorkspaceFile(tracked.pane.cwd, relPath);
      }

      case 'git.status': {
        const { sessionId } = z.object({ sessionId: z.string().min(1) }).parse(params);
        const tracked = this.requireSession(sessionId);
        return getGitStatus(tracked.pane.cwd);
      }

      case 'git.diff': {
        const { sessionId, path: filePath, mode } = z
          .object({
            sessionId: z.string().min(1),
            path: z.string().optional(),
            mode: z.enum(['unstaged', 'staged', 'untracked']).default('unstaged'),
          })
          .parse(params);
        const tracked = this.requireSession(sessionId);
        return getGitDiff(tracked.pane.cwd, { path: filePath, mode });
      }

      case 'ports.list':
        await this.refreshPorts();
        return this.getDiscoveredPorts();

      case 'ports.allow': {
        const { port } = z.object({ port: z.number().int().min(1024).max(65535) }).parse(params);
        this.allowPreviewPort(port);
        return { allowed: true, port };
      }

      default:
        throw new AppError('NOT_FOUND', `Unknown node RPC method: ${method}`);
    }
  }

  public openStream(streamId: number, rawParams: unknown): void {
    const params = StreamOpenParamsSchema.parse(rawParams);
    if (params.kind === 'pty') {
      this.ptyStreams.add(streamId);
      this.ptyManager.attach({
        streamId,
        tmuxSessionId: params.tmuxSessionId,
        tmuxWindowId: params.tmuxWindowId,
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
      this.ptyManager.resize(streamId, ctrl.cols, ctrl.rows);
      return;
    }
    if (ctrl.action === 'close') {
      if (this.ptyStreams.has(streamId)) {
        this.ptyStreams.delete(streamId);
        this.ptyManager.close(streamId);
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
      this.ptyManager.write(streamId, payload);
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
      this.tmux.listPanes(),
      snapshotProcessTree(),
    ]);
    if (this.stopped) {
      return;
    }

    const byTmuxWindow = new Map<string, DiscoveredPane>();
    for (const pane of panes) {
      const windowKey = pane.windowId ? `${pane.tmuxSessionId}:${pane.windowId}` : pane.tmuxSessionId;
      const existing = byTmuxWindow.get(windowKey);
      if (!existing || (pane.active && !existing.active)) {
        byTmuxWindow.set(windowKey, pane);
      }
    }

    const activeIds = new Set<string>();
    const pidToSession = new Map<number, string>();
    let snapshotChanged = !this.hasEmittedInitialSnapshot;

    for (const pane of byTmuxWindow.values()) {
      const sessionId =
        pane.hubSessionIdHint ??
        (pane.windowId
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
          const rawCapture = await this.tmux.capturePane(pane.paneId, 25);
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

      const nextKind: AgentKind = resolveEffectiveAgentKind(
        pane.agentKindHint,
        pollRes.agentKind,
      );
      if (nextKind === 'codex') {
        nextState = await this.detectCodexApproval(tracked, pane, nextState, now);
      }
      tracked.statusState = nextState;

      if (pollRes.usage) {
        tracked.usage = pollRes.usage;
      }
      if (pollRes.lastSnippet) {
        tracked.lastSnippet = pollRes.lastSnippet;
      }

      const nextSummary: SessionSummary = {
        ...tracked.summary,
        tmuxName: pane.tmuxName,
        displayName: tracked.displayName,
        managed: pane.managed,
        agentKind: nextKind,
        cwd: pane.cwd,
        externalSessionId: pollRes.externalSessionId ?? tracked.summary.externalSessionId,
        title: pollRes.title ?? tracked.summary.title,
        status: nextState.status,
        needsAttention: nextState.needsAttention,
        lastActivityAt:
          pollRes.newItems.length > 0 || pollRes.statusSignals.length > 0
            ? now
            : tracked.summary.lastActivityAt,
        usage: tracked.usage,
        meta: {
          ...tracked.summary.meta,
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

    const created = await this.tmux.createOrAttachWindow(input, {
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

  private handleHookEvent(ev: HookEventCallbackPayload): void {
    const tracked = this.findSessionForHook(ev);
    if (!tracked) {
      return;
    }
    const ts = ev.ts;
    let nextState = tracked.statusState;
    const newItems: TimelineItem[] = [];

    switch (ev.eventName) {
      case 'UserPromptSubmit':
      case 'PreToolUse':
        nextState = applyStatusSignal(nextState, { type: 'work_started', ts });
        break;
      case 'PermissionRequest': {
        const requestId = `hook-${ts}`;
        const toolName = ev.payload.tool_name ?? 'Tool';
        const summary = ev.payload.message ?? `Permission requested for ${toolName}`;
        nextState = applyStatusSignal(nextState, {
          type: 'approval_requested',
          requestId,
          ts,
        });
        newItems.push({
          id: `approval:${requestId}`,
          ts,
          kind: 'approval_request',
          requestId,
          toolName,
          summary,
          detail: ev.payload.tool_input,
          source: 'hook',
        });
        break;
      }
      case 'Notification':
        if (ev.payload.notification_type === 'permission_prompt') {
          const requestId = `notif-${ts}`;
          nextState = applyStatusSignal(nextState, {
            type: 'approval_requested',
            requestId,
            ts,
          });
          newItems.push({
            id: `approval:${requestId}`,
            ts,
            kind: 'approval_request',
            requestId,
            toolName: 'Permission',
            summary: ev.payload.message ?? 'Agent is waiting for approval',
            source: 'hook',
          });
        }
        break;
      case 'Stop':
      case 'SessionEnd':
        nextState = applyStatusSignal(nextState, { type: 'work_finished', ts });
        break;
      case 'StopFailure':
        nextState = applyStatusSignal(nextState, {
          type: 'error_occurred',
          message: ev.payload.error ?? 'Agent stopped with an error',
          ts,
        });
        break;
      default:
        break;
    }

    tracked.statusState = nextState;
    if (newItems.length > 0) {
      tracked.extraItems = mergeTimelineItems(tracked.extraItems, newItems);
      this.sink?.emitEvent({
        kind: 'timeline.append',
        sessionId: tracked.summary.id,
        items: newItems,
      });
    }

    tracked.summary = {
      ...tracked.summary,
      status: nextState.status,
      needsAttention: nextState.needsAttention,
      lastActivityAt: ts,
      updatedAt: ts,
    };
    this.sink?.emitEvent({ kind: 'session.updated', session: tracked.summary });
  }

  private handleCodexHookEvent(ev: CodexHookCallbackPayload): void {
    const tracked = this.findSessionForCodexHook(ev);
    if (!tracked) {
      return;
    }
    const ts = ev.ts;
    let nextState = tracked.statusState;
    const newItems: TimelineItem[] = [];

    if (
      ev.eventName === 'UserPromptSubmit' ||
      ev.eventName === 'PreToolUse'
    ) {
      nextState = applyStatusSignal(nextState, { type: 'work_started', ts });
    } else if (ev.eventName === 'PermissionRequest') {
      const requestId = `codex-hook-${ts}`;
      const toolName = ev.payload.tool_name ?? 'Tool';
      const summary =
        ev.payload.message ?? ev.payload.reason ?? `Permission requested for ${toolName}`;
      nextState = applyStatusSignal(nextState, { type: 'approval_requested', requestId, ts });
      newItems.push({
        id: `approval:${requestId}`,
        ts,
        kind: 'approval_request',
        requestId,
        toolName,
        summary,
        detail: ev.payload.tool_input,
        source: 'hook',
      });
    } else if (
      ev.eventName === 'PostToolUse' ||
      ev.eventName === 'Stop' ||
      ev.eventName === 'SessionEnd'
    ) {
      for (const requestId of tracked.statusState.pendingApprovalIds) {
        nextState = applyStatusSignal(nextState, { type: 'approval_resolved', requestId, ts });
      }
      nextState = applyStatusSignal(nextState, { type: 'work_finished', ts });
    } else if (ev.eventName === 'StopFailure' || ev.eventName === 'Error') {
      nextState = applyStatusSignal(nextState, {
        type: 'error_occurred',
        message: ev.payload.error ?? ev.payload.message ?? 'Codex stopped with an error',
        ts,
      });
    }

    tracked.statusState = nextState;
    if (newItems.length > 0) {
      tracked.extraItems = mergeTimelineItems(tracked.extraItems, newItems);
      this.sink?.emitEvent({
        kind: 'timeline.append',
        sessionId: tracked.summary.id,
        items: newItems,
      });
    }

    tracked.summary = {
      ...tracked.summary,
      externalSessionId: tracked.summary.externalSessionId ?? ev.externalSessionId,
      status: nextState.status,
      needsAttention: nextState.needsAttention,
      lastActivityAt: ts,
      updatedAt: ts,
    };
    this.sink?.emitEvent({ kind: 'session.updated', session: tracked.summary });
  }

  private findSessionForCodexHook(ev: CodexHookCallbackPayload): TrackedSession | null {
    if (ev.hubSessionId && this.sessions.has(ev.hubSessionId)) {
      return this.sessions.get(ev.hubSessionId) ?? null;
    }
    if (ev.externalSessionId) {
      for (const s of this.sessions.values()) {
        if (s.summary.externalSessionId === ev.externalSessionId) {
          return s;
        }
      }
    }
    if (ev.cwd) {
      for (const s of this.sessions.values()) {
        if (s.pane.cwd === ev.cwd) {
          return s;
        }
      }
    }
    return null;
  }

  private handleShellHookEvent(ev: ShellHookCallbackPayload): void {
    const tracked = this.findSessionForShellHook(ev);
    if (!tracked) {
      return;
    }
    const redacted = redactSensitiveText(ev.command).trim().slice(0, 1024);
    if (!redacted) {
      return;
    }
    tracked.lastRunningCommand = redacted;
    this.sink?.emitEvent({
      kind: 'command.recorded',
      sessionId: tracked.summary.id,
      recordId: ev.recordId ?? tracked.recordId ?? tracked.pane.recordIdHint ?? undefined,
      entry: {
        command: redacted,
        cwd: ev.cwd ?? tracked.pane.cwd,
        startedAt: ev.ts,
        source: 'shell_hook',
      },
    });
  }

  private findSessionForShellHook(ev: ShellHookCallbackPayload): TrackedSession | null {
    if (ev.hubSessionId && this.sessions.has(ev.hubSessionId)) {
      return this.sessions.get(ev.hubSessionId) ?? null;
    }
    if (ev.recordId) {
      for (const s of this.sessions.values()) {
        if (s.recordId === ev.recordId || s.pane.recordIdHint === ev.recordId) {
          return s;
        }
      }
    }
    if (ev.paneId) {
      for (const s of this.sessions.values()) {
        if (s.pane.paneId === ev.paneId) {
          return s;
        }
      }
    }
    if (ev.cwd) {
      for (const s of this.sessions.values()) {
        if (s.pane.cwd === ev.cwd) {
          return s;
        }
      }
    }
    return null;
  }

  private findSessionForHook(ev: HookEventCallbackPayload): TrackedSession | null {
    if (ev.hubSessionId && this.sessions.has(ev.hubSessionId)) {
      return this.sessions.get(ev.hubSessionId) ?? null;
    }
    if (ev.externalSessionId) {
      for (const s of this.sessions.values()) {
        if (s.summary.externalSessionId === ev.externalSessionId) {
          return s;
        }
      }
    }
    if (ev.cwd) {
      for (const s of this.sessions.values()) {
        if (s.pane.cwd === ev.cwd) {
          return s;
        }
      }
    }
    return null;
  }

  private async detectCodexApproval(
    tracked: TrackedSession,
    pane: DiscoveredPane,
    state: StatusState,
    now: number,
  ): Promise<StatusState> {
    const pendingCodexIds = state.pendingApprovalIds.filter((id) =>
      id.startsWith('codex-approval-'),
    );
    if (!state.activeWork && pendingCodexIds.length === 0) {
      return state;
    }

    let approval: ReturnType<typeof detectCodexApprovalPrompt> = null;
    try {
      const screen = await this.tmux.capturePane(pane.paneId, 80);
      approval = detectCodexApprovalPrompt(screen);
    } catch {
      return state;
    }

    if (approval) {
      const isNew = !state.pendingApprovalIds.includes(approval.requestId);
      const next = applyStatusSignal(state, {
        type: 'approval_requested',
        requestId: approval.requestId,
        ts: now,
      });
      if (isNew) {
        const item: Extract<TimelineItem, { kind: 'approval_request' }> = {
          id: `approval:${approval.requestId}`,
          ts: now,
          kind: 'approval_request',
          requestId: approval.requestId,
          toolName: approval.toolName,
          summary: approval.summary,
          detail: approval.detail,
          source: 'terminal',
        };
        tracked.extraItems = mergeTimelineItems(tracked.extraItems, [item]);
        this.sink?.emitEvent({
          kind: 'timeline.append',
          sessionId: tracked.summary.id,
          items: [item],
        });
        tracked.lastSnippet = approval.summary;
      }
      return next;
    }

    let next = state;
    for (const requestId of pendingCodexIds) {
      next = applyStatusSignal(next, { type: 'approval_resolved', requestId, ts: now });
    }
    return next;
  }

  private async executeSessionAction(tracked: TrackedSession, action: SessionAction): Promise<void> {
    const paneId = tracked.pane.paneId;
    const ts = Date.now();
    const isCodex = tracked.summary.agentKind === 'codex';
    switch (action.kind) {
      case 'approve':
        if (isCodex) {
          await this.tmux.sendKey(paneId, 'y');
        } else {
          await this.tmux.sendInput(paneId, 'y', true);
        }
        tracked.statusState = applyStatusSignal(tracked.statusState, {
          type: 'approval_resolved',
          requestId: action.requestId ?? tracked.statusState.pendingApprovalIds[0] ?? 'manual',
          ts,
        });
        break;
      case 'deny':
        if (isCodex) {
          await this.tmux.sendKey(paneId, 'Escape');
        } else {
          await this.tmux.sendInput(paneId, 'n', true);
        }
        tracked.statusState = applyStatusSignal(tracked.statusState, {
          type: 'approval_resolved',
          requestId: action.requestId ?? tracked.statusState.pendingApprovalIds[0] ?? 'manual',
          ts,
        });
        break;
      case 'interrupt':
        await this.tmux.sendKey(paneId, 'C-c');
        break;
      case 'send_key':
        await this.tmux.sendKey(paneId, action.key);
        break;
    }
    tracked.summary = {
      ...tracked.summary,
      status: tracked.statusState.status,
      needsAttention: tracked.statusState.needsAttention,
      lastActivityAt: ts,
      updatedAt: ts,
    };
    this.sink?.emitEvent({ kind: 'session.updated', session: tracked.summary });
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
    a.externalSessionId !== b.externalSessionId
  );
}
