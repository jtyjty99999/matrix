import { useEffect, useRef, useState } from 'react';
import { Check, Languages, Palette } from 'lucide-react';
import { usePreferences } from '../../preferences/context.js';
import { THEMES, type TranslationKey } from '../../preferences/translations.js';

interface PreferencesBarProps {
  readonly compact?: boolean;
}

export function PreferencesBar({ compact = false }: PreferencesBarProps) {
  const { lang, theme, toggleLang, setTheme, t } = usePreferences();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleOutside = (event: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative flex items-center gap-1.5">
      <button
        type="button"
        onClick={toggleLang}
        title={t('pref.language')}
        data-testid="lang-toggle"
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-800 bg-[#121722] px-2 py-1 text-[11px] font-medium text-slate-300 transition hover:border-slate-600 hover:text-white"
      >
        <Languages className="h-3.5 w-3.5 shrink-0 text-sky-400" />
        <span>{lang === 'en' ? '中文' : 'EN'}</span>
      </button>

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={t('pref.theme')}
        aria-expanded={open}
        data-testid="theme-toggle"
        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-800 bg-[#121722] px-2 py-1 text-[11px] font-medium text-slate-300 transition hover:border-slate-600 hover:text-white"
      >
        <Palette className="h-3.5 w-3.5 text-sky-400" />
        {!compact && <span>{t(`theme.${theme}` as TranslationKey)}</span>}
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-1.5 w-44 rounded-xl border border-slate-700/80 bg-[#121722] p-1.5 shadow-2xl"
        >
          {THEMES.map((item) => {
            const active = item.id === theme;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-testid={`theme-option-${item.id}`}
                onClick={() => {
                  setTheme(item.id);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                  active
                    ? 'bg-sky-500/20 text-sky-300 font-medium'
                    : 'text-slate-300 hover:bg-slate-800/70'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span
                    className="h-3.5 w-3.5 rounded-full border border-slate-500/50"
                    style={{
                      background: `linear-gradient(135deg, ${item.bgPreview} 45%, ${item.swatch} 55%)`,
                    }}
                  />
                  <span>{t(`theme.${item.id}` as TranslationKey)}</span>
                </span>
                {active && <Check className="h-3.5 w-3.5" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
