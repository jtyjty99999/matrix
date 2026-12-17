import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listNodeDirectories } from './dir-browser.js';

describe('listNodeDirectories', () => {
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-dirs-'));
    fs.mkdirSync(path.join(home, 'projects', 'alpha'), { recursive: true });
    fs.mkdirSync(path.join(home, 'projects', 'beta'), { recursive: true });
    fs.mkdirSync(path.join(home, '.hidden'), { recursive: true });
    fs.writeFileSync(path.join(home, 'readme.txt'), 'hello');
    try {
      fs.symlinkSync(path.join(home, 'projects', 'alpha'), path.join(home, 'link-alpha'), 'dir');
    } catch {
      // Symlinks may be unavailable on some CI filesystems
    }
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('lists only non-hidden subdirectories of the home directory by default', async () => {
    const result = await listNodeDirectories(undefined, { homeDir: home });
    expect(result.path).toBe(fs.realpathSync(home));
    expect(result.home).toBe(home);
    expect(result.parent).toBe(path.dirname(fs.realpathSync(home)));
    const names = result.entries.map((e) => e.name);
    expect(names).toContain('projects');
    expect(names).not.toContain('readme.txt');
    expect(names).not.toContain('.hidden');
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));
  });

  it('navigates relative, tilde-expanded, and absolute paths', async () => {
    const viaRelative = await listNodeDirectories('projects', { homeDir: home });
    expect(viaRelative.path).toBe(fs.realpathSync(path.join(home, 'projects')));
    expect(viaRelative.parent && fs.realpathSync(viaRelative.parent)).toBe(fs.realpathSync(home));
    expect(viaRelative.entries.map((e) => e.name)).toEqual(['alpha', 'beta']);
    expect(viaRelative.entries[0]?.path).toBe(path.join(viaRelative.path, 'alpha'));

    const viaTilde = await listNodeDirectories('~/projects', { homeDir: home });
    expect(viaTilde.entries.map((e) => e.name)).toEqual(['alpha', 'beta']);

    const viaAbsolute = await listNodeDirectories(path.join(home, 'projects', 'alpha'), { homeDir: home });
    expect(viaAbsolute.entries).toEqual([]);
  });

  it('rejects files, missing paths, and null bytes', async () => {
    await expect(
      listNodeDirectories(path.join(home, 'readme.txt'), { homeDir: home }),
    ).rejects.toThrow(/Not a directory/);
    await expect(
      listNodeDirectories(path.join(home, 'missing'), { homeDir: home }),
    ).rejects.toThrow(/Directory not found/);
    await expect(listNodeDirectories('bad\0path', { homeDir: home })).rejects.toThrow(
      /Invalid directory path/,
    );
  });
});
