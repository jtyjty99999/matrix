import { useState, type FormEvent } from 'react';
import { FolderOpen, X } from 'lucide-react';
import type { AgentKind, CreateSessionInput, NodeSummary } from '@agent-hub/shared';
import { usePreferences } from '../../preferences/context.js';
import type { TranslationKey } from '../../preferences/translations.js';
import { DirectoryPickerModal } from './DirectoryPickerModal.js';

export interface CreateSessionInitialValues {
  readonly nodeId?: string;
  readonly name?: string;
  readonly windowName?: string;
  readonly displayName?: string;
  readonly groupName?: string;
  readonly cwd?: string;
  readonly agentKind?: AgentKind;
  readonly command?: string;
  readonly recordId?: string;
  readonly attachExistingSession?: boolean;
}

interface CreateSessionModalProps {
  readonly nodes: readonly NodeSummary[];
  readonly existingGroups?: readonly string[];
  readonly initialValues?: CreateSessionInitialValues | null;
  readonly onClose: () => void;
  readonly onCreate: (nodeId: string, input: CreateSessionInput) => Promise<void>;
}

const AGENT_PRESETS: ReadonlyArray<{
  readonly kind: AgentKind;
  readonly label?: string;
  readonly labelKey?: TranslationKey;
  readonly defaultCmd: string;
}> = [
  { kind: 'claude', label: 'Claude Code', defaultCmd: 'claude' },
  { kind: 'dsh', label: 'DeepSeek Harness (dsh)', defaultCmd: 'dsh' },
  { kind: 'codex', label: 'OpenAI Codex CLI', defaultCmd: 'codex' },
  { kind: 'generic', labelKey: 'create.presetGeneric', defaultCmd: '' },
  { kind: 'daemon', labelKey: 'create.presetDaemon', defaultCmd: '' },
];

export function CreateSessionModal({
  nodes,
  existingGroups = [],
  initialValues,
  onClose,
  onCreate,
}: CreateSessionModalProps) {
  const { t } = usePreferences();
  const onlineNodes = nodes.filter((n) => n.status === 'online');
  const [nodeId, setNodeId] = useState(
    initialValues?.nodeId ?? onlineNodes[0]?.id ?? nodes[0]?.id ?? 'local',
  );
  const [name, setName] = useState(initialValues?.name ?? '');
  const [displayName, setDisplayName] = useState(initialValues?.displayName ?? '');
  const [groupName, setGroupName] = useState(initialValues?.groupName ?? '');
  const [cwd, setCwd] = useState(initialValues?.cwd ?? '');
  const [agentKind, setAgentKind] = useState<AgentKind>(initialValues?.agentKind ?? 'claude');
  const [command, setCommand] = useState(
    initialValues?.command !== undefined ? initialValues.command : 'claude',
  );
  const [useWorktree, setUseWorktree] = useState(false);
  const [branch, setBranch] = useState('');
  const [baseRef, setBaseRef] = useState('HEAD');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showDirPicker, setShowDirPicker] = useState(false);

  const handleSelectKind = (kind: AgentKind): void => {
    setAgentKind(kind);
    const preset = AGENT_PRESETS.find((p) => p.kind === kind);
    if (preset) {
      setCommand(preset.defaultCmd);
    }
  };

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const payload: CreateSessionInput = {
        name: name.trim(),
        displayName: displayName.trim() || undefined,
        groupName: groupName.trim() || undefined,
        windowName: initialValues?.windowName,
        recordId: initialValues?.recordId,
        attachExistingSession: initialValues?.attachExistingSession,
        cwd: cwd.trim(),
        agentKind,
        command: command.trim() || undefined,
        worktree:
          useWorktree && branch.trim()
            ? {
                branch: branch.trim(),
                baseRef: baseRef.trim() || 'HEAD',
              }
            : undefined,
      };
      await onCreate(nodeId, payload);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create session');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-[#121722] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <h2 className="text-base font-semibold text-slate-100">{t('create.title')}</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs">
              <span className="text-slate-400">{t('create.targetNode')}</span>
              <select
                value={nodeId}
                onChange={(e) => {
                  const nextNodeId = e.target.value;
                  if (nextNodeId !== nodeId) {
                    setNodeId(nextNodeId);
                    setCwd('');
                  }
                }}
                data-testid="create-session-node"
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500"
              >
                {nodes.map((n) => (
                  <option key={n.id} value={n.id} disabled={n.status !== 'online'}>
                    {n.name} ({n.status === 'online' ? t('roster.online') : t('roster.offline')})
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-400">{t('create.runtime')}</span>
              <select
                value={agentKind}
                onChange={(e) => handleSelectKind(e.target.value as AgentKind)}
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500"
              >
                {AGENT_PRESETS.map((p) => (
                  <option key={p.kind} value={p.kind}>
                    {p.labelKey ? t(p.labelKey) : p.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs">
              <span className="text-slate-400">{t('create.sessionName')}</span>
              <input
                type="text"
                required
                pattern="[A-Za-z0-9._-]+"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="feat-auth"
                data-testid="create-session-name"
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-sky-500"
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-400">{t('create.displayName')}</span>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={t('create.displayNamePlaceholder')}
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500"
              />
            </label>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="text-slate-400">{t('create.groupName')}</span>
            <input
              type="text"
              list="create-session-groups"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder={t('create.groupPlaceholder')}
              data-testid="create-session-group"
              className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500"
            />
            <datalist id="create-session-groups">
              {existingGroups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </label>

          <div className="block space-y-1 text-xs">
            <span className="text-slate-400">{t('create.cwd')}</span>
            <div className="flex items-center gap-2">
              <input
                type="text"
                required
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                placeholder="/Users/you/projects/my-repo"
                data-testid="create-session-cwd"
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-sky-500"
              />
              <button
                type="button"
                onClick={() => setShowDirPicker(true)}
                data-testid="create-session-browse-cwd"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-xs font-medium text-sky-300 transition hover:border-sky-500/50"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>{t('create.browseDirs')}</span>
              </button>
            </div>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="text-slate-400">{t('create.command')}</span>
            <input
              type="text"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="claude"
              data-testid="create-session-command"
              className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-sky-500"
            />
          </label>

          {/* Optional Git Worktree Isolation */}
          <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0e14]/70 p-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-200">
              <input
                type="checkbox"
                checked={useWorktree}
                onChange={(e) => setUseWorktree(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-sky-500"
              />
              <span>{t('create.worktree')}</span>
            </label>
            {useWorktree && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  required
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="agent/feat-x"
                  className="rounded-lg border border-slate-700 bg-[#121722] px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                />
                <input
                  type="text"
                  value={baseRef}
                  onChange={(e) => setBaseRef(e.target.value)}
                  placeholder="HEAD"
                  className="rounded-lg border border-slate-700 bg-[#121722] px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              {t('create.cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting || onlineNodes.length === 0}
              data-testid="create-session-submit"
              className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
            >
              {submitting ? t('create.submitting') : t('create.submit')}
            </button>
          </div>
        </form>
      </div>

      {showDirPicker && (
        <DirectoryPickerModal
          nodeId={nodeId}
          nodeName={nodes.find((n) => n.id === nodeId)?.name}
          initialPath={cwd}
          onSelect={(selectedPath) => {
            setCwd(selectedPath);
            setShowDirPicker(false);
          }}
          onClose={() => setShowDirPicker(false)}
        />
      )}
    </div>
  );
}
