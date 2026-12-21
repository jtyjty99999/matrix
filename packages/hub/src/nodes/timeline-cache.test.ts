import { describe, expect, it, vi } from 'vitest';
import type { TimelineItem } from '@agent-hub/shared';
import { TimelineCache } from './timeline-cache.js';

describe('TimelineCache', () => {
  it('serves cached timelines instantaneously, merges live appends, and deduplicates concurrent fetches', async () => {
    const cache = new TimelineCache();
    let resolveFetch!: (res: { readonly items: readonly TimelineItem[] }) => void;
    const fetchFromNode = vi.fn(
      () =>
        new Promise<{ readonly items: readonly TimelineItem[] }>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const p1 = cache.getOrFetch('s1', 'node_remote', 50, fetchFromNode);
    const p2 = cache.getOrFetch('s1', 'node_remote', 10, fetchFromNode);
    expect(fetchFromNode).toHaveBeenCalledTimes(1);

    resolveFetch({
      items: [
        { id: 'u1', ts: 100, kind: 'user_message', text: 'hello' },
        { id: 'a1', ts: 200, kind: 'assistant_text', text: 'world' },
      ],
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.items).toHaveLength(2);
    expect(r2.items).toHaveLength(2);

    // Live append updates cached timeline without re-fetching
    cache.append('s1', 'node_remote', [
      { id: 'u2', ts: 300, kind: 'user_message', text: 'follow up' },
    ]);
    const hit = await cache.getOrFetch('s1', 'node_remote', 200, fetchFromNode);
    expect(fetchFromNode).toHaveBeenCalledTimes(1);
    expect(hit.items.map((i) => i.id)).toEqual(['u1', 'a1', 'u2']);
  });

  it('ignores appends for unseeded sessions and evicts on node or session removal', () => {
    const cache = new TimelineCache();
    cache.append('unseeded', 'node_1', [
      { id: 'a1', ts: 100, kind: 'assistant_text', text: 'partial' },
    ]);
    expect(cache.get('unseeded')).toBeNull();

    cache.seed('s1', 'node_1', [{ id: 'u1', ts: 1, kind: 'user_message', text: 'one' }]);
    cache.seed('s2', 'node_2', [{ id: 'u2', ts: 2, kind: 'user_message', text: 'two' }]);
    cache.evictNode('node_1');
    expect(cache.get('s1')).toBeNull();
    expect(cache.get('s2')?.items).toHaveLength(1);

    cache.evictSession('s2');
    expect(cache.get('s2')).toBeNull();
  });
});
