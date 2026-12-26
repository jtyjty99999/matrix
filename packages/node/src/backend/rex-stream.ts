import crypto from 'node:crypto';
import type { RexDriver } from './rex-driver.js';
import type { AttachTerminalStreamOptions, TerminalStreamDriver } from './types.js';

const POLL_INTERVAL_MS = 450;
const POST_INPUT_REFRESH_MS = 120;
const MAX_CAPTURE_LINES = 160;
const CLEAR_HOME_VT = '\x1b[2J\x1b[H';

interface ActiveRexStream {
  readonly sessionId: string;
  readonly blockId: string;
  cols: number;
  rows: number;
  readonly onData: (chunk: Uint8Array) => void;
  readonly onClose: (reason: string) => void;
  lastHash: string;
  timer: NodeJS.Timeout | null;
  pendingRefresh: NodeJS.Timeout | null;
  inFlight: boolean;
  closed: boolean;
}

/**
 * Translates raw `xterm.js` keystrokes into structured Rex `send-key` or raw
 * `send` operations so interactive typing, Ctrl+C, Esc, Tab, and arrow keys
 * all work cleanly against a Rex terminal block without requiring `node-pty`.
 */
export function parseXtermInputForRex(
  text: string,
): Array<{ readonly kind: 'key'; readonly key: string } | { readonly kind: 'raw'; readonly text: string }> {
  const ops: Array<
    { readonly kind: 'key'; readonly key: string } | { readonly kind: 'raw'; readonly text: string }
  > = [];
  let buffer = '';

  const flush = (): void => {
    if (buffer.length > 0) {
      ops.push({ kind: 'raw', text: buffer });
      buffer = '';
    }
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? '';
    const next2 = text.slice(i, i + 3);
    if (next2 === '\x1b[A') {
      flush();
      ops.push({ kind: 'key', key: 'Up' });
      i += 2;
      continue;
    }
    if (next2 === '\x1b[B') {
      flush();
      ops.push({ kind: 'key', key: 'Down' });
      i += 2;
      continue;
    }
    if (next2 === '\x1b[C') {
      flush();
      ops.push({ kind: 'key', key: 'Right' });
      i += 2;
      continue;
    }
    if (next2 === '\x1b[D') {
      flush();
      ops.push({ kind: 'key', key: 'Left' });
      i += 2;
      continue;
    }
    if (ch === '\x03') {
      flush();
      ops.push({ kind: 'key', key: 'C-c' });
      continue;
    }
    if (ch === '\x04') {
      flush();
      ops.push({ kind: 'key', key: 'C-d' });
      continue;
    }
    if (ch === '\r') {
      flush();
      ops.push({ kind: 'key', key: 'Enter' });
      continue;
    }
    if (ch === '\t') {
      flush();
      ops.push({ kind: 'key', key: 'Tab' });
      continue;
    }
    if (ch === '\x7f') {
      flush();
      ops.push({ kind: 'key', key: 'BSpace' });
      continue;
    }
    if (ch === '\x1b') {
      flush();
      ops.push({ kind: 'key', key: 'Escape' });
      continue;
    }
    buffer += ch;
  }

  flush();
  return ops;
}

/**
 * Interactive VT-snapshot terminal stream for Rex blocks.
 * Uses `rex capture --format=vt --trim` to paint truecolor ANSI terminal
 * frames into `xterm.js` and forwards user keystrokes + resize requests back
 * to the Rex server. Detaching cleanly stops polling without killing the block.
 */
export class RexTerminalStreamDriver implements TerminalStreamDriver {
  private readonly rex: RexDriver;
  private readonly active = new Map<number, ActiveRexStream>();
  private readonly pollIntervalMs: number;

  public constructor(rex: RexDriver, options: { readonly pollIntervalMs?: number } = {}) {
    this.rex = rex;
    this.pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  }

  public attach(options: AttachTerminalStreamOptions): void {
    this.close(options.streamId);
    const blockId = options.paneId ?? options.tmuxWindowId ?? options.tmuxSessionId;
    const entry: ActiveRexStream = {
      sessionId: options.tmuxSessionId,
      blockId,
      cols: options.cols,
      rows: options.rows,
      onData: options.onData,
      onClose: options.onClose,
      lastHash: '',
      timer: null,
      pendingRefresh: null,
      inFlight: false,
      closed: false,
    };
    this.active.set(options.streamId, entry);

    void this.pollFrame(options.streamId, entry);
    entry.timer = setInterval(() => {
      void this.pollFrame(options.streamId, entry);
    }, this.pollIntervalMs);
    entry.timer.unref?.();
  }

  public write(streamId: number, data: Uint8Array): void {
    const entry = this.active.get(streamId);
    if (!entry || entry.closed) {
      return;
    }
    const text = Buffer.from(data).toString('utf8');
    const ops = parseXtermInputForRex(text);

    void (async () => {
      for (const op of ops) {
        if (entry.closed) {
          return;
        }
        try {
          if (op.kind === 'key') {
            await this.rex.sendKey(entry.blockId, op.key, entry.sessionId);
          } else {
            await this.rex.sendRawBytes(entry.blockId, op.text, entry.sessionId);
          }
        } catch {
          // Ignore transient send error if block just closed
        }
      }
      if (!entry.closed && !entry.pendingRefresh) {
        entry.pendingRefresh = setTimeout(() => {
          entry.pendingRefresh = null;
          void this.pollFrame(streamId, entry);
        }, POST_INPUT_REFRESH_MS);
      }
    })();
  }

  public resize(streamId: number, cols: number, rows: number): void {
    const entry = this.active.get(streamId);
    if (!entry || entry.closed) {
      return;
    }
    entry.cols = cols;
    entry.rows = rows;
    void this.rex.resizeBlock(entry.blockId, cols, rows, entry.sessionId).catch(() => undefined);
  }

  public close(streamId: number): void {
    const entry = this.active.get(streamId);
    if (!entry) {
      return;
    }
    entry.closed = true;
    if (entry.timer) {
      clearInterval(entry.timer);
      entry.timer = null;
    }
    if (entry.pendingRefresh) {
      clearTimeout(entry.pendingRefresh);
      entry.pendingRefresh = null;
    }
    this.active.delete(streamId);
  }

  public closeAll(): void {
    for (const streamId of [...this.active.keys()]) {
      this.close(streamId);
    }
  }

  public activeCount(): number {
    return this.active.size;
  }

  private async pollFrame(streamId: number, entry: ActiveRexStream): Promise<void> {
    if (entry.closed || entry.inFlight) {
      return;
    }
    entry.inFlight = true;
    try {
      const vt = await this.rex.capturePane(
        entry.blockId,
        Math.max(entry.rows, MAX_CAPTURE_LINES),
        entry.sessionId,
        'vt',
      );
      if (entry.closed) {
        return;
      }
      const normalized = vt.replace(/\r?\n/g, '\r\n');
      const hash = crypto.createHash('sha1').update(normalized).digest('hex');
      if (hash !== entry.lastHash) {
        entry.lastHash = hash;
        entry.onData(new Uint8Array(Buffer.from(`${CLEAR_HOME_VT}${normalized}`, 'utf8')));
      }
    } catch {
      if (!entry.closed) {
        this.close(streamId);
        entry.onClose('rex block disconnected');
      }
    } finally {
      entry.inFlight = false;
    }
  }
}
