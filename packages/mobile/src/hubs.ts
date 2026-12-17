import { buildHubLabel, normalizeHubBaseUrl } from '@agent-hub/shared';

export interface PairedHub {
  readonly baseUrl: string;
  readonly label: string;
  readonly lastConnectedAt: number;
  readonly lastSessionId?: string;
}

export interface KeyValueStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export const HUBS_STORAGE_KEY = 'matrix.mobile.hubs.v1';
const MAX_SAVED_HUBS = 12;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parsePairedHubs(raw: string | null): PairedHub[] {
  if (!raw) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  const hubs: PairedHub[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (!isRecord(item)) {
      continue;
    }
    const baseUrl = typeof item.baseUrl === 'string' ? normalizeHubBaseUrl(item.baseUrl) : null;
    if (!baseUrl || seen.has(baseUrl)) {
      continue;
    }
    const lastConnectedAt =
      typeof item.lastConnectedAt === 'number' && Number.isFinite(item.lastConnectedAt)
        ? item.lastConnectedAt
        : 0;
    const label =
      typeof item.label === 'string' && item.label.trim().length > 0
        ? item.label.trim()
        : buildHubLabel(baseUrl);
    const lastSessionId =
      typeof item.lastSessionId === 'string' && item.lastSessionId.length > 0
        ? item.lastSessionId
        : undefined;
    seen.add(baseUrl);
    hubs.push({
      baseUrl,
      label,
      lastConnectedAt,
      ...(lastSessionId ? { lastSessionId } : {}),
    });
  }
  return hubs.sort((a, b) => b.lastConnectedAt - a.lastConnectedAt);
}

export function upsertPairedHub(
  hubs: readonly PairedHub[],
  input: {
    readonly hubBaseUrl: string;
    readonly label?: string;
    readonly sessionId?: string | null;
    readonly now: number;
  },
): PairedHub[] {
  const baseUrl = normalizeHubBaseUrl(input.hubBaseUrl);
  if (!baseUrl) {
    return [...hubs];
  }
  const label = input.label?.trim() || buildHubLabel(baseUrl);
  const rest = hubs.filter((hub) => hub.baseUrl !== baseUrl);
  const entry: PairedHub = {
    baseUrl,
    label,
    lastConnectedAt: input.now,
    ...(input.sessionId ? { lastSessionId: input.sessionId } : {}),
  };
  return [entry, ...rest].slice(0, MAX_SAVED_HUBS);
}

export function removePairedHub(hubs: readonly PairedHub[], baseUrl: string): PairedHub[] {
  const normalized = normalizeHubBaseUrl(baseUrl) ?? baseUrl;
  return hubs.filter((hub) => hub.baseUrl !== normalized);
}

export class HubStore {
  private readonly storage: KeyValueStorage;

  public constructor(storage: KeyValueStorage) {
    this.storage = storage;
  }

  public async list(): Promise<PairedHub[]> {
    return parsePairedHubs(await this.storage.get(HUBS_STORAGE_KEY));
  }

  public async remember(input: {
    readonly hubBaseUrl: string;
    readonly label?: string;
    readonly sessionId?: string | null;
    readonly now: number;
  }): Promise<PairedHub[]> {
    const next = upsertPairedHub(await this.list(), input);
    await this.storage.set(HUBS_STORAGE_KEY, JSON.stringify(next));
    return next;
  }

  public async forget(baseUrl: string): Promise<PairedHub[]> {
    const next = removePairedHub(await this.list(), baseUrl);
    await this.storage.set(HUBS_STORAGE_KEY, JSON.stringify(next));
    return next;
  }
}
