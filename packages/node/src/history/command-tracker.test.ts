import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanOutputSnapshot,
  CommandTracker,
  extractAgentCliOptions,
  extractForegroundCommand,
  readGitBranchFast,
} from './command-tracker.js';

describe('command-tracker', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-cmd-tracker-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('extracts foreground non-shell command from process tree and redacts secrets', () => {
    const procs = [
      { pid: 100, ppid: 1, comm: '-zsh', args: '-zsh' },
      { pid: 200, ppid: 100, comm: 'python3', args: 'python3 -m vllm.entrypoints.api_server --api-key sk-secret1234567890 --port 8000' },
      { pid: 201, ppid: 200, comm: 'python3', args: 'python3 worker' },
    ];

    const cmd = extractForegroundCommand(100, procs);
    expect(cmd).toContain('vllm.entrypoints.api_server');
    expect(cmd).toContain('--port 8000');
    expect(cmd).not.toContain('sk-secret1234567890');
    expect(cmd).toContain('[REDACTED]');
  });

  it('ignores idle shell and prompt helper processes', () => {
    const idleProcs = [
      { pid: 100, ppid: 1, comm: 'zsh', args: '-zsh' },
      { pid: 150, ppid: 100, comm: 'gitstatusd-darwin-arm64', args: 'gitstatusd-darwin-arm64' },
    ];
    expect(extractForegroundCommand(100, idleProcs)).toBeNull();
  });

  it('tracks foreground command transitions without emitting duplicates', () => {
    const tracker = new CommandTracker();
    const procs1 = [
      { pid: 100, ppid: 1, comm: 'zsh', args: '-zsh' },
      { pid: 200, ppid: 100, comm: 'node', args: 'pnpm dev' },
    ];

    const r1 = tracker.observeProcessTree('s1', 100, '/tmp/app', procs1, 1000);
    expect(r1.runningCommand).toBe('pnpm dev');
    expect(r1.newCommand?.command).toBe('pnpm dev');
    expect(r1.newCommand?.source).toBe('process');

    // Same command still running -> no duplicate emission
    const r2 = tracker.observeProcessTree('s1', 100, '/tmp/app', procs1, 3000);
    expect(r2.runningCommand).toBe('pnpm dev');
    expect(r2.newCommand).toBeUndefined();

    // Command exits (back to idle shell) then new command starts
    const idle = [{ pid: 100, ppid: 1, comm: 'zsh', args: '-zsh' }];
    const r3 = tracker.observeProcessTree('s1', 100, '/tmp/app', idle, 5000);
    expect(r3.runningCommand).toBeNull();
    expect(r3.newCommand).toBeUndefined();

    const procs2 = [
      { pid: 100, ppid: 1, comm: 'zsh', args: '-zsh' },
      { pid: 300, ppid: 100, comm: 'vitest', args: 'pnpm test' },
    ];
    const r4 = tracker.observeProcessTree('s1', 100, '/tmp/app', procs2, 7000);
    expect(r4.newCommand?.command).toBe('pnpm test');
  });

  it('reads git branch fast from regular repo, nested subdir, detached HEAD, and git worktree', () => {
    // Regular repo
    const repo = path.join(tmpDir, 'repo');
    const nested = path.join(repo, 'packages', 'web');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat/recovery-ui\n');

    expect(readGitBranchFast(repo)).toBe('feat/recovery-ui');
    expect(readGitBranchFast(nested)).toBe('feat/recovery-ui');

    // Detached HEAD
    fs.writeFileSync(
      path.join(repo, '.git', 'HEAD'),
      'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678\n',
    );
    expect(readGitBranchFast(repo)).toBe('detached:a1b2c3d4');

    // Git worktree (.git file pointing to worktree gitdir)
    const wt = path.join(tmpDir, 'repo-wt');
    const wtGitDir = path.join(repo, '.git', 'worktrees', 'repo-wt');
    fs.mkdirSync(wt, { recursive: true });
    fs.mkdirSync(wtGitDir, { recursive: true });
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${wtGitDir}\n`);
    fs.writeFileSync(path.join(wtGitDir, 'HEAD'), 'ref: refs/heads/wt-branch\n');

    expect(readGitBranchFast(wt)).toBe('wt-branch');
    expect(readGitBranchFast(path.join(tmpDir, 'not-a-repo'))).toBeNull();
  });

  it('cleans and redacts terminal output snapshots to last N lines', () => {
    const raw = [
      '\u001b[32mStarting server...\u001b[0m',
      'OPENAI_API_KEY=sk-proj-supersecret123456',
      'Listening on http://127.0.0.1:3000',
      '',
      '',
    ].join('\n');

    const cleaned = cleanOutputSnapshot(raw, 20);
    expect(cleaned).not.toBeNull();
    expect(cleaned).not.toContain('\u001b[');
    expect(cleaned).not.toContain('sk-proj-supersecret123456');
    expect(cleaned).toContain('Listening on http://127.0.0.1:3000');
  });

  it('extracts safe whitelisted CLI options for dsh and claude processes', () => {
    const dshOpts = extractAgentCliOptions('dsh', [
      {
        pid: 300,
        ppid: 100,
        comm: 'node',
        args: 'node /usr/local/bin/dsh --profile gpu-lab --model deepseek-r1 --api-key secret',
      },
    ]);
    expect(dshOpts.agentProfile).toBe('gpu-lab');
    expect(dshOpts.agentArgs).toEqual(['--model', 'deepseek-r1']);

    const claudeOpts = extractAgentCliOptions('claude', [
      {
        pid: 400,
        ppid: 100,
        comm: 'claude',
        args: 'claude --model claude-opus-5 --permission-mode plan --resume old-id',
      },
    ]);
    expect(claudeOpts.agentProfile).toBeUndefined();
    expect(claudeOpts.agentArgs).toEqual(['--model', 'claude-opus-5', '--permission-mode', 'plan']);
  });

  it('extracts safe whitelisted CLI options for codex and drops secrets', () => {
    const codexOpts = extractAgentCliOptions('codex', [
      {
        pid: 500,
        ppid: 100,
        comm: 'codex',
        args: 'codex --model gpt-5.1-codex -s workspace-write -a on-request --profile work --search --api-key sk-secret-123456',
      },
    ]);
    expect(codexOpts.agentProfile).toBe('work');
    expect(codexOpts.agentArgs).toEqual([
      '--model',
      'gpt-5.1-codex',
      '-s',
      'workspace-write',
      '-a',
      'on-request',
      '--profile',
      'work',
      '--search',
    ]);

    const noSecrets = extractAgentCliOptions('codex', [
      {
        pid: 501,
        ppid: 100,
        comm: 'node',
        args: 'node codex --dangerously-bypass-approvals-and-sandbox --token=abc',
      },
    ]);
    expect(noSecrets.agentArgs).toBeUndefined();
    expect(noSecrets.agentProfile).toBeUndefined();
  });
});
