import { useState, type FormEvent } from 'react';
import { Star, X } from 'lucide-react';
import type { TerminalRecord, UpdateTerminalRecordInput } from '@agent-hub/shared';
import { usePreferences } from '../../preferences/context.js';
import { getRecordDisplayTitle } from '../../utils/format.js';

interface RecordMetaModalProps {
  readonly record: TerminalRecord;
  readonly existingGroups: readonly string[];
  readonly onClose: () => void;
  readonly onSave: (recordId: string, patch: UpdateTerminalRecordInput) => Promise<void>;
}

export function RecordMetaModal({
  record,
  existingGroups,
  onClose,
  onSave,
}: RecordMetaModalProps) {
  const { t } = usePreferences();
  const [displayName, setDisplayName] = useState(record.displayName ?? '');
  const [groupName, setGroupName] = useState(record.groupName ?? '');
  const [note, setNote] = useState(record.note ?? '');
  const [pinned, setPinned] = useState(record.pinned);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const trimmedName = displayName.trim();
      const trimmedGroup = groupName.trim();
      const trimmedNote = note.trim();
      await onSave(record.id, {
        displayName: trimmedName.length > 0 ? trimmedName : null,
        groupName: trimmedGroup.length > 0 ? trimmedGroup : null,
        note: trimmedNote.length > 0 ? trimmedNote : null,
        pinned,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update metadata');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        data-testid="record-meta-modal"
        className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#121722] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-100">{t('record.editTitle')}</h2>
            <p className="truncate font-mono text-[11px] text-slate-400">
              {getRecordDisplayTitle(record)} · {record.tmuxSessionName}:{record.tmuxWindowName}
            </p>
          </div>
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

          <label className="block space-y-1 text-xs">
            <span className="text-slate-400">{t('record.displayName')}</span>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={t('record.displayNamePlaceholder')}
              data-testid="record-meta-display-name"
              className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500"
            />
          </label>

          <div className="space-y-1.5 text-xs">
            <label className="block space-y-1">
              <span className="text-slate-400">{t('record.groupName')}</span>
              <input
                type="text"
                list="matrix-record-groups"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder={t('record.groupPlaceholder')}
                data-testid="record-meta-group"
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500"
              />
              <datalist id="matrix-record-groups">
                {existingGroups.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </label>
            {existingGroups.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {existingGroups.slice(0, 8).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGroupName(g)}
                    className={`rounded-md border px-2 py-0.5 text-[11px] transition ${
                      groupName === g
                        ? 'border-sky-500/50 bg-sky-500/20 text-sky-300'
                        : 'border-slate-700/80 bg-slate-800/50 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>
            )}
          </div>

          <label className="block space-y-1 text-xs">
            <span className="text-slate-400">{t('record.note')}</span>
            <textarea
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('record.notePlaceholder')}
              data-testid="record-meta-note"
              className="w-full resize-none rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
            />
          </label>

          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
            <input
              type="checkbox"
              checked={pinned}
              onChange={(e) => setPinned(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900 text-amber-400"
            />
            <Star
              className={`h-3.5 w-3.5 ${pinned ? 'fill-amber-400 text-amber-400' : 'text-slate-500'}`}
            />
            <span>{t('record.pinned')}</span>
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              {t('record.cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              data-testid="record-meta-save"
              className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
            >
              {saving ? t('record.saving') : t('record.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
