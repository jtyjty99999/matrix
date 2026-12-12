import { useState } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderOpen,
  GitBranch,
  Pencil,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Star,
  Terminal,
  Trash2,
} from 'lucide-react';
import type {
  NodeSummary,
  RestoreRecordInput,
  TerminalRecord,
  TerminalRecordLifecycle,
} from '@agent-hub/shared';
import { usePreferences } from '../../preferences/context.js';
import type { TranslationKey } from '../../preferences/translations.js';
import { formatRelativeTime, getRecordDisplayTitle, shortenCwd } from '../../utils/format.js';
import { AgentBadge } from '../common/StatusPill.js';

interface RecoveryRecordCardProps {
  readonly record: TerminalRecord;
  readonly node: NodeSummary | undefined;
  readonly selected: boolean;
  readonly busy: boolean;
  readonly onToggleSelect: (recordId: string) => void;
  readonly onTogglePin: (record: TerminalRecord) => void;
  readonly onEditMeta: (record: TerminalRecord) => void;
  readonly onRestore: (record: TerminalRecord, input: RestoreRecordInput) => void;
  readonly onEditBeforeRestore: (record: TerminalRecord) => void;
  readonly onArchiveToggle: (record: TerminalRecord) => void;
  readonly onDelete: (record: TerminalRecord) => void;
}

const LIFECYCLE_BADGE: Record<
  TerminalRecordLifecycle,
  { readonly cls: string; readonly labelKey: TranslationKey }
> = {
  live: {
    cls: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
    labelKey: 'recovery.liveBadge',
  },
  recoverable: {
    cls: 'border-sky-500/35 bg-sky-500/15 text-sky-300',
    labelKey: 'recovery.recoverableBadge',
  },
  disconnected: {
    cls: 'border-amber-500/35 bg-amber-500/15 text-amber-300',
    labelKey: 'recovery.disconnectedBadge',
  },
  archived: {
    cls: 'border-slate-600/50 bg-slate-700/40 text-slate-400',
    labelKey: 'recovery.archivedBadge',
  },
};

