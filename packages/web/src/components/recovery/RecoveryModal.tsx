import { useMemo, useState } from 'react';
import { History, Search, Star, X } from 'lucide-react';
import type {
  BatchRestoreInput,
  NodeSummary,
  RestoreRecordInput,
  RestoreRecordResult,
  TerminalRecord,
  UpdateTerminalRecordInput,
} from '@agent-hub/shared';
import { usePreferences } from '../../preferences/context.js';
import { filterRecords } from '../../utils/format.js';
import { RecoveryRecordCard } from './RecoveryRecordCard.js';

interface RecoveryModalProps {
  readonly nodes: readonly NodeSummary[];
  readonly records: readonly TerminalRecord[];
  readonly initialLifecycle?: 'recoverable' | 'live' | 'archived' | 'all';
  readonly onClose: () => void;
  readonly onRestoreRecord: (
    recordId: string,
    input: RestoreRecordInput,
  ) => Promise<RestoreRecordResult>;
  readonly onRestoreBatch: (input: BatchRestoreInput) => Promise<RestoreRecordResult[]>;
  readonly onUpdateRecord: (
    recordId: string,
    patch: UpdateTerminalRecordInput,
  ) => Promise<void>;
  readonly onDeleteRecord: (recordId: string) => Promise<void>;
  readonly onEditMeta: (record: TerminalRecord) => void;
  readonly onEditBeforeRestore: (record: TerminalRecord) => void;
}

