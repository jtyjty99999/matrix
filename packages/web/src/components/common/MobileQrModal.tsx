import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  Copy,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import {
  apiClient,
  type MobileAccessInfo,
  type MobileLoginTokenResponse,
} from '../../api/client.js';
import { usePreferences } from '../../preferences/context.js';
import {
  pickDefaultNodeHubOrigin,
  sortCandidatesForRemotePairing,
} from '../../utils/node-pairing.js';

const CUSTOM_URL_STORAGE_KEY = 'matrix.mobileCustomUrl';

type QrMode = 'quick' | 'url';

interface MobileQrModalProps {
  readonly selectedSessionId: string | null;
  readonly onClose: () => void;
  readonly fetchAccessInfo?: () => Promise<MobileAccessInfo>;
  readonly issueToken?: () => Promise<MobileLoginTokenResponse>;
}

function readStoredCustomUrl(): string {
  try {
    return window.localStorage.getItem(CUSTOM_URL_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredCustomUrl(value: string): void {
  try {
    if (value.trim()) {
      window.localStorage.setItem(CUSTOM_URL_STORAGE_KEY, value.trim());
    } else {
      window.localStorage.removeItem(CUSTOM_URL_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in private browsing
  }
}

export function buildMobileTargetUrl(params: {
  readonly baseUrl: string;
  readonly mode: QrMode;
  readonly token: string | null;
  readonly sessionId: string | null;
  readonly includeSession: boolean;
}): string {
  const cleaned = params.baseUrl.trim().replace(/\/+$/, '');
  if (!cleaned) {
    return '';
  }
  const hashParams = new URLSearchParams();
  if (params.mode === 'quick' && params.token) {
    hashParams.set('mobile_token', params.token);
  }
  if (params.includeSession && params.sessionId) {
    hashParams.set('session', params.sessionId);
  }
  const hash = hashParams.toString();
  return hash ? `${cleaned}/#${hash}` : `${cleaned}/`;
}

const defaultFetchAccessInfo = (): Promise<MobileAccessInfo> => apiClient.getMobileAccessInfo();
const defaultIssueToken = (): Promise<MobileLoginTokenResponse> =>
  apiClient.issueMobileLoginToken();

export function MobileQrModal({
  selectedSessionId,
  onClose,
  fetchAccessInfo = defaultFetchAccessInfo,
  issueToken = defaultIssueToken,
}: MobileQrModalProps) {
  const { t } = usePreferences();
  const [info, setInfo] = useState<MobileAccessInfo | null>(null);
  const [selectedBaseUrl, setSelectedBaseUrl] = useState('');
  const [customUrl, setCustomUrl] = useState<string>(() => readStoredCustomUrl());
  const [useCustomUrl, setUseCustomUrl] = useState<boolean>(() => readStoredCustomUrl().length > 0);
  const [mode, setMode] = useState<QrMode>('quick');
  const [includeSession, setIncludeSession] = useState<boolean>(Boolean(selectedSessionId));
  const [tokenInfo, setTokenInfo] = useState<MobileLoginTokenResponse | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [qrSvgDataUrl, setQrSvgDataUrl] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<'url' | 'cmd' | null>(null);

  const fetchAccessInfoRef = useRef(fetchAccessInfo);
  const issueTokenRef = useRef(issueToken);
  fetchAccessInfoRef.current = fetchAccessInfo;
  issueTokenRef.current = issueToken;

  const mintToken = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const issued = await issueTokenRef.current();
      setTokenInfo(issued);
      setSecondsLeft(Math.max(0, Math.ceil((issued.expiresAt - Date.now()) / 1000)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create mobile login token');
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void Promise.all([fetchAccessInfoRef.current(), issueTokenRef.current()])
      .then(([accessInfo, issued]) => {
        if (cancelled) {
          return;
        }
        setInfo(accessInfo);
        // Prefer a reachable Tailscale address by default so phones on the
        // tailnet can connect even when they are not on the Hub's Wi-Fi.
        setSelectedBaseUrl(pickDefaultNodeHubOrigin(accessInfo, accessInfo.recommendedUrl));
        setTokenInfo(issued);
        setSecondsLeft(Math.max(0, Math.ceil((issued.expiresAt - Date.now()) / 1000)));
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Failed to load mobile access info');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (mode !== 'quick' || !tokenInfo) {
      return;
    }
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((tokenInfo.expiresAt - Date.now()) / 1000));
      setSecondsLeft(remaining);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [mode, tokenInfo]);

  const effectiveBaseUrl = useMemo(() => {
    if (useCustomUrl && customUrl.trim()) {
      return customUrl.trim();
    }
    return selectedBaseUrl || info?.recommendedUrl || window.location.origin;
  }, [useCustomUrl, customUrl, selectedBaseUrl, info]);

  const qrTargetUrl = useMemo(
    () =>
      buildMobileTargetUrl({
        baseUrl: effectiveBaseUrl,
        mode,
        token: tokenInfo?.token ?? null,
        sessionId: selectedSessionId,
        includeSession,
      }),
    [effectiveBaseUrl, mode, tokenInfo, selectedSessionId, includeSession],
  );

  useEffect(() => {
    if (!qrTargetUrl) {
      setQrSvgDataUrl('');
      return;
    }
    let cancelled = false;
    void QRCode.toString(qrTargetUrl, {
      type: 'svg',
      margin: 2,
      width: 224,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((svg) => {
        if (!cancelled) {
          setQrSvgDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrSvgDataUrl('');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [qrTargetUrl]);

  const selectedCandidate = useMemo(
    () => info?.candidates.find((c) => c.url === effectiveBaseUrl) ?? null,
    [info, effectiveBaseUrl],
  );

  const showLoopbackWarning = Boolean(
    info?.isLoopbackOnly && !useCustomUrl && !(selectedCandidate?.reachable ?? false),
  );

  const restartCommand = `node packages/cli/dist/index.js hub start --host 0.0.0.0 --port ${info?.listenPort ?? 7777}`;

  const handleCopy = async (text: string, which: 'url' | 'cmd'): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(which);
      window.setTimeout(() => setCopiedTarget(null), 1800);
    } catch {
      // Clipboard may be unavailable in non-HTTPS contexts
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        data-testid="mobile-qr-modal"
        className="w-full max-w-lg rounded-2xl border border-slate-700/80 bg-[#121722] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">{t('mobile.title')}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[82vh] space-y-4 overflow-y-auto p-5">
          <p className="text-xs text-slate-400">{t('mobile.subtitle')}</p>
          <p
            data-testid="mobile-app-hint"
            className="rounded-lg border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-[11px] leading-relaxed text-sky-200"
          >
            {t('mobile.appHint')}
          </p>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {showLoopbackWarning && (
            <div
              data-testid="mobile-loopback-warning"
              className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-950/60 p-3 text-xs text-amber-200"
            >
              <div className="flex items-start gap-2 font-medium">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <span>{t('mobile.loopbackTitle')}</span>
              </div>
              <p className="text-[11px] leading-relaxed text-amber-200/90">
                {t('mobile.loopbackDesc')}
              </p>
              <div className="flex items-center gap-2 rounded-lg bg-[#090c12] px-2.5 py-2 font-mono text-[11px] text-slate-200">
                <span className="min-w-0 flex-1 truncate">{restartCommand}</span>
                <button
                  type="button"
                  onClick={() => void handleCopy(restartCommand, 'cmd')}
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[10px] font-sans font-medium text-slate-200 hover:bg-slate-700"
                >
                  {copiedTarget === 'cmd' ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{copiedTarget === 'cmd' ? t('mobile.copied') : t('mobile.copyCmd')}</span>
                </button>
              </div>
            </div>
          )}

          {/* Mode Tabs */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-slate-800 bg-[#090c12] p-0.5 text-xs">
              <button
                type="button"
                data-testid="mobile-mode-quick"
                onClick={() => setMode('quick')}
                className={`rounded-md px-3 py-1 font-medium transition ${
                  mode === 'quick'
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t('mobile.modeQuick')}
              </button>
              <button
                type="button"
                data-testid="mobile-mode-url"
                onClick={() => setMode('url')}
                className={`rounded-md px-3 py-1 font-medium transition ${
                  mode === 'url'
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t('mobile.modeUrl')}
              </button>
            </div>

            {selectedSessionId && (
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={includeSession}
                  onChange={(e) => setIncludeSession(e.target.checked)}
                  className="rounded border-slate-700 bg-[#0a0d14]"
                />
                <span>{t('mobile.openCurrentSession')}</span>
              </label>
            )}
          </div>

          {/* QR Code Card */}
          <div className="flex flex-col items-center rounded-xl border border-slate-800 bg-[#0d111a] p-4">
            <div className="flex h-56 w-56 items-center justify-center rounded-xl bg-white p-2 shadow-inner">
              {loading || !qrSvgDataUrl ? (
                <span className="text-xs text-slate-500">…</span>
              ) : (
                <img
                  src={qrSvgDataUrl}
                  alt="Mobile access QR code"
                  data-testid="mobile-qr-image"
                  className={`h-full w-full ${
                    mode === 'quick' && secondsLeft === 0 ? 'opacity-25' : ''
                  }`}
                />
              )}
            </div>

            {mode === 'quick' && (
              <div className="mt-3 flex items-center gap-2 text-xs">
                <span
                  data-testid="mobile-qr-countdown"
                  className={secondsLeft > 0 ? 'text-slate-400' : 'font-medium text-amber-300'}
                >
                  {secondsLeft > 0
                    ? t('mobile.expiresIn', { seconds: String(secondsLeft) })
                    : t('mobile.expired')}
                </span>
                <button
                  type="button"
                  data-testid="mobile-qr-refresh"
                  disabled={refreshing}
                  onClick={() => void mintToken()}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-0.5 text-[11px] text-sky-300 hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>{t('mobile.refresh')}</span>
                </button>
              </div>
            )}

            <div className="mt-3 flex w-full items-center gap-2 rounded-lg border border-slate-800 bg-[#090c12] px-2.5 py-1.5 font-mono text-[11px] text-slate-300">
              <span data-testid="mobile-qr-url" className="min-w-0 flex-1 truncate">
                {qrTargetUrl}
              </span>
              <button
                type="button"
                onClick={() => void handleCopy(qrTargetUrl, 'url')}
                className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-800 px-2 py-1 font-sans text-[11px] text-slate-200 hover:bg-slate-700"
              >
                {copiedTarget === 'url' ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copiedTarget === 'url' ? t('mobile.copied') : t('mobile.copyUrl')}</span>
              </button>
            </div>
          </div>

          {/* Candidate Address Selector */}
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-slate-400">
              {t('mobile.addressLabel')}
            </div>

            {info && info.candidates.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {sortCandidatesForRemotePairing(info.candidates).map((cand) => {
                  const active = !useCustomUrl && effectiveBaseUrl === cand.url;
                  return (
                    <button
                      key={cand.url}
                      type="button"
                      onClick={() => {
                        setUseCustomUrl(false);
                        setSelectedBaseUrl(cand.url);
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                        active
                          ? 'border-sky-500/50 bg-sky-500/20 text-sky-300'
                          : 'border-slate-800 bg-[#0d111a] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          cand.reachable ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                      />
                      <span>{cand.label}</span>
                      <span className="font-mono text-[10px] opacity-75">
                        {cand.url.replace(/^https?:\/\//, '')}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <label className="block space-y-1 text-[11px]">
              <span className="text-slate-400">{t('mobile.customUrl')}</span>
              <input
                type="url"
                data-testid="mobile-custom-url"
                placeholder={t('mobile.customPlaceholder')}
                value={customUrl}
                onChange={(e) => {
                  const next = e.target.value;
                  setCustomUrl(next);
                  setUseCustomUrl(next.trim().length > 0);
                  writeStoredCustomUrl(next);
                }}
                className="w-full rounded-lg border border-slate-700/80 bg-[#0a0d14] px-3 py-1.5 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </label>
          </div>

          {mode === 'quick' && (
            <div className="flex items-start gap-2 rounded-lg bg-[#0d111a] px-3 py-2 text-[11px] text-slate-400">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>{t('mobile.securityNote')}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
