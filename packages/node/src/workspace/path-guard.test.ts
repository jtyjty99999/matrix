import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveSafePath } from './path-guard.js';

describe('resolveSafePath security guard', () => {
  let tmpBase: string;
  let workspaceDir: string;
  let siblingDir: string;

  beforeEach(() => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-pg-'));
    workspaceDir = path.join(tmpBase, 'repo');
    siblingDir = path.join(tmpBase, 'repo2');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
    fs.mkdirSync(siblingDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'src', 'index.ts'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(siblingDir, 'secret.txt'), 'TOP SECRET');
    fs.symlinkSync(path.join(siblingDir, 'secret.txt'), path.join(workspaceDir, 'escape-link.txt'));
    fs.symlinkSync(path.join(workspaceDir, 'src', 'index.ts'), path.join(workspaceDir, 'safe-link.ts'));
  });

  afterEach(() => {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  });

  it('allows workspace root and valid nested files/internal symlinks', () => {
    expect(resolveSafePath(workspaceDir, '')).toBe(fs.realpathSync(workspaceDir));
    expect(resolveSafePath(workspaceDir, 'src/index.ts')).toBe(
      fs.realpathSync(path.join(workspaceDir, 'src', 'index.ts')),
    );
    expect(resolveSafePath(workspaceDir, 'safe-link.ts')).toBe(
      fs.realpathSync(path.join(workspaceDir, 'src', 'index.ts')),
    );
  });

  it('rejects traversal, prefix collisions, null bytes, and escaping symlinks', () => {
    expect(() => resolveSafePath(workspaceDir, '../repo2/secret.txt')).toThrow(/escapes workspace/);
    expect(() => resolveSafePath(workspaceDir, 'src/../../repo2/secret.txt')).toThrow(/escapes workspace/);
    expect(() => resolveSafePath(workspaceDir, 'escape-link.txt')).toThrow(/Symlink target escapes/);
    expect(() => resolveSafePath(workspaceDir, 'src/index.ts\0.png')).toThrow(/Null byte/);
  });
});
