import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Send,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import type { SessionAction, SessionSummary, TimelineItem } from '@agent-hub/shared';
import { usePreferences } from '../../preferences/context.js';
import { formatRelativeTime, renderSafeMarkdown } from '../../utils/format.js';

interface ChatConsoleProps {
  readonly session: SessionSummary;
  readonly items: readonly TimelineItem[];
  readonly loading?: boolean;
  readonly loadError?: string | null;
  readonly onRetryLoad?: () => void;
  readonly draftPrefill?: string;
  readonly onConsumePrefill?: () => void;
  readonly onSendInput: (text: string) => Promise<void>;
  readonly onSendAction: (action: SessionAction) => Promise<void>;
}

function CollapsibleCard({
  icon,
  title,
  badge,
  children,
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly badge?: string;
  readonly children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0d111a]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs text-slate-300 hover:bg-slate-800/40"
      >
        <div className="flex min-w-0 items-center gap-2">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          {icon}
          <span className="truncate font-mono">{title}</span>
        </div>
        {badge && (
          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
            {badge}
          </span>
        )}
      </button>
      {open && <div className="border-t border-slate-800/80 p-3">{children}</div>}
    </div>
  );
}

export function ChatConsole({
  session,
  items,
  loading = false,
  loadError = null,
  onRetryLoad,
  draftPrefill,
  onConsumePrefill,
  onSendInput,
  onSendAction,
}: ChatConsoleProps) {
  const { t } = usePreferences();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (draftPrefill) {
      setDraft((prev) => (prev ? `${prev}\n\n${draftPrefill}` : draftPrefill));
      onConsumePrefill?.();
    }
  }, [draftPrefill, onConsumePrefill]);

  useEffect(() => {
    if (typeof bottomRef.current?.scrollIntoView === 'function') {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [items.length]);

  const submitPrompt = async (): Promise<void> => {
    const trimmed = draft.trim();
    if (!trimmed || sending) {
      return;
    }
    setSendError(null);
    setSending(true);
    try {
      await onSendInput(trimmed);
      setDraft('');
    } catch (err: unknown) {
      setSendError(err instanceof Error && err.message ? err.message : 'Failed to send message');
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: FormEvent): void => {
    e.preventDefault();
    void submitPrompt();
  };

  return (
    <div className="flex h-full flex-col bg-[#0b0e14]">
      {/* Approval Banner */}
      {session.status === 'waiting_approval' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5">
          <div className="flex items-center gap-2 text-xs text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              <strong>{t('chat.waitingApproval')}</strong>{' '}
              {session.meta.lastSnippet ?? t('chat.approvalFallback')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void onSendAction({ kind: 'approve' })}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
            >
              <Check className="h-3.5 w-3.5" />
              <span>{t('chat.approve')}</span>
            </button>
            <button
              type="button"
              onClick={() => void onSendAction({ kind: 'deny' })}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
            >
              <X className="h-3.5 w-3.5" />
              <span>{t('chat.deny')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Timeline Stream */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
        {items.length === 0 && loading ? (
          <div
            data-testid="chat-loading"
            className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-slate-400"
          >
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-700 border-t-sky-400" />
            <p>{t('chat.loadingHistory')}</p>
          </div>
        ) : items.length === 0 && loadError ? (
          <div
            data-testid="chat-load-error"
            className="flex h-full flex-col items-center justify-center gap-2.5 text-center text-xs text-rose-300"
          >
            <p>{t('chat.loadFailed')}</p>
            <p className="max-w-sm text-[11px] text-slate-400">{loadError}</p>
            {onRetryLoad && (
              <button
                type="button"
                onClick={onRetryLoad}
                data-testid="chat-retry-load"
                className="rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/50 hover:text-sky-300"
              >
                {t('chat.retry')}
              </button>
            )}
          </div>
        ) : items.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-xs text-slate-500">
            <p className="text-sm font-medium text-slate-300">{t('chat.emptyTitle')}</p>
            <p className="mt-1 max-w-sm">
              {t('chat.emptyBodyPrefix')}{' '}
              <strong className="text-slate-300">{t('tabs.terminal')}</strong>{' '}
              {t('chat.emptyBodySuffix')}
            </p>
          </div>
        ) : (
          items.map((item) => {
            switch (item.kind) {
              case 'user_message':
                return (
                  <div key={item.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl rounded-br-sm border border-sky-500/30 bg-sky-500/15 px-3.5 py-2.5 text-sm text-slate-100 whitespace-pre-wrap">
                      {item.text}
                      <div className="mt-1 text-right text-[10px] text-sky-300/60">
                        {formatRelativeTime(item.ts)}
                      </div>
                    </div>
                  </div>
                );

              case 'assistant_text':
                return (
                  <div
                    key={item.id}
                    className="max-w-[92%] rounded-2xl rounded-bl-sm border border-slate-800 bg-[#121722] px-4 py-3"
                  >
                    <div
                      className="agent-markdown"
                      dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(item.text) }}
                    />
                    <div className="mt-1.5 text-[10px] text-slate-500">
                      {formatRelativeTime(item.ts)}
                    </div>
                  </div>
                );

              case 'thinking':
                return (
                  <CollapsibleCard
                    key={item.id}
                    icon={<Brain className="h-3.5 w-3.5 text-violet-400" />}
                    title={t('chat.reasoning')}
                    badge={`${item.text.length} ${t('chat.chars')}`}
                  >
                    <pre className="whitespace-pre-wrap font-mono text-xs text-slate-400">
                      {item.text}
                    </pre>
                  </CollapsibleCard>
                );

              case 'tool_call': {
                const inputStr =
                  item.input === undefined
                    ? ''
                    : typeof item.input === 'string'
                      ? item.input
                      : JSON.stringify(item.input, null, 2);
                return (
                  <CollapsibleCard
                    key={item.id}
                    icon={<Wrench className="h-3.5 w-3.5 text-sky-400" />}
                    title={item.name}
                    badge={item.status}
                  >
                    {inputStr && (
                      <div className="mb-2">
                        <div className="mb-1 text-[10px] font-semibold uppercase text-slate-500">
                          {t('chat.input')}
                        </div>
                        <pre className="max-h-48 overflow-auto rounded bg-[#090c12] p-2 font-mono text-[11px] text-slate-300">
                          {inputStr}
                        </pre>
                      </div>
                    )}
                    {item.output && (
                      <div>
                        <div className="mb-1 text-[10px] font-semibold uppercase text-slate-500">
                          {t('chat.output')}
                        </div>
                        <pre className="max-h-56 overflow-auto rounded bg-[#090c12] p-2 font-mono text-[11px] text-slate-300">
                          {item.output}
                        </pre>
                      </div>
                    )}
                  </CollapsibleCard>
                );
              }

              case 'approval_request':
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
                  >
                    <span className="font-semibold uppercase">
                      {t('chat.approvalLabel')} ({item.source} · {item.toolName}):{' '}
                    </span>
                    {item.summary}
                  </div>
                );

              case 'system_notice':
                return (
                  <div
                    key={item.id}
                    className="rounded-lg border border-slate-800/80 bg-[#0d111a] px-3 py-1.5 font-mono text-[11px] text-slate-400 whitespace-pre-wrap"
                  >
                    {item.text}
                  </div>
                );

              case 'usage_summary':
                return (
                  <div key={item.id} className="text-center font-mono text-[10px] text-slate-500">
                    {t('chat.usage')} {item.inputTokens} {t('chat.in')} · {item.outputTokens}{' '}
                    {t('chat.out')}
                  </div>
                );
            }
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-slate-800/80 bg-[#0d111a] px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3"
      >
        {sendError && (
          <div
            role="alert"
            data-testid="chat-send-error"
            className="mb-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
          >
            {sendError}
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void submitPrompt();
              }
            }}
            placeholder={t('chat.placeholder')}
            data-testid="chat-input"
            className="flex-1 resize-none rounded-xl border border-slate-700/90 bg-[#0b0e14] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
          />
          <div className="flex flex-col gap-1.5">
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              data-testid="chat-send-btn"
              className="inline-flex items-center justify-center gap-1 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{t('chat.send')}</span>
            </button>
            <button
              type="button"
              onClick={() => void onSendAction({ kind: 'interrupt' })}
              title={t('chat.stopTitle')}
              className="inline-flex items-center justify-center gap-1 rounded-xl border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
            >
              <Square className="h-3 w-3" />
              <span>{t('chat.stop')}</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
