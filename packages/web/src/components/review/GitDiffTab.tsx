import { useCallback, useEffect, useState } from 'react';
import { GitCompare, MessageSquarePlus, RefreshCw } from 'lucide-react';
import type { GitDiffResult, GitFileChange, GitStatusResult } from '@agent-hub/shared';
import { apiClient } from '../../api/client.js';
import { usePreferences } from '../../preferences/context.js';
import { formatReviewFeedbackPrompt } from '../../utils/format.js';

interface GitDiffTabProps {
  readonly sessionId: string;
  readonly active?: boolean;
  readonly onSendReviewToChat: (prompt: string) => void;
}

function toDiffMode(entry: GitFileChange): 'unstaged' | 'staged' | 'untracked' {
  if (entry.category === 'untracked') {
    return 'untracked';
  }
  if (entry.category === 'staged') {
    return 'staged';
  }
  return 'unstaged';
}

export function GitDiffTab({ sessionId, active = true, onSendReviewToChat }: GitDiffTabProps) {
  const { t } = usePreferences();
  const [status, setStatus] = useState<GitStatusResult | null>(null);
  const [selectedFile, setSelectedFile] = useState<GitFileChange | null>(null);
  const [diff, setDiff] = useState<GitDiffResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getGitStatus(sessionId);
      setStatus(res);
      if (res.changes.length > 0 && !selectedFile) {
        const first = res.changes[0]!;
        setSelectedFile(first);
        setDiff(await apiClient.getGitDiff(sessionId, { path: first.path, mode: toDiffMode(first) }));
      } else if (res.changes.length === 0) {
        setSelectedFile(null);
        setDiff(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load git status');
    } finally {
      setLoading(false);
    }
  }, [sessionId, selectedFile]);

  useEffect(() => {
    setSelectedFile(null);
    setDiff(null);
    if (active) {
      void loadStatus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (active) {
      void loadStatus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const handleSelectFile = async (entry: GitFileChange): Promise<void> => {
    setSelectedFile(entry);
    try {
      const d = await apiClient.getGitDiff(sessionId, { path: entry.path, mode: toDiffMode(entry) });
      setDiff(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load diff');
    }
  };

  const handleSendComment = (): void => {
    if (!selectedFile || !comment.trim()) {
      return;
    }
    const prompt = formatReviewFeedbackPrompt({
      filePath: selectedFile.path,
      comment,
      excerpt: diff?.diff.slice(0, 500),
    });
    onSendReviewToChat(prompt);
    setComment('');
  };

  return (
    <div className="flex h-full flex-col md:flex-row bg-[#0b0e14]">
      {/* File List */}
      <div className="w-full md:w-64 shrink-0 border-b md:border-b-0 md:border-r border-slate-800/80 flex flex-col max-h-48 md:max-h-none">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-2 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-slate-300">
            <GitCompare className="h-3.5 w-3.5 text-sky-400" />
            <span>
              {t('diff.changed')} ({status?.changes.length ?? 0})
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            title={t('diff.refreshTitle')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
          {error && <div className="p-2 text-xs text-rose-400">{error}</div>}
          {status && !status.isRepo && (
            <div className="p-3 text-xs text-slate-500">{t('diff.notRepo')}</div>
          )}
          {status?.isRepo && status.changes.length === 0 && (
            <div className="p-3 text-xs text-slate-500">{t('diff.clean')}</div>
          )}
          {status?.changes.map((entry) => {
            const active = selectedFile?.path === entry.path;
            return (
              <button
                key={`${entry.path}-${entry.category}`}
                type="button"
                onClick={() => void handleSelectFile(entry)}
                data-testid={`git-file-${entry.path}`}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                  active
                    ? 'bg-sky-500/15 text-sky-200 border border-sky-500/30'
                    : 'text-slate-300 hover:bg-slate-800/70'
                }`}
              >
                <span className="truncate font-mono">{entry.path}</span>
                <span
                  className={`shrink-0 rounded px-1 text-[10px] font-semibold uppercase ${
                    entry.category === 'untracked'
                      ? 'text-emerald-400'
                      : entry.category === 'conflicted'
                        ? 'text-rose-400'
                        : entry.category === 'staged'
                          ? 'text-sky-300'
                          : 'text-amber-300'
                  }`}
                >
                  {entry.category.slice(0, 1)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Diff Viewer + Comment to Chat */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1 overflow-auto bg-[#090c12] p-3 font-mono text-xs leading-relaxed">
          {!diff ? (
            <div className="flex h-full items-center justify-center text-slate-500">
              {t('diff.selectFile')}
            </div>
          ) : (
            <div data-testid="git-diff-content">
              {diff.diff.split('\n').map((line, idx) => {
                const cls = line.startsWith('+') && !line.startsWith('+++')
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : line.startsWith('-') && !line.startsWith('---')
                    ? 'bg-rose-500/15 text-rose-300'
                    : line.startsWith('@@')
                      ? 'text-sky-400 bg-sky-500/10'
                      : 'text-slate-300';
                return (
                  <div key={idx} className={`whitespace-pre-wrap px-2 ${cls}`}>
                    {line || ' '}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Review Comment -> Send to Chat */}
        {selectedFile && (
          <div className="border-t border-slate-800/80 bg-[#0d111a] p-2.5 flex items-center gap-2">
            <input
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  handleSendComment();
                }
              }}
              placeholder={t('diff.commentPlaceholder', { file: selectedFile.path })}
              data-testid="diff-comment-input"
              className="flex-1 rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
            />
            <button
              type="button"
              onClick={handleSendComment}
              disabled={!comment.trim()}
              data-testid="diff-comment-send"
              className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              <span>{t('diff.sendToChat')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
