import { describe, expect, it } from 'vitest';
import { applyStatusSignal, createInitialStatusState } from './machine.js';

describe('status state machine', () => {
  it('transitions immutably through running -> waiting_approval -> running -> idle', () => {
    const s0 = createInitialStatusState(1000);
    expect(s0.status).toBe('idle');

    const s1 = applyStatusSignal(s0, { type: 'work_started', ts: 2000 });
    expect(s0.status).toBe('idle'); // immutable check
    expect(s1.status).toBe('running');
    expect(s1.needsAttention).toBe(false);

    const s2 = applyStatusSignal(s1, { type: 'approval_requested', requestId: 'req-1', ts: 3000 });
    expect(s2.status).toBe('waiting_approval');
    expect(s2.needsAttention).toBe(true);

    const s3 = applyStatusSignal(s2, { type: 'approval_resolved', requestId: 'req-1', ts: 4000 });
    expect(s3.status).toBe('running');
    expect(s3.needsAttention).toBe(false);

    const s4 = applyStatusSignal(s3, { type: 'work_finished', ts: 5000, notifyIdle: true });
    expect(s4.status).toBe('idle');
    expect(s4.needsAttention).toBe(true);

    const s5 = applyStatusSignal(s4, { type: 'attention_acknowledged', ts: 6000 });
    expect(s5.needsAttention).toBe(false);
  });

  it('gives offline highest precedence over waiting_approval and error', () => {
    const s0 = createInitialStatusState(1000);
    const s1 = applyStatusSignal(s0, { type: 'approval_requested', requestId: 'req-1', ts: 2000 });
    const s2 = applyStatusSignal(s1, { type: 'node_connectivity', online: false, ts: 3000 });
    expect(s2.status).toBe('offline');

    const s3 = applyStatusSignal(s2, { type: 'node_connectivity', online: true, ts: 4000 });
    expect(s3.status).toBe('waiting_approval');
  });

  it('surfaces pane_dead and fatal errors as error status with attention', () => {
    const s0 = createInitialStatusState(1000);
    const s1 = applyStatusSignal(s0, { type: 'error_occurred', message: 'crash', ts: 2000 });
    expect(s1.status).toBe('error');
    expect(s1.needsAttention).toBe(true);

    const s2 = applyStatusSignal(s1, { type: 'error_cleared', ts: 3000 });
    expect(s2.status).toBe('idle');

    const s3 = applyStatusSignal(s2, { type: 'session_presence', alive: true, paneDead: true, ts: 4000 });
    expect(s3.status).toBe('error');
    expect(s3.needsAttention).toBe(true);
  });
});
