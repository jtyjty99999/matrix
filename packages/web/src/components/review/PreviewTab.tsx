import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ExternalLink, Globe, Plus, RefreshCw } from 'lucide-react';
import type { DiscoveredPort } from '@agent-hub/shared';
import { apiClient } from '../../api/client.js';
import { usePreferences } from '../../preferences/context.js';

interface PreviewTabProps {
  readonly nodeId: string;
}

export function PreviewTab({ nodeId }: PreviewTabProps) {
  const { t } = usePreferences();
  const [ports, setPorts] = useState<DiscoveredPort[]>([]);
  const [selectedPort, setSelectedPort] = useState<number | null>(null);
  const [customPort, setCustomPort] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const loadPorts = useCallback(async () => {
    setError(null);
    try {
      const list = await apiClient.listNodePorts(nodeId);
      setPorts(list);
      if (list.length > 0 && selectedPort === null) {
        setSelectedPort(list[0]!.port);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to list node ports');
    }
  }, [nodeId, selectedPort]);

  useEffect(() => {
    setSelectedPort(null);
    void loadPorts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId]);

  const handleAddPort = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const num = Number.parseInt(customPort, 10);
    if (!Number.isInteger(num) || num < 1024 || num > 65535) {
      setError(t('preview.portError'));
      return;
    }
    setError(null);
    try {
      await apiClient.allowNodePort(nodeId, num);
      setSelectedPort(num);
      setCustomPort('');
      setReloadKey((k) => k + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to allow port');
    }
  };

  const previewUrl =
    selectedPort !== null ? `/preview/${encodeURIComponent(nodeId)}/${selectedPort}/` : null;

  return (
    <div className="flex h-full flex-col bg-[#0b0e14]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0d111a] px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Globe className="h-3.5 w-3.5 text-sky-400" />
          {ports.map((p) => (
            <button
              key={p.port}
              type="button"
              onClick={() => setSelectedPort(p.port)}
              className={`rounded-md border px-2 py-0.5 font-mono text-xs transition ${
                selectedPort === p.port
                  ? 'border-sky-500/50 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:border-slate-600'
              }`}
            >
              :{p.port} {p.processName ? `(${p.processName})` : ''}
            </button>
          ))}
          <form onSubmit={(e) => void handleAddPort(e)} className="flex items-center gap-1">
            <input
              type="number"
              min={1024}
              max={65535}
              value={customPort}
              onChange={(e) => setCustomPort(e.target.value)}
              placeholder={t('preview.portPlaceholder')}
              data-testid="preview-port-input"
              className="w-24 rounded-md border border-slate-700 bg-[#0b0e14] px-2 py-0.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
            />
            <button
              type="submit"
              data-testid="preview-port-open"
              className="inline-flex items-center gap-0.5 rounded-md bg-sky-500/20 border border-sky-500/40 px-2 py-0.5 text-xs text-sky-300 hover:bg-sky-500/30"
            >
              <Plus className="h-3 w-3" />
              <span>{t('preview.open')}</span>
            </button>
          </form>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              void loadPorts();
              setReloadKey((k) => k + 1);
            }}
            className="rounded-md border border-slate-700 p-1 text-slate-300 hover:bg-slate-800"
            title={t('preview.refreshTitle')}
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          {previewUrl && (
            <a
              href={previewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              <ExternalLink className="h-3 w-3" />
              <span>{t('preview.newTab')}</span>
            </a>
          )}
        </div>
      </div>

      {error && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      <div className="flex-1 min-h-0 bg-[#090c12]">
        {previewUrl ? (
          <iframe
            key={`${previewUrl}-${reloadKey}`}
            src={previewUrl}
            title={`Preview port ${selectedPort}`}
            data-testid="preview-iframe"
            className="h-full w-full bg-white"
          />
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-center text-xs text-slate-500">
            {t('preview.emptyLine1')}
            <br />
            {t('preview.emptyLine2')}
          </div>
        )}
      </div>
    </div>
  );
}
