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
 *  - Native deep links (`matrix://pair?...`) -> navigate to paired Hub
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
    void syncNativeStatusBar({
      backgroundColor: options.backgroundColor,
      isDark: options.theme !== 'light',
    });
  }, [options.theme, options.backgroundColor]);
}
