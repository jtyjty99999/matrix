import type { MobileAccessCandidate, MobileAccessInfo } from '../api/client.js';

export interface NodePairingCommands {
  readonly hubWsUrl: string;
  readonly healthCheckCommand: string;
  readonly foregroundCommand: string;
  readonly backgroundEnvCommand: string;
}

function shellSingleQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@+-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function httpOriginToNodeWsUrl(rawInput: string): string {
  const trimmed = rawInput.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }

  let normalized = trimmed;
  if (/^https:\/\//i.test(normalized)) {
    normalized = `wss://${normalized.slice(8)}`;
  } else if (/^http:\/\//i.test(normalized)) {
    normalized = `ws://${normalized.slice(7)}`;
  } else if (!/^wss?:\/\//i.test(normalized)) {
    const looksLikeIpOrPort = /^\d+\.\d+\.\d+\.\d+/.test(normalized) || normalized.includes(':');
    normalized = `${looksLikeIpOrPort ? 'ws' : 'wss'}://${normalized}`;
  }

  if (normalized.endsWith('/ws/node')) {
    return normalized;
  }
  return `${normalized}/ws/node`;
}

export function nodeWsUrlToHealthUrl(wsUrl: string): string {
  const trimmed = wsUrl.trim().replace(/\/ws\/node\/?$/i, '').replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }
  if (/^wss:\/\//i.test(trimmed)) {
    return `https://${trimmed.slice(6)}/api/health`;
  }
  if (/^ws:\/\//i.test(trimmed)) {
    return `http://${trimmed.slice(5)}/api/health`;
  }
  return `${trimmed}/api/health`;
}

const REMOTE_KIND_PRIORITY: Record<MobileAccessCandidate['kind'], number> = {
  tailscale: 0,
  public: 1,
  lan: 2,
  other: 3,
};

export function sortCandidatesForRemotePairing(
  candidates: readonly MobileAccessCandidate[],
): MobileAccessCandidate[] {
  return [...candidates].sort((a, b) => {
    if (a.reachable !== b.reachable) {
      return a.reachable ? -1 : 1;
    }
    return REMOTE_KIND_PRIORITY[a.kind] - REMOTE_KIND_PRIORITY[b.kind];
  });
}

export function pickDefaultNodeHubOrigin(
  info: MobileAccessInfo | null,
  fallbackOrigin: string,
): string {
  if (!info || info.candidates.length === 0) {
    return fallbackOrigin;
  }
  const sorted = sortCandidatesForRemotePairing(info.candidates);
  const bestReachable = sorted.find((c) => c.reachable);
  return bestReachable?.url ?? info.recommendedUrl ?? fallbackOrigin;
}

export function buildNodePairingCommands(params: {
  readonly hubOriginOrWsUrl: string;
  readonly nodeId: string;
  readonly token: string;
  readonly nodeName: string;
}): NodePairingCommands {
  const hubWsUrl = httpOriginToNodeWsUrl(params.hubOriginOrWsUrl);
  const healthUrl = nodeWsUrlToHealthUrl(hubWsUrl);
  const qHub = shellSingleQuote(hubWsUrl);
  const qId = shellSingleQuote(params.nodeId);
  const qToken = shellSingleQuote(params.token);
  const qName = shellSingleQuote(params.nodeName);

  const foregroundCommand = [
    'node packages/cli/dist/index.js node start \\',
    `  --hub ${qHub} \\`,
    `  --node-id ${qId} \\`,
    `  --token ${qToken} \\`,
    `  --name ${qName}`,
  ].join('\n');

  const backgroundEnvCommand = [
    "cat <<'EOF' > ~/.agent-hub-node.env",
    `AGENT_HUB_WS_URL=${hubWsUrl}`,
    `AGENT_NODE_ID=${params.nodeId}`,
    `AGENT_NODE_TOKEN=${params.token}`,
    'EOF',
    'chmod 600 ~/.agent-hub-node.env',
    'set -a && source ~/.agent-hub-node.env && set +a',
    `nohup node packages/cli/dist/index.js node start --name ${qName} > /tmp/matrix-node.log 2>&1 < /dev/null &`,
  ].join('\n');

  const healthCheckCommand = healthUrl ? `curl -fsS ${shellSingleQuote(healthUrl)}` : '';

  return {
    hubWsUrl,
    healthCheckCommand,
    foregroundCommand,
    backgroundEnvCommand,
  };
}
