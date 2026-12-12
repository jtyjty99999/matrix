import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GitDiffResult, GitFileChange, GitStatusResult } from '@agent-hub/shared';
import { resolveSafePath } from './path-guard.js';

const execFileAsync = promisify(execFile);
const MAX_DIFF_BYTES = 512 * 1024;

export async function getGitStatus(cwd: string): Promise<GitStatusResult> {
  const safeRoot = resolveSafePath(cwd, '');
  try {
    const { stdout: inside } = await execFileAsync('git', [
      '-C',
      safeRoot,
      'rev-parse',
      '--is-inside-work-tree',
    ]);
    if (inside.trim() !== 'true') {
      return { isRepo: false, branch: null, changes: [] };
    }
  } catch {
    return { isRepo: false, branch: null, changes: [] };
  }

  let branch: string | null = null;
  try {
    const { stdout } = await execFileAsync('git', ['-C', safeRoot, 'branch', '--show-current']);
    branch = stdout.trim() || null;
  } catch {
    branch = null;
  }

  const { stdout } = await execFileAsync(
    'git',
    ['-C', safeRoot, 'status', '--porcelain=v1', '-z', '-uall'],
    { maxBuffer: 4 * 1024 * 1024 },
  );

  return {
    isRepo: true,
    branch,
    changes: parsePorcelainStatusZ(stdout),
  };
}

export function parsePorcelainStatusZ(output: string): GitFileChange[] {
  const tokens = output.split('\0');
  const changes: GitFileChange[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || token.length < 3) {
      continue;
    }
    const indexStatus = token[0] ?? ' ';
    const worktreeStatus = token[1] ?? ' ';
    const filePath = token.slice(3);
    let oldPath: string | undefined;

    if (indexStatus === 'R' || indexStatus === 'C' || worktreeStatus === 'R' || worktreeStatus === 'C') {
      oldPath = tokens[i + 1];
      i += 1;
    }

    const category = classifyChange(indexStatus, worktreeStatus);
    changes.push({
      path: filePath,
      oldPath,
      indexStatus,
      worktreeStatus,
      category,
    });
  }

  return changes;
}

export async function getGitDiff(
  cwd: string,
  options: { readonly path?: string; readonly mode?: 'unstaged' | 'staged' | 'untracked' } = {},
): Promise<GitDiffResult> {
  const safeRoot = resolveSafePath(cwd, '');
  const mode = options.mode ?? 'unstaged';
  const relPath = options.path ? options.path.replace(/^[/\\]+/, '') : null;

  if (mode === 'untracked' && relPath) {
    const safeTarget = resolveSafePath(safeRoot, relPath);
    const diff = await runDiffCommand(['-C', safeRoot, 'diff', '--no-index', '--', '/dev/null', safeTarget]);
    return truncateDiff(relPath, mode, diff);
  }

  const args = ['-C', safeRoot, 'diff'];
  if (mode === 'staged') {
    args.push('--cached');
  }
  if (relPath) {
    // Verify containment before passing to git
    resolveSafePath(safeRoot, relPath);
    args.push('--', relPath);
  }

  const diff = await runDiffCommand(args);
  return truncateDiff(relPath, mode, diff);
}

async function runDiffCommand(args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', [...args], { maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  } catch (error: unknown) {
    // `git diff --no-index` exits with code 1 when files differ — stdout holds the diff.
    if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 1) {
      const stdout = (error as { stdout?: unknown }).stdout;
      if (typeof stdout === 'string') {
        return stdout;
      }
    }
    throw error;
  }
}

function truncateDiff(
  filePath: string | null,
  mode: 'unstaged' | 'staged' | 'untracked',
  raw: string,
): GitDiffResult {
  if (Buffer.byteLength(raw, 'utf8') <= MAX_DIFF_BYTES) {
    return { path: filePath, mode, diff: raw, truncated: false };
  }
  const truncated = Buffer.from(raw, 'utf8').subarray(0, MAX_DIFF_BYTES).toString('utf8');
  return { path: filePath, mode, diff: truncated, truncated: true };
}

function classifyChange(
  indexStatus: string,
  worktreeStatus: string,
): 'staged' | 'unstaged' | 'untracked' | 'conflicted' {
  if (indexStatus === '?' && worktreeStatus === '?') {
    return 'untracked';
  }
  if (
    indexStatus === 'U' ||
    worktreeStatus === 'U' ||
    (indexStatus === 'A' && worktreeStatus === 'A') ||
    (indexStatus === 'D' && worktreeStatus === 'D')
  ) {
    return 'conflicted';
  }
  if (worktreeStatus !== ' ') {
    return 'unstaged';
  }
  return 'staged';
}
