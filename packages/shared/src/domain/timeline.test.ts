import { describe, expect, it } from 'vitest';
import { mergeTimelineItems, type TimelineItem } from './timeline.js';

describe('mergeTimelineItems', () => {
  it('replaces existing items by id without mutating input arrays', () => {
    const initial: TimelineItem[] = [
      { id: 'u1', ts: 100, kind: 'user_message', text: 'fix bug' },
      { id: 't1', ts: 200, kind: 'tool_call', callId: 'c1', name: 'Read', input: {}, status: 'running' },
    ];
    const incoming: TimelineItem[] = [
      { id: 't1', ts: 250, kind: 'tool_call', callId: 'c1', name: 'Read', input: {}, status: 'done', output: 'ok' },
      { id: 'a1', ts: 300, kind: 'assistant_text', text: 'Done!' },
    ];

    const result = mergeTimelineItems(initial, incoming);
    expect(initial[1]?.kind === 'tool_call' && initial[1].status).toBe('running');
    expect(result).toHaveLength(3);
    expect(result[1]?.kind === 'tool_call' && result[1].status).toBe('done');
    expect(result[2]?.id).toBe('a1');
  });

  it('caps timeline length to maxItems keeping the most recent items', () => {
    const items: TimelineItem[] = Array.from({ length: 5 }, (_, i) => ({
      id: `m-${i}`,
      ts: i,
      kind: 'user_message',
      text: `msg ${i}`,
    }));
    const merged = mergeTimelineItems([], items, 3);
    expect(merged.map((i) => i.id)).toEqual(['m-2', 'm-3', 'm-4']);
  });
});
