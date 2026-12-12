import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionSummary } from '@agent-hub/shared';
import { HubDatabase } from './database.js';
import { HubEventBus } from '../events/event-bus.js';

describe('HubDatabase & HubEventBus', () => {
  let db: HubDatabase;

  beforeEach(() => {
    db = new HubDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('stores users, auth sessions, and prunes expired sessions', () => {
    db.createUser({
      id: 'u1',
      username: 'admin',
      passwordHash: 'scrypt:abc:def',
      role: 'admin',
      createdAt: 1000,
    });
    expect(db.countUsers()).toBe(1);
    expect(db.findUserByUsername('admin')?.id).toBe('u1');

    db.createAuthSession({
      id: 'hash1',
      userId: 'u1',
      csrfToken: 'csrf1',
      expiresAt: 5000,
      lastSeenAt: 1000,
      userAgent: 'test',
    });
    expect(db.findAuthSession('hash1')?.csrfToken).toBe('csrf1');
    expect(db.pruneExpiredAuthSessions(6000)).toBe(1);
    expect(db.findAuthSession('hash1')).toBeNull();
  });

  it('manages nodes, sessions, offline cascade, and metadata updates', () => {
    db.upsertNode({
      id: 'local',
      name: 'Local Mac',
      kind: 'local',
      tokenHash: null,
      hostname: 'mbp',
      os: 'darwin',
      status: 'online',
      lastSeenAt: 1000,
      createdAt: 1000,
    });

    const session: SessionSummary = {
      id: 'local:$0',
      nodeId: 'local',
      tmuxName: 'cc-feat',
      tmuxSessionId: '$0',
      displayName: null,
      managed: true,
      agentKind: 'claude',
      cwd: '/tmp/repo',
      externalSessionId: 'ext-1',
      title: 'Fix auth',
      status: 'running',
      needsAttention: false,
      lastActivityAt: 2000,
      usage: { inputTokens: 100, outputTokens: 50 },
      meta: { gitBranch: 'main' },
      updatedAt: 2000,
    };

    db.upsertSession(session);
    expect(db.listSessions()).toHaveLength(1);

    const patched = db.updateSessionMetadata('local:$0', {
      displayName: 'Auth Worker',
      needsAttention: true,
    });
    expect(patched?.displayName).toBe('Auth Worker');
    expect(patched?.needsAttention).toBe(true);

    db.markNodeSessionsOffline('local', 3000);
    expect(db.findSessionById('local:$0')?.status).toBe('offline');

    expect(db.deleteNode('local')).toBe(true);
    expect(db.listSessions()).toHaveLength(0);
  });

  it('publishes and persists events through HubEventBus', () => {
    const bus = new HubEventBus(db);
    const seen: string[] = [];
    const unsub = bus.subscribe('session.waiting_approval', (e) => seen.push(e.topic));
    const unsubAll = bus.subscribe('*', (e) => seen.push(`*:${e.topic}`));

    const evt = bus.publish({
      topic: 'session.waiting_approval',
      nodeId: 'local',
      sessionId: 'local:$0',
      payload: { tool: 'Bash' },
    });

    expect(evt.seq).toBeGreaterThan(0);
    expect(seen).toEqual(['session.waiting_approval', '*:session.waiting_approval']);
    const recent = db.listRecentEvents(10, 'session.waiting_approval');
    expect(recent).toHaveLength(1);
    expect(recent[0]?.payload).toEqual({ tool: 'Bash' });

    unsub();
    unsubAll();
  });
});
