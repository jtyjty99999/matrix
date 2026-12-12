import { describe, expect, it } from 'vitest';
import { LocalProxyForwarder, parseLsofOutput } from './forwarder.js';

describe('parseLsofOutput & LocalProxyForwarder', () => {
  it('parses lsof -F pcn output, filters system ports, and associates session IDs', () => {
    const sample = [
      'p101',
      'cnode',
      'n127.0.0.1:5173',
      'n*:80',
      'p202',
      'cpython3',
      'n[::1]:8000',
      'p303',
      'cvite',
      'nlocalhost:5173',
      'p404',
      'csshd',
      'n192.168.1.5:2222',
    ].join('\n');

    const pidMap = new Map<number, string>([[303, 'sess-vite']]);
    const ports = parseLsofOutput(sample, pidMap);

    expect(ports).toHaveLength(2);
    expect(ports[0]).toMatchObject({
      port: 5173,
      pid: 303,
      processName: 'vite',
      sessionId: 'sess-vite',
    });
    expect(ports[1]).toMatchObject({
      port: 8000,
      address: '[::1]',
      pid: 202,
      processName: 'python3',
    });
  });

  it('rejects out-of-range ports on HTTP and WS and handles upstream errors cleanly', async () => {
    const metas: Array<{ streamId: number; status?: number; ok: boolean }> = [];
    const closed: Array<{ streamId: number; reason?: string }> = [];
    const frames: number[] = [];

    const forwarder = new LocalProxyForwarder({
      onStreamMeta: (streamId, meta) => metas.push({ streamId, status: meta.status, ok: meta.ok }),
      onBinaryFrame: (_kind, streamId) => frames.push(streamId),
      onStreamClosed: (streamId, reason) => closed.push({ streamId, reason }),
    });

    // Out-of-range HTTP port
    forwarder.openHttp({
      streamId: 1,
      port: 80,
      method: 'GET',
      path: '/',
      headers: {},
    });
    expect(metas[0]).toEqual({ streamId: 1, status: 403, ok: false });
    expect(frames).toContain(1);
    expect(closed.some((c) => c.streamId === 1)).toBe(true);

    // Out-of-range WS port
    forwarder.openWebSocket({ streamId: 2, port: 22, path: '/ws' });
    expect(closed.some((c) => c.streamId === 2 && c.reason?.includes('allowed range'))).toBe(true);

    // Writing to nonexistent stream is a safe no-op
    forwarder.writeHttpBody(999, new Uint8Array([1, 2]), true);
    forwarder.writeWebSocket(999, new Uint8Array([1, 2]), false);

    // Upstream connection refused on unused localhost port
    forwarder.openHttp({
      streamId: 3,
      port: 59997,
      method: 'GET',
      path: 'no-leading-slash',
      headers: { connection: 'keep-alive', 'x-test': '1' },
    });
    forwarder.writeHttpBody(3, new Uint8Array(0), true);

    await new Promise((r) => setTimeout(r, 150));
    expect(metas.some((m) => m.streamId === 3 && m.status === 502 && !m.ok)).toBe(true);

    forwarder.closeAll();
  });
});
