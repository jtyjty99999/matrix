import { describe, expect, it } from 'vitest';
import {
  BinaryFrameFlags,
  BinaryFrameKind,
  MAX_BINARY_PAYLOAD_BYTES,
  NodeWireMessageSchema,
  decodeBinaryFrame,
  encodeBinaryFrame,
} from './wire.js';

describe('binary frame codec', () => {
  it('round-trips valid binary frames across all kinds', () => {
    const payload = new TextEncoder().encode('hello tmux stream');
    const encoded = encodeBinaryFrame({
      kind: BinaryFrameKind.PTY_DATA,
      streamId: 42,
      flags: BinaryFrameFlags.NONE,
      payload,
    });

    const decoded = decodeBinaryFrame(encoded);
    expect(decoded.kind).toBe(BinaryFrameKind.PTY_DATA);
    expect(decoded.streamId).toBe(42);
    expect(decoded.flags).toBe(0);
    expect(new TextDecoder().decode(decoded.payload)).toBe('hello tmux stream');
  });

  it('handles empty payloads with FIN flag', () => {
    const encoded = encodeBinaryFrame({
      kind: BinaryFrameKind.PROXY_HTTP_RES,
      streamId: 0xffffffff,
      flags: BinaryFrameFlags.FIN,
      payload: new Uint8Array(0),
    });

    const decoded = decodeBinaryFrame(encoded);
    expect(decoded.streamId).toBe(0xffffffff);
    expect(decoded.flags).toBe(BinaryFrameFlags.FIN);
    expect(decoded.payload.byteLength).toBe(0);
  });

  it('handles max 64KiB payload and rejects oversized payload', () => {
    const maxPayload = new Uint8Array(MAX_BINARY_PAYLOAD_BYTES);
    maxPayload[0] = 0xab;
    maxPayload[maxPayload.length - 1] = 0xcd;

    const decoded = decodeBinaryFrame(
      encodeBinaryFrame({
        kind: BinaryFrameKind.PROXY_HTTP_REQ,
        streamId: 7,
        flags: 0,
        payload: maxPayload,
      }),
    );
    expect(decoded.payload.byteLength).toBe(MAX_BINARY_PAYLOAD_BYTES);
    expect(decoded.payload[0]).toBe(0xab);
    expect(decoded.payload[decoded.payload.length - 1]).toBe(0xcd);

    expect(() =>
      encodeBinaryFrame({
        kind: BinaryFrameKind.PROXY_HTTP_REQ,
        streamId: 7,
        flags: 0,
        payload: new Uint8Array(MAX_BINARY_PAYLOAD_BYTES + 1),
      }),
    ).toThrow(/exceeds limit/);
  });

  it('rejects truncated buffers and unknown frame kinds', () => {
    expect(() => decodeBinaryFrame(new Uint8Array(8))).toThrow(/too short/);
    const bad = new Uint8Array(10);
    bad[0] = 0xfe;
    expect(() => decodeBinaryFrame(bad)).toThrow(/Unknown binary frame kind/);
  });
});

describe('NodeWireMessageSchema', () => {
  it('validates hello and stream.open frames', () => {
    const hello = NodeWireMessageSchema.parse({
      type: 'hello',
      nodeId: 'node-1',
      hostname: 'macbook',
      os: 'darwin',
      arch: 'arm64',
      tmuxVersion: '3.7b',
      capabilities: ['tmux', 'pty', 'git', 'preview'],
    });
    expect(hello.type).toBe('hello');

    const streamOpen = NodeWireMessageSchema.parse({
      type: 'stream.open',
      streamId: 1,
      params: { kind: 'pty', tmuxSessionId: '$0', cols: 120, rows: 40 },
    });
    expect(streamOpen.type).toBe('stream.open');
  });

  it('rejects out-of-range preview ports', () => {
    const res = NodeWireMessageSchema.safeParse({
      type: 'stream.open',
      streamId: 2,
      params: { kind: 'proxy.http', port: 22, method: 'GET', path: '/', headers: {} },
    });
    expect(res.success).toBe(false);
  });
});
