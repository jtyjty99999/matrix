import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { IPty } from 'node-pty';
import * as nodePty from 'node-pty';

let spawnHelperChecked = false;

function ensureSpawnHelperExecutable(): void {
  if (spawnHelperChecked || process.platform === 'win32') {
    return;
  }
  spawnHelperChecked = true;
  try {
    const req = createRequire(import.meta.url);
    const pkgDir = path.dirname(req.resolve('node-pty/package.json'));
    const candidates = [
      path.join(pkgDir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
      path.join(pkgDir, 'build', 'Release', 'spawn-helper'),
    ];
    for (const helperPath of candidates) {
      if (fs.existsSync(helperPath)) {
        const mode = fs.statSync(helperPath).mode;
        if ((mode & 0o111) === 0) {
          fs.chmodSync(helperPath, 0o755);
        }
      }
    }
  } catch {
    // Best-effort fix for node-pty prebuild permissions
  }
}

export interface PtyHandle {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(cb: (data: string) => void): void;
  onExit(cb: (event: { exitCode: number; signal?: number }) => void): void;
}

export interface PtyFactory {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      env: Record<string, string>;
    },
  ): PtyHandle;
}

export const defaultPtyFactory: PtyFactory = {
  spawn(file, args, options) {
    ensureSpawnHelperExecutable();
    const pty: IPty = nodePty.spawn(file, args, {
      name: options.name,
      cols: options.cols,
      rows: options.rows,
      env: options.env,
    });
    return {
      write: (data) => pty.write(data),
      resize: (cols, rows) => pty.resize(cols, rows),
      kill: (signal) => pty.kill(signal),
      onData: (cb) => {
        pty.onData(cb);
      },
      onExit: (cb) => {
        pty.onExit(cb);
      },
    };
  },
};

export interface AttachPtyOptions {
  readonly streamId: number;
  readonly tmuxSessionId: string;
  readonly tmuxWindowId?: string;
  readonly cols: number;
  readonly rows: number;
  readonly onData: (chunk: Uint8Array) => void;
  readonly onClose: (reason: string) => void;
}

const MAX_CHUNK_BYTES = 16 * 1024;
const COALESCE_MS = 8;

interface ActivePtyEntry {
  readonly pty: PtyHandle;
  buffer: Buffer[];
  timer: NodeJS.Timeout | null;
  closed: boolean;
}

export class PtyManager {
  private readonly factory: PtyFactory;
  private readonly tmuxBin: string;
  private readonly socketArgs: readonly string[];
  private readonly active = new Map<number, ActivePtyEntry>();

  public constructor(options: {
    readonly factory?: PtyFactory;
    readonly tmuxBin?: string;
    readonly socketArgs?: readonly string[];
  } = {}) {
    this.factory = options.factory ?? defaultPtyFactory;
    this.tmuxBin = options.tmuxBin ?? 'tmux';
    this.socketArgs = options.socketArgs ?? [];
  }

  public attach(options: AttachPtyOptions): void {
    this.close(options.streamId);

    const cols = clampCols(options.cols);
    const rows = clampRows(options.rows);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string') {
        env[k] = v;
      }
    }
    env['TERM'] = 'xterm-256color';

    const tmuxArgs = options.tmuxWindowId
      ? [
          ...this.socketArgs,
          'select-window',
          '-t',
          options.tmuxWindowId,
          ';',
          'attach-session',
          '-t',
          options.tmuxSessionId,
        ]
      : [...this.socketArgs, 'attach-session', '-t', options.tmuxSessionId];

    const pty = this.factory.spawn(this.tmuxBin, tmuxArgs, {
      name: 'xterm-256color',
      cols,
      rows,
      env,
    });

    const entry: ActivePtyEntry = {
      pty,
      buffer: [],
      timer: null,
      closed: false,
    };
    this.active.set(options.streamId, entry);

    const flush = (): void => {
      entry.timer = null;
      if (entry.closed || entry.buffer.length === 0) {
        entry.buffer = [];
        return;
      }
      const combined = Buffer.concat(entry.buffer);
      entry.buffer = [];
      for (let offset = 0; offset < combined.length; offset += MAX_CHUNK_BYTES) {
        options.onData(new Uint8Array(combined.subarray(offset, offset + MAX_CHUNK_BYTES)));
      }
    };

    pty.onData((text) => {
      if (entry.closed) {
        return;
      }
      entry.buffer.push(Buffer.from(text, 'utf8'));
      const total = entry.buffer.reduce((acc, b) => acc + b.length, 0);
      if (total >= MAX_CHUNK_BYTES) {
        if (entry.timer) {
          clearTimeout(entry.timer);
        }
        flush();
      } else if (!entry.timer) {
        entry.timer = setTimeout(flush, COALESCE_MS);
      }
    });

    pty.onExit(({ exitCode }) => {
      if (entry.timer) {
        clearTimeout(entry.timer);
        flush();
      }
      if (!entry.closed) {
        entry.closed = true;
        this.active.delete(options.streamId);
        options.onClose(`pty exited (${exitCode})`);
      }
    });
  }

  public write(streamId: number, data: Uint8Array): void {
    const entry = this.active.get(streamId);
    if (!entry || entry.closed) {
      return;
    }
    entry.pty.write(Buffer.from(data).toString('utf8'));
  }

  public resize(streamId: number, cols: number, rows: number): void {
    const entry = this.active.get(streamId);
    if (!entry || entry.closed) {
      return;
    }
    entry.pty.resize(clampCols(cols), clampRows(rows));
  }

  /**
   * Detaches ONLY the attach-session PTY client. The underlying tmux session survives.
   */
  public close(streamId: number): void {
    const entry = this.active.get(streamId);
    if (!entry) {
      return;
    }
    entry.closed = true;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.active.delete(streamId);
    try {
      entry.pty.kill('SIGHUP');
    } catch {
      // PTY already exited
    }
  }

  public closeAll(): void {
    for (const streamId of [...this.active.keys()]) {
      this.close(streamId);
    }
  }

  public activeCount(): number {
    return this.active.size;
  }
}

export function clampCols(cols: number): number {
  return Math.max(20, Math.min(400, Math.floor(cols)));
}

export function clampRows(rows: number): number {
  return Math.max(5, Math.min(150, Math.floor(rows)));
}
