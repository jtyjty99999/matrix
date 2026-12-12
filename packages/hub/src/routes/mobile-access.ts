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

const VPN_TUNNEL_IFACE_RE = /^(utun|tun|tap|ppp|ipsec|wg|tailscale|zt)\d*/i;
const VIRTUAL_IFACE_RE = /^(docker|br-|bridge|veth|vmnet|vboxnet|virbr|feth|cni|flannel|calico)/i;
const IGNORED_IFACE_RE = /^(awdl|llw|anpi|lo)\d*/i;
const PHYSICAL_LAN_IFACE_RE = /^(en\d+|eth\d+|wlan\d+|wlp\w+|eno\d+|enp\w+|ens\d+|wi-fi|ethernet)/i;

function isFakeIpRange(address: string): boolean {
  const parts = address.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  // 198.18.0.0/15 (RFC 2544 benchmarking / commonly used by Clash & Surge TUN fake-ip)
  return a === 198 && (b === 18 || b === 19);
}

function getLanSubnetPriority(address: string): number {
  if (address.startsWith('192.168.')) {
    return 0;
  }
  if (address.startsWith('172.')) {
    return 1;
  }
  if (address.startsWith('10.')) {
    return 2;
  }
  return 3;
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

function classifyInterfaceCandidate(
  ifaceName: string,
  address: string,
): { readonly kind: MobileAccessCandidate['kind']; readonly label: string; readonly rank: number } {
  const ipKind = classifyIpv4(address);
  if (ipKind === 'tailscale') {
    return { kind: 'tailscale', label: `Tailscale (${ifaceName})`, rank: 20 };
  }
  if (VPN_TUNNEL_IFACE_RE.test(ifaceName)) {
    return { kind: 'other', label: `VPN / Tunnel (${ifaceName})`, rank: 30 };
  }
  if (VIRTUAL_IFACE_RE.test(ifaceName)) {
    return { kind: 'other', label: `Virtual (${ifaceName})`, rank: 40 };
  }
  if (ipKind === 'lan') {
    const physicalBonus = PHYSICAL_LAN_IFACE_RE.test(ifaceName) ? 0 : 5;
    return {
      kind: 'lan',
      label: `Wi-Fi / LAN (${ifaceName})`,
      rank: 10 + physicalBonus + getLanSubnetPriority(address),
    };
  }
  return { kind: 'other', label: `Network (${ifaceName})`, rank: 35 };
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
  const discovered: Array<{ readonly candidate: MobileAccessCandidate; readonly rank: number }> = [];

  for (const [ifaceName, entries] of Object.entries(ifaceMap)) {
    if (!entries || IGNORED_IFACE_RE.test(ifaceName)) {
      continue;
    }
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue;
      }
      if (entry.address.startsWith('169.254.') || isFakeIpRange(entry.address)) {
        continue;
      }
      const url = `http://${entry.address}:${params.listenPort}`;
      if (seenUrls.has(url)) {
        continue;
      }
      seenUrls.add(url);
      const { kind, label, rank } = classifyInterfaceCandidate(ifaceName, entry.address);
      const reachable =
        !isLoopbackOnly &&
        (params.listenHost === '0.0.0.0' ||
          params.listenHost === '::' ||
          params.listenHost === entry.address);
      discovered.push({
        rank,
        candidate: {
          url,
          label,
          kind,
          reachable,
        },
      });
    }
  }

  discovered.sort((a, b) => a.rank - b.rank || a.candidate.url.localeCompare(b.candidate.url));

  const allCandidates = [...candidates, ...discovered.map((d) => d.candidate)];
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
