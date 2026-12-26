import {
  AgentKindSchema,
  AppError,
  applyStatusSignal,
  CreateSessionInputSchema,
  redactSensitiveText,
  SessionActionSchema,
  SessionInputSchema,
  UpdateSessionInputSchema,
  type DiscoveredPort,
  type NodeEvent,
  type SessionAction,
  type SessionSummary,
  type StatusState,
  type TimelineItem,
  type TokenUsage,
} from '@agent-hub/shared';
import { z } from 'zod';
import type { CodexAdapter } from './adapters/codex-adapter.js';
import type { SessionBackendDriver } from './backend/types.js';
import type { DiscoveredPane } from './tmux/driver.js';
import { listNodeDirectories } from './workspace/dir-browser.js';
import { listWorkspaceTree, readWorkspaceFile } from './workspace/file-service.js';
import { getGitDiff, getGitStatus } from './workspace/git-service.js';

export const RestoreRpcParamsSchema = z.object({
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

export interface TrackedSession {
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

export interface NodeRpcContext {
  readonly backend: SessionBackendDriver;
  readonly codexAdapter: CodexAdapter;
  readonly sessions: ReadonlyMap<string, TrackedSession>;
  readonly browseRoots?: readonly string[];
  emitEvent(event: NodeEvent): void;
  pollOnce(forceSnapshot?: boolean): Promise<void>;
  getSessions(): SessionSummary[];
  requireSession(sessionId: string): TrackedSession;
  createManagedWindow(
    input: z.infer<typeof CreateSessionInputSchema>,
    options: { readonly shellOnly: boolean },
  ): Promise<SessionSummary | null>;
  getMergedTimeline(tracked: TrackedSession, limit: number): TimelineItem[];
  refreshPorts(): Promise<void>;
  getDiscoveredPorts(): DiscoveredPort[];
  allowPreviewPort(port: number): void;
}

export async function dispatchNodeRpc(
  ctx: NodeRpcContext,
  method: string,
  params: unknown,
): Promise<unknown> {
  switch (method) {
    case 'sessions.list':
      await ctx.pollOnce(true);
      return ctx.getSessions();

    case 'sessions.create': {
      const input = CreateSessionInputSchema.parse(params);
      return ctx.createManagedWindow(input, { shellOnly: false });
    }

    case 'records.restore': {
      const req = RestoreRpcParamsSchema.parse(params);
      return ctx.createManagedWindow(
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
      await ctx.backend.adoptSession(tmuxSessionId, true, agentKind);
      await ctx.pollOnce(true);
      const tracked = [...ctx.sessions.values()].find(
        (s) => s.pane.tmuxSessionId === tmuxSessionId || s.pane.paneId === tmuxSessionId,
      );
      if (tracked && displayName) {
        tracked.displayName = displayName;
        tracked.summary = { ...tracked.summary, displayName };
        ctx.emitEvent({ kind: 'session.updated', session: tracked.summary });
      }
      return tracked?.summary ?? null;
    }

    case 'sessions.update': {
      const { sessionId, patch } = z
        .object({ sessionId: z.string().min(1), patch: UpdateSessionInputSchema })
        .parse(params);
      const tracked = ctx.requireSession(sessionId);
      if (patch.displayName !== undefined) {
        tracked.displayName = patch.displayName;
      }
      if (patch.allowedPorts !== undefined) {
        tracked.allowedPorts = [...patch.allowedPorts];
      }
      if (patch.managed !== undefined || patch.agentKind !== undefined) {
        const adoptTarget =
          tracked.pane.backend === 'rex' ? tracked.pane.paneId : tracked.pane.tmuxSessionId;
        await ctx.backend.adoptSession(
          adoptTarget,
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
      ctx.emitEvent({ kind: 'session.updated', session: nextSummary });
      return nextSummary;
    }

    case 'sessions.kill': {
      const { sessionId } = z.object({ sessionId: z.string().min(1) }).parse(params);
      const tracked = ctx.requireSession(sessionId);
      if (tracked.pane.windowId || tracked.pane.backend === 'rex') {
        await ctx.backend.killWindow(
          tracked.pane.windowId,
          tracked.pane.paneId,
          tracked.pane.tmuxSessionId,
        );
      } else {
        await ctx.backend.killSession(tracked.pane.tmuxSessionId);
      }
      await ctx.pollOnce(true);
      return { killed: true };
    }

    case 'sessions.sendInput': {
      const { sessionId, input } = z
        .object({ sessionId: z.string().min(1), input: SessionInputSchema })
        .parse(params);
      const tracked = ctx.requireSession(sessionId);
      ctx.codexAdapter.noteInput(sessionId);
      await ctx.backend.sendInput(
        tracked.pane.paneId,
        input.text,
        input.submit,
        tracked.pane.tmuxSessionId,
      );
      if (
        input.submit &&
        (tracked.summary.agentKind === 'generic' || tracked.summary.agentKind === 'daemon')
      ) {
        const singleLine = input.text.trim();
        if (singleLine.length > 0 && !singleLine.includes('\n')) {
          const redacted = redactSensitiveText(singleLine).slice(0, 1024);
          ctx.emitEvent({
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
      const tracked = ctx.requireSession(sessionId);
      await executeSessionAction(ctx, tracked, action);
      return { ok: true };
    }

    case 'sessions.timeline': {
      const { sessionId, limit } = z
        .object({
          sessionId: z.string().min(1),
          limit: z.number().int().min(1).max(500).default(200),
        })
        .parse(params);
      const tracked = ctx.requireSession(sessionId);
      const items = ctx.getMergedTimeline(tracked, limit);
      return { items, hasMore: false };
    }

    case 'fs.dirs': {
      const { path: requestedPath } = z
        .object({ path: z.string().max(4096).optional() })
        .parse(params ?? {});
      return listNodeDirectories(requestedPath, { allowedRoots: ctx.browseRoots });
    }

    case 'files.tree': {
      const { sessionId, path: relPath } = z
        .object({ sessionId: z.string().min(1), path: z.string().default('.') })
        .parse(params);
      const tracked = ctx.requireSession(sessionId);
      return listWorkspaceTree(tracked.pane.cwd, relPath);
    }

    case 'files.read': {
      const { sessionId, path: relPath } = z
        .object({ sessionId: z.string().min(1), path: z.string().min(1) })
        .parse(params);
      const tracked = ctx.requireSession(sessionId);
      return readWorkspaceFile(tracked.pane.cwd, relPath);
    }

    case 'git.status': {
      const { sessionId } = z.object({ sessionId: z.string().min(1) }).parse(params);
      const tracked = ctx.requireSession(sessionId);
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
      const tracked = ctx.requireSession(sessionId);
      return getGitDiff(tracked.pane.cwd, { path: filePath, mode });
    }

    case 'ports.list':
      await ctx.refreshPorts();
      return ctx.getDiscoveredPorts();

    case 'ports.allow': {
      const { port } = z.object({ port: z.number().int().min(1024).max(65535) }).parse(params);
      ctx.allowPreviewPort(port);
      return { allowed: true, port };
    }

    default:
      throw new AppError('NOT_FOUND', `Unknown node RPC method: ${method}`);
  }
}

async function executeSessionAction(
  ctx: NodeRpcContext,
  tracked: TrackedSession,
  action: SessionAction,
): Promise<void> {
  const paneId = tracked.pane.paneId;
  const backendSessionId = tracked.pane.tmuxSessionId;
  const ts = Date.now();
  const isCodex = tracked.summary.agentKind === 'codex';

  switch (action.kind) {
    case 'approve': {
      const resolvedId = action.requestId ?? tracked.statusState.pendingApprovalIds[0] ?? 'manual';
      if (isCodex) {
        ctx.codexAdapter.noteApprovalResolved(tracked.summary.id, resolvedId, ts);
        await ctx.backend.sendKey(paneId, 'y', backendSessionId);
      } else {
        await ctx.backend.sendInput(paneId, 'y', true, backendSessionId);
      }
      tracked.statusState = applyStatusSignal(tracked.statusState, {
        type: 'approval_resolved',
        requestId: resolvedId,
        ts,
      });
      break;
    }
    case 'deny': {
      const resolvedId = action.requestId ?? tracked.statusState.pendingApprovalIds[0] ?? 'manual';
      if (isCodex) {
        ctx.codexAdapter.noteApprovalResolved(tracked.summary.id, resolvedId, ts);
        await ctx.backend.sendKey(paneId, 'Escape', backendSessionId);
      } else {
        await ctx.backend.sendInput(paneId, 'n', true, backendSessionId);
      }
      tracked.statusState = applyStatusSignal(tracked.statusState, {
        type: 'approval_resolved',
        requestId: resolvedId,
        ts,
      });
      break;
    }
    case 'interrupt':
      await ctx.backend.sendKey(paneId, 'C-c', backendSessionId);
      break;
    case 'focus':
      await ctx.backend.focusUnit?.(backendSessionId, paneId);
      break;
    case 'send_key':
      await ctx.backend.sendKey(paneId, action.key, backendSessionId);
      break;
  }

  tracked.summary = {
    ...tracked.summary,
    status: tracked.statusState.status,
    needsAttention: tracked.statusState.needsAttention,
    lastActivityAt: ts,
    updatedAt: ts,
  };
  ctx.emitEvent({ kind: 'session.updated', session: tracked.summary });
}
