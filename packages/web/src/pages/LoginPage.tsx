import { useState, type FormEvent } from 'react';
import { Lock, Sparkles } from 'lucide-react';
import type { AuthMeResponse } from '../api/client.js';
import { PreferencesBar } from '../components/common/PreferencesBar.js';
import { NativePairButton } from '../components/mobile/NativePairButton.js';
import { usePreferences } from '../preferences/context.js';

interface LoginPageProps {
  readonly onLogin: (username: string, password: string) => Promise<AuthMeResponse>;
  readonly initialError?: string | null;
}

export function LoginPage({ onLogin, initialError = null }: LoginPageProps) {
  const { t } = usePreferences();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await onLogin(username.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('login.failed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex h-full items-center justify-center bg-[#0b0e14] p-4">
      <div className="absolute right-4 top-[calc(1rem+env(safe-area-inset-top))]">
        <PreferencesBar />
      </div>
      <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-[#121722] p-6 shadow-2xl">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
            <Sparkles className="h-6 w-6" />
          </div>
          <h1 className="text-lg font-semibold text-slate-100">{t('app.brand')}</h1>
          <p className="mt-1 text-xs text-slate-400">{t('app.subtitle')}</p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <label className="block space-y-1 text-xs">
            <span className="text-slate-400">{t('login.username')}</span>
            <input
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              data-testid="login-username"
              className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-slate-400">{t('login.password')}</span>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              data-testid="login-password"
              className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500"
            />
          </label>

          <button
            type="submit"
            disabled={loading}
            data-testid="login-submit"
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
          >
            <Lock className="h-4 w-4" />
            <span>{loading ? t('login.submitting') : t('login.submit')}</span>
          </button>
        </form>

        <NativePairButton variant="login" />
      </div>
    </div>
  );
}
