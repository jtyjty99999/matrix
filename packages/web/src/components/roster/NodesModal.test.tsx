// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NodeSummary } from '@agent-hub/shared';
import { apiClient, type MobileAccessInfo } from '../../api/client.js';
import { PreferencesProvider } from '../../preferences/context.js';
import { NodesModal } from './NodesModal.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SAMPLE_NODES: NodeSummary[] = [
  {
    id: 'local',
    name: 'mac-studio',
    kind: 'local',
    hostname: 'mac-studio',
    os: 'darwin',
    status: 'online',
    lastSeenAt: Date.now(),
    createdAt: Date.now() - 10_000,
  },
  {
    id: 'node_gpu01',
    name: 'gpu-box',
    kind: 'remote',
    hostname: 'gpu-box',
    os: 'linux',
    status: 'offline',
    lastSeenAt: Date.now() - 60_000,
    createdAt: Date.now() - 120_000,
  },
];

const SAMPLE_ACCESS_INFO: MobileAccessInfo = {
  listenHost: '0.0.0.0',
  listenPort: 7777,
  isLoopbackOnly: false,
  currentOrigin: 'http://127.0.0.1:7777',
  isCurrentOriginReachable: false,
  recommendedUrl: 'http://192.168.1.20:7777',
  candidates: [
    {
      url: 'http://192.168.1.20:7777',
      label: 'Wi-Fi / LAN (en0)',
      kind: 'lan',
      reachable: true,
    },
    {
      url: 'http://100.88.12.34:7777',
      label: 'Tailscale (utun4)',
      kind: 'tailscale',
      reachable: true,
    },
  ],
};

describe('NodesModal pairing credential generator', () => {
  it('prefers Tailscale Hub URL, generates foreground & background .env commands, and rotates existing remote tokens', async () => {
    vi.spyOn(apiClient, 'getMobileAccessInfo').mockResolvedValue(SAMPLE_ACCESS_INFO);

    const onPairNode = vi.fn().mockResolvedValue({
      node: {
        id: 'node_new99',
        name: 'ubuntu-dev',
        kind: 'remote',
        hostname: null,
        os: null,
        status: 'offline',
        lastSeenAt: null,
        createdAt: Date.now(),
      },
      token: 'tok_secret_pair_12345',
    });

    const onRotateNodeToken = vi.fn().mockResolvedValue({
      node: SAMPLE_NODES[1],
      token: 'tok_rotated_98765',
    });

    render(
      <PreferencesProvider>
        <NodesModal
          nodes={SAMPLE_NODES}
          onClose={() => undefined}
          onPairNode={onPairNode}
          onRotateNodeToken={onRotateNodeToken}
          onDeleteNode={async () => undefined}
        />
      </PreferencesProvider>,
    );

    // Pair a new remote machine
    fireEvent.change(screen.getByTestId('nodes-name-input'), {
      target: { value: 'ubuntu-dev' },
    });
    fireEvent.click(screen.getByTestId('nodes-pair-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('nodes-pairing-card')).toBeTruthy();
    });

    // Automatically defaults to Tailscale WS URL instead of 127.0.0.1
    const hubInput = screen.getByTestId('nodes-hub-url-input') as HTMLInputElement;
    expect(hubInput.value).toBe('ws://100.88.12.34:7777/ws/node');
    expect(screen.getByTestId('nodes-cred-id').textContent).toBe('node_new99');
    expect(screen.getByTestId('nodes-cred-token').textContent).toBe('tok_secret_pair_12345');
    expect(screen.getByTestId('nodes-pair-command').textContent).toContain(
      '--hub ws://100.88.12.34:7777/ws/node',
    );
    expect(screen.getByTestId('nodes-pair-command').textContent).toContain('--name ubuntu-dev');
    expect(screen.getByTestId('nodes-remote-run-hint').textContent).toContain('agent-node');

    // Switch to Background Daemon (.env) command tab
    fireEvent.click(screen.getByTestId('nodes-cmd-tab-background'));
    expect(screen.getByTestId('nodes-pair-command').textContent).toContain('~/.agent-hub-node.env');
    expect(screen.getByTestId('nodes-pair-command').textContent).toContain(
      'AGENT_NODE_TOKEN=tok_secret_pair_12345',
    );

    // Switch Hub address chip to Wi-Fi / LAN
    fireEvent.click(screen.getByTestId('nodes-hub-candidate-lan'));
    expect(hubInput.value).toBe('ws://192.168.1.20:7777/ws/node');
    expect(screen.getByTestId('nodes-pair-command').textContent).toContain(
      'AGENT_HUB_WS_URL=ws://192.168.1.20:7777/ws/node',
    );

    // Rotate token for existing remote node
    fireEvent.click(screen.getByTestId('nodes-rotate-node_gpu01'));
    await waitFor(() => {
      expect(screen.getByTestId('nodes-cred-token').textContent).toBe('tok_rotated_98765');
    });
    expect(screen.getByTestId('nodes-cred-id').textContent).toBe('node_gpu01');
  });

  it('displays loopback warning when Hub only listens on 127.0.0.1', async () => {
    vi.spyOn(apiClient, 'getMobileAccessInfo').mockResolvedValue({
      ...SAMPLE_ACCESS_INFO,
      listenHost: '127.0.0.1',
      isLoopbackOnly: true,
    });

    render(
      <PreferencesProvider>
        <NodesModal
          nodes={SAMPLE_NODES}
          onClose={() => undefined}
          onPairNode={vi.fn()}
          onDeleteNode={async () => undefined}
        />
      </PreferencesProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('nodes-loopback-warning')).toBeTruthy();
    });
    expect(screen.getByTestId('nodes-loopback-warning').textContent).toContain('--host 0.0.0.0');
  });
});
