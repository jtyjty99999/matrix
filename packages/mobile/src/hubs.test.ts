import { describe, expect, it } from 'vitest';
import {
  HubStore,
  HUBS_STORAGE_KEY,
  parsePairedHubs,
  removePairedHub,
  upsertPairedHub,
  type KeyValueStorage,
  type PairedHub,
} from './hubs.js';

function createMemoryStorage(): KeyValueStorage & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async remove(key) {
      data.delete(key);
    },
  };
}

describe('parsePairedHubs', () => {
  it('parses valid hubs, normalizes URLs, dedupes, drops invalid items, and sorts newest first', () => {
    const raw = JSON.stringify([
      { baseUrl: '100.1.2.3:7777/', lastConnectedAt: 100 },
      { baseUrl: 'http://100.1.2.3:7777', lastConnectedAt: 50 },
      { baseUrl: 'https://hub.example.com', label: 'Prod', lastConnectedAt: 300, lastSessionId: 's1' },
      { baseUrl: 'ftp://bad', lastConnectedAt: 999 },
      'not-an-object',
      { baseUrl: 'http://other.local:7777', lastConnectedAt: 'bad' },
    ]);
    const hubs = parsePairedHubs(raw);
    expect(hubs).toEqual([
      {
        baseUrl: 'https://hub.example.com',
        label: 'Prod',
        lastConnectedAt: 300,
        lastSessionId: 's1',
      },
      { baseUrl: 'http://100.1.2.3:7777', label: '100.1.2.3:7777', lastConnectedAt: 100 },
      { baseUrl: 'http://other.local:7777', label: 'other.local:7777', lastConnectedAt: 0 },
    ]);
  });

  it('returns empty list for null, malformed JSON, and non-array payloads', () => {
    expect(parsePairedHubs(null)).toEqual([]);
    expect(parsePairedHubs('{broken')).toEqual([]);
    expect(parsePairedHubs('{"a":1}')).toEqual([]);
  });
});

describe('upsertPairedHub / removePairedHub', () => {
  const base: readonly PairedHub[] = [
    { baseUrl: 'http://a.local:7777', label: 'a.local:7777', lastConnectedAt: 10 },
    { baseUrl: 'http://b.local:7777', label: 'b.local:7777', lastConnectedAt: 20 },
  ];

  it('inserts new hub at the front', () => {
    const next = upsertPairedHub(base, { hubBaseUrl: 'http://c.local:7777', now: 30 });
    expect(next[0]?.baseUrl).toBe('http://c.local:7777');
    expect(next).toHaveLength(3);
  });

  it('updates an existing hub without duplicates', () => {
    const next = upsertPairedHub(base, {
      hubBaseUrl: 'http://a.local:7777/',
      sessionId: 'sess_2',
      now: 40,
    });
    expect(next).toHaveLength(2);
    expect(next[0]).toEqual({
      baseUrl: 'http://a.local:7777',
      label: 'a.local:7777',
      lastConnectedAt: 40,
      lastSessionId: 'sess_2',
    });
  });

  it('ignores invalid URLs and caps saved hubs', () => {
    expect(upsertPairedHub(base, { hubBaseUrl: 'ftp://bad', now: 1 })).toEqual([...base]);
    let many: PairedHub[] = [];
    for (let i = 0; i < 15; i += 1) {
      many = upsertPairedHub(many, { hubBaseUrl: `http://host${i}.local:7777`, now: i });
    }
    expect(many).toHaveLength(12);
    expect(many[0]?.baseUrl).toBe('http://host14.local:7777');
  });

  it('removes normalized hub entries', () => {
    expect(removePairedHub(base, 'http://a.local:7777/')).toEqual([base[1]]);
  });
});

describe('HubStore', () => {
  it('persists remembered hubs and forgets removed ones', async () => {
    const storage = createMemoryStorage();
    const store = new HubStore(storage);
    expect(await store.list()).toEqual([]);

    await store.remember({ hubBaseUrl: 'http://100.1.2.3:7777', now: 1000 });
    await store.remember({ hubBaseUrl: 'http://100.1.2.4:7777', sessionId: 's9', now: 2000 });
    expect(await store.list()).toHaveLength(2);
    expect(storage.data.has(HUBS_STORAGE_KEY)).toBe(true);

    const remaining = await store.forget('http://100.1.2.3:7777');
    expect(remaining).toHaveLength(1);
    expect((await store.list())[0]?.baseUrl).toBe('http://100.1.2.4:7777');
  });
});
