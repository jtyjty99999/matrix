import type { HubDatabase } from '../db/database.js';

export interface HubEvent<T = unknown> {
  readonly seq: number;
  readonly ts: number;
  readonly topic: string;
  readonly nodeId?: string;
  readonly sessionId?: string;
  readonly payload: T;
}

export type EventListener = (event: HubEvent) => void;

export class HubEventBus {
  private readonly listeners = new Map<string, Set<EventListener>>();
  private readonly db: HubDatabase;

  public constructor(db: HubDatabase) {
    this.db = db;
  }

  public publish<T>(input: {
    readonly topic: string;
    readonly nodeId?: string;
    readonly sessionId?: string;
    readonly payload: T;
    readonly persist?: boolean;
  }): HubEvent<T> {
    const ts = Date.now();
    const seq =
      input.persist !== false
        ? this.db.appendEvent({
            ts,
            topic: input.topic,
            nodeId: input.nodeId ?? null,
            sessionId: input.sessionId ?? null,
            payload: input.payload,
          })
        : 0;

    const event: HubEvent<T> = {
      seq,
      ts,
      topic: input.topic,
      nodeId: input.nodeId,
      sessionId: input.sessionId,
      payload: input.payload,
    };

    const topicSet = this.listeners.get(input.topic);
    if (topicSet) {
      for (const listener of topicSet) {
        listener(event);
      }
    }
    const wildcardSet = this.listeners.get('*');
    if (wildcardSet) {
      for (const listener of wildcardSet) {
        listener(event);
      }
    }

    return event;
  }

  public subscribe(topic: string, listener: EventListener): () => void {
    let set = this.listeners.get(topic);
    if (!set) {
      set = new Set();
      this.listeners.set(topic, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.listeners.delete(topic);
      }
    };
  }
}
