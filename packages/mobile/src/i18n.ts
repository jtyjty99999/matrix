export type ShellLang = 'zh' | 'en';

const EN = {
  subtitle: 'Multi-machine Agent Console',
  scanTitle: 'Scan Desktop QR Code',
  scanDesc:
    'Open "Phone QR" in Matrix on your computer, then scan it here for one-tap login and instant connection.',
  tailscaleNote:
    'Tailscale supported: as long as your phone and computer are on the same tailnet, you can connect to a 100.x.y.z Hub even outside the Hub’s Wi-Fi.',
  scanButton: 'Open Camera Scanner',
  scanning: 'Opening camera…',
  manualTitle: 'Connect by Hub Address',
  manualPlaceholder: 'http://100.x.y.z:7777 or https://host.ts.net',
  manualButton: 'Connect',
  connecting: 'Connecting…',
  savedTitle: 'Saved Hubs',
  remove: 'Remove',
  lastConnected: 'Last connected {when}',
  timeJustNow: 'just now',
  timeMinutesAgo: '{n}m ago',
  timeHoursAgo: '{n}h ago',
  timeDaysAgo: '{n}d ago',
  netTailscale: 'Tailscale',
  netLan: 'LAN',
  netPublic: 'Public',
  netLoopback: 'Localhost',
  netOther: 'Custom',
  errorInvalidUrl: 'Invalid Hub address. Use http(s)://host:port',
  errorHealth:
    'Cannot reach Hub. Check that Hub is started with --host 0.0.0.0, and that your phone is on the same Wi-Fi or Tailscale tailnet (try http://100.x.y.z:7777).',
  errorScanFailed: 'Camera scan failed — please try again',
  errorInvalidQr: 'Unrecognized Matrix pairing QR code',
  webPreviewNote:
    'Camera scanning works inside the iOS / Android app. In browser preview, use the Hub address below.',
  footer:
    'QR login tokens are single-use and expire in 120 seconds. Traffic to Tailscale 100.x / *.ts.net Hubs is encrypted end-to-end by WireGuard.',
} as const;

type ShellKey = keyof typeof EN;

const ZH: Record<ShellKey, string> = {
  subtitle: '多机 Agent 控制台',
  scanTitle: '扫描电脑端二维码',
  scanDesc: '在电脑端 Matrix 打开「手机扫码」，用本 App 扫描即可免密一键连接并保存该 Hub。',
  tailscaleNote:
    '已支持 Tailscale：只要手机与电脑在同一 tailnet，即使手机不在电脑所在 Wi-Fi，也能直接连接 100.x.y.z 地址的 Hub。',
  scanButton: '打开相机扫码',
  scanning: '正在打开相机…',
  manualTitle: '通过 Hub 地址直连',
  manualPlaceholder: 'http://100.x.y.z:7777 或 https://host.ts.net',
  manualButton: '连接',
  connecting: '连接中…',
  savedTitle: '已保存的 Hub',
  remove: '移除',
  lastConnected: '上次连接：{when}',
  timeJustNow: '刚刚',
  timeMinutesAgo: '{n} 分钟前',
  timeHoursAgo: '{n} 小时前',
  timeDaysAgo: '{n} 天前',
  netTailscale: 'Tailscale',
  netLan: '局域网',
  netPublic: '公网',
  netLoopback: '本机',
  netOther: '自定义',
  errorInvalidUrl: 'Hub 地址格式不正确，请输入 http(s)://主机:端口',
  errorHealth:
    '无法连接 Hub。请确认电脑端 Hub 以 --host 0.0.0.0 启动，且手机与电脑处于同一 Wi-Fi 或 Tailscale 网络（可尝试 http://100.x.y.z:7777）。',
  errorScanFailed: '扫码失败，请重试',
  errorInvalidQr: '无法识别该二维码，请扫描电脑端 Matrix「手机扫码」中的二维码',
  webPreviewNote: '相机扫码需在 iOS / Android App 内使用；当前为浏览器预览，可使用下方 Hub 地址直连。',
  footer:
    '扫码登录令牌仅限单次使用且 120 秒后失效；连接 Tailscale 100.x / *.ts.net 地址时流量由 WireGuard 端到端加密。',
};

export function detectShellLanguage(lang?: string): ShellLang {
  const value =
    lang ?? (typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en');
  return value.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function shellText(
  lang: ShellLang,
  key: ShellKey,
  params?: Readonly<Record<string, string>>,
): string {
  let text: string = lang === 'zh' ? ZH[key] : EN[key];
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(`{${k}}`, v);
    }
  }
  return text;
}

export function networkBadgeText(
  kind: 'tailscale' | 'lan' | 'loopback' | 'public' | 'other',
  lang: ShellLang,
): string {
  if (kind === 'tailscale') {
    return shellText(lang, 'netTailscale');
  }
  if (kind === 'lan') {
    return shellText(lang, 'netLan');
  }
  if (kind === 'loopback') {
    return shellText(lang, 'netLoopback');
  }
  if (kind === 'public') {
    return shellText(lang, 'netPublic');
  }
  return shellText(lang, 'netOther');
}

export function formatRelativeTime(timestamp: number, now: number, lang: ShellLang): string {
  const diffMs = Math.max(0, now - timestamp);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) {
    return shellText(lang, 'timeJustNow');
  }
  if (minutes < 60) {
    return shellText(lang, 'timeMinutesAgo', { n: String(minutes) });
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return shellText(lang, 'timeHoursAgo', { n: String(hours) });
  }
  return shellText(lang, 'timeDaysAgo', { n: String(Math.floor(hours / 24)) });
}
