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
});
