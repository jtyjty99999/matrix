import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '@agent-hub/shared';
import {
  createOptimisticUserMessage,
  mergeTimelineWithOptimistic,
} from './optimistic-timeline.js';

describe('mergeTimelineWithOptimistic', () => {
  it('replaces an optimistic user bubble once the real transcript user_message arrives', () => {
    const opt = createOptimisticUserMessage('hello codex', 10_000);
    const merged = mergeTimelineWithOptimistic(
      [opt],
      [
        { id: 'codex:user:msg_1', ts: 11_000, kind: 'user_message', text: 'hello codex' },
        { id: 'codex:assistant:msg_2', ts: 12_000, kind: 'assistant_text', text: 'hi!' },
      ],
    );
    expect(merged.map((i) => i.id)).toEqual(['codex:user:msg_1', 'codex:assistant:msg_2']);
  });

  it('preserves unconfirmed optimistic bubbles across full timeline reloads', () => {
    const opt = createOptimisticUserMessage('just sent', 20_000);
    const older: TimelineItem[] = [
      { id: 'codex:user:old', ts: 1_000, kind: 'user_message', text: 'earlier' },
    ];
    const merged = mergeTimelineWithOptimistic([opt], older, true);
    expect(merged.map((i) => i.id)).toEqual(['codex:user:old', opt.id]);
  });
});
