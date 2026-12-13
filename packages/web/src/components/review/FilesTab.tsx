import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { ArrowLeft, Code2, Eye, FileText, Folder } from 'lucide-react';
import type { FileContent, FileEntry } from '@agent-hub/shared';
import { apiClient } from '../../api/client.js';
import { usePreferences } from '../../preferences/context.js';
import { renderSafeMarkdown } from '../../utils/format.js';
import {
  buildWorkspaceRawFileUrl,
  getParentDir,
  slugifyHeading,
} from '../../utils/workspace-links.js';

interface FilesTabProps {
  readonly sessionId: string;
}

export function FilesTab({ sessionId }: FilesTabProps) {
  const { t } = usePreferences();
  const [currentDir, setCurrentDir] = useState('.');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [fileContent, setFileContent] = useState<FileContent | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');
  const [error, setError] = useState<string | null>(null);
  const [pendingAnchor, setPendingAnchor] = useState<string | null>(null);
  const previewContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setCurrentDir('.');
    setFileContent(null);
    setHistory([]);
    setViewMode('preview');
    setPendingAnchor(null);
  }, [sessionId]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    apiClient
      .getFileTree(sessionId, currentDir)
      .then((list) => {
        if (!cancelled) {
          setEntries(list);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to list files');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, currentDir]);

  const scrollToAnchor = useCallback((hash: string): void => {
    const container = previewContainerRef.current;
    if (!container || !hash) {
      return;
    }
    const candidates = [hash, slugifyHeading(hash)].filter(Boolean);
    const headings = Array.from(container.querySelectorAll<HTMLElement>('[id]'));
    const target = headings.find((el) => {
      const id = el.getAttribute('id') ?? '';
      return candidates.some((c) => id === c || id.toLowerCase() === c.toLowerCase());
    });
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  useEffect(() => {
    if (!pendingAnchor || !fileContent) {
      return;
    }
    const timer = setTimeout(() => {
      scrollToAnchor(pendingAnchor);
      setPendingAnchor(null);
    }, 0);
    return () => clearTimeout(timer);
  }, [pendingAnchor, fileContent, scrollToAnchor]);

  const openFilePath = useCallback(
    async (
      targetPath: string,
      options: { pushHistory?: boolean; anchor?: string | null; isDirectoryHint?: boolean } = {},
    ): Promise<void> => {
      const { pushHistory = true, anchor = null, isDirectoryHint = false } = options;
      setError(null);

      if (isDirectoryHint || targetPath === '.') {
        setCurrentDir(targetPath || '.');
        return;
      }

      try {
        const content = await apiClient.readFile(sessionId, targetPath);
        if (pushHistory && fileContent && fileContent.path !== content.path) {
          setHistory((prev) => [...prev.slice(-29), fileContent.path]);
        }
        setFileContent(content);
        setViewMode('preview');
        setCurrentDir(getParentDir(content.path));
        if (anchor) {
          setPendingAnchor(anchor);
        } else if (previewContainerRef.current) {
          previewContainerRef.current.scrollTop = 0;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to read file';
        // Fallback: relative link without trailing slash may point to a directory
        if (message.toLowerCase().includes('not a regular file')) {
          setCurrentDir(targetPath);
          return;
        }
        setError(message);
      }
    },
    [sessionId, fileContent],
  );

  const handleOpenEntry = async (entry: FileEntry): Promise<void> => {
    if (entry.kind === 'directory') {
      setCurrentDir(entry.path);
      return;
    }
    await openFilePath(entry.path, { pushHistory: true });
  };

  const handleHistoryBack = async (): Promise<void> => {
    const previous = history[history.length - 1];
    if (!previous) {
      return;
    }
    setHistory((prev) => prev.slice(0, -1));
    await openFilePath(previous, { pushHistory: false });
  };

  const handleMarkdownClick = (event: MouseEvent<HTMLDivElement>): void => {
    const target = event.target instanceof Element ? event.target.closest('a') : null;
    if (!target) {
      return;
    }

    if (target.getAttribute('data-workspace-blocked') === '1') {
      event.preventDefault();
      setError(t('files.outsideWorkspace'));
      return;
    }

    const anchorHash = target.getAttribute('data-workspace-anchor');
    if (anchorHash !== null) {
      event.preventDefault();
      scrollToAnchor(anchorHash);
      return;
    }

    const workspacePath = target.getAttribute('data-workspace-path');
    if (workspacePath) {
      event.preventDefault();
      const targetHash = target.getAttribute('data-workspace-hash');
      const isDir = target.getAttribute('data-workspace-dir') === '1';
      void openFilePath(workspacePath, {
        pushHistory: true,
        anchor: targetHash,
        isDirectoryHint: isDir,
      });
    }
  };

  const goParent = (): void => {
    if (currentDir === '.' || !currentDir.includes('/')) {
      setCurrentDir('.');
      return;
    }
    setCurrentDir(currentDir.slice(0, currentDir.lastIndexOf('/')) || '.');
  };

  const lowerPath = fileContent?.path.toLowerCase() ?? '';
  const isMarkdown = lowerPath.endsWith('.md') || lowerPath.endsWith('.markdown');
  const isHtml = lowerPath.endsWith('.html') || lowerPath.endsWith('.htm');
  const isSvg = lowerPath.endsWith('.svg');
  const supportsPreviewToggle = Boolean(fileContent && (isMarkdown || isHtml || isSvg));

  const renderedMarkdownHtml = useMemo(() => {
    if (!fileContent || !isMarkdown) {
      return '';
    }
    return renderSafeMarkdown(fileContent.content, {
      sessionId,
      currentFilePath: fileContent.path,
    });
  }, [fileContent, isMarkdown, sessionId]);

  const rawFileUrl = useMemo(() => {
    if (!fileContent) {
      return '';
    }
    return buildWorkspaceRawFileUrl(sessionId, fileContent.path);
  }, [fileContent, sessionId]);

  return (
    <div className="flex h-full flex-col md:flex-row bg-[#0b0e14]">
      {/* Directory Explorer */}
      <div className="w-full md:w-64 shrink-0 border-b md:border-b-0 md:border-r border-slate-800/80 flex flex-col max-h-48 md:max-h-none">
        <div className="flex items-center gap-2 border-b border-slate-800/80 px-3 py-2 text-xs">
          {currentDir !== '.' && (
            <button
              type="button"
              onClick={goParent}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          )}
          <span className="truncate font-mono text-slate-300" data-testid="files-current-dir">
            {currentDir}
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
          {error && (
            <div className="p-2 text-xs text-rose-400" data-testid="files-error">
              {error}
            </div>
          )}
          {entries.map((entry) => (
            <button
              key={entry.path}
              type="button"
              onClick={() => void handleOpenEntry(entry)}
              className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition ${
                fileContent?.path === entry.path
                  ? 'bg-sky-500/15 text-sky-200'
                  : 'text-slate-300 hover:bg-slate-800/70'
              }`}
            >
              {entry.kind === 'directory' ? (
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              ) : (
                <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              )}
              <span className="truncate font-mono">{entry.name}</span>
            </button>
          ))}
        </div>
      </div>

      {/* File Preview */}
      <div className="flex-1 min-w-0 flex flex-col bg-[#090c12]">
        {fileContent && (
          <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0d111a] px-3 py-1.5 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleHistoryBack()}
                  data-testid="files-history-back"
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:border-slate-600 hover:text-white"
                >
                  <ArrowLeft className="h-3 w-3" />
                  <span>{t('files.back')}</span>
                </button>
              )}
              <span
                className="truncate font-mono text-slate-300"
                data-testid="files-active-path"
              >
                {fileContent.path}
              </span>
            </div>

            {supportsPreviewToggle && (
              <div className="inline-flex shrink-0 rounded-md border border-slate-800 bg-slate-950 p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('preview')}
                  data-testid="files-mode-preview"
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                    viewMode === 'preview'
                      ? 'bg-sky-500/20 text-sky-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Eye className="h-3 w-3" />
                  <span>{t('files.preview')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('source')}
                  data-testid="files-mode-source"
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                    viewMode === 'source'
                      ? 'bg-sky-500/20 text-sky-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Code2 className="h-3 w-3" />
                  <span>{t('files.source')}</span>
                </button>
              </div>
            )}
          </div>
        )}

        <div ref={previewContainerRef} className="flex-1 min-h-0 overflow-auto p-4">
          {!fileContent ? (
            <div className="flex h-full items-center justify-center text-xs text-slate-500">
              {t('files.selectPrompt')}
            </div>
          ) : fileContent.encoding === 'base64' && fileContent.mimeType.startsWith('image/') ? (
            <img
              src={`data:${fileContent.mimeType};base64,${fileContent.content}`}
              alt={fileContent.path}
              className="max-h-full max-w-full rounded-lg border border-slate-800"
            />
          ) : viewMode === 'source' ? (
            <pre
              className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-slate-200"
              data-testid="files-source-view"
            >
              {fileContent.content}
            </pre>
          ) : isSvg ? (
            <img
              src={rawFileUrl}
              alt={fileContent.path}
              className="max-h-full max-w-full rounded-lg border border-slate-800 bg-white/5 p-2"
            />
          ) : isMarkdown ? (
            <div
              className="agent-markdown max-w-3xl"
              data-testid="files-markdown-view"
              onClick={handleMarkdownClick}
              dangerouslySetInnerHTML={{ __html: renderedMarkdownHtml }}
            />
          ) : isHtml ? (
            <iframe
              title={fileContent.path}
              sandbox="allow-same-origin"
              src={rawFileUrl}
              data-testid="files-html-iframe"
              className="h-full min-h-[420px] w-full rounded-lg border border-slate-800 bg-white"
            />
          ) : (
            <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-slate-200">
              {fileContent.content}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
