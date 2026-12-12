import { useState, type FormEvent } from 'react';
import { Check, Copy, Plus, Server, Trash2, X } from 'lucide-react';
import type { NodeSummary } from '@agent-hub/shared';
import { usePreferences } from '../../preferences/context.js';
import { formatRelativeTime } from '../../utils/format.js';

interface NodesModalProps {
  readonly nodes: readonly NodeSummary[];
  readonly onClose: () => void;
  readonly onPairNode: (name: string) => Promise<{ node: NodeSummary; token: string }>;
  readonly onDeleteNode: (nodeId: string) => Promise<void>;
}

export function NodesModal({ nodes, onClose, onPairNode, onDeleteNode }: NodesModalProps) {
  const { t } = usePreferences();
  const [newName, setNewName] = useState('');
  const [pairingResult, setPairingResult] = useState<{
    readonly nodeId: string;
    readonly token: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const hubWsUrl = `${wsProto}//${window.location.host}/ws/node`;

  const pairCommand = pairingResult
    ? `agent-hub node start --hub ${hubWsUrl} --node-id ${pairingResult.nodeId} --token ${pairingResult.token}`
    : '';

  const handlePair = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!newName.trim()) {
      return;
    }
    setError(null);
    try {
      const res = await onPairNode(newName.trim());
      setPairingResult({ nodeId: res.node.id, token: res.token });
      setNewName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to pair node');
    }
  };

  const handleCopy = async (): Promise<void> => {
    if (!pairCommand) {
      return;
    }
    await navigator.clipboard.writeText(pairCommand);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-xl rounded-2xl border border-slate-800 bg-[#121722] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-sky-400" />
            <h2 className="text-base font-semibold text-slate-100">{t('nodes.title')}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <form onSubmit={(e) => void handlePair(e)} className="flex gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={t('nodes.placeholder')}
              className="flex-1 rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t('nodes.pair')}</span>
            </button>
          </form>

          {pairingResult && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-emerald-300">
                <span>{t('nodes.tokenNotice')}</span>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 text-[11px] text-emerald-200 hover:bg-emerald-500/30"
                >
                  {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>{copied ? t('nodes.copied') : t('nodes.copy')}</span>
                </button>
              </div>
              <pre className="overflow-x-auto rounded-lg bg-[#090c12] p-2.5 font-mono text-[11px] text-slate-200">
                {pairCommand}
              </pre>
            </div>
          )}

          <div className="max-h-72 space-y-2 overflow-y-auto">
            {nodes.map((node) => (
              <div
                key={node.id}
                className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0b0e14] px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        node.status === 'online' ? 'bg-emerald-400' : 'bg-slate-600'
                      }`}
                    />
                    <span className="truncate text-sm font-medium text-slate-100">{node.name}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                      {node.kind}
                    </span>
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                    {node.id} · {node.os ?? t('nodes.unknownOs')} ·{' '}
                    {node.lastSeenAt
                      ? `${t('nodes.seen')} ${formatRelativeTime(node.lastSeenAt)}`
                      : t('nodes.neverSeen')}
                  </div>
                </div>
                {node.kind === 'remote' && (
                  <button
                    type="button"
                    onClick={() => void onDeleteNode(node.id)}
                    title={t('nodes.revokeTitle')}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
