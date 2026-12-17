import {
  buildHubLabel,
  normalizeHubBaseUrl,
  parseMobilePairingPayload,
  type MobilePairingParseResult,
} from '@agent-hub/shared';

export type FetchLike = (
  input: string,
  init?: { readonly signal?: AbortSignal },
) => Promise<{ readonly ok: boolean; readonly json?: () => Promise<unknown> }>;

export type ManualHubResolution =
  | { readonly ok: true; readonly baseUrl: string; readonly label: string }
  | { readonly ok: false; readonly error: 'INVALID_HUB_URL' };

export function resolveManualHub(raw: string): ManualHubResolution {
  const baseUrl = normalizeHubBaseUrl(raw);
  if (!baseUrl) {
    return { ok: false, error: 'INVALID_HUB_URL' };
  }
  return { ok: true, baseUrl, label: buildHubLabel(baseUrl) };
}

export function parseScannedPayload(raw: string): MobilePairingParseResult {
  return parseMobilePairingPayload(raw);
}

export function buildHubHomeUrl(baseUrl: string, sessionId?: string | null): string {
  const normalized = normalizeHubBaseUrl(baseUrl);
  if (!normalized) {
    return '';
  }
  if (!sessionId) {
    return `${normalized}/`;
  }
  const params = new URLSearchParams();
  params.set('session', sessionId);
  return `${normalized}/#${params.toString()}`;
}

function isHealthyResponseBody(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) {
    return false;
  }
  const record = body as Record<string, unknown>;
  if (record.success === true) {
    return true;
  }
  const data = record.data;
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as Record<string, unknown>).status === 'ok'
  );
}

export async function checkHubHealth(
  baseUrl: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  timeoutMs = 4000,
): Promise<boolean> {
  const normalized = normalizeHubBaseUrl(baseUrl);
  if (!normalized) {
    return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${normalized}/api/health`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      return false;
    }
    if (typeof response.json !== 'function') {
      return true;
    }
    return isHealthyResponseBody(await response.json());
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
