import type { AgentKind, SessionStatus } from '@agent-hub/shared';
import { usePreferences } from '../../preferences/context.js';
import type { TranslationKey } from '../../preferences/translations.js';

interface StatusPillProps {
  readonly status: SessionStatus;
  readonly compact?: boolean;
}

const STATUS_STYLE: Record<
  SessionStatus,
  { readonly dot: string; readonly badge: string; readonly labelKey: TranslationKey }
> = {
  waiting_approval: {
    dot: 'bg-amber-400 animate-pulse',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    labelKey: 'status.waiting_approval',
  },
  error: {
    dot: 'bg-rose-400',
    badge: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    labelKey: 'status.error',
  },
  running: {
    dot: 'bg-emerald-400 animate-pulse',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    labelKey: 'status.running',
  },
  idle: {
    dot: 'bg-sky-400',
    badge: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    labelKey: 'status.idle',
  },
  offline: {
    dot: 'bg-slate-500',
    badge: 'bg-slate-700/40 text-slate-400 border-slate-600/40',
    labelKey: 'status.offline',
  },
};

export function StatusPill({ status, compact = false }: StatusPillProps) {
  const { t } = usePreferences();
  const cfg = STATUS_STYLE[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${cfg.badge}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />
      {!compact && <span>{t(cfg.labelKey)}</span>}
    </span>
  );
}

const AGENT_LABELS: Record<AgentKind, { readonly label: string; readonly cls: string }> = {
  claude: { label: 'Claude', cls: 'bg-orange-500/15 text-orange-300 border-orange-500/30' },
  dsh: { label: 'DSH', cls: 'bg-violet-500/15 text-violet-300 border-violet-500/30' },
  codex: { label: 'Codex', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  generic: { label: 'CLI', cls: 'bg-slate-700/50 text-slate-300 border-slate-600/40' },
  daemon: { label: 'Daemon', cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30' },
};

interface AgentBadgeProps {
  readonly kind: AgentKind;
}

export function AgentBadge({ kind }: AgentBadgeProps) {
  const cfg = AGENT_LABELS[kind];
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${cfg.cls}`}
    >
      {cfg.label}
    </span>
  );
}
