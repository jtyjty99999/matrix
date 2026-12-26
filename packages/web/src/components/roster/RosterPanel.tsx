import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  FolderKanban,
  GitBranch,
  History,
  Pencil,
  Plus,
  Search,
  Server,
  Sparkles,
  Star,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  NodeSummary,
  SessionStatus,
  SessionSummary,
  TerminalRecord,
} from '@agent-hub/shared';
import {
  filterSessions,
  formatRelativeTime,
  formatTokenUsage,
  getDisplayTitle,
  shortenCwd,
} from '../../utils/format.js';
import { usePreferences } from '../../preferences/context.js';
import { PreferencesBar } from '../common/PreferencesBar.js';
import { NativePairButton } from '../mobile/NativePairButton.js';
import { AgentBadge, StatusPill } from '../common/StatusPill.js';

interface RosterPanelProps {
  readonly nodes: readonly NodeSummary[];
  readonly sessions: readonly SessionSummary[];
  readonly records?: readonly TerminalRecord[];
  readonly recoverableCount?: number;
  readonly selectedSessionId: string | null;
  readonly wsConnected: boolean;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onOpenCreate: () => void;
  readonly onOpenNodes: () => void;
  readonly onOpenRecovery?: () => void;
  readonly onEditSessionMeta?: (session: SessionSummary) => void;
  readonly onAdoptSession: (session: SessionSummary) => void;
}

type FilterOption = 'all' | 'attention' | SessionStatus;
type GroupMode = 'node' | 'group';

