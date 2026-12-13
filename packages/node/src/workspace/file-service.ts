import fs from 'node:fs/promises';
import path from 'node:path';
import type { FileContent, FileEntry } from '@agent-hub/shared';
import { AppError } from '@agent-hub/shared';
import { resolveSafePath } from './path-guard.js';

const MAX_DIR_ENTRIES = 500;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_BINARY_BYTES = 5 * 1024 * 1024;

const MIME_BY_EXT: Record<string, { mime: string; binary: boolean }> = {
  '.ts': { mime: 'text/typescript', binary: false },
  '.tsx': { mime: 'text/typescript', binary: false },
  '.js': { mime: 'text/javascript', binary: false },
  '.jsx': { mime: 'text/javascript', binary: false },
  '.mjs': { mime: 'text/javascript', binary: false },
  '.json': { mime: 'application/json', binary: false },
  '.md': { mime: 'text/markdown', binary: false },
  '.markdown': { mime: 'text/markdown', binary: false },
  '.html': { mime: 'text/html', binary: false },
  '.htm': { mime: 'text/html', binary: false },
  '.css': { mime: 'text/css', binary: false },
  '.xml': { mime: 'application/xml', binary: false },
  '.csv': { mime: 'text/csv', binary: false },
  '.yml': { mime: 'text/yaml', binary: false },
  '.yaml': { mime: 'text/yaml', binary: false },
  '.toml': { mime: 'text/plain', binary: false },
  '.sh': { mime: 'text/x-shellscript', binary: false },
  '.py': { mime: 'text/x-python', binary: false },
  '.go': { mime: 'text/x-go', binary: false },
  '.rs': { mime: 'text/x-rust', binary: false },
  '.sql': { mime: 'text/x-sql', binary: false },
  '.txt': { mime: 'text/plain', binary: false },
  '.svg': { mime: 'image/svg+xml', binary: false },
  '.png': { mime: 'image/png', binary: true },
  '.jpg': { mime: 'image/jpeg', binary: true },
  '.jpeg': { mime: 'image/jpeg', binary: true },
  '.gif': { mime: 'image/gif', binary: true },
  '.webp': { mime: 'image/webp', binary: true },
  '.ico': { mime: 'image/x-icon', binary: true },
  '.avif': { mime: 'image/avif', binary: true },
  '.woff': { mime: 'font/woff', binary: true },
  '.woff2': { mime: 'font/woff2', binary: true },
  '.ttf': { mime: 'font/ttf', binary: true },
  '.otf': { mime: 'font/otf', binary: true },
  '.mp4': { mime: 'video/mp4', binary: true },
  '.webm': { mime: 'video/webm', binary: true },
  '.pdf': { mime: 'application/pdf', binary: true },
};

export async function listWorkspaceTree(rootDir: string, relPath = ''): Promise<FileEntry[]> {
  const canonicalRoot = resolveSafePath(rootDir, '');
  const targetDir = resolveSafePath(canonicalRoot, relPath);
  const stat = await fs.stat(targetDir);
  if (!stat.isDirectory()) {
    throw new AppError('BAD_REQUEST', 'Requested path is not a directory');
  }

  const dirents = await fs.readdir(targetDir, { withFileTypes: true });
  const entries: FileEntry[] = [];

  for (const dirent of dirents) {
    if (dirent.name === '.git' || dirent.name === 'node_modules') {
      continue;
    }
    if (entries.length >= MAX_DIR_ENTRIES) {
      break;
    }
    const fullPath = path.join(targetDir, dirent.name);
    const relative = path.relative(canonicalRoot, fullPath);
    try {
      const lstat = await fs.lstat(fullPath);
      const kind = dirent.isDirectory()
        ? 'directory'
        : dirent.isSymbolicLink()
          ? 'symlink'
          : 'file';
      entries.push({
        name: dirent.name,
        path: relative,
        kind,
        size: lstat.size,
        modifiedAt: Math.floor(lstat.mtimeMs),
      });
    } catch {
      // Skip unreadable transient entries
    }
  }

  return entries.sort((a, b) => {
    if (a.kind === 'directory' && b.kind !== 'directory') {
      return -1;
    }
    if (a.kind !== 'directory' && b.kind === 'directory') {
      return 1;
    }
    return a.name.localeCompare(b.name);
  });
}

export async function readWorkspaceFile(rootDir: string, relPath: string): Promise<FileContent> {
  const canonicalRoot = resolveSafePath(rootDir, '');
  const targetFile = resolveSafePath(canonicalRoot, relPath);
  const stat = await fs.stat(targetFile);
  if (!stat.isFile()) {
    throw new AppError('BAD_REQUEST', 'Requested path is not a regular file');
  }

  const ext = path.extname(targetFile).toLowerCase();
  const detected = MIME_BY_EXT[ext] ?? { mime: 'text/plain', binary: false };
  const maxBytes = detected.binary ? MAX_BINARY_BYTES : MAX_TEXT_BYTES;
  const readBytes = Math.min(stat.size, maxBytes);
  const truncated = stat.size > maxBytes;

  const handle = await fs.open(targetFile, 'r');
  try {
    const buffer = Buffer.alloc(readBytes);
    if (readBytes > 0) {
      await handle.read(buffer, 0, readBytes, 0);
    }

    const isActuallyBinary = detected.binary || (!detected.binary && looksBinary(buffer));
    if (isActuallyBinary) {
      return {
        path: path.relative(canonicalRoot, targetFile),
        mimeType: detected.binary ? detected.mime : 'application/octet-stream',
        encoding: 'base64',
        content: buffer.toString('base64'),
        size: stat.size,
        truncated,
      };
    }

    return {
      path: path.relative(canonicalRoot, targetFile),
      mimeType: detected.mime,
      encoding: 'utf8',
      content: buffer.toString('utf8'),
      size: stat.size,
      truncated,
    };
  } finally {
    await handle.close();
  }
}

function looksBinary(buffer: Buffer): boolean {
  const sampleLen = Math.min(buffer.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}
