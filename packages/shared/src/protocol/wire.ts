import { z } from 'zod';
import { CommandHistoryEntrySchema } from '../domain/record.js';
import {
  DiscoveredPortSchema,
  SessionSummarySchema,
} from '../domain/session.js';
import { TimelineItemSchema } from '../domain/timeline.js';

export const BINARY_HEADER_SIZE = 9;
export const MAX_BINARY_PAYLOAD_BYTES = 64 * 1024;

export const BinaryFrameKind = {
  PTY_DATA: 0x01,
  PROXY_HTTP_REQ: 0x02,
  PROXY_HTTP_RES: 0x03,
  PROXY_WS_DATA: 0x04,
} as const;

export type BinaryFrameKindValue = (typeof BinaryFrameKind)[keyof typeof BinaryFrameKind];

export const BinaryFrameFlags = {
  NONE: 0x00,
  FIN: 0x01,
  WS_TEXT: 0x01,
  WS_BINARY: 0x02,
} as const;

export interface BinaryFrame {
  readonly kind: BinaryFrameKindValue;
  readonly streamId: number;
  readonly flags: number;
  readonly payload: Uint8Array;
}

const VALID_BINARY_KINDS = new Set<number>(Object.values(BinaryFrameKind));

export function encodeBinaryFrame(frame: BinaryFrame): Buffer {
  if (!VALID_BINARY_KINDS.has(frame.kind)) {
    throw new Error(`Invalid binary frame kind: ${String(frame.kind)}`);
  }
  if (!Number.isInteger(frame.streamId) || frame.streamId < 0 || frame.streamId > 0xffffffff) {
    throw new Error(`Invalid streamId: ${String(frame.streamId)}`);
  }
  if (frame.payload.byteLength > MAX_BINARY_PAYLOAD_BYTES) {
    throw new Error(
      `Binary payload exceeds limit (${frame.payload.byteLength} > ${MAX_BINARY_PAYLOAD_BYTES})`,
    );
  }
  const buf = Buffer.allocUnsafe(BINARY_HEADER_SIZE + frame.payload.byteLength);
  buf.writeUInt8(frame.kind, 0);
  buf.writeUInt32BE(frame.streamId >>> 0, 1);
  buf.writeUInt32BE(frame.flags >>> 0, 5);
  Buffer.from(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength).copy(
    buf,
    BINARY_HEADER_SIZE,
  );
  return buf;
}

export function decodeBinaryFrame(raw: Uint8Array): BinaryFrame {
  if (raw.byteLength < BINARY_HEADER_SIZE) {
    throw new Error(`Binary frame too short: ${raw.byteLength} bytes`);
  }
  const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const kind = buf.readUInt8(0);
  if (!VALID_BINARY_KINDS.has(kind)) {
    throw new Error(`Unknown binary frame kind: 0x${kind.toString(16)}`);
  }
  const streamId = buf.readUInt32BE(1);
  const flags = buf.readUInt32BE(5);
  const payload = new Uint8Array(buf.subarray(BINARY_HEADER_SIZE));
  return {
    kind: kind as BinaryFrameKindValue,
    streamId,
    flags,
    payload,
  };
}

export const NodeEventSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('sessions.snapshot'),
    sessions: z.array(SessionSummarySchema),
  }),
  z.object({
    kind: z.literal('session.updated'),
    session: SessionSummarySchema,
  }),
  z.object({
    kind: z.literal('session.removed'),
    sessionId: z.string().min(1),
  }),
  z.object({
    kind: z.literal('timeline.append'),
    sessionId: z.string().min(1),
    items: z.array(TimelineItemSchema),
  }),
  z.object({
    kind: z.literal('ports.updated'),
    ports: z.array(DiscoveredPortSchema),
  }),
  z.object({
    kind: z.literal('command.recorded'),
    sessionId: z.string().min(1),
    recordId: z.string().min(1).optional(),
    entry: CommandHistoryEntrySchema,
  }),
]);
export type NodeEvent = z.infer<typeof NodeEventSchema>;

