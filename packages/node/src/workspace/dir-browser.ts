import fs from 'node:fs/promises';
import type { Stats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppError, type DirBrowseEntry, type DirBrowseResult } from '@agent-hub/shared';

const MAX_DIR_ENTRIES = 1000;
const STAT_CONCURRENCY = 8;

export interface ListNodeDirectoriesOptions {
  readonly homeDir?: string;
  /**
   * Allowed directory roots for browsing. Defaults to `[homeDir]` so a Hub
   * user cannot enumerate arbitrary system directories (e.g. `/etc`, `/var`).
   * Pass `['*']` or `['/']` explicitly to opt into full filesystem browsing.
   */
  readonly allowedRoots?: readonly string[];
}

function expandHomePath(input: string, homeDir: string): string {
  if (!input || input === '~') {
    return homeDir;
  }
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(homeDir, input.slice(2));
  }
  return path.isAbsolute(input) ? input : path.resolve(homeDir, input);
}

function isWithinRoot(root: string, target: string): boolean {
  if (root === '*') {
    return true;
  }
  if (target === root) {
    return true;
  }
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return target.startsWith(prefix);
}

async function resolveCanonicalRoots(
  rawRoots: readonly string[],
): Promise<readonly string[]> {
  const resolved: string[] = [];
  for (const raw of rawRoots) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed === '*') {
      return ['*'];
    }
    try {
      resolved.push(await fs.realpath(path.resolve(trimmed)));
    } catch {
      resolved.push(path.resolve(trimmed));
    }
  }
  return resolved;
}

function isAllowedPath(canonicalPath: string, roots: readonly string[]): boolean {
  return roots.some((root) => isWithinRoot(root, canonicalPath));
}

async function resolveAllowedSubdir(
  fullPath: string,
  isDir: boolean,
  isSymlink: boolean,
  roots: readonly string[],
): Promise<boolean> {
  if (isDir) {
    return true;
  }
  if (!isSymlink) {
    return false;
  }
  try {
    const target = await fs.realpath(fullPath);
    if (!isAllowedPath(target, roots)) {
      return false;
    }
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Lists immediate subdirectories of a directory on the target Node so the Web
 * UI can offer a folder picker instead of requiring users to type absolute
 * paths. Enforces `allowedRoots` containment (default: user home directory)
 * and omits dotfiles and regular files.
 */
export async function listNodeDirectories(
  requestedPath?: string,
  options: ListNodeDirectoriesOptions = {},
): Promise<DirBrowseResult> {
  const homeRaw = path.resolve(options.homeDir ?? os.homedir());
  let home: string;
  try {
    home = await fs.realpath(homeRaw);
  } catch {
    home = homeRaw;
  }

  const raw = requestedPath?.trim() ?? '';
  if (raw.includes('\0')) {
    throw new AppError('BAD_REQUEST', 'Invalid directory path');
  }

  const roots = await resolveCanonicalRoots(
    options.allowedRoots && options.allowedRoots.length > 0
      ? options.allowedRoots
      : [home],
  );
  const candidate = expandHomePath(raw, home);

  let canonical: string;
  try {
    canonical = await fs.realpath(candidate);
  } catch {
    throw new AppError('NOT_FOUND', `Directory not found: ${candidate}`);
  }

  if (!isAllowedPath(canonical, roots)) {
    throw new AppError('FORBIDDEN', `Directory outside allowed browse roots: ${canonical}`);
  }

  let stat: Stats;
  try {
    stat = await fs.stat(canonical);
  } catch {
    throw new AppError('NOT_FOUND', `Directory not found: ${candidate}`);
  }
  if (!stat.isDirectory()) {
    throw new AppError('BAD_REQUEST', `Not a directory: ${canonical}`);
  }

  const dirents = await fs.readdir(canonical, { withFileTypes: true }).catch(() => {
    throw new AppError('FORBIDDEN', `Cannot read directory: ${canonical}`);
  });

  const visible = [...dirents]
    .filter((dirent) => !dirent.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const entries: DirBrowseEntry[] = [];
  for (let i = 0; i < visible.length && entries.length < MAX_DIR_ENTRIES; i += STAT_CONCURRENCY) {
    const batch = visible.slice(i, i + STAT_CONCURRENCY);
    const checks = await Promise.all(
      batch.map(async (dirent) => {
        const fullPath = path.join(canonical, dirent.name);
        const ok = await resolveAllowedSubdir(
          fullPath,
          dirent.isDirectory(),
          dirent.isSymbolicLink(),
          roots,
        );
        return ok ? { name: dirent.name, path: fullPath } : null;
      }),
    );
    for (const item of checks) {
      if (item && entries.length < MAX_DIR_ENTRIES) {
        entries.push(item);
      }
    }
  }

  const parentPath = path.dirname(canonical);
  const parent =
    parentPath !== canonical && isAllowedPath(parentPath, roots) ? parentPath : null;

  return {
    path: canonical,
    parent,
    home,
    entries,
  };
}
