// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionSummary, TimelineItem } from '@agent-hub/shared';
import { ChatConsole } from './ChatConsole.js';

afterEach(() => {
  cleanup();
});

const baseSession: SessionSummary = {
  id: 's1',
  nodeId: 'local',
  tmuxName: 'agent-1',
  tmuxSessionId: '$1',
  displayName: 'Backend Agent',
  managed: true,
  agentKind: 'claude',
  cwd: '/tmp/repo',
  externalSessionId: null,
  title: null,
  status: 'waiting_approval',
  needsAttention: true,
  lastActivityAt: Date.now(),
  usage: null,
  meta: { lastSnippet: 'Run npm test?' },
  updatedAt: Date.now(),
};

const timeline: TimelineItem[] = [
  { id: 'u1', ts: 1000, kind: 'user_message', text: 'Fix auth bug' },
  { id: 't1', ts: 1100, kind: 'thinking', text: 'Checking token comparison...', collapsedDefault: true },
  {
    id: 'tc1',
    ts: 1200,
    kind: 'tool_call',
    callId: 'c1',
    name: 'Edit',
    input: { file: 'auth.ts' },
    status: 'done',
    output: 'Updated auth.ts',
  },
  { id: 'a1', ts: 1300, kind: 'assistant_text', text: 'Fixed using **timingSafeEqual**.' },
];

describe('ChatConsole', () => {
  it('renders approval controls, collapsible items, and submits prefilled review comments', async () => {
    const onSendInput = vi.fn().mockResolvedValue(undefined);
    const onSendAction = vi.fn().mockResolvedValue(undefined);
    const onConsumePrefill = vi.fn();

    render(
      <ChatConsole
        session={baseSession}
        items={timeline}
        draftPrefill="Review comment on `auth.ts`: looks good!"
        onConsumePrefill={onConsumePrefill}
        onSendInput={onSendInput}
        onSendAction={onSendAction}
      />,
    );

    expect(screen.getByText('Run npm test?')).toBeTruthy();
    expect(screen.getByText('Fix auth bug')).toBeTruthy();
    expect(screen.getByText('Edit')).toBeTruthy();

    fireEvent.click(screen.getByText('Approve'));
    expect(onSendAction).toHaveBeenCalledWith({ kind: 'approve' });

    fireEvent.click(screen.getByText('Deny'));
    expect(onSendAction).toHaveBeenCalledWith({ kind: 'deny' });

    await waitFor(() => {
      expect(onConsumePrefill).toHaveBeenCalled();
    });

    const sendBtn = screen.getByTestId('chat-send-btn');
    fireEvent.click(sendBtn);
    await waitFor(() => {
      expect(onSendInput).toHaveBeenCalledWith('Review comment on `auth.ts`: looks good!');
    });
  });

  it('surfaces send failures instead of silently doing nothing', async () => {
    const onSendInput = vi.fn().mockRejectedValue(new Error('Node mac-mini is offline'));
    render(
      <ChatConsole
        session={baseSession}
        items={timeline}
        onSendInput={onSendInput}
        onSendAction={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Please continue' } });
    fireEvent.click(screen.getByTestId('chat-send-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('chat-send-error').textContent).toBe('Node mac-mini is offline');
    });
    expect(input.value).toBe('Please continue');
  });

  it('shows loading spinner and retry button when history is loading or failed', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <ChatConsole
        session={baseSession}
        items={[]}
        loading
        onSendInput={vi.fn().mockResolvedValue(undefined)}
        onSendAction={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByTestId('chat-loading')).toBeTruthy();

    rerender(
      <ChatConsole
        session={baseSession}
        items={[]}
        loading={false}
        loadError="Node macmini is offline"
        onRetryLoad={onRetry}
        onSendInput={vi.fn().mockResolvedValue(undefined)}
        onSendAction={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByTestId('chat-load-error').textContent).toContain('Node macmini is offline');
    fireEvent.click(screen.getByTestId('chat-retry-load'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
