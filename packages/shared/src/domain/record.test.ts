import { describe, expect, it } from 'vitest';
import {
  appendCommandHistory,
  BatchRestoreInputSchema,
  buildAgentResumeCommand,
  redactSensitiveText,
  RestoreRecordInputSchema,
  TerminalRecordSchema,
  UpdateTerminalRecordInputSchema,
  type CommandHistoryEntry,
} from './record.js';

describe('terminal record domain helpers', () => {
  it('builds Claude resume command with safe whitelisted args', () => {
    const cmd = buildAgentResumeCommand({
      agentKind: 'claude',
      externalSessionId: '550e8400-e29b-41d4-a716-446655440000',
      agentProfile: null,
      agentArgs: ['--model', 'claude-opus-4-6', '--permission-mode', 'plan'],
    });
    expect(cmd).toBe(
      "claude --resume '550e8400-e29b-41d4-a716-446655440000' --model 'claude-opus-4-6' --permission-mode 'plan'",
    );
  });

  it('builds dsh resume command with profile defaulting to tui', () => {
    expect(
      buildAgentResumeCommand({
        agentKind: 'dsh',
        externalSessionId: 'sess_abc123',
        agentProfile: null,
        agentArgs: [],
      }),
    ).toBe("dsh --profile 'tui' --resume 'sess_abc123'");

    expect(
      buildAgentResumeCommand({
        agentKind: 'dsh',
        externalSessionId: 'sess_abc123',
        agentProfile: 'coder',
        agentArgs: [],
      }),
    ).toBe("dsh --profile 'coder' --resume 'sess_abc123'");
  });

  it('builds codex resume command with safe whitelisted args', () => {
    const cmd = buildAgentResumeCommand({
      agentKind: 'codex',
      externalSessionId: '0196a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
      agentProfile: null,
      agentArgs: ['--model', 'gpt-5.1-codex', '--sandbox', 'workspace-write', '--search'],
    });
    expect(cmd).toBe(
      "codex resume '0196a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' --model 'gpt-5.1-codex' --sandbox 'workspace-write' --search",
    );
  });

  it('returns null resume command when externalSessionId is missing or non-agent kind', () => {
    expect(
      buildAgentResumeCommand({
        agentKind: 'claude',
        externalSessionId: null,
        agentProfile: null,
        agentArgs: [],
      }),
    ).toBeNull();

    expect(
      buildAgentResumeCommand({
        agentKind: 'generic',
        externalSessionId: 'abc',
        agentProfile: null,
        agentArgs: [],
      }),
    ).toBeNull();
  });

  it('redacts sensitive environment variables, flags, bearer tokens, and key prefixes', () => {
    const input =
      'OPENAI_API_KEY=sk-proj-abc12345678901234567890 curl -H "Authorization: Bearer my.secret.jwt" --password supersecret --token=tok_9876543210 https://user:pass123@example.com/api';
    const redacted = redactSensitiveText(input);
    expect(redacted).not.toContain('sk-proj-abc12345678901234567890');
    expect(redacted).not.toContain('my.secret.jwt');
    expect(redacted).not.toContain('supersecret');
    expect(redacted).not.toContain('tok_9876543210');
    expect(redacted).not.toContain('pass123');
    expect(redacted).toContain('OPENAI_API_KEY=[REDACTED]');
    expect(redacted).toContain('Bearer [REDACTED]');
  });

  it('appends command history immutably, deduplicates consecutive commands, and caps length', () => {
    const first: CommandHistoryEntry = {
      command: 'pnpm dev',
      cwd: '/repo',
      startedAt: 1000,
      source: 'process',
    };
    const h1 = appendCommandHistory([], first, 3);
    expect(h1).toEqual([first]);

    // Consecutive duplicate refreshes timestamp instead of adding duplicate row
    const h2 = appendCommandHistory(
      h1,
      { command: 'pnpm dev', cwd: '/repo', startedAt: 2000, source: 'process' },
      3,
    );
    expect(h2).toHaveLength(1);
    expect(h2[0]?.startedAt).toBe(2000);
    // Original array is untouched (immutable)
    expect(h1[0]?.startedAt).toBe(1000);

    const h3 = appendCommandHistory(
      h2,
      { command: 'pnpm test', cwd: '/repo', startedAt: 3000, source: 'matrix' },
      3,
    );
    const h4 = appendCommandHistory(
      h3,
      { command: 'git status', cwd: '/repo', startedAt: 4000, source: 'shell_hook' },
      3,
    );
    const h5 = appendCommandHistory(
      h4,
      { command: 'pnpm build', cwd: '/repo', startedAt: 5000, source: 'process' },
      3,
    );
    expect(h5).toHaveLength(3);
    expect(h5.map((c) => c.command)).toEqual(['pnpm test', 'git status', 'pnpm build']);
  });

  it('validates record, update, restore, and batch restore schemas', () => {
    const rec = TerminalRecordSchema.parse({
      id: 'rec_1',
      nodeId: 'local',
      lifecycle: 'recoverable',
      pinned: true,
      tmuxSessionName: 'work',
      tmuxWindowIndex: 1,
      tmuxWindowName: 'api-dev',
      liveSessionId: null,
      displayName: 'API Server',
      title: null,
      groupName: 'work',
      note: 'Needs port 8080',
      agentKind: 'daemon',
      externalSessionId: null,
      agentProfile: null,
      agentArgs: [],
      cwd: '/tmp/project',
      gitBranch: 'main',
      worktreePath: null,
      launchCommand: 'pnpm dev',
      lastRunningCommand: 'node dist/server.js',
      commandHistory: [],
      lastPorts: [8080],
      lastSnippet: 'Listening on :8080',
      lastOutputSnapshot: 'Listening on :8080',
      resumeCommand: null,
      createdAt: 100,
      lastSeenAt: 200,
      stoppedAt: 300,
      updatedAt: 300,
    });
    expect(rec.id).toBe('rec_1');

    expect(
      UpdateTerminalRecordInputSchema.parse({
        displayName: 'Renamed',
        groupName: 'backend',
        pinned: true,
      }).groupName,
    ).toBe('backend');

    expect(RestoreRecordInputSchema.parse({}).mode).toBe('shell_only');
    expect(
      BatchRestoreInputSchema.parse({
        recordIds: ['rec_1'],
      }),
    ).toEqual({
      recordIds: ['rec_1'],
      tmuxStrategy: 'preserve_session',
      autoRunCommands: false,
    });
  });
});
