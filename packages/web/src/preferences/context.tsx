import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  getThemeMeta,
  THEMES,
  translate,
  type Language,
  type ThemeId,
  type ThemeMeta,
  type TranslationKey,
} from './translations.js';

const LANG_STORAGE_KEY = 'matrix.lang';
const THEME_STORAGE_KEY = 'matrix.theme';

const VALID_THEMES = new Set<string>(THEMES.map((t) => t.id));

function readStoredLanguage(): Language {
  try {
    const val = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (val === 'en' || val === 'zh') {
      return val;
    }
  } catch {
    // Ignore storage failures in private windows / test environments
  }
  return 'en';
}

function readStoredTheme(): ThemeId {
  try {
    const val = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (val && VALID_THEMES.has(val)) {
      return val as ThemeId;
    }
  } catch {
    // Ignore storage failures
  }
  return 'midnight';
}

export interface PreferencesContextValue {
  readonly lang: Language;
  readonly theme: ThemeId;
  readonly themeMeta: ThemeMeta;
  readonly setLang: (lang: Language) => void;
  readonly toggleLang: () => void;
  readonly setTheme: (theme: ThemeId) => void;
  readonly t: (key: TranslationKey, params?: Readonly<Record<string, string>>) => string;
}

const DEFAULT_VALUE: PreferencesContextValue = {
  lang: 'en',
  theme: 'midnight',
  themeMeta: getThemeMeta('midnight'),
  setLang: () => undefined,
  toggleLang: () => undefined,
  setTheme: () => undefined,
  t: (key, params) => translate('en', key, params),
};

const PreferencesContext = createContext<PreferencesContextValue>(DEFAULT_VALUE);

export function PreferencesProvider({ children }: { readonly children: React.ReactNode }) {
  const [lang, setLangState] = useState<Language>(() => readStoredLanguage());
  const [theme, setThemeState] = useState<ThemeId>(() => readStoredTheme());

  const setLang = useCallback((next: Language) => {
    setLangState(next);
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const toggleLang = useCallback(() => {
    setLangState((prev) => {
      const next: Language = prev === 'en' ? 'zh' : 'en';
      try {
        window.localStorage.setItem(LANG_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const setTheme = useCallback((next: ThemeId) => {
    setThemeState(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle('dark', theme !== 'light');
    root.lang = lang === 'zh' ? 'zh-CN' : 'en';
    const metaThemeColor = document.querySelector('meta[name="theme-color"]');
    if (metaThemeColor) {
      metaThemeColor.setAttribute('content', getThemeMeta(theme).bgPreview);
    }
  }, [lang, theme]);

  const value = useMemo<PreferencesContextValue>(
    () => ({
      lang,
      theme,
      themeMeta: getThemeMeta(theme),
      setLang,
      toggleLang,
      setTheme,
      t: (key, params) => translate(lang, key, params),
    }),
    [lang, theme, setLang, toggleLang, setTheme],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesContextValue {
  return useContext(PreferencesContext);
}
