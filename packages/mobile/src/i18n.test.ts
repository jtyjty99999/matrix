import { describe, expect, it } from 'vitest';
import {
  detectShellLanguage,
  formatRelativeTime,
  networkBadgeText,
  shellText,
} from './i18n.js';

describe('detectShellLanguage', () => {
  it('selects zh for Chinese locales and en otherwise', () => {
    expect(detectShellLanguage('zh-CN')).toBe('zh');
    expect(detectShellLanguage('zh-TW')).toBe('zh');
    expect(detectShellLanguage('en-US')).toBe('en');
    expect(detectShellLanguage('ja-JP')).toBe('en');
  });
});

describe('shellText', () => {
  it('interpolates params in English and Chinese', () => {
    expect(shellText('en', 'lastConnected', { when: '2m ago' })).toBe('Last connected 2m ago');
    expect(shellText('zh', 'lastConnected', { when: '2 分钟前' })).toBe('上次连接：2 分钟前');
  });

  it('mentions Tailscale support in the pairing copy', () => {
    expect(shellText('zh', 'tailscaleNote')).toContain('Tailscale');
    expect(shellText('en', 'tailscaleNote')).toContain('tailnet');
  });
});

describe('networkBadgeText', () => {
  it('labels Tailscale, LAN, public, loopback, and other networks bilingually', () => {
    expect(networkBadgeText('tailscale', 'zh')).toBe('Tailscale');
    expect(networkBadgeText('lan', 'zh')).toBe('局域网');
    expect(networkBadgeText('public', 'en')).toBe('Public');
    expect(networkBadgeText('loopback', 'en')).toBe('Localhost');
    expect(networkBadgeText('other', 'zh')).toBe('自定义');
  });
});

describe('formatRelativeTime', () => {
  const now = 10_000_000;
  it('formats minutes, hours, and days', () => {
    expect(formatRelativeTime(now - 10_000, now, 'en')).toBe('just now');
    expect(formatRelativeTime(now - 5 * 60_000, now, 'en')).toBe('5m ago');
    expect(formatRelativeTime(now - 3 * 3_600_000, now, 'zh')).toBe('3 小时前');
    expect(formatRelativeTime(now - 2 * 86_400_000, now, 'en')).toBe('2d ago');
  });
});
