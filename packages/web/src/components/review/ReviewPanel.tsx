import { useState } from 'react';
import { FolderTree, GitCompare, Globe } from 'lucide-react';
import { usePreferences } from '../../preferences/context.js';
import { FilesTab } from './FilesTab.js';
import { GitDiffTab } from './GitDiffTab.js';
import { PreviewTab } from './PreviewTab.js';

interface ReviewPanelProps {
  readonly sessionId: string;
  readonly nodeId: string;
  readonly active?: boolean;
  readonly onSendReviewToChat: (prompt: string) => void;
}

type ReviewSubTab = 'diff' | 'files' | 'preview';

export function ReviewPanel({
  sessionId,
  nodeId,
  active = true,
  onSendReviewToChat,
}: ReviewPanelProps) {
  const { t } = usePreferences();
  const [subTab, setSubTab] = useState<ReviewSubTab>('diff');

  return (
    <div className="flex h-full flex-col bg-[#0b0e14]">
      <div className="flex items-center gap-1 border-b border-slate-800/80 bg-[#0d111a] px-3 py-1.5">
        {(
          [
            ['diff', t('review.diff'), GitCompare],
            ['files', t('review.files'), FolderTree],
            ['preview', t('review.preview'), Globe],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            data-testid={`review-subtab-${id}`}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
              subTab === id
                ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 border border-transparent'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className="flex-1 min-h-0">
        {subTab === 'diff' && (
          <GitDiffTab
            sessionId={sessionId}
            active={active}
            onSendReviewToChat={onSendReviewToChat}
          />
        )}
        {subTab === 'files' && <FilesTab sessionId={sessionId} />}
        {subTab === 'preview' && <PreviewTab nodeId={nodeId} />}
      </div>
    </div>
  );
}
