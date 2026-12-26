import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return false;
    }
    if (process.platform === 'win32') {
      return true;
    }
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the `rex` CLI binary, checking explicit overrides, `REX_BIN`, `PATH`,
 * and standard macOS `Rex.app` bundle locations so Matrix works out of the box
 * even when `rex` was not manually symlinked into `PATH`.
 */
export function resolveRexBinary(explicit?: string): string | null {
  if (explicit && explicit.trim().length > 0) {
    return explicit.trim();
  }

  const fromEnv = process.env['REX_BIN']?.trim();
  if (fromEnv && isExecutableFile(fromEnv)) {
    return fromEnv;
  }

  const pathDirs = (process.env['PATH'] ?? '').split(path.delimiter).filter(Boolean);
  const binName = process.platform === 'win32' ? 'rex.exe' : 'rex';
  for (const dir of pathDirs) {
    const candidate = path.join(dir, binName);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  const home = os.homedir();
  const candidates = [
    '/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex',
    path.join(
      home,
      'Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex',
    ),
    path.join(
      home,
      'Library/Application Support/com.superlogical.rex/RexServer/CLI/rex',
    ),
    path.join(home, '.local/bin/rex'),
  ];

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  return null;
}