export const StreamOpenParamsSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('pty'),
    backend: z.enum(['tmux', 'rex']).optional(),
    tmuxSessionId: z.string().min(1),
    tmuxWindowId: z.string().min(1).optional(),
    paneId: z.string().min(1).optional(),
    cols: z.number().int().min(20).max(400),
    rows: z.number().int().min(5).max(150),
  }),
  z.object({
    kind: z.literal('proxy.http'),
    port: z.number().int().min(1024).max(65535),
    method: z.string().min(1).max(16),
    path: z.string().min(1),
    headers: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
  }),
  z.object({
    kind: z.literal('proxy.ws'),
    port: z.number().int().min(1024).max(65535),
    path: z.string().min(1),
    headers: z.record(z.string(), z.string()),
    protocols: z.array(z.string()).optional(),
  }),
]);
export type StreamOpenParams = z.infer<typeof StreamOpenParamsSchema>;

export const NodeWireMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    nodeId: z.string().min(1),
    hostname: z.string().min(1),
    os: z.string().min(1),
    arch: z.string().min(1),
    tmuxVersion: z.string().nullable(),
    capabilities: z.array(z.string()),
  }),
  z.object({
    type: z.literal('ping'),
    ts: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('pong'),
    ts: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('rpc.req'),
    id: z.string().min(1),
    method: z.string().min(1),
    params: z.unknown(),
  }),
  z.object({
    type: z.literal('rpc.res'),
    id: z.string().min(1),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z
      .object({
        code: z.string(),
        message: z.string(),
      })
      .optional(),
  }),
  z.object({
    type: z.literal('event.push'),
    seq: z.number().int().nonnegative(),
    event: NodeEventSchema,
  }),
  z.object({
    type: z.literal('stream.open'),
    streamId: z.number().int().nonnegative(),
    params: StreamOpenParamsSchema,
  }),
  z.object({
    type: z.literal('stream.meta'),
    streamId: z.number().int().nonnegative(),
    ok: z.boolean(),
    status: z.number().int().optional(),
    headers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal('stream.ctrl'),
    streamId: z.number().int().nonnegative(),
    action: z.enum(['resize', 'pause', 'resume', 'close']),
    cols: z.number().int().optional(),
    rows: z.number().int().optional(),
    code: z.number().int().optional(),
    reason: z.string().optional(),
  }),
]);
export type NodeWireMessage = z.infer<typeof NodeWireMessageSchema>;

export const BrowserClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), sessionId: z.string().min(1) }),
  z.object({ type: z.literal('unsubscribe'), sessionId: z.string().min(1) }),
  z.object({ type: z.literal('ping'), ts: z.number().int().nonnegative() }),
]);
export type BrowserClientMessage = z.infer<typeof BrowserClientMessageSchema>;

export const BrowserServerEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('roster.updated'),
    nodeId: z.string(),
    sessions: z.array(SessionSummarySchema),
  }),
  z.object({
    type: z.literal('session.updated'),
    session: SessionSummarySchema,
  }),
  z.object({
    type: z.literal('session.removed'),
    sessionId: z.string(),
  }),
  z.object({
    type: z.literal('node.status'),
    nodeId: z.string(),
    status: z.enum(['online', 'offline']),
    lastSeenAt: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('timeline.append'),
    sessionId: z.string(),
    items: z.array(TimelineItemSchema),
  }),
  z.object({
    type: z.literal('attention.alert'),
    sessionId: z.string(),
    nodeId: z.string(),
    status: z.enum(['waiting_approval', 'error', 'idle']),
    summary: z.string(),
  }),
  z.object({
    type: z.literal('records.updated'),
    nodeId: z.string(),
  }),
  z.object({ type: z.literal('pong'), ts: z.number().int().nonnegative() }),
]);
export type BrowserServerEvent = z.infer<typeof BrowserServerEventSchema>;

export const TerminalControlMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('resize'),
    cols: z.number().int().min(20).max(400),
    rows: z.number().int().min(5).max(150),
  }),
  z.object({
    type: z.literal('ping'),
    ts: z.number().int().nonnegative(),
  }),
]);
export type TerminalControlMessage = z.infer<typeof TerminalControlMessageSchema>;
