import os from 'node:os';

export interface MobileAccessCandidate {
  readonly url: string;
  readonly label: string;
  readonly kind: 'public' | 'lan' | 'tailscale' | 'other';
  readonly reachable: boolean;
}

export interface MobileAccessInfo {
  readonly listenHost: string;
  readonly listenPort: number;
  readonly isLoopbackOnly: boolean;
  readonly currentOrigin: string;
  readonly isCurrentOriginReachable: boolean;
  readonly candidates: readonly MobileAccessCandidate[];
  readonly recommendedUrl: string;
}

export interface BuildMobileAccessInfoParams {
  readonly listenHost: string;
  readonly listenPort: number;
  readonly requestProtocol: string;
  readonly requestHost: string | undefined;
  readonly interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized.startsWith('127.')
  );
}

export function extractHostname(hostHeader: string): string {
  const trimmed = hostHeader.trim();
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    return closeIdx > 0 ? trimmed.slice(1, closeIdx) : trimmed;
  }
  const colonIdx = trimmed.lastIndexOf(':');
  return colonIdx > 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

export function classifyIpv4(address: string): 'lan' | 'tailscale' | 'other' {
  const parts = address.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
    return 'other';
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 100 && b >= 64 && b <= 127) {
    return 'tailscale';
  }
  if (a === 192 && b === 168) {
    return 'lan';
  }
  if (a === 10) {
    return 'lan';
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return 'lan';
  }
  return 'other';
}

export function buildMobileAccessInfo(params: BuildMobileAccessInfoParams): MobileAccessInfo {
  const isLoopbackOnly = isLoopbackHost(params.listenHost);
  const protocol = params.requestProtocol === 'https' ? 'https' : 'http';
  const fallbackHost = `${isLoopbackOnly ? '127.0.0.1' : params.listenHost}:${params.listenPort}`;
  const reqHost = params.requestHost?.trim() || fallbackHost;
  const currentOrigin = `${protocol}://${reqHost}`;
  const reqHostname = extractHostname(reqHost);
  const isCurrentOriginReachable = !isLoopbackHost(reqHostname);

  const candidates: MobileAccessCandidate[] = [];
  const seenUrls = new Set<string>();

  if (isCurrentOriginReachable) {
    const isIpv4 = /^\d+\.\d+\.\d+\.\d+$/.test(reqHostname);
    const kind = isIpv4 ? classifyIpv4(reqHostname) : 'public';
    candidates.push({
      url: currentOrigin,
      label: kind === 'public' ? 'Current URL' : `Current (${reqHostname})`,
      kind,
      reachable: true,
    });
    seenUrls.add(currentOrigin);
  }

  const ifaceMap = params.interfaces ?? os.networkInterfaces();
  const discovered: MobileAccessCandidate[] = [];

  for (const [ifaceName, entries] of Object.entries(ifaceMap)) {
    if (!entries) {
      continue;
    }
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue;
      }
      if (entry.address.startsWith('169.254.')) {
        continue;
      }
      const url = `http://${entry.address}:${params.listenPort}`;
      if (seenUrls.has(url)) {
        continue;
      }
      seenUrls.add(url);
      const kind = classifyIpv4(entry.address);
      const reachable =
        !isLoopbackOnly &&
        (params.listenHost === '0.0.0.0' ||
          params.listenHost === '::' ||
          params.listenHost === entry.address);
      const prefix = kind === 'tailscale' ? 'Tailscale' : kind === 'lan' ? 'Wi-Fi / LAN' : 'Network';
      discovered.push({
        url,
        label: `${prefix} (${ifaceName})`,
        kind,
        reachable,
      });
    }
  }

  const order: Record<MobileAccessCandidate['kind'], number> = {
    public: 0,
    lan: 1,
    tailscale: 2,
    other: 3,
  };
  discovered.sort((a, b) => order[a.kind] - order[b.kind] || a.url.localeCompare(b.url));

  const allCandidates = [...candidates, ...discovered];
  const recommended =
    allCandidates.find((c) => c.reachable) ?? allCandidates[0] ?? null;

  return {
    listenHost: params.listenHost,
    listenPort: params.listenPort,
    isLoopbackOnly,
    currentOrigin,
    isCurrentOriginReachable,
    candidates: allCandidates,
    recommendedUrl: recommended ? recommended.url : currentOrigin,
  };
}
