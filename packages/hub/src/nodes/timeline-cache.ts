import { mergeTimelineItems, type TimelineItem } from '@agent-hub/shared';

const MAX_CACHED_SESSIONS = 200;
const MAX_CACHED_ITEMS_PER_SESSION = 500;

interface CachedTimelineEntry {
  readonly nodeId: string;
  readonly items: readonly TimelineItem[];
}

export interface TimelineSlice {
  readonly items: readonly TimelineItem[];
  readonly hasMore: boolean;
}

/**
 * In-memory warm cache for session timelines on the Hub.
 * Eliminates repeated multi-second cross-network RPCs (e.g. over Tailscale DERP)
 * whenever the user opens or switches between remote sessions, while staying
 * fresh via `timeline.append` events and invalidating on node reconnects.
 */
export class TimelineCache {
  private readonly entries = new Map<string, CachedTimelineEntry>();
  private readonly inflight = new Map<string, Promise<readonly TimelineItem[]>>();

  public get(sessionId: string, limit = 200): TimelineSlice | null {
    const entry = this.entries.get(sessionId);
    if (!entry) {
      return null;
    }
    const clamped = Math.max(1, Math.min(MAX_CACHED_ITEMS_PER_SESSION, Math.floor(limit)));
    const items = entry.items.slice(-clamped);
    return {
      items,
      hasMore: entry.items.length > items.length,
    };
  }

  public seed(sessionId: string, nodeId: string, items: readonly TimelineItem[]): void {
    const bounded =
      items.length > MAX_CACHED_ITEMS_PER_SESSION
        ? items.slice(items.length - MAX_CACHED_ITEMS_PER_SESSION)
        : [...items];
    if (this.entries.has(sessionId)) {
      this.entries.delete(sessionId);
    } else if (this.entries.size >= MAX_CACHED_SESSIONS) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(sessionId, { nodeId, items: bounded });
  }

  public append(sessionId: string, nodeId: string, incoming: readonly TimelineItem[]): void {
    if (incoming.length === 0) {
      return;
    }
    const existing = this.entries.get(sessionId);
    if (!existing) {
      // Only append to already-seeded sessions so partial appends never mask
      // older history that has not yet been fetched from the Node.
      return;
    }
    const merged = mergeTimelineItems(existing.items, incoming, MAX_CACHED_ITEMS_PER_SESSION);
    this.entries.set(sessionId, { nodeId, items: merged });
  }

  public async getOrFetch(
    sessionId: string,
    nodeId: string,
    limit: number,
    fetchFromNode: (fetchLimit: number) => Promise<{ readonly items: readonly TimelineItem[] }>,
  ): Promise<TimelineSlice> {
    const cached = this.get(sessionId, limit);
    if (cached) {
      return cached;
    }

    let pending = this.inflight.get(sessionId);
    if (!pending) {
      const fetchLimit = Math.max(limit, 200);
      pending = fetchFromNode(fetchLimit)
        .then((res) => {
          const items = res.items ?? [];
          this.seed(sessionId, nodeId, items);
          return items;
        })
        .finally(() => {
          this.inflight.delete(sessionId);
        });
      this.inflight.set(sessionId, pending);
    }

    const allItems = await pending;
    const clamped = Math.max(1, Math.min(MAX_CACHED_ITEMS_PER_SESSION, Math.floor(limit)));
    const sliced = allItems.slice(-clamped);
    return {
      items: sliced,
      hasMore: allItems.length > sliced.length,
    };
  }

  public evictSession(sessionId: string): void {
    this.entries.delete(sessionId);
  }

  public evictNode(nodeId: string): void {
    for (const [sessionId, entry] of this.entries) {
      if (entry.nodeId === nodeId) {
        this.entries.delete(sessionId);
      }
    }
  }

  public clear(): void {
    this.entries.clear();
  }
}
