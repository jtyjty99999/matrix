import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listWorkspaceTree, readWorkspaceFile } from './file-service.js';
import { getGitDiff, getGitStatus, parsePorcelainStatusZ } from './git-service.js';

describe('workspace file & git services', () => {
  let repoDir: string;

  beforeEach(() => {
    repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-ws-'));
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    fs.mkdirSync(path.join(repoDir, 'docs'));
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Hello\nline2\n');
    fs.writeFileSync(path.join(repoDir, 'docs', 'note.txt'), 'initial\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });
  });

  afterEach(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  it('lists directory tree with directories first and previews text/binary files', async () => {
    const entries = await listWorkspaceTree(repoDir);
    expect(entries[0]).toMatchObject({ name: 'docs', kind: 'directory' });
    expect(entries[1]).toMatchObject({ name: 'README.md', kind: 'file' });

    const readme = await readWorkspaceFile(repoDir, 'README.md');
    expect(readme.mimeType).toBe('text/markdown');
    expect(readme.encoding).toBe('utf8');
    expect(readme.content).toContain('# Hello');

    fs.writeFileSync(path.join(repoDir, 'pixel.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
    const img = await readWorkspaceFile(repoDir, 'pixel.png');
    expect(img.mimeType).toBe('image/png');
    expect(img.encoding).toBe('base64');
  });

  it('detects staged, unstaged, and untracked changes and produces unified diffs', async () => {
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Hello\nline2-edited\n');
    fs.writeFileSync(path.join(repoDir, 'docs', 'note.txt'), 'staged-change\n');
    execFileSync('git', ['add', 'docs/note.txt'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'new-file.ts'), 'export const a = 42;\n');

    const status = await getGitStatus(repoDir);
    expect(status.isRepo).toBe(true);
    expect(status.branch).toBe('main');
    expect(status.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'README.md', category: 'unstaged' }),
        expect.objectContaining({ path: 'docs/note.txt', category: 'staged' }),
        expect.objectContaining({ path: 'new-file.ts', category: 'untracked' }),
      ]),
    );

    const unstaged = await getGitDiff(repoDir, { path: 'README.md', mode: 'unstaged' });
    expect(unstaged.diff).toContain('+line2-edited');

    const staged = await getGitDiff(repoDir, { path: 'docs/note.txt', mode: 'staged' });
    expect(staged.diff).toContain('+staged-change');

    const untracked = await getGitDiff(repoDir, { path: 'new-file.ts', mode: 'untracked' });
    expect(untracked.diff).toContain('+export const a = 42;');
  });

  it('parses renamed entries from git status -z output', () => {
    const changes = parsePorcelainStatusZ('R  new.ts\0old.ts\0?? extra.md\0');
    expect(changes).toEqual([
      { path: 'new.ts', oldPath: 'old.ts', indexStatus: 'R', worktreeStatus: ' ', category: 'staged' },
      { path: 'extra.md', oldPath: undefined, indexStatus: '?', worktreeStatus: '?', category: 'untracked' },
    ]);
  });
});
