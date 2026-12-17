import { useEffect, useRef } from 'react';
import { parseMobilePairingPayload } from '@agent-hub/shared';
import {
  attachNativeBackHandler,
  attachNativeUrlOpenHandler,
  isNativeMobileApp,
  syncNativeStatusBar,
} from './mobile-native.js';
import type { ThemeId } from '../preferences/translations.js';

interface NativeShellOptions {
  readonly onBack: () => boolean;
  readonly theme: ThemeId;
  readonly backgroundColor: string;
}

/**
 * Wires native mobile shell behaviors into the Hub web app:
 *  - Android hardware back button -> closes modals / exits workspace / exits app
 *  - Warm-start native deep links (`matrix://pair?...`) -> navigate to paired Hub
 *  - External link guard -> keeps Capacitor bridge from ever loading on third-party origins
 *  - Native status bar style synced with the selected Matrix theme
 */
export function useNativeShell(options: NativeShellOptions): void {
  const onBackRef = useRef(options.onBack);
  onBackRef.current = options.onBack;

  useEffect(() => {
    if (!isNativeMobileApp()) {
      return;
    }
    let disposed = false;
    let dispose: (() => void) | null = null;
    void attachNativeBackHandler(() => onBackRef.current()).then((fn) => {
      if (disposed) {
        fn();
      } else {
        dispose = fn;
      }
    });
    return () => {
      disposed = true;
      dispose?.();
    };
  }, []);

  useEffect(() => {
    if (!isNativeMobileApp()) {
      return;
    }
    let disposed = false;
    let dispose: (() => void) | null = null;
    void attachNativeUrlOpenHandler((url) => {
      const parsed = parseMobilePairingPayload(url);
      if (parsed.ok) {
        window.location.replace(parsed.target.targetUrl);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        dispose = fn;
      }
    });
    return () => {
      disposed = true;
      dispose?.();
    };
  }, []);

  useEffect(() => {
    if (!isNativeMobileApp()) {
      return;
    }
    const handleExternalLinkClick = (event: MouseEvent): void => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
      if (!anchor) {
        return;
      }
      const rawHref = anchor.getAttribute('href');
      if (!rawHref || rawHref.startsWith('#')) {
        return;
      }
      let resolved: URL;
      try {
        resolved = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (
        (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
        resolved.origin !== window.location.origin
      ) {
        event.preventDefault();
        window.open(resolved.toString(), '_blank', 'noopener,noreferrer');
      }
    };

    document.addEventListener('click', handleExternalLinkClick, true);
    return () => {
      document.removeEventListener('click', handleExternalLinkClick, true);
    };
  }, []);

  useEffect(() => {
    if (!isNativeMobileApp()) {
      return;
    }
    void syncNativeStatusBar({
      backgroundColor: options.backgroundColor,
      isDark: options.theme !== 'light',
    });
  }, [options.theme, options.backgroundColor]);
}
