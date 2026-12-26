import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { AppError } from '@agent-hub/shared';

const execFileAsync = promisify(execFile);

function getStderr(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'stderr' in error) {
    return String((error as { stderr?: unknown }).stderr ?? '').trim();
  }
  return '';
}

export async function createGitWorktree(
  repoDir: string,
  worktree: { readonly branch: string; readonly baseRef?: string; readonly directory?: string },
): Promise<string> {
  let repoRoot: string;
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoDir, 'rev-parse', '--show-toplevel']);
    repoRoot = stdout.trim();
  } catch {
    throw new AppError('BAD_REQUEST', `Not a git repository: ${repoDir}`);
  }

  const sanitizedSlug = worktree.branch.replace(/[^A-Za-z0-9._-]/g, '-');
  const destDir = worktree.directory
    ? path.resolve(repoDir, worktree.directory)
    : path.join(path.dirname(repoRoot), `${path.basename(repoRoot)}-wt-${sanitizedSlug}`);

  const args = ['-C', repoRoot, 'worktree', 'add', '-b', worktree.branch, destDir];
  if (worktree.baseRef) {
    args.push(worktree.baseRef);
  }
  try {
    await execFileAsync('git', args);
  } catch (error: unknown) {
    throw new AppError(
      'BAD_REQUEST',
      `git worktree add failed: ${getStderr(error) || String(error)}`,
    );
  }
  return destDir;
}
