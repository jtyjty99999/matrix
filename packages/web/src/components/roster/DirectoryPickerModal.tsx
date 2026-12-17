import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Check, Folder, Home, RefreshCw, X } from 'lucide-react';
import type { DirBrowseResult } from '@agent-hub/shared';
import { apiClient } from '../../api/client.js';
import { usePreferences } from '../../preferences/context.js';

interface DirectoryPickerModalProps {
  readonly nodeId: string;
  readonly nodeName?: string;
  readonly initialPath?: string;
  readonly onSelect: (selectedPath: string) => void;
  readonly onClose: () => void;
  readonly browse?: (nodeId: string, dirPath?: string) => Promise<DirBrowseResult>;
}

const defaultBrowse = (nodeId: string, dirPath?: string): Promise<DirBrowseResult> =>
  apiClient.listNodeDirectories(nodeId, dirPath);

export function DirectoryPickerModal({
  nodeId,
  nodeName,
  initialPath,
  onSelect,
  onClose,
  browse = defaultBrowse,
}: DirectoryPickerModalProps) {
  const { t } = usePreferences();
  const [result, setResult] = useState<DirBrowseResult | null>(null);
  const [pathInput, setPathInput] = useState(initialPath?.trim() ?? '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const browseRef = useRef(browse);
  browseRef.current = browse;
  const initialPathRef = useRef(initialPath?.trim() ?? '');
  const aliveRef = useRef(true);

  const load = useCallback(
    async (targetPath?: string, isInitial = false): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const res = await browseRef.current(nodeId, targetPath);
        if (!aliveRef.current) {
          return;
        }
        setResult(res);
        setPathInput(res.path);
      } catch (err: unknown) {
        if (!aliveRef.current) {
          return;
        }
        if (isInitial && targetPath) {
          // Typed/remembered path may not exist on this node — fall back to home.
          try {
            const homeRes = await browseRef.current(nodeId, undefined);
            if (!aliveRef.current) {
              return;
            }
            setResult(homeRes);
            setPathInput(homeRes.path);
            return;
          } catch {
            // Fall through to generic error below
          }
        }
        setError(err instanceof Error && err.message ? err.message : t('create.browseError'));
      } finally {
        if (aliveRef.current) {
          setLoading(false);
        }
      }
    },
    [nodeId, t],
  );

  useEffect(() => {
    aliveRef.current = true;
    void load(initialPathRef.current || undefined, true);
    return () => {
      aliveRef.current = false;
    };
  }, [load]);

  const handlePathSubmit = (event: FormEvent): void => {
    event.preventDefault();
    void load(pathInput.trim() || undefined);
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        data-testid="dir-picker-modal"
        className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl border border-slate-700/80 bg-[#121722] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <Folder className="h-4 w-4 shrink-0 text-sky-400" />
            <h2 className="truncate text-sm font-semibold text-slate-100">
              {t('create.browseTitle')}
            </h2>
            {nodeName && (
              <span className="shrink-0 rounded border border-slate-700 bg-slate-800/70 px-1.5 py-0.5 text-[10px] text-slate-300">
                {nodeName}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <form onSubmit={handlePathSubmit} className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => result?.parent && void load(result.parent)}
              disabled={!result?.parent || loading}
              title={t('create.browseUp')}
              data-testid="dir-picker-up"
              className="rounded-lg border border-slate-700 p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void load(result?.home)}
              disabled={!result?.home || loading}
              title={t('create.browseHome')}
              data-testid="dir-picker-home"
              className="rounded-lg border border-slate-700 p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            >
              <Home className="h-4 w-4" />
            </button>
            <input
              type="text"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder={t('create.browsePathPlaceholder')}
              data-testid="dir-picker-path"
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
            />
            <button
              type="submit"
              disabled={loading}
              title={t('create.browseRefresh')}
              className="rounded-lg border border-slate-700 p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </form>

          {error && (
            <div
              role="alert"
              data-testid="dir-picker-error"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
            >
              {error}
            </div>
          )}

          <div className="min-h-[200px] flex-1 overflow-y-auto rounded-xl border border-slate-800 bg-[#0b0e14]">
            {loading && !result ? (
              <div className="p-6 text-center text-xs text-slate-400">
                {t('create.browseLoading')}
              </div>
            ) : result && result.entries.length > 0 ? (
              <ul className="divide-y divide-slate-800/70">
                {result.entries.map((entry) => (
                  <li key={entry.path}>
                    <button
                      type="button"
                      onClick={() => void load(entry.path)}
                      data-testid={`dir-picker-entry-${entry.name}`}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm text-slate-200 transition hover:bg-slate-800/60"
                    >
                      <Folder className="h-4 w-4 shrink-0 text-sky-400/80" />
                      <span className="truncate">{entry.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="p-6 text-center text-xs text-slate-500">
                {t('create.browseEmpty')}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-slate-800 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            {t('create.cancel')}
          </button>
          <button
            type="button"
            disabled={!result || loading}
            onClick={() => result && onSelect(result.path)}
            data-testid="dir-picker-confirm"
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            <span>{t('create.browseConfirm')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