export function RosterPanel({
  nodes,
  sessions,
  records = [],
  recoverableCount = 0,
  selectedSessionId,
  wsConnected,
  onSelectSession,
  onOpenCreate,
  onOpenNodes,
  onOpenRecovery,
  onEditSessionMeta,
  onAdoptSession,
}: RosterPanelProps) {
  const { t } = usePreferences();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<FilterOption>('all');
  const [groupMode, setGroupMode] = useState<GroupMode>('node');

  const attentionSessions = useMemo(
    () => sessions.filter((s) => s.needsAttention),
    [sessions],
  );

  const filtered = useMemo(
    () => filterSessions(sessions, query, statusFilter),
    [sessions, query, statusFilter],
  );

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const recordBySessionId = useMemo(() => {
    const map = new Map<string, TerminalRecord>();
    for (const r of records) {
      if (r.liveSessionId) {
        map.set(r.liveSessionId, r);
      }
      map.set(r.id, r);
    }
    return map;
  }, [records]);

  const sections = useMemo(() => {
    const groups = new Map<string, SessionSummary[]>();
    for (const s of filtered) {
      const rec =
        (s.meta.recordId ? recordBySessionId.get(s.meta.recordId) : undefined) ??
        recordBySessionId.get(s.id);
      const key =
        groupMode === 'node'
          ? s.nodeId
          : rec?.groupName || s.meta.groupName || t('roster.ungrouped');
      const list = groups.get(key) ?? [];
      list.push(s);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [filtered, groupMode, recordBySessionId, t]);

  return (
    <aside className="flex h-full flex-col border-r border-slate-800/80 bg-[#0d111a]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3.5 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))]">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight text-slate-100">
              {t('app.brand')}
            </h1>
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              {wsConnected ? (
                <Wifi className="h-3 w-3 text-emerald-400" />
              ) : (
                <WifiOff className="h-3 w-3 text-amber-400" />
              )}
              <span>
                {nodes.filter((n) => n.status === 'online').length}/{nodes.length}{' '}
                {t('roster.nodes')} · {sessions.length} {t('roster.agents')}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="md:hidden">
            <PreferencesBar compact />
          </div>
          <NativePairButton variant="header" />
          {onOpenRecovery && (
            <button
              type="button"
              onClick={onOpenRecovery}
              title={t('roster.recoveryCenterTitle')}
              data-testid="open-recovery-btn"
              className="relative rounded-lg border border-slate-700/80 bg-slate-800/60 p-1.5 text-slate-300 transition hover:border-sky-500/50 hover:text-sky-300"
            >
              <History className="h-4 w-4" />
              {recoverableCount > 0 && (
                <span
                  data-testid="recovery-count-badge"
                  className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-sky-500 px-1 text-[9px] font-bold text-slate-950"
                >
                  {recoverableCount}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenNodes}
            title={t('roster.manageNodes')}
            data-testid="open-nodes-btn"
            className="rounded-lg border border-slate-700/80 bg-slate-800/60 p-1.5 text-slate-300 transition hover:border-slate-600 hover:text-white"
          >
            <Server className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onOpenCreate}
            data-testid="new-session-btn"
            className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('roster.new')}</span>
          </button>
        </div>
      </div>

      {/* Needs-Attention Bar */}
      {attentionSessions.length > 0 && (
        <div className="border-b border-amber-500/20 bg-amber-500/10 px-3 py-2">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>
              {t('roster.needsAttention')} ({attentionSessions.length})
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {attentionSessions.slice(0, 4).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => onSelectSession(s.id)}
                className="max-w-full truncate rounded-md border border-amber-400/30 bg-amber-950/60 px-2 py-0.5 text-xs text-amber-200 transition hover:bg-amber-900/70"
              >
                {getDisplayTitle(s)}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Search, Grouping & Filter */}
      <div className="space-y-2 border-b border-slate-800/80 p-3">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('roster.searchPlaceholder')}
              className="w-full rounded-lg border border-slate-800 bg-[#0a0d14] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500/60"
            />
          </div>
          <div className="flex shrink-0 rounded-lg border border-slate-800 bg-[#0a0d14] p-0.5">
            <button
              type="button"
              onClick={() => setGroupMode('node')}
              title={t('roster.groupByNode')}
              data-testid="roster-group-node"
              className={`rounded-md p-1 transition ${
                groupMode === 'node'
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              <Server className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setGroupMode('group')}
              title={t('roster.groupByGroup')}
              data-testid="roster-group-group"
              className={`rounded-md p-1 transition ${
                groupMode === 'group'
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              <FolderKanban className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1">
          {(
            [
              ['all', t('roster.filterAll')],
              ['attention', t('roster.filterAttention')],
              ['running', t('roster.filterRunning')],
              ['waiting_approval', t('roster.filterApproval')],
              ['idle', t('roster.filterIdle')],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                statusFilter === key
                  ? 'border border-sky-500/40 bg-sky-500/20 text-sky-300'
                  : 'border border-transparent text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
          {onOpenRecovery && recoverableCount > 0 && (
            <button
              type="button"
              onClick={onOpenRecovery}
              data-testid="roster-recoverable-chip"
              className="inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-300 transition hover:bg-sky-500/20"
            >
              <History className="h-3 w-3" />
              <span>
                {t('roster.recoverableChip')} ({recoverableCount})
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Grouped Employee Roster */}
      <div className="flex-1 space-y-4 overflow-y-auto p-2">
        {sections.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-slate-500">
            {t('roster.emptyLine1')}
            <br />
            {t('roster.emptyLine2Prefix')}{' '}
            <strong className="text-slate-300">{t('roster.new')}</strong>{' '}
            {t('roster.emptyLine2Suffix')}
          </div>
        ) : (
          sections.map(([sectionKey, sectionSessions]) => {
            const node = groupMode === 'node' ? nodeMap.get(sectionKey) : undefined;
            return (
              <div key={sectionKey} className="space-y-1.5">
                <div className="flex items-center justify-between px-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <span className="truncate">
                    {groupMode === 'node' ? (node?.name ?? sectionKey) : sectionKey}
                  </span>
                  {groupMode === 'node' ? (
                    <span
                      className={
                        node?.status === 'online' ? 'text-emerald-400' : 'text-slate-500'
                      }
                    >
                      {node?.status === 'online' ? t('roster.online') : t('roster.offline')}
                    </span>
                  ) : (
                    <span className="text-slate-500">{sectionSessions.length}</span>
                  )}
                </div>

                {sectionSessions.map((session) => {
                  const selected = session.id === selectedSessionId;
                  const tokenStr = formatTokenUsage(session.usage);
                  const rec =
                    (session.meta.recordId
                      ? recordBySessionId.get(session.meta.recordId)
                      : undefined) ?? recordBySessionId.get(session.id);
                  const groupLabel = rec?.groupName || session.meta.groupName;
                  const windowLabel =
                    session.meta.windowName && session.meta.windowName !== session.tmuxName
                      ? `${session.tmuxName}:${session.meta.windowName}`
                      : null;
                  return (
                    <div
                      key={session.id}
                      onClick={() => onSelectSession(session.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          onSelectSession(session.id);
                        }
                      }}
                      data-testid={`roster-session-${session.tmuxName}`}
                      className={`group cursor-pointer rounded-xl border p-2.5 transition ${
                        selected
                          ? 'border-sky-500/50 bg-sky-500/10'
                          : session.needsAttention
                            ? 'border-amber-500/35 bg-amber-500/5 hover:border-amber-400/50'
                            : 'border-slate-800/80 bg-[#121722] hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            {rec?.pinned && (
                              <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />
                            )}
                            <span className="truncate text-sm font-medium text-slate-100">
                              {getDisplayTitle(session)}
                            </span>
                            {session.needsAttention && (
                              <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <AgentBadge kind={session.agentKind} />
                            {session.meta.backend === 'rex' && (
                              <span
                                data-testid={`rex-badge-${session.id}`}
                                className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-emerald-300"
                              >
                                Rex
                              </span>
                            )}
                            <StatusPill status={session.status} />
                            {groupMode === 'node' && groupLabel && (
                              <span className="rounded border border-slate-700/80 bg-slate-800/60 px-1.5 py-0.5 text-[10px] text-slate-300">
                                {groupLabel}
                              </span>
                            )}
                            {windowLabel && (
                              <span className="font-mono text-[10px] text-slate-500">
                                {windowLabel}
                              </span>
                            )}
                            {!session.managed && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onAdoptSession(session);
                                }}
                                className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 hover:bg-sky-500/25"
                              >
                                {t('roster.adopt')}
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {onEditSessionMeta && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onEditSessionMeta(session);
                              }}
                              title={t('roster.editMeta')}
                              className="rounded p-0.5 text-slate-500 opacity-0 transition hover:bg-slate-800 hover:text-slate-200 group-hover:opacity-100 focus:opacity-100"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          )}
                          <span className="text-[10px] text-slate-500">
                            {formatRelativeTime(session.lastActivityAt)}
                          </span>
                        </div>
                      </div>

                      <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-slate-400">
                        <span className="truncate font-mono">{shortenCwd(session.cwd)}</span>
                        <div className="flex shrink-0 items-center gap-2">
                          {rec && rec.lastPorts.length > 0 && (
                            <span className="font-mono text-[10px] text-emerald-400">
                              :{rec.lastPorts[0]}
                            </span>
                          )}
                          {session.meta.gitBranch && (
                            <span className="inline-flex items-center gap-0.5 font-mono text-slate-400">
                              <GitBranch className="h-3 w-3" />
                              {session.meta.gitBranch}
                            </span>
                          )}
                          {tokenStr && <span className="text-slate-500">{tokenStr}</span>}
                        </div>
                      </div>

                      {session.meta.lastSnippet && (
                        <p className="mt-1.5 truncate text-[11px] text-slate-400">
                          {session.meta.lastSnippet}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
