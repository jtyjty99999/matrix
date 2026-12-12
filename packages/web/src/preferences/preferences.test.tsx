// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PreferencesBar } from '../components/common/PreferencesBar.js';
import { PreferencesProvider, usePreferences } from './context.js';
import { THEMES, TRANSLATIONS, translate } from './translations.js';

function SampleConsumer() {
  const { lang, theme, t } = usePreferences();
  return (
    <div>
      <PreferencesBar />
      <div data-testid="state-lang">{lang}</div>
      <div data-testid="state-theme">{theme}</div>
      <div data-testid="sample-text">{t('app.launchNew')}</div>
    </div>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.classList.remove('dark');
  document.documentElement.lang = 'en';
});

afterEach(() => {
  cleanup();
});

describe('Preferences & i18n', () => {
  it('has complete Chinese translations for every English key', () => {
    const enKeys = Object.keys(TRANSLATIONS.en).sort();
    const zhKeys = Object.keys(TRANSLATIONS.zh).sort();
    expect(zhKeys).toEqual(enKeys);
  });

  it('interpolates translation parameters cleanly', () => {
    expect(translate('en', 'diff.commentPlaceholder', { file: 'src/app.ts' })).toContain(
      'src/app.ts',
    );
    expect(translate('zh', 'diff.commentPlaceholder', { file: 'src/app.ts' })).toContain(
      'src/app.ts',
    );
  });

  it('toggles language between EN and ZH and persists to localStorage', () => {
    render(
      <PreferencesProvider>
        <SampleConsumer />
      </PreferencesProvider>,
    );

    expect(screen.getByTestId('state-lang').textContent).toBe('en');
    expect(screen.getByTestId('sample-text').textContent).toBe('Launch New Agent Session');
    expect(document.documentElement.lang).toBe('en');

    fireEvent.click(screen.getByTestId('lang-toggle'));

    expect(screen.getByTestId('state-lang').textContent).toBe('zh');
    expect(screen.getByTestId('sample-text').textContent).toBe('启动新的 Agent 会话');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(window.localStorage.getItem('matrix.lang')).toBe('zh');
  });

  it('switches across all color themes and updates document attributes', () => {
    render(
      <PreferencesProvider>
        <SampleConsumer />
      </PreferencesProvider>,
    );

    expect(document.documentElement.dataset.theme).toBe('midnight');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    for (const meta of THEMES) {
      fireEvent.click(screen.getByTestId('theme-toggle'));
      fireEvent.click(screen.getByTestId(`theme-option-${meta.id}`));

      expect(screen.getByTestId('state-theme').textContent).toBe(meta.id);
      expect(document.documentElement.dataset.theme).toBe(meta.id);
      expect(document.documentElement.classList.contains('dark')).toBe(meta.id !== 'light');
      expect(window.localStorage.getItem('matrix.theme')).toBe(meta.id);
    }
  });

  it('restores saved language and theme from localStorage on mount', () => {
    window.localStorage.setItem('matrix.lang', 'zh');
    window.localStorage.setItem('matrix.theme', 'matrix');

    render(
      <PreferencesProvider>
        <SampleConsumer />
      </PreferencesProvider>,
    );

    expect(screen.getByTestId('state-lang').textContent).toBe('zh');
    expect(screen.getByTestId('state-theme').textContent).toBe('matrix');
    expect(document.documentElement.dataset.theme).toBe('matrix');
    expect(document.documentElement.lang).toBe('zh-CN');
  });
});
