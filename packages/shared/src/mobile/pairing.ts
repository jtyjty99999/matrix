/**
 * QR / deep-link pairing payload parsing shared between the Matrix Web UI
 * and the Matrix Mobile App pairing shell.
 */

const MIN_MOBILE_TOKEN_LENGTH = 16;
const MAX_MOBILE_TOKEN_LENGTH = 256;
const MAX_SESSION_ID_LENGTH = 160;
const MOBILE_TOKEN_REGEX = /^[A-Za-z0-9_-]+$/;
const SESSION_ID_REGEX = /^[A-Za-z0-9._:-]+$/;

export interface MobilePairingTarget {
  /** Normalized Hub base URL without trailing slash, e.g. `http://100.88.12.34:7777` */
  readonly hubBaseUrl: string;
  /** Human-friendly Hub label derived from the hostname (and non-default port). */
  readonly hubLabel: string;
  /** Canonical URL to navigate to inside the mobile WebView. */
  readonly targetUrl: string;
  /** Single-use one-tap login token (if the QR was minted in `quick` mode). */
  readonly mobileToken: string | null;
  /** Optional Matrix session id to jump to after connecting. */
  readonly sessionId: string | null;
  /** `quick` when a one-tap login token is present, otherwise `url`. */
  readonly mode: 'quick' | 'url';
}

export type MobilePairingParseResult =
  | { readonly ok: true; readonly target: MobilePairingTarget }
  | { readonly ok: false; readonly error: string };

export type HubNetworkKind = 'tailscale' | 'lan' | 'loopback' | 'public' | 'other';

function normalizeBaseUrl(baseUrl: URL): string {
  const normalizedPath = baseUrl.pathname.replace(/\/+$/, '');
  return `${baseUrl.origin}${normalizedPath}`;
}

/**
 * Normalizes a user-typed Hub address (or URL from a QR) into a clean http(s)
 * base URL. Bare host/port inputs such as `100.88.1.2:7777` default to http.
 */
export function normalizeHubBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (!parsed.hostname) {
    return null;
  }
  return normalizeBaseUrl(parsed);
}

export function buildHubLabel(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname;
    const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
    return parsed.port && parsed.port !== defaultPort ? `${host}:${parsed.port}` : host;
  } catch {
    return baseUrl;
  }
}

function isTailscaleIpv4(hostname: string): boolean {
  const parts = hostname.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  // Tailscale assigns addresses from 100.64.0.0/10 (CGNAT).
  return a === 100 && b >= 64 && b <= 127;
}

/**
 * Classifies how the mobile device reaches a Hub address. Used to present
 * helpful labels (e.g. Tailscale MagicDNS / 100.x addresses) without leaking
 * network details in logs.
 */
export function classifyHubNetwork(baseUrl: string): HubNetworkKind {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return 'other';
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname === '::1' || hostname.startsWith('127.')) {
    return 'loopback';
  }
  if (isTailscaleIpv4(hostname) || hostname.endsWith('.ts.net')) {
    return 'tailscale';
  }
  if (
    hostname.startsWith('192.168.') ||
    hostname.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)
  ) {
    return 'lan';
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
    return 'public';
  }
  return 'public';
}

export function isTailscaleHubUrl(baseUrl: string): boolean {
  return classifyHubNetwork(baseUrl) === 'tailscale';
}

function buildTargetUrl(
  hubBaseUrl: string,
  mobileToken: string | null,
  sessionId: string | null,
): string {
  const hashParams = new URLSearchParams();
  if (mobileToken) {
    hashParams.set('mobile_token', mobileToken);
  }
  if (sessionId) {
    hashParams.set('session', sessionId);
  }
  const hash = hashParams.toString();
  return hash ? `${hubBaseUrl}/#${hash}` : `${hubBaseUrl}/`;
}

function validateToken(rawToken: string | null): string | null | 'invalid' {
  if (rawToken === null) {
    return null;
  }
  const trimmed = rawToken.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (
    trimmed.length < MIN_MOBILE_TOKEN_LENGTH ||
    trimmed.length > MAX_MOBILE_TOKEN_LENGTH ||
    !MOBILE_TOKEN_REGEX.test(trimmed)
  ) {
    return 'invalid';
  }
  return trimmed;
}

function validateSessionId(rawSession: string | null): string | null | 'invalid' {
  if (rawSession === null) {
    return null;
  }
  const trimmed = rawSession.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > MAX_SESSION_ID_LENGTH || !SESSION_ID_REGEX.test(trimmed)) {
    return 'invalid';
  }
  return trimmed;
}

function finalizeTarget(
  hubBaseUrl: string,
  rawToken: string | null,
  rawSession: string | null,
): MobilePairingParseResult {
  const mobileToken = validateToken(rawToken);
  if (mobileToken === 'invalid') {
    return { ok: false, error: 'INVALID_MOBILE_TOKEN' };
  }
  const sessionId = validateSessionId(rawSession);
  if (sessionId === 'invalid') {
    return { ok: false, error: 'INVALID_SESSION_ID' };
  }
  return {
    ok: true,
    target: {
      hubBaseUrl,
      hubLabel: buildHubLabel(hubBaseUrl),
      targetUrl: buildTargetUrl(hubBaseUrl, mobileToken, sessionId),
      mobileToken,
      sessionId,
      mode: mobileToken ? 'quick' : 'url',
    },
  };
}

/**
 * Parses either:
 *  - Existing desktop QR URL: `http(s)://<hub>/#mobile_token=<token>&session=<id>`
 *  - App deep link: `matrix://pair?hub=<encoded-hub-url>&token=<token>&session=<id>`
 */
export function parseMobilePairingPayload(raw: string): MobilePairingParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'EMPTY_PAYLOAD' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'INVALID_URL' };
  }

  if (parsed.protocol === 'matrix:') {
    if (parsed.hostname.toLowerCase() !== 'pair') {
      return { ok: false, error: 'UNSUPPORTED_DEEP_LINK' };
    }
    const hubParam = parsed.searchParams.get('hub');
    if (!hubParam) {
      return { ok: false, error: 'MISSING_HUB' };
    }
    const hubBaseUrl = normalizeHubBaseUrl(hubParam);
    if (!hubBaseUrl) {
      return { ok: false, error: 'INVALID_HUB_URL' };
    }
    const rawToken =
      parsed.searchParams.get('token') ?? parsed.searchParams.get('mobile_token');
    return finalizeTarget(hubBaseUrl, rawToken, parsed.searchParams.get('session'));
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'UNSUPPORTED_PROTOCOL' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'INVALID_HUB_URL' };
  }

  const hubBaseUrl = normalizeBaseUrl(parsed);
  const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const rawToken =
    hashParams.get('mobile_token') ??
    parsed.searchParams.get('mobile_token') ??
    parsed.searchParams.get('token');
  const rawSession = hashParams.get('session') ?? parsed.searchParams.get('session');
  return finalizeTarget(hubBaseUrl, rawToken, rawSession);
}

/** Builds a `matrix://pair?...` deep link from a hub URL and optional token/session. */
export function buildMobilePairDeepLink(params: {
  readonly hubBaseUrl: string;
  readonly mobileToken?: string | null;
  readonly sessionId?: string | null;
}): string | null {
  const normalized = normalizeHubBaseUrl(params.hubBaseUrl);
  if (!normalized) {
    return null;
  }
  const search = new URLSearchParams();
  search.set('hub', normalized);
  if (params.mobileToken) {
    search.set('token', params.mobileToken);
  }
  if (params.sessionId) {
    search.set('session', params.sessionId);
  }
  return `matrix://pair?${search.toString()}`;
}
