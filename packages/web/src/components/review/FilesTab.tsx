import { useEffect, useState } from 'react';
import { ArrowLeft, FileText, Folder } from 'lucide-react';
import type { FileContent, FileEntry } from '@agent-hub/shared';
import { apiClient } from '../../api/client.js';
import { usePreferences } from '../../preferences/context.js';
import { renderSafeMarkdown } from '../../utils/format.js';

interface FilesTabProps {
  readonly sessionId: string;
}

export function FilesTab({ sessionId }: FilesTabProps) {
  const { t } = usePreferences();
  const [currentDir, setCurrentDir] = useState('.');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [fileContent, setFileContent] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCurrentDir('.');
    setFileContent(null);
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

  const handleOpenEntry = async (entry: FileEntry): Promise<void> => {
    if (entry.kind === 'directory') {
      setCurrentDir(entry.path);
      return;
    }
    setError(null);
    try {
      const content = await apiClient.readFile(sessionId, entry.path);
      setFileContent(content);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read file');
    }
  };

  const goParent = (): void => {
    if (currentDir === '.' || !currentDir.includes('/')) {
      setCurrentDir('.');
      return;
    }
    setCurrentDir(currentDir.slice(0, currentDir.lastIndexOf('/')) || '.');
  };

  const isMarkdown = fileContent?.path.toLowerCase().endsWith('.md');
  const isHtml =
    fileContent?.path.toLowerCase().endsWith('.html') ||
    fileContent?.path.toLowerCase().endsWith('.htm');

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
          <span className="truncate font-mono text-slate-300">{currentDir}</span>
        </div>

        <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
          {error && <div className="p-2 text-xs text-rose-400">{error}</div>}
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
      <div className="flex-1 min-w-0 overflow-auto bg-[#090c12] p-4">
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
        ) : isMarkdown ? (
          <div
            className="agent-markdown max-w-3xl"
            dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(fileContent.content) }}
          />
        ) : isHtml ? (
          <iframe
            title={fileContent.path}
            sandbox=""
            srcDoc={fileContent.content}
            className="h-full w-full rounded-lg border border-slate-800 bg-white"
          />
        ) : (
          <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-slate-200">
            {fileContent.content}
          </pre>
        )}
      </div>
    </div>
  );
}