export function RecoveryModal({
  nodes,
  records,
  initialLifecycle = 'recoverable',
  onClose,
  onRestoreRecord,
  onRestoreBatch,
  onUpdateRecord,
  onDeleteRecord,
  onEditMeta,
  onEditBeforeRestore,
}: RecoveryModalProps) {
  const { t } = usePreferences();
  const [lifecycleTab, setLifecycleTab] = useState<'recoverable' | 'live' | 'archived' | 'all'>(
    initialLifecycle,
  );
  const [query, setQuery] = useState('');
  const [nodeFilter, setNodeFilter] = useState('all');
  const [groupFilter, setGroupFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState<'all' | 'agents' | 'shells'>('all');
  const [pinnedOnly, setPinnedOnly] = useState(false);

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [tmuxStrategy, setTmuxStrategy] = useState<'preserve_session' | 'separate_sessions'>(
    'preserve_session',
  );
  const [autoRunCommands, setAutoRunCommands] = useState(false);
  const [busyRecordIds, setBusyRecordIds] = useState<ReadonlySet<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly ok: boolean;
    readonly summary: string;
    readonly errors: readonly string[];
  } | null>(null);

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const r of records) {
      if (r.groupName) {
        set.add(r.groupName);
      }
    }
    return [...set].sort();
  }, [records]);

  const counts = useMemo(
    () => ({
      recoverable: records.filter(
        (r) => r.lifecycle === 'recoverable' || r.lifecycle === 'disconnected',
      ).length,
      live: records.filter((r) => r.lifecycle === 'live').length,
      archived: records.filter((r) => r.lifecycle === 'archived').length,
      all: records.length,
    }),
    [records],
  );

  const filtered = useMemo(
    () =>
      filterRecords(records, {
        query,
        lifecycle: lifecycleTab,
        nodeId: nodeFilter,
        group: groupFilter,
        kindGroup: kindFilter,
        pinnedOnly,
      }),
    [records, query, lifecycleTab, nodeFilter, groupFilter, kindFilter, pinnedOnly],
  );

  const selectableInView = useMemo(
    () =>
      filtered.filter(
        (r) => r.lifecycle !== 'live' && nodeMap.get(r.nodeId)?.status === 'online',
      ),
    [filtered, nodeMap],
  );

  const handleToggleSelect = (recordId: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(recordId)) {
        next.delete(recordId);
      } else {
        next.add(recordId);
      }
      return next;
    });
  };

  const handleSelectAll = (): void => {
    setSelectedIds(new Set(selectableInView.map((r) => r.id)));
  };

  const handleClearSelection = (): void => {
    setSelectedIds(new Set());
  };

  const handleRestoreOne = async (
    record: TerminalRecord,
    input: RestoreRecordInput,
  ): Promise<void> => {
    setFeedback(null);
    setBusyRecordIds((prev) => new Set([...prev, record.id]));
    try {
      const result = await onRestoreRecord(record.id, input);
      if (result.ok) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(record.id);
          return next;
        });
        setFeedback({
          ok: true,
          summary: t('recovery.batchResultSummary', { ok: '1', total: '1' }),
          errors: [],
        });
      } else {
        setFeedback({
          ok: false,
          summary: t('recovery.batchResultSummary', { ok: '0', total: '1' }),
          errors: [result.error ?? 'Restore failed'],
        });
      }
    } catch (err) {
      setFeedback({
        ok: false,
        summary: t('recovery.batchResultSummary', { ok: '0', total: '1' }),
        errors: [err instanceof Error ? err.message : 'Restore failed'],
      });
    } finally {
      setBusyRecordIds((prev) => {
        const next = new Set(prev);
        next.delete(record.id);
        return next;
      });
    }
  };

  const handleBatchRestore = async (): Promise<void> => {
    const ids = [...selectedIds];
    if (ids.length === 0) {
      return;
    }
    setFeedback(null);
    setBatchBusy(true);
    try {
      const results = await onRestoreBatch({
        recordIds: ids,
        tmuxStrategy,
        autoRunCommands,
      });
      const okCount = results.filter((r) => r.ok).length;
      const errors = results.filter((r) => !r.ok).map((r) => r.error ?? r.recordId);
      setFeedback({
        ok: errors.length === 0,
        summary: t('recovery.batchResultSummary', {
          ok: String(okCount),
          total: String(results.length),
        }),
        errors,
      });
      setSelectedIds(new Set(results.filter((r) => !r.ok).map((r) => r.recordId)));
    } catch (err) {
      setFeedback({
        ok: false,
        summary: t('recovery.batchResultSummary', { ok: '0', total: String(ids.length) }),
        errors: [err instanceof Error ? err.message : 'Batch restore failed'],
      });
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2 sm:p-4 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        data-testid="recovery-modal"
        className="flex h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-[#121722] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
              <History className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100">{t('recovery.title')}</h2>
              <p className="text-xs text-slate-400">{t('recovery.subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Lifecycle Tabs & Filters */}
        <div className="space-y-2.5 border-b border-slate-800 bg-[#0d111a] px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1">
              {(
                [
                  ['recoverable', `${t('recovery.tabRecoverable')} (${counts.recoverable})`],
                  ['live', `${t('recovery.tabLive')} (${counts.live})`],
                  ['archived', `${t('recovery.tabArchived')} (${counts.archived})`],
                  ['all', `${t('recovery.tabAll')} (${counts.all})`],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  data-testid={`recovery-tab-${tab}`}
                  onClick={() => setLifecycleTab(tab)}
                  className={`rounded-lg px-3 py-1 text-xs font-medium transition ${
                    lifecycleTab === tab
                      ? 'border border-sky-500/40 bg-sky-500/20 text-sky-300'
                      : 'border border-transparent text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {selectableInView.length > 0 && (
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={handleSelectAll}
                  className="text-sky-400 hover:text-sky-300"
                >
                  {t('recovery.selectAll')}
                </button>
                {selectedIds.size > 0 && (
                  <button
                    type="button"
                    onClick={handleClearSelection}
                    className="text-slate-400 hover:text-slate-200"
                  >
                    {t('recovery.clearSelection')}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('recovery.searchPlaceholder')}
                data-testid="recovery-search-input"
                className="w-full rounded-lg border border-slate-800 bg-[#090c12] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500/60"
              />
            </div>

            <select
              value={nodeFilter}
              onChange={(e) => setNodeFilter(e.target.value)}
              className="rounded-lg border border-slate-800 bg-[#090c12] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-500/60"
            >
              <option value="all">{t('recovery.filterAllNodes')}</option>
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                </option>
              ))}
            </select>

            <select
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
              className="rounded-lg border border-slate-800 bg-[#090c12] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-500/60"
            >
              <option value="all">{t('recovery.filterAllGroups')}</option>
              {groups.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>

            <select
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as 'all' | 'agents' | 'shells')}
              className="rounded-lg border border-slate-800 bg-[#090c12] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-500/60"
            >
              <option value="all">{t('recovery.filterAllKinds')}</option>
              <option value="agents">{t('recovery.filterAgents')}</option>
              <option value="shells">{t('recovery.filterShells')}</option>
            </select>

            <button
              type="button"
              onClick={() => setPinnedOnly((prev) => !prev)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                pinnedOnly
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                  : 'border-slate-800 bg-[#090c12] text-slate-400 hover:text-slate-200'
              }`}
            >
              <Star className={`h-3.5 w-3.5 ${pinnedOnly ? 'fill-amber-400 text-amber-400' : ''}`} />
              <span>{t('recovery.filterPinnedOnly')}</span>
            </button>
          </div>
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div
            data-testid="recovery-feedback"
            className={`border-b px-5 py-2.5 text-xs ${
              feedback.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
            }`}
          >
            <div className="font-medium">{feedback.summary}</div>
            {feedback.errors.length > 0 && (
              <ul className="mt-1 list-disc pl-4 text-[11px] text-rose-300">
                {feedback.errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Record Cards */}
        <div className="flex-1 space-y-2.5 overflow-y-auto p-5">
          {filtered.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-500">{t('recovery.empty')}</div>
          ) : (
            filtered.map((record) => (
              <RecoveryRecordCard
                key={record.id}
                record={record}
                node={nodeMap.get(record.nodeId)}
                selected={selectedIds.has(record.id)}
                busy={batchBusy || busyRecordIds.has(record.id)}
                onToggleSelect={handleToggleSelect}
                onTogglePin={(rec) => void onUpdateRecord(rec.id, { pinned: !rec.pinned })}
                onEditMeta={onEditMeta}
                onRestore={(rec, input) => void handleRestoreOne(rec, input)}
                onEditBeforeRestore={onEditBeforeRestore}
                onArchiveToggle={(rec) =>
                  void onUpdateRecord(rec.id, {
                    lifecycle: rec.lifecycle === 'archived' ? 'recoverable' : 'archived',
                  })
                }
                onDelete={(rec) => void onDeleteRecord(rec.id)}
              />
            ))
          )}
        </div>

        {/* Sticky Batch Restore Footer */}
        {selectedIds.size > 0 && (
          <div
            data-testid="recovery-batch-bar"
            className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-[#0d111a] px-5 py-3"
          >
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
              <span className="font-semibold text-sky-300">
                {t('recovery.selectedCount', { count: String(selectedIds.size) })}
              </span>

              <label className="flex items-center gap-1.5">
                <span className="text-slate-400">{t('recovery.strategyLabel')}</span>
                <select
                  value={tmuxStrategy}
                  onChange={(e) =>
                    setTmuxStrategy(e.target.value as 'preserve_session' | 'separate_sessions')
                  }
                  className="rounded-md border border-slate-700 bg-[#090c12] px-2 py-1 text-xs text-slate-200 outline-none"
                >
                  <option value="preserve_session">{t('recovery.strategyPreserve')}</option>
                  <option value="separate_sessions">{t('recovery.strategySeparate')}</option>
                </select>
              </label>

              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={autoRunCommands}
                  onChange={(e) => setAutoRunCommands(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 text-sky-500"
                />
                <span className="text-slate-300">{t('recovery.autoRunToggle')}</span>
              </label>
            </div>

            <button
              type="button"
              disabled={batchBusy}
              data-testid="recovery-batch-submit"
              onClick={() => void handleBatchRestore()}
              className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
            >
              {batchBusy
                ? t('recovery.batchRestoring', { count: String(selectedIds.size) })
                : t('recovery.batchRestore', { count: String(selectedIds.size) })}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
