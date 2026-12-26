// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NodeSummary } from '@agent-hub/shared';
import { apiClient } from '../../api/client.js';
import { PreferencesProvider } from '../../preferences/context.js';
import { CreateSessionModal } from './CreateSessionModal.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const NODES: NodeSummary[] = [
  {
    id: 'local',
    name: 'macbook',
    kind: 'local',
    hostname: 'macbook',
    os: 'darwin',
    status: 'online',
    lastSeenAt: Date.now(),
    createdAt: Date.now(),
  },
  {
    id: 'node_mini',
    name: 'mac-mini',
    kind: 'remote',
    hostname: 'mac-mini',
    os: 'darwin',
    status: 'online',
    lastSeenAt: Date.now(),
    createdAt: Date.now(),
  },
];

describe('CreateSessionModal directory picker', () => {
  it('opens the node directory picker, fills cwd, and clears cwd when switching target node', async () => {
    vi.spyOn(apiClient, 'listNodeDirectories').mockImplementation(
      async (_nodeId: string, dirPath?: string) => {
        if (dirPath === '/Users/mini/projects') {
          return {
            path: '/Users/mini/projects',
            parent: '/Users/mini',
            home: '/Users/mini',
            entries: [],
          };
        }
        return {
          path: '/Users/mini',
          parent: '/Users',
          home: '/Users/mini',
          entries: [{ name: 'projects', path: '/Users/mini/projects' }],
        };
      },
    );

    render(
      <PreferencesProvider>
        <CreateSessionModal nodes={NODES} onClose={() => undefined} onCreate={async () => undefined} />
      </PreferencesProvider>,
    );

    fireEvent.click(screen.getByTestId('create-session-browse-cwd'));
    const entry = await screen.findByTestId('dir-picker-entry-projects');
    fireEvent.click(entry);
    await waitFor(() => {
      expect((screen.getByTestId('dir-picker-path') as HTMLInputElement).value).toBe(
        '/Users/mini/projects',
      );
    });
    expect((screen.getByTestId('dir-picker-confirm') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('dir-picker-confirm'));
    await waitFor(() => {
      expect((screen.getByTestId('create-session-cwd') as HTMLInputElement).value).toBe(
        '/Users/mini/projects',
      );
    });
    expect(screen.queryByTestId('dir-picker-modal')).toBeNull();

    // Switching target node clears stale path belonging to previous node
    fireEvent.change(screen.getByTestId('create-session-node'), {
      target: { value: 'node_mini' },
    });
    expect((screen.getByTestId('create-session-cwd') as HTMLInputElement).value).toBe('');
  });

  it('lets users choose Rex or tmux based on target node backends and falls back when switching nodes', async () => {
    const onCreate = vi.fn(async () => undefined);
    const nodesWithBackends: NodeSummary[] = [
      { ...NODES[0]!, backends: ['rex', 'tmux'] },
      { ...NODES[1]!, backends: ['tmux'] },
    ];

    render(
      <PreferencesProvider>
        <CreateSessionModal
          nodes={nodesWithBackends}
          onClose={() => undefined}
          onCreate={onCreate}
        />
      </PreferencesProvider>,
    );

    const rexBtn = screen.getByTestId('create-backend-rex') as HTMLButtonElement;
    const tmuxBtn = screen.getByTestId('create-backend-tmux') as HTMLButtonElement;
    expect(rexBtn.disabled).toBe(false);
    expect(tmuxBtn.disabled).toBe(false);

    // Fill name & cwd and submit with default Rex backend on local node
    expect(screen.getByTestId('create-session-submit').textContent).toBe('Launch in Rex');
    fireEvent.change(screen.getByTestId('create-session-name'), {
      target: { value: 'rex-work' },
    });
    fireEvent.change(screen.getByTestId('create-session-cwd'), {
      target: { value: '/tmp/work' },
    });
    fireEvent.submit(screen.getByTestId('create-session-cwd').closest('form')!);

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith(
        'local',
        expect.objectContaining({
          name: 'rex-work',
          cwd: '/tmp/work',
          backend: 'rex',
        }),
      );
    });

    // Clicking tmux switches backend to tmux on the same local node
    fireEvent.click(tmuxBtn);
    expect(screen.getByTestId('create-session-submit').textContent).toBe('Launch in tmux');
    fireEvent.submit(screen.getByTestId('create-session-cwd').closest('form')!);
    await waitFor(() => {
      expect(onCreate).toHaveBeenLastCalledWith(
        'local',
        expect.objectContaining({
          name: 'rex-work',
          cwd: '/tmp/work',
          backend: 'tmux',
        }),
      );
    });

    // Switch back to Rex, then switch to remote node that only supports tmux -> Rex disabled & fallback to tmux
    fireEvent.click(rexBtn);
    fireEvent.change(screen.getByTestId('create-session-node'), {
      target: { value: 'node_mini' },
    });
    expect((screen.getByTestId('create-backend-rex') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('create-session-submit').textContent).toBe('Launch in tmux');
    fireEvent.change(screen.getByTestId('create-session-cwd'), {
      target: { value: '/Users/mini/work' },
    });
    fireEvent.submit(screen.getByTestId('create-session-cwd').closest('form')!);

    await waitFor(() => {
      expect(onCreate).toHaveBeenLastCalledWith(
        'node_mini',
        expect.objectContaining({
          name: 'rex-work',
          cwd: '/Users/mini/work',
          backend: 'tmux',
        }),
      );
    });
  });
});
