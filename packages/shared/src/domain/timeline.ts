import { z } from 'zod';

export const TimelineItemSchema = z.discriminatedUnion('kind', [
  z.object({
    id: z.string().min(1),
    ts: z.number().int().nonnegative(),
    kind: z.literal('user_message'),
    text: z.string(),
  }),
  z.object({
    id: z.string().min(1),
    ts: z.number().int().nonnegative(),
    kind: z.literal('assistant_text'),
    text: z.string(),
    streaming: z.boolean().optional(),
  }),
  z.object({
    id: z.string().min(1),
    ts: z.number().int().nonnegative(),
    kind: z.literal('thinking'),
    text: z.string(),
    collapsedDefault: z.literal(true).default(true),
  }),
  z.object({
    id: z.string().min(1),
    ts: z.number().int().nonnegative(),
    kind: z.literal('tool_call'),
    callId: z.string().min(1),
    name: z.string().min(1),
    input: z.unknown(),
    status: z.enum(['running', 'done', 'error']),
    output: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    ts: z.number().int().nonnegative(),
    kind: z.literal('approval_request'),
    requestId: z.string().min(1),
    toolName: z.string().min(1),
    summary: z.string(),
    detail: z.unknown().optional(),
    resolved: z.enum(['approved', 'denied']).optional(),
    source: z.enum(['hook', 'log', 'terminal']),
  }),
  z.object({
    id: z.string().min(1),
    ts: z.number().int().nonnegative(),
    kind: z.literal('system_notice'),
    level: z.enum(['info', 'warn', 'error']),
    text: z.string(),
  }),
  z.object({
    id: z.string().min(1),
    ts: z.number().int().nonnegative(),
    kind: z.literal('usage_summary'),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative().optional(),
    model: z.string().optional(),
  }),
]);
export type TimelineItem = z.infer<typeof TimelineItemSchema>;

export const TimelinePageSchema = z.object({
  items: z.array(TimelineItemSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});
export type TimelinePage = z.infer<typeof TimelinePageSchema>;

/**
 * Pure immutable merge of incoming timeline items into an existing list.
 * Items with matching IDs replace earlier versions (e.g. tool_call running -> done,
 * approval_request pending -> resolved), preserving stable chronological order.
 */
export function mergeTimelineItems(
  existing: readonly TimelineItem[],
  incoming: readonly TimelineItem[],
  maxItems = 500,
): TimelineItem[] {
  if (incoming.length === 0) {
    return [...existing];
  }
  const indexById = new Map<string, number>();
  const merged: TimelineItem[] = existing.map((item, idx) => {
    indexById.set(item.id, idx);
    return item;
  });

  for (const item of incoming) {
    const existingIndex = indexById.get(item.id);
    if (existingIndex !== undefined) {
      merged[existingIndex] = item;
    } else {
      indexById.set(item.id, merged.length);
      merged.push(item);
    }
  }

  if (merged.length > maxItems) {
    return merged.slice(merged.length - maxItems);
  }
  return merged;
}
