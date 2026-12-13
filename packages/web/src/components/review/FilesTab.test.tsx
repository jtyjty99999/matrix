// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileContent, FileEntry } from '@agent-hub/shared';
import { apiClient } from '../../api/client.js';
import { PreferencesProvider } from '../../preferences/context.js';
import { FilesTab } from './FilesTab.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('FilesTab relative link & asset resolution', () => {
  it('resolves relative Markdown images, navigates relative file/dir links with back history, and renders HTML via raw URL', async () => {
    const trees: Record<string, FileEntry[]> = {
      '.': [
        { name: 'docs', path: 'docs', kind: 'directory', size: 0, modifiedAt: 1 },
        { name: 'site', path: 'site', kind: 'directory', size: 0, modifiedAt: 1 },
        { name: 'README.md', path: 'README.md', kind: 'file', size: 120, modifiedAt: 1 },
      ],
      docs: [
        { name: 'USAGE.md', path: 'docs/USAGE.md', kind: 'file', size: 200, modifiedAt: 1 },
      ],
      site: [
        { name: 'index.html', path: 'site/index.html', kind: 'file', size: 150, modifiedAt: 1 },
      ],
    };

    const files: Record<string, FileContent> = {
      'README.md': {
        path: 'README.md',
        mimeType: 'text/markdown',
        encoding: 'utf8',
        size: 120,
        truncated: false,
        content: [
          '# Matrix',
          '![Hero](./docs/images/hero.png)',
          '[Usage Guide](./docs/USAGE.md)',
          '[Site Folder](./site/)',
        ].join('\n\n'),
      },
      'docs/USAGE.md': {
        path: 'docs/USAGE.md',
        mimeType: 'text/markdown',
        encoding: 'utf8',
        size: 200,
        truncated: false,
        content: '# Usage\n\n![Shot](./images/shot.png)\n\n[Back Home](../README.md)',
      },
      'site/index.html': {
        path: 'site/index.html',
        mimeType: 'text/html',
        encoding: 'utf8',
        size: 150,
        truncated: false,
        content: '<html><head><link rel="stylesheet" href="./styles.css"></head><body>Hi</body></html>',
      },
    };

    vi.spyOn(apiClient, 'getFileTree').mockImplementation(
      async (_sid, dir = '.') => trees[dir] ?? [],
    );
    vi.spyOn(apiClient, 'readFile').mockImplementation(async (_sid, filePath) => {
      const found = files[filePath];
      if (!found) {
        throw new Error(`Not found: ${filePath}`);
      }
      return found;
    });

    render(
      <PreferencesProvider>
        <FilesTab sessionId="sess_abc" />
      </PreferencesProvider>,
    );

    // Open README.md
    const readmeBtn = await screen.findByText('README.md');
    fireEvent.click(readmeBtn);

    const mdView = await screen.findByTestId('files-markdown-view');
    const heroImg = mdView.querySelector('img');
    expect(heroImg?.getAttribute('src')).toBe(
      '/api/sessions/sess_abc/files/raw/docs/images/hero.png',
    );

    // Click relative Markdown link ./docs/USAGE.md -> opens docs/USAGE.md & syncs sidebar dir
    fireEvent.click(screen.getByText('Usage Guide'));
    await waitFor(() => {
      expect(screen.getByTestId('files-active-path').textContent).toBe('docs/USAGE.md');
    });
    expect(screen.getByTestId('files-current-dir').textContent).toBe('docs');
    const shotImg = screen.getByTestId('files-markdown-view').querySelector('img');
    expect(shotImg?.getAttribute('src')).toBe(
      '/api/sessions/sess_abc/files/raw/docs/images/shot.png',
    );

    // Back button returns to README.md
    fireEvent.click(screen.getByTestId('files-history-back'));
    await waitFor(() => {
      expect(screen.getByTestId('files-active-path').textContent).toBe('README.md');
    });

    // Click relative directory link ./site/ -> switches sidebar into site/
    fireEvent.click(screen.getByText('Site Folder'));
    await waitFor(() => {
      expect(screen.getByTestId('files-current-dir').textContent).toBe('site');
    });

    // Open site/index.html -> uses raw file URL in sandboxed iframe + can toggle to Source view
    fireEvent.click(await screen.findByText('index.html'));
    const iframe = await screen.findByTestId('files-html-iframe');
    expect(iframe.getAttribute('src')).toBe('/api/sessions/sess_abc/files/raw/site/index.html');
    expect(iframe.getAttribute('sandbox')).toBe('allow-same-origin');

    fireEvent.click(screen.getByTestId('files-mode-source'));
    expect(screen.getByTestId('files-source-view').textContent).toContain('./styles.css');
  });
});
