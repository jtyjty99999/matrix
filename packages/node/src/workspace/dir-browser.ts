import fs from 'node:fs/promises';
import type { Stats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppError, type DirBrowseEntry, type DirBrowseResult } from '@agent-hub/shared';

const MAX_DIR_ENTRIES = 1000;

function expandHomePath(input: string, homeDir: string): string {
  if (!input) {
    return homeDir;
  }
  if (input === '~') {
    return homeDir;
  }
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(homeDir, input.slice(2));
  }
  return path.isAbsolute(input) ? input : path.resolve(homeDir, input);
}

async function isDirectoryEntry(
  dirent: { readonly isDirectory: () => boolean; readonly isSymbolicLink: () => boolean },
  fullPath: string,
): Promise<boolean> {
  if (dirent.isDirectory()) {
    return true;
  }
  if (!dirent.isSymbolicLink()) {
    return false;
  }
  try {
    return (await fs.stat(fullPath)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Lists immediate subdirectories of a directory on the target Node so the Web
 * UI can offer a folder picker instead of requiring users to type absolute
 * paths. Hidden directories (dotfiles) and files are intentionally omitted.
 */
export async function listNodeDirectories(
  requestedPath?: string,
  options: { readonly homeDir?: string } = {},
): Promise<DirBrowseResult> {
  const home = path.resolve(options.homeDir ?? os.homedir());
  const raw = requestedPath?.trim() ?? '';
  if (raw.includes('\0')) {
    throw new AppError('BAD_REQUEST', 'Invalid directory path');
  }
  const candidate = expandHomePath(raw, home);

  let canonical: string;
  try {
    canonical = await fs.realpath(candidate);
  } catch {
    throw new AppError('NOT_FOUND', `Directory not found: ${candidate}`);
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

  const sorted = [...dirents].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );
  const entries: DirBrowseEntry[] = [];
  for (const dirent of sorted) {
    if (dirent.name.startsWith('.')) {
      continue;
    }
    const fullPath = path.join(canonical, dirent.name);
    if (!(await isDirectoryEntry(dirent, fullPath))) {
      continue;
    }
    entries.push({ name: dirent.name, path: fullPath });
    if (entries.length >= MAX_DIR_ENTRIES) {
      break;
    }
  }

  const parentPath = path.dirname(canonical);
  return {
    path: canonical,
    parent: parentPath === canonical ? null : parentPath,
    home,
    entries,
  };
}
