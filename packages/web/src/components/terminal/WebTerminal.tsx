import { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { ExternalLink, RefreshCw } from 'lucide-react';
import type { SessionBackendKind, TerminalMode } from '@agent-hub/shared';
import { apiClient, buildWsUrl } from '../../api/client.js';
import { usePreferences } from '../../preferences/context.js';
import type { TranslationKey } from '../../preferences/translations.js';

interface WebTerminalProps {
  readonly sessionId: string;
  readonly active: boolean;
  readonly backend?: SessionBackendKind;
  readonly terminalMode?: TerminalMode;
  readonly onFocusInApp?: () => void;
}

const QUICK_KEYS: ReadonlyArray<{ readonly label: string; readonly data: string }> = [
  { label: 'Ctrl+C', data: '\x03' },
  { label: 'Esc', data: '\x1b' },
  { label: 'Tab', data: '\t' },
  { label: '↑', data: '\x1b[A' },
  { label: '↓', data: '\x1b[B' },
  { label: 'Enter', data: '\r' },
  { label: 'y', data: 'y\r' },
  { label: 'n', data: 'n\r' },
];

export function WebTerminal({
  sessionId,
  active,
  backend,
  terminalMode,
  onFocusInApp,
}: WebTerminalProps) {
  const { themeMeta, t } = usePreferences();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [reconnectSeq, setReconnectSeq] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      theme: themeMeta.terminal,
      scrollback: 5000,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    fitAddon.fit();
    termRef.current = term;
    fitRef.current = fitAddon;

    let disposed = false;
    let resizeTimer: number | null = null;

    const sendResize = (): void => {
      if (disposed || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        return;
      }
      fitAddon.fit();
      wsRef.current.send(
        JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }),
      );
    };

    const connect = async (): Promise<void> => {
      setStatus('connecting');
      try {
        const ticket = await apiClient.issueWsTicket('terminal');
        if (disposed) {
          return;
        }
        const url = buildWsUrl(
          `/ws/terminal/${encodeURIComponent(sessionId)}?ticket=${encodeURIComponent(ticket)}&cols=${term.cols}&rows=${term.rows}`,
        );
        const ws = new WebSocket(url);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.addEventListener('open', () => {
          if (!disposed) {
            setStatus('connected');
            sendResize();
          }
        });

        ws.addEventListener('message', (ev) => {
          if (disposed) {
            return;
          }
          if (ev.data instanceof ArrayBuffer) {
            term.write(new Uint8Array(ev.data));
          } else if (typeof ev.data === 'string') {
            term.write(ev.data);
          }
        });

        ws.addEventListener('close', () => {
          if (!disposed) {
            setStatus('disconnected');
          }
        });
      } catch {
        if (!disposed) {
          setStatus('disconnected');
        }
      }
    };

    void connect();

    const dataDisposable = term.onData((data) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(data);
      }
    });

    const observer = new ResizeObserver(() => {
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        sendResize();
      }, 100);
    });
    observer.observe(el);

    return () => {
      disposed = true;
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      observer.disconnect();
      dataDisposable.dispose();
      wsRef.current?.close();
      wsRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [sessionId, reconnectSeq]);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = themeMeta.terminal;
    }
  }, [themeMeta]);

  useEffect(() => {
    if (active && fitRef.current && termRef.current) {
      fitRef.current.fit();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'resize',
            cols: termRef.current.cols,
            rows: termRef.current.rows,
          }),
        );
      }
    }
  }, [active]);

  const sendQuickKey = (data: string): void => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(data);
    }
    termRef.current?.focus();
  };

  return (
    <div className="flex h-full flex-col bg-[#090c12]">
      {/* Mobile & Desktop Quick-Key Toolbar */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0d111a] px-3 py-1.5 overflow-x-auto">
        <div className="flex items-center gap-1.5">
          {QUICK_KEYS.map((k) => (
            <button
              key={k.label}
              type="button"
              onClick={() => sendQuickKey(k.data)}
              className="shrink-0 rounded-md border border-slate-700/80 bg-slate-800/70 px-2 py-1 font-mono text-[11px] text-slate-200 hover:border-sky-500/50 hover:text-white active:bg-sky-500/20"
            >
              {k.label}
            </button>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-2 text-[11px]">
          {(backend === 'rex' || terminalMode === 'snapshot') && (
            <span
              data-testid="terminal-rex-badge"
              className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300"
            >
              {t('terminal.rexMode')}
            </span>
          )}
          {onFocusInApp && (
            <button
              type="button"
              onClick={onFocusInApp}
              data-testid="terminal-focus-rex"
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300"
            >
              <ExternalLink className="h-3 w-3" />
              <span>{t('terminal.focusRex')}</span>
            </button>
          )}
          <span
            className={
              status === 'connected'
                ? 'text-emerald-400'
                : status === 'connecting'
                  ? 'text-amber-300'
                  : 'text-rose-400'
            }
          >
            {t(`terminal.${status}` as TranslationKey)}
          </span>
          <button
            type="button"
            onClick={() => setReconnectSeq((n) => n + 1)}
            title={t('terminal.reattachTitle')}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3 w-3" />
            <span>{t('terminal.reattach')}</span>
          </button>
        </div>
      </div>

      <div ref={containerRef} data-testid="xterm-container" className="flex-1 min-h-0 p-1.5" />
    </div>
  );
}
