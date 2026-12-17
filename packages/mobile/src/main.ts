import { App as CapacitorApp } from '@capacitor/app';
import {
  CapacitorBarcodeScanner,
  CapacitorBarcodeScannerCameraDirection,
  CapacitorBarcodeScannerScanOrientation,
  CapacitorBarcodeScannerTypeHint,
} from '@capacitor/barcode-scanner';
import { Capacitor } from '@capacitor/core';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import { classifyHubNetwork } from '@agent-hub/shared';
import './styles.css';
import { h, type Child } from './dom.js';
import { HubStore, type PairedHub } from './hubs.js';
import {
  detectShellLanguage,
  formatRelativeTime,
  networkBadgeText,
  shellText,
} from './i18n.js';
import {
  buildHubHomeUrl,
  checkHubHealth,
  parseScannedPayload,
  resolveManualHub,
} from './pairing-flow.js';
import { preferencesStorage } from './preferences-storage.js';

const lang = detectShellLanguage();
const t = (key: Parameters<typeof shellText>[1], params?: Readonly<Record<string, string>>): string =>
  shellText(lang, key, params);

const hubStore = new HubStore(preferencesStorage);
const isNative = Capacitor.isNativePlatform();
const root = document.getElementById('app');
const MAX_VISIBLE_ERROR = 400;

interface ShellState {
  readonly hubs: readonly PairedHub[];
  readonly manualUrl: string;
  readonly busy: 'scan' | 'manual' | 'hub' | null;
  readonly error: string | null;
}

let state: ShellState = { hubs: [], manualUrl: '', busy: null, error: null };

function setState(patch: Partial<ShellState>): void {
  state = { ...state, ...patch };
  render();
}

function renderBrand(): HTMLElement {
  return h('header', { className: 'brand' }, [
    h('div', { className: 'logo', text: '✦', attrs: { 'aria-hidden': 'true' } }),
    h('div', {}, [
      h('div', { className: 'brand-title', text: 'Matrix' }),
      h('div', { className: 'brand-sub', text: t('subtitle') }),
    ]),
  ]);
}

function renderError(): Child {
  if (!state.error) {
    return null;
  }
  return h('div', {
    className: 'error-banner',
    text: state.error.slice(0, MAX_VISIBLE_ERROR),
    attrs: { role: 'alert' },
    testId: 'shell-error',
  });
}

function renderScanCard(): HTMLElement {
  const busy = state.busy === 'scan';
  return h('section', { className: 'card' }, [
    h('div', { className: 'card-title', text: t('scanTitle') }),
    h('p', { className: 'card-desc', text: t('scanDesc') }),
    h('div', { className: 'note note-tailscale', text: t('tailscaleNote') }),
    ...(isNative ? [] : [h('div', { className: 'note', text: t('webPreviewNote') })]),
    h('button', {
      className: 'btn-primary',
      text: busy ? t('scanning') : t('scanButton'),
      testId: 'scan-button',
      disabled: state.busy !== null,
      on: { click: () => void handleScan() },
    }),
  ]);
}

function renderManualCard(): HTMLElement {
  const busy = state.busy === 'manual';
  const input = h('input', {
    className: 'url-input',
    testId: 'manual-url-input',
    attrs: {
      type: 'url',
      inputmode: 'url',
      autocomplete: 'off',
      autocapitalize: 'off',
      spellcheck: 'false',
      placeholder: t('manualPlaceholder'),
      value: state.manualUrl,
    },
    on: {
      input: (event) => {
        state = { ...state, manualUrl: (event.target as HTMLInputElement).value };
      },
    },
  });
  const form = h(
    'form',
    {
      className: 'manual-form',
      on: {
        submit: (event) => {
          void handleManualSubmit(event);
        },
      },
    },
    [
      input,
      h('button', {
        className: 'btn-secondary',
        text: busy ? t('connecting') : t('manualButton'),
        testId: 'manual-connect-button',
        disabled: state.busy !== null,
        attrs: { type: 'submit' },
      }),
    ],
  );
  return h('section', { className: 'card' }, [
    h('div', { className: 'card-title', text: t('manualTitle') }),
    form,
  ]);
}

function renderHubRow(hub: PairedHub): HTMLElement {
  const netKind = classifyHubNetwork(hub.baseUrl);
  const meta = t('lastConnected', {
    when: formatRelativeTime(hub.lastConnectedAt, Date.now(), lang),
  });
  const main = h(
    'button',
    {
      className: 'hub-main',
      testId: `hub-open-${hub.baseUrl}`,
      disabled: state.busy !== null,
      attrs: { type: 'button' },
      on: { click: () => void handleSavedHubClick(hub) },
    },
    [
      h('div', { className: 'hub-label' }, [
        h('span', { className: 'hub-label-text', text: hub.label }),
        h('span', {
          className: `net-badge net-badge-${netKind}`,
          text: networkBadgeText(netKind, lang),
          testId: `hub-net-${hub.baseUrl}`,
        }),
      ]),
      h('div', { className: 'hub-url', text: hub.baseUrl }),
      h('div', { className: 'hub-meta', text: meta }),
    ],
  );
  const remove = h('button', {
    className: 'hub-remove',
    text: t('remove'),
    testId: `hub-remove-${hub.baseUrl}`,
    disabled: state.busy !== null,
    attrs: { type: 'button', 'aria-label': `${t('remove')} ${hub.label}` },
    on: {
      click: (event) => {
        event.stopPropagation();
        void handleRemoveHub(hub.baseUrl);
      },
    },
  });
  return h('div', { className: 'hub-row' }, [main, remove]);
}

