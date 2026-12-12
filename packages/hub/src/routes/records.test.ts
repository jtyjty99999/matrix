import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RestoreRecordResult, TerminalRecord } from '@agent-hub/shared';
import { createHubServer, type HubServerInstance } from '../server.js';

const execFileAsync = promisify(execFile);

describe('Terminal Ledger & Post-Reboot On-Demand Recovery E2E (real isolated tmux)', () => {
  let tmpDir: string;
  let dbPath: string;
  let socketName: string;
  let dirApi: string;
  let dirWeb: string;
  let dirScratch: string;
  let hub: HubServerInstance | null = null;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-recovery-e2e-'));
    dbPath = path.join(tmpDir, 'hub.sqlite');
    socketName = `matrix-rec-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    dirApi = path.join(tmpDir, 'api-repo');
    dirWeb = path.join(tmpDir, 'web-repo');
    dirScratch = path.join(tmpDir, 'scratch');
    fs.mkdirSync(path.join(dirApi, '.git'), { recursive: true });
    fs.writeFileSync(path.join(dirApi, '.git', 'HEAD'), 'ref: refs/heads/feat/reboot-safe\n');
    fs.mkdirSync(dirWeb, { recursive: true });
    fs.mkdirSync(dirScratch, { recursive: true });
  });

  afterEach(async () => {
    if (hub) {
      await hub.stop();
      hub = null;
    }
    try {
      await execFileAsync('tmux', ['-L', socketName, 'kill-server']);
    } catch {
      // Already dead
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function loginAdmin(baseUrl: string): Promise<{ cookie: string; csrf: string }> {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'recovery-test-password-123' }),
    });
    expect(res.status).toBe(200);
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const json = (await res.json()) as { data: { csrfToken: string } };
    return { cookie, csrf: json.data.csrfToken };
  }

  it('persists multi-window metadata across full tmux kill-server + hub restart and selectively restores without duplicates', async () => {
    // 1. Boot Hub #1 with embedded local node on isolated tmux socket
    hub = await createHubServer({
      dbPath,
      adminUsername: 'admin',
      adminPassword: 'recovery-test-password-123',
      embeddedNode: {
        nodeId: 'local',
        nodeName: 'workstation',
        socketName,
        pollIntervalMs: 60_000,
        enableHookServer: true,
      },
      loginRateLimitMax: 50,
    });
    const baseUrl1 = await hub.start('127.0.0.1', 0);
    const auth1 = await loginAdmin(baseUrl1);
    const headers1 = (csrf = false, jsonBody = false) => ({
      cookie: auth1.cookie,
      ...(csrf ? { 'x-csrf-token': auth1.csrf } : {}),
      ...(jsonBody ? { 'content-type': 'application/json' } : {}),
    });

    // 2. Create 3 windows inside 1 tmux session ("dev-stack")
    await execFileAsync('tmux', [
      '-L',
      socketName,
      'new-session',
      '-d',
      '-s',
      'dev-stack',
      '-n',
      'api',
      '-c',
      dirApi,
    ]);
    await execFileAsync('tmux', [
      '-L',
      socketName,
      'new-window',
      '-d',
      '-t',
      'dev-stack',
      '-n',
      'web',
      '-c',
      dirWeb,
    ]);
    await execFileAsync('tmux', [
      '-L',
      socketName,
      'new-window',
      '-d',
      '-t',
      'dev-stack',
      '-n',
      'scratch',
      '-c',
      dirScratch,
    ]);

    await hub.localNode!.pollOnce(true);

    // Send a command through Matrix API to window "api" so command history captures it
    const sessionsRes1 = await fetch(`${baseUrl1}/api/sessions`, { headers: headers1() });
    const sessions1 = ((await sessionsRes1.json()) as { data: Array<{ id: string; cwd: string }> })
      .data;
    expect(sessions1).toHaveLength(3);

    const apiSess = sessions1.find((s) => fs.realpathSync(s.cwd) === fs.realpathSync(dirApi));
    expect(apiSess).toBeDefined();

    await fetch(`${baseUrl1}/api/sessions/${apiSess!.id}/input`, {
      method: 'POST',
      headers: headers1(true, true),
      body: JSON.stringify({
        text: 'echo API_BOOT_OK TOKEN=secret-val-999',
        submit: true,
      }),
    });

    // Verify all 3 records exist in ledger & annotate api record
    const recordsRes1 = await fetch(`${baseUrl1}/api/records`, { headers: headers1() });
    const records1 = ((await recordsRes1.json()) as { data: TerminalRecord[] }).data;
    expect(records1).toHaveLength(3);

    const apiRec = records1.find((r) => r.liveSessionId === apiSess!.id)!;
    const webRec = records1.find((r) => fs.realpathSync(r.cwd) === fs.realpathSync(dirWeb))!;
    const scratchRec = records1.find((r) => fs.realpathSync(r.cwd) === fs.realpathSync(dirScratch))!;

    expect(apiRec.gitBranch).toBe('feat/reboot-safe');
    expect(apiRec.commandHistory.some((c) => c.command.includes('API_BOOT_OK'))).toBe(true);
    expect(apiRec.commandHistory.some((c) => c.command.includes('secret-val-999'))).toBe(false);

    const patchRec = await fetch(`${baseUrl1}/api/records/${apiRec.id}`, {
      method: 'PATCH',
      headers: headers1(true, true),
      body: JSON.stringify({
        displayName: 'Core API Server',
        groupName: 'Backend Services',
        note: 'Start before web frontend',
        pinned: true,
      }),
    });
    expect(patchRec.status).toBe(200);

    // Cannot delete a live record
    const delLive = await fetch(`${baseUrl1}/api/records/${apiRec.id}`, {
      method: 'DELETE',
      headers: headers1(true),
    });
    expect(delLive.status).toBe(409);

    // 3. SIMULATE FULL MACHINE REBOOT: stop Hub, kill entire tmux server, boot Hub #2 on same DB
    await hub.stop();
    hub = null;
    await execFileAsync('tmux', ['-L', socketName, 'kill-server']);

    hub = await createHubServer({
      dbPath,
      adminUsername: 'admin',
      adminPassword: 'recovery-test-password-123',
      embeddedNode: {
        nodeId: 'local',
        nodeName: 'workstation',
        socketName,
        pollIntervalMs: 60_000,
        enableHookServer: true,
      },
      loginRateLimitMax: 50,
    });
    const baseUrl2 = await hub.start('127.0.0.1', 0);
    const auth2 = await loginAdmin(baseUrl2);
    const headers2 = (csrf = false, jsonBody = false) => ({
      cookie: auth2.cookie,
      ...(csrf ? { 'x-csrf-token': auth2.csrf } : {}),
      ...(jsonBody ? { 'content-type': 'application/json' } : {}),
    });

    // 4. Verify zero ghost live sessions and all 3 records cleanly transitioned to recoverable
    const sessionsAfterReboot = (
      (await (await fetch(`${baseUrl2}/api/sessions`, { headers: headers2() })).json()) as {
        data: unknown[];
      }
    ).data;
    expect(sessionsAfterReboot).toHaveLength(0);

    const recAfterReboot = (
      (await (
        await fetch(`${baseUrl2}/api/records?lifecycle=recoverable`, { headers: headers2() })
      ).json()) as { data: TerminalRecord[] }
    ).data;
    expect(recAfterReboot).toHaveLength(3);
    const restoredApiMeta = recAfterReboot.find((r) => r.id === apiRec.id)!;
    expect(restoredApiMeta.displayName).toBe('Core API Server');
    expect(restoredApiMeta.groupName).toBe('Backend Services');
    expect(restoredApiMeta.note).toBe('Start before web frontend');
    expect(restoredApiMeta.pinned).toBe(true);
    expect(restoredApiMeta.gitBranch).toBe('feat/reboot-safe');
    expect(restoredApiMeta.commandHistory.some((c) => c.command.includes('API_BOOT_OK'))).toBe(true);

    // 5. Selective On-Demand Batch Restore: pick ONLY api + web (skip scratch) with preserve_session
    const batchRes = await fetch(`${baseUrl2}/api/records/restore-batch`, {
      method: 'POST',
      headers: headers2(true, true),
      body: JSON.stringify({
        recordIds: [apiRec.id, webRec.id],
        tmuxStrategy: 'preserve_session',
        autoRunCommands: false,
      }),
    });
    expect(batchRes.status).toBe(201);
    const batchResults = ((await batchRes.json()) as { data: RestoreRecordResult[] }).data;
    expect(batchResults).toHaveLength(2);
    expect(batchResults.every((r) => r.ok)).toBe(true);

    // Both windows restored into the SAME tmux session ("dev-stack")!
    expect(batchResults[0]?.session?.tmuxSessionId).toBe(batchResults[1]?.session?.tmuxSessionId);
    expect(batchResults[0]?.session?.meta.windowId).not.toBe(
      batchResults[1]?.session?.meta.windowId,
    );

    // Run another poll cycle -> confirm zero duplicate records created!
    await hub.localNode!.pollOnce(true);
    const recordsAfterRestore = (
      (await (await fetch(`${baseUrl2}/api/records`, { headers: headers2() })).json()) as {
        data: TerminalRecord[];
      }
    ).data;
    expect(recordsAfterRestore).toHaveLength(3);
    expect(recordsAfterRestore.filter((r) => r.lifecycle === 'live')).toHaveLength(2);
    expect(recordsAfterRestore.filter((r) => r.lifecycle === 'recoverable')).toHaveLength(1);
    const liveApiRecord = recordsAfterRestore.find((r) => r.id === apiRec.id)!;
    expect(liveApiRecord.lifecycle).toBe('live');
    expect(liveApiRecord.displayName).toBe('Core API Server');
    expect(liveApiRecord.groupName).toBe('Backend Services');

    // 6. Archive & permanently delete the unneeded scratch record
    const archiveRes = await fetch(`${baseUrl2}/api/records/${scratchRec.id}`, {
      method: 'PATCH',
      headers: headers2(true, true),
      body: JSON.stringify({ lifecycle: 'archived' }),
    });
    expect(archiveRes.status).toBe(200);

    const deleteRes = await fetch(`${baseUrl2}/api/records/${scratchRec.id}`, {
      method: 'DELETE',
      headers: headers2(true),
    });
    expect(deleteRes.status).toBe(200);
  });
});
