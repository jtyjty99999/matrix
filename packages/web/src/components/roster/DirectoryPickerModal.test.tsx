// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DirBrowseResult } from '@agent-hub/shared';
import { PreferencesProvider } from '../../preferences/context.js';
import { DirectoryPickerModal } from './DirectoryPickerModal.js';

afterEach(() => {
  cleanup();
});

const HOME_RESULT: DirBrowseResult = {
  path: '/Users/me',
  parent: '/Users',
  home: '/Users/me',
  entries: [
    { name: 'Desktop', path: '/Users/me/Desktop' },
    { name: 'projects', path: '/Users/me/projects' },
  ],
};

const PROJECTS_RESULT: DirBrowseResult = {
  path: '/Users/me/projects',
  parent: '/Users/me',
  home: '/Users/me',
  entries: [{ name: 'alpha', path: '/Users/me/projects/alpha' }],
};

const ALPHA_RESULT: DirBrowseResult = {
  path: '/Users/me/projects/alpha',
  parent: '/Users/me/projects',
  home: '/Users/me',
  entries: [],
};

describe('DirectoryPickerModal', () => {
  it('navigates folders, supports up/home, and confirms the selected directory', async () => {
    const browse = vi.fn(async (_nodeId: string, dirPath?: string) => {
      if (!dirPath || dirPath === '/Users/me') {
        return HOME_RESULT;
      }
      if (dirPath === '/Users/me/projects') {
        return PROJECTS_RESULT;
      }
      if (dirPath === '/Users/me/projects/alpha') {
        return ALPHA_RESULT;
      }
      throw new Error('Directory not found');
    });
    const onSelect = vi.fn();

    render(
      <PreferencesProvider>
        <DirectoryPickerModal
          nodeId="local"
          nodeName="mac-mini"
          onSelect={onSelect}
          onClose={() => undefined}
          browse={browse}
        />
      </PreferencesProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('dir-picker-entry-projects')).toBeTruthy();
    });
    expect(screen.getByTestId('dir-picker-modal').textContent).toContain('mac-mini');

    fireEvent.click(screen.getByTestId('dir-picker-entry-projects'));
    await waitFor(() => {
      expect(screen.getByTestId('dir-picker-entry-alpha')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('dir-picker-entry-alpha'));
    await waitFor(() => {
      expect((screen.getByTestId('dir-picker-path') as HTMLInputElement).value).toBe(
        '/Users/me/projects/alpha',
      );
    });

    // Navigate up to projects, then home
    fireEvent.click(screen.getByTestId('dir-picker-up'));
    await waitFor(() => {
      expect(screen.getByTestId('dir-picker-entry-alpha')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('dir-picker-home'));
    await waitFor(() => {
      expect(screen.getByTestId('dir-picker-entry-projects')).toBeTruthy();
    });

    // Confirm current directory (home after returning)
    fireEvent.click(screen.getByTestId('dir-picker-confirm'));
    expect(onSelect).toHaveBeenCalledWith('/Users/me');
  });

  it('falls back to home when the initial path is invalid and types custom paths', async () => {
    const browse = vi.fn(async (_nodeId: string, dirPath?: string) => {
      if (!dirPath) {
        return HOME_RESULT;
      }
      if (dirPath === '/bad/path') {
        throw new Error('Directory not found');
      }
      return PROJECTS_RESULT;
    });
    const onSelect = vi.fn();

    render(
      <PreferencesProvider>
        <DirectoryPickerModal
          nodeId="local"
          initialPath="/bad/path"
          onSelect={onSelect}
          onClose={() => undefined}
          browse={browse}
        />
      </PreferencesProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('dir-picker-entry-projects')).toBeTruthy();
    });
    expect(browse).toHaveBeenCalledWith('local', '/bad/path');
    expect(browse).toHaveBeenCalledWith('local', undefined);

    const input = screen.getByTestId('dir-picker-path');
    fireEvent.change(input, { target: { value: '/Users/me/projects' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(screen.getByTestId('dir-picker-entry-alpha')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('dir-picker-confirm'));
    expect(onSelect).toHaveBeenCalledWith('/Users/me/projects');
  });

  it('shows an error when browsing fails completely', async () => {
    const browse = vi.fn(async () => {
      throw new Error('Node offline');
    });
    render(
      <PreferencesProvider>
        <DirectoryPickerModal
          nodeId="remote"
          onSelect={vi.fn()}
          onClose={() => undefined}
          browse={browse}
        />
      </PreferencesProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('dir-picker-error').textContent).toContain('Node offline');
    });
  });
});