function renderSavedHubs(): Child {
  if (state.hubs.length === 0) {
    return null;
  }
  return h('section', { className: 'card', testId: 'saved-hubs-card' }, [
    h('div', { className: 'card-title', text: t('savedTitle') }),
    h('div', { className: 'hub-list' }, state.hubs.map((hub) => renderHubRow(hub))),
  ]);
}

function render(): void {
  if (!root) {
    return;
  }
  const nodes: Child[] = [
    renderBrand(),
    renderError(),
    renderScanCard(),
    renderManualCard(),
    renderSavedHubs(),
    h('footer', { className: 'footer', text: t('footer') }),
  ];
  root.replaceChildren(
    ...nodes.filter(
      (node): node is Node | string => node !== null && node !== false && node !== undefined,
    ),
  );
}

async function rememberAndNavigate(
  baseUrl: string,
  targetUrl: string,
  sessionId?: string | null,
): Promise<void> {
  const hubs = await hubStore.remember({
    hubBaseUrl: baseUrl,
    sessionId: sessionId ?? null,
    now: Date.now(),
  });
  setState({ hubs, busy: null, error: null });
  window.location.assign(targetUrl);
}

async function handleScan(): Promise<void> {
  if (state.busy) {
    return;
  }
  setState({ busy: 'scan', error: null });
  try {
    const result = await CapacitorBarcodeScanner.scanBarcode({
      hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
      scanInstructions: t('scanDesc'),
      scanButton: false,
      cameraDirection: CapacitorBarcodeScannerCameraDirection.BACK,
      scanOrientation: CapacitorBarcodeScannerScanOrientation.ADAPTIVE,
    });
    const raw = result.ScanResult?.trim() ?? '';
    if (!raw) {
      setState({ busy: null });
      return;
    }
    const parsed = parseScannedPayload(raw);
    if (!parsed.ok) {
      setState({ busy: null, error: t('errorInvalidQr') });
      return;
    }
    const reachable = await checkHubHealth(parsed.target.hubBaseUrl);
    if (!reachable) {
      setState({ busy: null, error: t('errorHealth') });
      return;
    }
    await rememberAndNavigate(
      parsed.target.hubBaseUrl,
      parsed.target.targetUrl,
      parsed.target.sessionId,
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : '';
    if (/cancel/i.test(message)) {
      setState({ busy: null });
      return;
    }
    setState({ busy: null, error: t('errorScanFailed') });
  }
}

async function handleManualSubmit(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (state.busy) {
    return;
  }
  const resolved = resolveManualHub(state.manualUrl);
  if (!resolved.ok) {
    setState({ error: t('errorInvalidUrl') });
    return;
  }
  setState({ busy: 'manual', error: null });
  const reachable = await checkHubHealth(resolved.baseUrl);
  if (!reachable) {
    setState({ busy: null, error: t('errorHealth') });
    return;
  }
  await rememberAndNavigate(resolved.baseUrl, buildHubHomeUrl(resolved.baseUrl), null);
}

async function handleSavedHubClick(hub: PairedHub): Promise<void> {
  if (state.busy) {
    return;
  }
  setState({ busy: 'hub', error: null });
  const reachable = await checkHubHealth(hub.baseUrl);
  if (!reachable) {
    setState({ busy: null, error: t('errorHealth') });
    return;
  }
  await rememberAndNavigate(
    hub.baseUrl,
    buildHubHomeUrl(hub.baseUrl, hub.lastSessionId ?? null),
    hub.lastSessionId ?? null,
  );
}

async function handleRemoveHub(baseUrl: string): Promise<void> {
  const hubs = await hubStore.forget(baseUrl);
  setState({ hubs, error: null });
}

async function handleDeepLinkUrl(rawUrl: string): Promise<void> {
  const parsed = parseScannedPayload(rawUrl);
  if (!parsed.ok) {
    return;
  }
  setState({ busy: 'hub', error: null });
  const reachable = await checkHubHealth(parsed.target.hubBaseUrl);
  if (!reachable) {
    setState({ busy: null, error: t('errorHealth') });
    return;
  }
  await rememberAndNavigate(
    parsed.target.hubBaseUrl,
    parsed.target.targetUrl,
    parsed.target.sessionId,
  );
}

const LAUNCH_URL_SESSION_KEY = 'matrix.mobile.consumedLaunchUrl';

async function initDeepLinks(): Promise<void> {
  if (!isNative) {
    return;
  }
  try {
    const launch = await CapacitorApp.getLaunchUrl();
    if (launch?.url) {
      let alreadyConsumed = false;
      try {
        alreadyConsumed = window.sessionStorage.getItem(LAUNCH_URL_SESSION_KEY) === launch.url;
        if (!alreadyConsumed) {
          window.sessionStorage.setItem(LAUNCH_URL_SESSION_KEY, launch.url);
        }
      } catch {
        // Proceed when sessionStorage is unavailable
      }
      if (!alreadyConsumed) {
        await handleDeepLinkUrl(launch.url);
      }
    }
    await CapacitorApp.addListener('appUrlOpen', (event) => {
      if (event.url) {
        void handleDeepLinkUrl(event.url);
      }
    });
  } catch {
    // Deep links are optional during browser preview
  }
}

async function init(): Promise<void> {
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  if (isNative) {
    try {
      await StatusBar.setStyle({ style: Style.Dark });
      if (Capacitor.getPlatform() === 'android') {
        await StatusBar.setBackgroundColor({ color: '#0b0e14' });
      }
      await SplashScreen.hide();
    } catch {
      // Native status/splash plugins are optional during browser preview
    }
  }
  const hubs = await hubStore.list();
  state = { ...state, hubs };
  render();
  void initDeepLinks();
}

void init();
