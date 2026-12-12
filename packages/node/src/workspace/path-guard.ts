import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '@agent-hub/shared';

/**
 * Resolves `requestedPath` relative to `rootDir` and strictly enforces realpath containment.
 * Blocks null bytes, `..` traversal, prefix-collision paths (`/tmp/a2` vs `/tmp/a`),
 * and symlinks whose target escapes `rootDir`.
 */
export function resolveSafePath(rootDir: string, requestedPath = ''): string {
  if (requestedPath.includes('\0') || rootDir.includes('\0')) {
    throw new AppError('PATH_TRAVERSAL', 'Null byte not allowed in path');
  }

  let canonicalRoot: string;
  try {
    canonicalRoot = fs.realpathSync(rootDir);
  } catch {
    throw new AppError('NOT_FOUND', `Session workspace root does not exist: ${rootDir}`);
  }

  const normalizedReq = requestedPath.replace(/^[/\\]+/, '');
  const candidate = normalizedReq ? path.resolve(canonicalRoot, normalizedReq) : canonicalRoot;

  if (!isWithinRoot(canonicalRoot, candidate)) {
    throw new AppError('PATH_TRAVERSAL', 'Requested path escapes workspace root');
  }

  let canonicalTarget: string;
  try {
    canonicalTarget = fs.realpathSync(candidate);
  } catch {
    throw new AppError('NOT_FOUND', `Path not found: ${requestedPath || '.'}`);
  }

  if (!isWithinRoot(canonicalRoot, canonicalTarget)) {
    throw new AppError('PATH_TRAVERSAL', 'Symlink target escapes workspace root');
  }

  return canonicalTarget;
}

function isWithinRoot(root: string, target: string): boolean {
  if (target === root) {
    return true;
  }
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return target.startsWith(prefix);
}
