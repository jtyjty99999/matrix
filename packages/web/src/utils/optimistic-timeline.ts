import { mergeTimelineItems, type TimelineItem } from '@agent-hub/shared';

const OPTIMISTIC_PREFIX = 'optimistic:user:';
const OPTIMISTIC_DEDUPE_WINDOW_MS = 120_000;

export function createOptimisticUserMessage(text: string, now = Date.now()): TimelineItem {
  return {
    id: `${OPTIMISTIC_PREFIX}${now}:${Math.random().toString(36).slice(2, 8)}`,
    ts: now,
    kind: 'user_message',
    text,
  };
}

function isOptimisticUserMessage(item: TimelineItem): item is Extract<TimelineItem, { kind: 'user_message' }> {
  return item.kind === 'user_message' && item.id.startsWith(OPTIMISTIC_PREFIX);
}

/**
 * Merges authoritative server timeline items into an existing list while
 * removing any optimistic user-message placeholders that have now been
 * confirmed by a real `user_message` with matching trimmed text.
 */
export function mergeTimelineWithOptimistic(
  existing: readonly TimelineItem[],
  incoming: readonly TimelineItem[],
  replaceBase = false,
): TimelineItem[] {
  const realUsers = incoming.filter(
    (item): item is Extract<TimelineItem, { kind: 'user_message' }> =>
      item.kind === 'user_message' && !item.id.startsWith(OPTIMISTIC_PREFIX),
  );

  const isConfirmed = (opt: Extract<TimelineItem, { kind: 'user_message' }>): boolean => {
    const optText = opt.text.trim();
    return realUsers.some(
      (real) =>
        real.text.trim() === optText &&
        Math.abs(real.ts - opt.ts) <= OPTIMISTIC_DEDUPE_WINDOW_MS,
    );
  };

  if (replaceBase) {
    const survivingOptimistic = existing.filter(
      (item) => isOptimisticUserMessage(item) && !isConfirmed(item),
    );
    return mergeTimelineItems(incoming, survivingOptimistic);
  }

  const prunedExisting = existing.filter(
    (item) => !(isOptimisticUserMessage(item) && isConfirmed(item)),
  );
  return mergeTimelineItems(prunedExisting, incoming);
}
