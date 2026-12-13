import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import type { NodeSummary } from '@agent-hub/shared';
import { apiClient, type MobileAccessInfo } from '../../api/client.js';
import { usePreferences } from '../../preferences/context.js';
import { formatRelativeTime } from '../../utils/format.js';
import {
  buildNodePairingCommands,
  httpOriginToNodeWsUrl,
  pickDefaultNodeHubOrigin,
  sortCandidatesForRemotePairing,
} from '../../utils/node-pairing.js';

interface NodesModalProps {
  readonly nodes: readonly NodeSummary[];
  readonly onClose: () => void;
  readonly onPairNode: (name: string) => Promise<{ node: NodeSummary; token: string }>;
  readonly onRotateNodeToken?: (nodeId: string) => Promise<{ node: NodeSummary; token: string }>;
  readonly onDeleteNode: (nodeId: string) => Promise<void>;
}

interface PairingCredential {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly token: string;
  readonly rotated: boolean;
}

type CommandMode = 'foreground' | 'background';

export function NodesModal({
  nodes,
  onClose,
  onPairNode,
  onRotateNodeToken,
  onDeleteNode,
}: NodesModalProps) {
  const { t } = usePreferences();
  const [newName, setNewName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [accessInfo, setAccessInfo] = useState<MobileAccessInfo | null>(null);
  const [hubInput, setHubInput] = useState(() => httpOriginToNodeWsUrl(window.location.origin));
  const [commandMode, setCommandMode] = useState<CommandMode>('foreground');
  const [credential, setCredential] = useState<PairingCredential | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getMobileAccessInfo()
      .then((info) => {
        if (cancelled) {
          return;
        }
        setAccessInfo(info);
        const preferredOrigin = pickDefaultNodeHubOrigin(info, window.location.origin);
        setHubInput(httpOriginToNodeWsUrl(preferredOrigin));
      })
      .catch(() => {
        // Fallback to window.location.origin already set
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const sortedCandidates = useMemo(
    () => (accessInfo ? sortCandidatesForRemotePairing(accessInfo.candidates) : []),
    [accessInfo],
  );

  const commands = useMemo(() => {
    if (!credential) {
      return null;
    }
    return buildNodePairingCommands({
      hubOriginOrWsUrl: hubInput || window.location.origin,
      nodeId: credential.nodeId,
      token: credential.token,
      nodeName: credential.nodeName,
    });
  }, [credential, hubInput]);

  const copyValue = async (key: string, value: string): Promise<void> => {
    if (!value) {
      return;
    }
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 2000);
  };

  const handlePair = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await onPairNode(trimmed);
      setCredential({
        nodeId: res.node.id,
        nodeName: res.node.name,
        token: res.token,
        rotated: false,
      });
      setNewName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to pair node');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRotate = async (node: NodeSummary): Promise<void> => {
    if (!onRotateNodeToken) {
      return;
    }
    setError(null);
    setRotatingId(node.id);
    try {
      const res = await onRotateNodeToken(node.id);
      setCredential({
        nodeId: res.node.id,
        nodeName: res.node.name,
        token: res.token,
        rotated: true,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate node token');
    } finally {
      setRotatingId(null);
    }
  };

  const activeCommand =
    commands && (commandMode === 'foreground' ? commands.foregroundCommand : commands.backgroundEnvCommand);

  const loopbackRestartCmd = `node packages/cli/dist/index.js hub start --host 0.0.0.0 --port ${
    accessInfo?.listenPort ?? 7777
  }`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-800 bg-[#121722] shadow-2xl">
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

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {accessInfo?.isLoopbackOnly && (
            <div
              data-testid="nodes-loopback-warning"
              className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-2"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div className="space-y-1">
                  <div className="font-semibold text-amber-100">{t('nodes.loopbackTitle')}</div>
                  <p className="text-[11px] leading-relaxed text-amber-200/85">
                    {t('nodes.loopbackDesc')}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 rounded-lg bg-[#090c12] px-2.5 py-1.5 font-mono text-[11px] text-amber-100">
                <code className="flex-1 truncate">{loopbackRestartCmd}</code>
                <button
                  type="button"
                  onClick={() => void copyValue('loopback', loopbackRestartCmd)}
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-[11px] text-amber-200 hover:bg-amber-500/30"
                >
                  {copiedKey === 'loopback' ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{copiedKey === 'loopback' ? t('nodes.copied') : t('nodes.copy')}</span>
                </button>
              </div>
            </div>
          )}

          {/* Create & Generate Pairing Credentials */}
          <div className="rounded-xl border border-slate-800 bg-[#0b0e14] p-3.5 space-y-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                <KeyRound className="h-3.5 w-3.5 text-sky-400" />
                <span>{t('nodes.pairSectionTitle')}</span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                {t('nodes.pairSectionDesc')}
              </p>
            </div>

            {/* Hub Address Selector (always visible so Tailscale / LAN detection is immediate) */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-slate-300">
                {t('nodes.hubAddressLabel')}
              </div>
              {sortedCandidates.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {sortedCandidates.map((cand) => {
                    const candWs = httpOriginToNodeWsUrl(cand.url);
                    const isActive = hubInput === candWs;
                    return (
                      <button
                        key={cand.url}
                        type="button"
                        onClick={() => setHubInput(candWs)}
                        data-testid={`nodes-hub-candidate-${cand.kind}`}
                        className={`rounded-md border px-2 py-1 text-[11px] transition ${
                          isActive
                            ? 'border-sky-400/60 bg-sky-500/20 text-sky-100'
                            : 'border-slate-700/80 bg-[#090c12] text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        {cand.label}
                      </button>
                    );
                  })}
                </div>
              )}
              <input
                type="text"
                value={hubInput}
                onChange={(e) => setHubInput(e.target.value)}
                placeholder={t('nodes.customHubPlaceholder')}
                data-testid="nodes-hub-url-input"
                className="w-full rounded-lg border border-slate-700/80 bg-[#090c12] px-2.5 py-1.5 font-mono text-[11px] text-slate-200 outline-none focus:border-sky-500"
              />
            </div>

            <form onSubmit={(e) => void handlePair(e)} className="flex gap-2">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t('nodes.placeholder')}
                data-testid="nodes-name-input"
                className="flex-1 rounded-lg border border-slate-700 bg-[#090c12] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
              />
              <button
                type="submit"
                disabled={submitting || !newName.trim()}
                data-testid="nodes-pair-submit"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{submitting ? t('nodes.pairing') : t('nodes.pair')}</span>
              </button>
            </form>
          </div>

          {/* Pairing Credentials Card */}
          {credential && commands && (
            <div
              data-testid="nodes-pairing-card"
              className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 space-y-3"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-300">
                <KeyRound className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {credential.rotated
                    ? t('nodes.rotatedNotice', { name: credential.nodeName })
                    : t('nodes.tokenNotice')}
                </span>
              </div>

              {/* Structured Node ID + Token Fields */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#090c12] px-2.5 py-1.5">
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wide text-slate-500">
                      {t('nodes.nodeIdLabel')}
                    </div>
                    <div
                      data-testid="nodes-cred-id"
                      className="truncate font-mono text-[11px] text-slate-200"
                    >
                      {credential.nodeId}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyValue('nodeId', credential.nodeId)}
                    className="shrink-0 rounded bg-slate-800 px-1.5 py-1 text-[10px] text-slate-300 hover:bg-slate-700 hover:text-white"
                  >
                    {copiedKey === 'nodeId' ? t('nodes.copied') : t('nodes.copy')}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#090c12] px-2.5 py-1.5">
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wide text-slate-500">
                      {t('nodes.tokenLabel')}
                    </div>
                    <div
                      data-testid="nodes-cred-token"
                      className="truncate font-mono text-[11px] text-emerald-200"
                    >
                      {credential.token}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyValue('token', credential.token)}
                    className="shrink-0 rounded bg-slate-800 px-1.5 py-1 text-[10px] text-slate-300 hover:bg-slate-700 hover:text-white"
                  >
                    {copiedKey === 'token' ? t('nodes.copied') : t('nodes.copy')}
                  </button>
                </div>
              </div>

              {/* Start Command Tabs */}
              <div className="space-y-1.5">
                <p
                  data-testid="nodes-remote-run-hint"
                  className="text-[11px] leading-relaxed text-emerald-100/90"
                >
                  {t('nodes.runRemoteHint')}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-lg border border-slate-800 bg-[#090c12] p-0.5">
                    <button
                      type="button"
                      onClick={() => setCommandMode('foreground')}
                      data-testid="nodes-cmd-tab-foreground"
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                        commandMode === 'foreground'
                          ? 'bg-emerald-500/20 text-emerald-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {t('nodes.tabForeground')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCommandMode('background')}
                      data-testid="nodes-cmd-tab-background"
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                        commandMode === 'background'
                          ? 'bg-emerald-500/20 text-emerald-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {t('nodes.tabBackground')}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => void copyValue('command', activeCommand ?? '')}
                    data-testid="nodes-copy-command"
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/30"
                  >
                    {copiedKey === 'command' ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedKey === 'command' ? t('nodes.copied') : t('nodes.copy')}</span>
                  </button>
                </div>

                <pre
                  data-testid="nodes-pair-command"
                  className="overflow-x-auto rounded-lg bg-[#090c12] p-2.5 font-mono text-[11px] leading-relaxed text-slate-200"
                >
                  {activeCommand}
                </pre>

                {commands.healthCheckCommand && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#090c12]/80 px-2.5 py-1.5 text-[11px]">
                    <div className="min-w-0 truncate">
                      <span className="text-slate-400">{t('nodes.healthCheckLabel')} </span>
                      <code className="font-mono text-slate-200">
                        {commands.healthCheckCommand}
                      </code>
                    </div>
                    <button
                      type="button"
                      onClick={() => void copyValue('health', commands.healthCheckCommand)}
                      className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700 hover:text-white"
                    >
                      {copiedKey === 'health' ? t('nodes.copied') : t('nodes.copy')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Connected & Paired Machines List */}
          <div className="max-h-64 space-y-2 overflow-y-auto">
            {nodes.map((node) => (
              <div
                key={node.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0e14] px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        node.status === 'online' ? 'bg-emerald-400' : 'bg-slate-600'
                      }`}
                    />
                    <span className="truncate text-sm font-medium text-slate-100">{node.name}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                      {node.kind}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                    {node.id} · {node.os ?? t('nodes.unknownOs')} ·{' '}
                    {node.lastSeenAt
                      ? `${t('nodes.seen')} ${formatRelativeTime(node.lastSeenAt)}`
                      : t('nodes.neverSeen')}
                  </div>
                </div>
                {node.kind === 'remote' && (
                  <div className="flex shrink-0 items-center gap-1">
                    {onRotateNodeToken && (
                      <button
                        type="button"
                        onClick={() => void handleRotate(node)}
                        disabled={rotatingId === node.id}
                        title={t('nodes.rotateTitle')}
                        data-testid={`nodes-rotate-${node.id}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 transition hover:border-sky-500/50 hover:text-sky-200 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${rotatingId === node.id ? 'animate-spin' : ''}`}
                        />
                        <span>{t('nodes.rotateBtn')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void onDeleteNode(node.id)}
                      title={t('nodes.revokeTitle')}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
