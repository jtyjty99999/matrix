import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ProcessInfo {
  readonly pid: number;
  readonly ppid: number;
  readonly comm: string;
  readonly args: string;
}

export class ProcessTree {
  private readonly byPid = new Map<number, ProcessInfo>();
  private readonly childrenByPpid = new Map<number, ProcessInfo[]>();

  public constructor(processes: readonly ProcessInfo[]) {
    for (const proc of processes) {
      this.byPid.set(proc.pid, proc);
      const list = this.childrenByPpid.get(proc.ppid);
      if (list) {
        list.push(proc);
      } else {
        this.childrenByPpid.set(proc.ppid, [proc]);
      }
    }
  }

  public getDescendants(rootPid: number): ProcessInfo[] {
    const result: ProcessInfo[] = [];
    const visited = new Set<number>();
    const queue: number[] = [rootPid];

    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined || visited.has(current)) {
        continue;
      }
      visited.add(current);
      const info = this.byPid.get(current);
      if (info) {
        result.push(info);
      }
      const children = this.childrenByPpid.get(current);
      if (children) {
        for (const child of children) {
          if (!visited.has(child.pid)) {
            queue.push(child.pid);
          }
        }
      }
    }

    return result;
  }
}

export async function snapshotProcessTree(): Promise<ProcessTree> {
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,ppid=,comm=,args='], {
      maxBuffer: 4 * 1024 * 1024,
    });
    return new ProcessTree(parsePsOutput(stdout));
  } catch {
    return new ProcessTree([]);
  }
}

export function parsePsOutput(stdout: string): ProcessInfo[] {
  const processes: ProcessInfo[] = [];
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const match = /^(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const pid = Number.parseInt(match[1] ?? '0', 10);
    const ppid = Number.parseInt(match[2] ?? '0', 10);
    if (pid <= 0) {
      continue;
    }
    processes.push({
      pid,
      ppid,
      comm: match[3] ?? '',
      args: match[4] ?? '',
    });
  }
  return processes;
}