export function RecoveryRecordCard({
  record,
  node,
  selected,
  busy,
  onToggleSelect,
  onTogglePin,
  onEditMeta,
  onRestore,
  onEditBeforeRestore,
  onArchiveToggle,
  onDelete,
}: RecoveryRecordCardProps) {
  const { t } = usePreferences();
  const [expanded, setExpanded] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const isLive = record.lifecycle === 'live';
  const nodeOnline = node?.status === 'online';
  const canRestore = !isLive && nodeOnline && !busy;
  const primaryCommand = record.resumeCommand || record.lastRunningCommand || record.launchCommand;
  const rerunCommand = record.lastRunningCommand || record.launchCommand;
  const badge = LIFECYCLE_BADGE[record.lifecycle];
  const recentCommands = [...record.commandHistory].reverse();

  const copyText = (key: string, text: string): void => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
  };

  return (
    <div
      data-testid={`recovery-card-${record.id}`}
      className={`rounded-xl border p-3.5 transition ${
        selected
          ? 'border-sky-500/60 bg-sky-500/10'
          : 'border-slate-800/90 bg-[#0d111a] hover:border-slate-700'
      }`}
    >
      <div className="flex items-start gap-3">
        {!isLive && (
          <input
            type="checkbox"
            checked={selected}
            disabled={!nodeOnline || busy}
            onChange={() => onToggleSelect(record.id)}
            aria-label={`Select ${getRecordDisplayTitle(record)}`}
            data-testid={`recovery-select-${record.id}`}
            className="mt-1 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 text-sky-500 disabled:opacity-40"
          />
        )}

        <div className="min-w-0 flex-1 space-y-2">
          {/* Header line */}
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-sm font-semibold text-slate-100">
                  {getRecordDisplayTitle(record)}
                </span>
                <AgentBadge kind={record.agentKind} />
                <span
                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}
                >
                  {t(badge.labelKey)}
                </span>
                {record.groupName && (
                  <span className="rounded-md border border-slate-700/80 bg-slate-800/70 px-1.5 py-0.5 text-[10px] text-slate-300">
                    {record.groupName}
                  </span>
                )}
              </div>

              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                <span className="font-mono text-slate-300">{node?.name ?? record.nodeId}</span>
                <span className="font-mono text-slate-500">
                  tmux:{record.tmuxSessionName}:{record.tmuxWindowName}
                </span>
                <span className="inline-flex items-center gap-1 font-mono" title={record.cwd}>
                  <FolderOpen className="h-3 w-3 text-slate-500" />
                  {shortenCwd(record.cwd)}
                </span>
                {record.gitBranch && (
                  <span className="inline-flex items-center gap-1 font-mono text-sky-300/90">
                    <GitBranch className="h-3 w-3" />
                    {record.gitBranch}
                  </span>
                )}
                {record.lastPorts.map((port) => (
                  <span
                    key={port}
                    className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.2 font-mono text-[10px] text-emerald-300"
                  >
                    :{port}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <span className="mr-1 text-[10px] text-slate-500">
                {formatRelativeTime(record.stoppedAt ?? record.lastSeenAt)}
              </span>
              <button
                type="button"
                onClick={() => onTogglePin(record)}
                title={t('record.pinned')}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-amber-300"
              >
                <Star
                  className={`h-3.5 w-3.5 ${
                    record.pinned ? 'fill-amber-400 text-amber-400' : ''
                  }`}
                />
              </button>
              <button
                type="button"
                onClick={() => onEditMeta(record)}
                title={t('roster.editMeta')}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {record.note && (
            <p className="rounded-lg border border-slate-800/80 bg-[#090c12] px-2.5 py-1.5 text-xs text-slate-300">
              {record.note}
            </p>
          )}

          {primaryCommand && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#090c12] px-2.5 py-1.5 font-mono text-[11px] text-slate-300">
              <span className="truncate">{primaryCommand}</span>
              <button
                type="button"
                onClick={() => copyText('primary', primaryCommand)}
                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                {copiedKey === 'primary' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" />
                    <span>{t('recovery.copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>{t('recovery.copyCmd')}</span>
                  </>
                )}
              </button>
            </div>
          )}

          {/* Action Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {!isLive && record.resumeCommand && (
                <button
                  type="button"
                  disabled={!canRestore}
                  data-testid={`restore-agent-${record.id}`}
                  onClick={() =>
                    onRestore(record, { mode: 'resume_agent', attachExistingSession: true })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-40"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{busy ? t('recovery.restoring') : t('recovery.resumeAgent')}</span>
                </button>
              )}

              {!isLive && (
                <button
                  type="button"
                  disabled={!canRestore}
                  data-testid={`restore-shell-${record.id}`}
                  onClick={() =>
                    onRestore(record, { mode: 'shell_only', attachExistingSession: true })
                  }
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:opacity-40 ${
                    record.resumeCommand
                      ? 'border border-slate-700 bg-slate-800/70 text-slate-200 hover:bg-slate-700'
                      : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                  }`}
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>{busy ? t('recovery.restoring') : t('recovery.openShell')}</span>
                </button>
              )}

              {!isLive && !record.resumeCommand && rerunCommand && (
                <button
                  type="button"
                  disabled={!canRestore}
                  data-testid={`restore-rerun-${record.id}`}
                  onClick={() =>
                    onRestore(record, { mode: 'rerun_last', attachExistingSession: true })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-40"
                >
                  <Play className="h-3 w-3 text-emerald-400" />
                  <span>{t('recovery.rerunLast')}</span>
                </button>
              )}

              {!isLive && (
                <button
                  type="button"
                  onClick={() => onEditBeforeRestore(record)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 px-2.5 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800"
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  <span>{t('recovery.editRestore')}</span>
                </button>
              )}

              {!isLive && !nodeOnline && (
                <span className="text-[11px] text-amber-400">{t('recovery.nodeOfflineHint')}</span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                data-testid={`recovery-toggle-details-${record.id}`}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-800 px-2 py-1 text-[11px] text-slate-400 hover:border-slate-700 hover:text-slate-200"
              >
                {expanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                <span>
                  {t('recovery.detailsToggle')} ({record.commandHistory.length})
                </span>
              </button>

              {!isLive && (
                <>
                  <button
                    type="button"
                    onClick={() => onArchiveToggle(record)}
                    title={
                      record.lifecycle === 'archived'
                        ? t('recovery.unarchive')
                        : t('recovery.archive')
                    }
                    className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                  >
                    {record.lifecycle === 'archived' ? (
                      <RotateCcw className="h-3.5 w-3.5" />
                    ) : (
                      <Archive className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDelete(record)}
                    title={t('recovery.delete')}
                    className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Expandable Command History & Snapshot */}
          {expanded && (
            <div className="mt-2 grid grid-cols-1 gap-3 rounded-lg border border-slate-800/80 bg-[#080b10] p-3 lg:grid-cols-2">
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  {t('recovery.commandHistory')}
                </div>
                {recentCommands.length === 0 ? (
                  <p className="text-xs text-slate-500">{t('recovery.noCommands')}</p>
                ) : (
                  <div className="max-h-44 space-y-1 overflow-y-auto pr-1">
                    {recentCommands.slice(0, 15).map((entry, idx) => {
                      const copyId = `cmd-${idx}`;
                      return (
                        <div
                          key={`${entry.startedAt}-${idx}`}
                          className="flex items-center justify-between gap-2 rounded border border-slate-800/80 bg-[#0d111a] px-2 py-1 font-mono text-[11px] text-slate-300"
                        >
                          <span className="truncate" title={entry.command}>
                            {entry.command}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => copyText(copyId, entry.command)}
                              className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                              title={t('recovery.copyCmd')}
                            >
                              {copiedKey === copyId ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                            {canRestore && (
                              <button
                                type="button"
                                onClick={() =>
                                  onRestore(record, {
                                    mode: 'custom',
                                    customCommand: entry.command,
                                    attachExistingSession: true,
                                  })
                                }
                                className="rounded border border-sky-500/35 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-sans font-medium text-sky-300 hover:bg-sky-500/25"
                              >
                                {t('recovery.runThisCmd')}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  {t('recovery.outputSnapshot')}
                </div>
                {record.lastOutputSnapshot ? (
                  <pre className="max-h-44 overflow-auto rounded border border-slate-800/80 bg-[#05070b] p-2 font-mono text-[11px] leading-relaxed text-slate-300 whitespace-pre-wrap">
                    {record.lastOutputSnapshot}
                  </pre>
                ) : (
                  <p className="text-xs text-slate-500">{t('recovery.noSnapshot')}</p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
