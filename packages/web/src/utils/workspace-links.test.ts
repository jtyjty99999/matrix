// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  buildWorkspaceRawFileUrl,
  getParentDir,
  resolveWorkspaceRelativePath,
  rewriteMarkdownWorkspaceHtml,
  slugifyHeading,
} from './workspace-links.js';

describe('workspace-links', () => {
  it('resolves relative file, parent, directory, hash, and encoded paths against current file', () => {
    expect(resolveWorkspaceRelativePath('docs/USAGE.md', './images/demo.png')).toEqual({
      kind: 'workspace',
      path: 'docs/images/demo.png',
      hash: null,
      isDirectoryHint: false,
    });

    expect(resolveWorkspaceRelativePath('docs/USAGE.md', '../README.zh-CN.md#8-手机扫码')).toEqual({
      kind: 'workspace',
      path: 'README.zh-CN.md',
      hash: '8-手机扫码',
      isDirectoryHint: false,
    });

    expect(resolveWorkspaceRelativePath('README.md', './site/')).toEqual({
      kind: 'workspace',
      path: 'site',
      hash: null,
      isDirectoryHint: true,
    });

    expect(resolveWorkspaceRelativePath('docs/sub/a.md', '../%E4%B8%AD%E6%96%87%20file.md')).toEqual(
      {
        kind: 'workspace',
        path: 'docs/中文 file.md',
        hash: null,
        isDirectoryHint: false,
      },
    );

    expect(resolveWorkspaceRelativePath('README.md', '#quick-start')).toEqual({
      kind: 'anchor',
      hash: 'quick-start',
    });
  });

  it('blocks workspace escape and dangerous schemes while preserving external links', () => {
    expect(resolveWorkspaceRelativePath('docs/USAGE.md', '../../etc/passwd')).toEqual({
      kind: 'out_of_bounds',
    });
    expect(resolveWorkspaceRelativePath('README.md', 'javascript:alert(1)')).toEqual({
      kind: 'ignored',
    });
    expect(resolveWorkspaceRelativePath('README.md', 'https://github.com/org/repo')).toEqual({
      kind: 'external',
      url: 'https://github.com/org/repo',
    });
  });

  it('builds encoded raw file URLs and computes parent directories & heading slugs', () => {
    expect(buildWorkspaceRawFileUrl('sess_1', 'docs/images/my shot.png')).toBe(
      '/api/sessions/sess_1/files/raw/docs/images/my%20shot.png',
    );
    expect(getParentDir('docs/USAGE.md')).toBe('docs');
    expect(getParentDir('README.md')).toBe('.');
    expect(slugifyHeading('10. 终端任务持久化 & Recovery!')).toBe('10-终端任务持久化-recovery');
  });

  it('rewrites Markdown HTML images, relative links, external links, and heading IDs', () => {
    const html = [
      '<h2>Quick Start</h2>',
      '<p><img src="./images/chat.png" alt="chat"></p>',
      '<p><a href="../README.zh-CN.md#quick-start">中文</a></p>',
      '<p><a href="./sub/">Subdir</a></p>',
      '<p><a href="https://example.com">External</a></p>',
      '<p><a href="../../../etc/passwd">Escape</a></p>',
    ].join('');

    const out = rewriteMarkdownWorkspaceHtml(html, 'sess_42', 'docs/USAGE.md');
    const container = document.createElement('div');
    container.innerHTML = out;

    expect(container.querySelector('h2')?.getAttribute('id')).toBe('quick-start');
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      '/api/sessions/sess_42/files/raw/docs/images/chat.png',
    );

    const links = Array.from(container.querySelectorAll('a'));
    expect(links[0]?.getAttribute('data-workspace-path')).toBe('README.zh-CN.md');
    expect(links[0]?.getAttribute('data-workspace-hash')).toBe('quick-start');
    expect(links[1]?.getAttribute('data-workspace-path')).toBe('docs/sub');
    expect(links[1]?.getAttribute('data-workspace-dir')).toBe('1');
    expect(links[2]?.getAttribute('target')).toBe('_blank');
    expect(links[2]?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(links[3]?.getAttribute('href')).toBeNull();
    expect(links[3]?.getAttribute('data-workspace-blocked')).toBe('1');
  });
});
