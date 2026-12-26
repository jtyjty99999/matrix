#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHubServer, HubDatabase, HubEventBus, NodeRegistry } from '@agent-hub/hub';
import { NodeRuntime, WsNodeClient, type BackendMode } from '@agent-hub/node';
import { toErrorMessage } from '@agent-hub/shared';
import { getDefaultDataDir, loadHubConfig, saveHubConfig } from './config.js';

function writeOut(line: string): void {
  process.stdout.write(`${line}\n`);
}

function writeErr(line: string): void {
  process.stderr.write(`${line}\n`);
}

function parseFlags(args: readonly string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || !arg.startsWith('--')) {
      continue;
    }
    const stripped = arg.slice(2);
    const eqIdx = stripped.indexOf('=');
    if (eqIdx >= 0) {
      flags[stripped.slice(0, eqIdx)] = stripped.slice(eqIdx + 1);
      continue;
    }
    const next = args[i + 1];
    if (next && !next.startsWith('--')) {
      flags[stripped] = next;
      i += 1;
    } else {
      flags[stripped] = true;
    }
  }
  return flags;
}

function findWebDistDir(): string | undefined {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../../web/dist'),
    path.resolve(process.cwd(), 'packages/web/dist'),
  ];
  return candidates.find((p) => fs.existsSync(path.join(p, 'index.html')));
}

function parseBackendMode(raw: unknown): BackendMode {
  const val =
    typeof raw === 'string'
      ? raw.trim().toLowerCase()
      : (process.env['AGENT_HUB_BACKEND'] ?? 'auto').trim().toLowerCase();
  if (val === 'tmux' || val === 'rex' || val === 'auto' || val === 'all') {
    return val;
  }
  throw new Error(`Invalid --backend "${val}". Expected one of: auto, tmux, rex, all`);
}

function printHelp(): void {
  writeOut(
    [
      'Agent Hub — Multi-Machine Coding Agent Session Manager',
      '',
      'Usage:',
      '  agent-hub init [--username admin] [--password <pass>] [--data-dir <dir>]',
      '  agent-hub hub start [--host 127.0.0.1] [--port 7777] [--backend auto|tmux|rex|all] [--rex-server <endpoint>] [--no-local-node] [--secure-cookies]',
      '  agent-hub node pair --name <node-name> [--data-dir <dir>]',
      '  agent-hub node start --hub <wss://host/ws/node> --node-id <id> --token <token> [--name <name>] [--backend auto|tmux|rex|all] [--rex-server <endpoint>] [--codex-home <dir>]',
      '  agent-hub hook codex   (reads Codex hook JSON from stdin and forwards to the local Node hook receiver)',
    ].join('\n'),
  );
}

async function runInit(flags: Record<string, string | boolean>): Promise<void> {
  const dataDir = typeof flags['data-dir'] === 'string' ? flags['data-dir'] : getDefaultDataDir();
  const username = typeof flags['username'] === 'string' ? flags['username'] : 'admin';
  const password =
    typeof flags['password'] === 'string'
      ? flags['password']
      : process.env['AGENT_HUB_ADMIN_PASSWORD'] ?? crypto.randomBytes(12).toString('base64url');

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const dbPath = path.join(dataDir, 'hub.sqlite');
  const hub = await createHubServer({
    dbPath,
    adminUsername: username,
    adminPassword: password,
  });
  await hub.stop();

  const existing = loadHubConfig(dataDir);
  saveHubConfig({ ...existing, dataDir, adminUsername: username });

  writeOut(`Initialized Agent Hub in ${dataDir}`);
  writeOut(`Admin username: ${username}`);
  if (typeof flags['password'] !== 'string' && !process.env['AGENT_HUB_ADMIN_PASSWORD']) {
    writeOut(`Generated admin password (save this now): ${password}`);
  }
}

async function runHubStart(flags: Record<string, string | boolean>): Promise<void> {
  const dataDir = typeof flags['data-dir'] === 'string' ? flags['data-dir'] : getDefaultDataDir();
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const config = loadHubConfig(dataDir);
  const host =
    typeof flags['host'] === 'string'
      ? flags['host']
      : (process.env['AGENT_HUB_HOST'] ?? config.host);
  const port =
    typeof flags['port'] === 'string'
      ? Number.parseInt(flags['port'], 10)
      : process.env['AGENT_HUB_PORT']
        ? Number.parseInt(process.env['AGENT_HUB_PORT'], 10)
        : config.port;
  const withLocalNode = flags['no-local-node'] !== true;
  const secureCookies =
    flags['secure-cookies'] === true ||
    process.env['AGENT_HUB_SECURE_COOKIES'] === 'true' ||
    config.secureCookies;
  const allowedOriginsRaw = process.env['AGENT_HUB_ALLOWED_ORIGINS'];
  const allowedOrigins = allowedOriginsRaw
    ? allowedOriginsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : config.allowedOrigins;

  const dbPath = path.join(dataDir, 'hub.sqlite');
  const bootstrapUser = process.env['AGENT_HUB_ADMIN_USER'];
  const bootstrapPass = process.env['AGENT_HUB_ADMIN_PASSWORD'];
  const backend = parseBackendMode(flags['backend']);
  const socketName = typeof flags['tmux-socket'] === 'string' ? flags['tmux-socket'] : undefined;
  const rexServer =
    typeof flags['rex-server'] === 'string' ? flags['rex-server'] : process.env['REX_SERVER'];
  const rexBin = typeof flags['rex-bin'] === 'string' ? flags['rex-bin'] : undefined;

  const hub = await createHubServer({
    dbPath,
    adminUsername: bootstrapUser,
    adminPassword: bootstrapPass,
    secureCookies,
    allowedOrigins,
    webDistDir: findWebDistDir(),
    embeddedNode: withLocalNode
      ? {
          nodeId: 'local',
          nodeName: os.hostname(),
          hubUrl: `http://${host}:${port}`,
          backend,
          socketName,
          rexServer,
          rexBin,
        }
      : undefined,
    logger: flags['verbose'] === true,
  });

  if (hub.db.countUsers() === 0) {
    const generated = crypto.randomBytes(12).toString('base64url');
    await hub.auth.ensureAdminUser('admin', generated);
    writeOut(`No admin user existed. Created user "admin" with password: ${generated}`);
  }

  const address = await hub.start(host, port);
  writeOut(
    `Agent Hub listening at ${address} (localNode=${withLocalNode ? backend : 'disabled'})`,
  );

  const shutdown = async (): Promise<void> => {
    writeOut('Shutting down Agent Hub...');
    await hub.stop();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

function runNodePair(flags: Record<string, string | boolean>): void {
  const dataDir = typeof flags['data-dir'] === 'string' ? flags['data-dir'] : getDefaultDataDir();
  const name = typeof flags['name'] === 'string' ? flags['name'] : '';
  if (!name) {
    throw new Error('Missing required --name <node-name>');
  }
  const dbPath = path.join(dataDir, 'hub.sqlite');
  const db = new HubDatabase(dbPath);
  try {
    const registry = new NodeRegistry(db, new HubEventBus(db));
    const { node, token } = registry.createRemoteNodePairing(name);
    writeOut(`Paired remote node "${node.name}"`);
    writeOut(`  Node ID: ${node.id}`);
    writeOut(`  Token:   ${token}`);
    writeOut('');
    writeOut('Start the remote daemon with:');
    writeOut(
      `  agent-hub node start --hub wss://<your-hub-domain>/ws/node --node-id ${node.id} --token ${token}`,
    );
  } finally {
    db.close();
  }
}

async function runNodeStart(flags: Record<string, string | boolean>): Promise<void> {
  const hubWsUrl =
    typeof flags['hub'] === 'string' ? flags['hub'] : (process.env['AGENT_HUB_WS_URL'] ?? '');
  const nodeId =
    typeof flags['node-id'] === 'string' ? flags['node-id'] : (process.env['AGENT_NODE_ID'] ?? '');
  const token =
    typeof flags['token'] === 'string' ? flags['token'] : (process.env['AGENT_NODE_TOKEN'] ?? '');
  const name = typeof flags['name'] === 'string' ? flags['name'] : os.hostname();
  const backend = parseBackendMode(flags['backend']);
  const socketName = typeof flags['tmux-socket'] === 'string' ? flags['tmux-socket'] : undefined;
  const rexServer =
    typeof flags['rex-server'] === 'string' ? flags['rex-server'] : process.env['REX_SERVER'];
  const rexBin = typeof flags['rex-bin'] === 'string' ? flags['rex-bin'] : undefined;
  const codexHome = typeof flags['codex-home'] === 'string' ? flags['codex-home'] : undefined;
  const browseRootRaw =
    typeof flags['browse-root'] === 'string'
      ? flags['browse-root']
      : process.env['AGENT_NODE_BROWSE_ROOTS'];
  const browseRoots = browseRootRaw
    ? browseRootRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  if (!hubWsUrl || !nodeId || !token) {
    throw new Error('Required: --hub <ws(s)://.../ws/node> --node-id <id> --token <token>');
  }

  const runtime = new NodeRuntime({
    nodeId,
    nodeName: name,
    hubUrl: hubWsUrl,
    backend,
    socketName,
    rexServer,
    rexBin,
    codexHome,
    browseRoots,
  });
  const client = new WsNodeClient({
    hubWsUrl,
    nodeId,
    token,
    runtime,
    onConnected: () => {
      writeOut(`[agent-node:${nodeId}] connected to Hub`);
    },
    onDisconnected: (reason) => {
      writeOut(`[agent-node:${nodeId}] disconnected (${reason}), reconnecting...`);
    },
  });

  await runtime.start();
  client.start();
  writeOut(`Agent Node "${name}" (${nodeId}) connecting to ${hubWsUrl}`);

  const shutdown = async (): Promise<void> => {
    writeOut('Shutting down Agent Node...');
    client.stop();
    await runtime.stop();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

async function readStdinLimited(maxBytes = 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer | string>) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.length;
    if (total > maxBytes) {
      break;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function runHookCodex(): Promise<void> {
  const url = process.env['AGENT_HUB_CODEX_HOOK_URL'];
  const secret = process.env['AGENT_HUB_HOOK_SECRET'];
  if (!url || !secret) {
    return;
  }
  const body = await readStdinLimited();
  if (!body.trim()) {
    return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-agent-hook-secret': secret,
      },
      body,
      signal: controller.signal,
    });
  } catch {
    // Never block the Codex TUI on Matrix hook forwarding failures
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const [, , cmd, subcmd, ...rest] = process.argv;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }

  if (cmd === 'init') {
    await runInit(parseFlags([subcmd ?? '', ...rest].filter(Boolean)));
    return;
  }
  if (cmd === 'hub' && subcmd === 'start') {
    await runHubStart(parseFlags(rest));
    return;
  }
  if (cmd === 'node' && subcmd === 'pair') {
    runNodePair(parseFlags(rest));
    return;
  }
  if (cmd === 'node' && subcmd === 'start') {
    await runNodeStart(parseFlags(rest));
    return;
  }
  if (cmd === 'hook' && subcmd === 'codex') {
    await runHookCodex();
    return;
  }

  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  writeErr(`Error: ${toErrorMessage(err)}`);
  process.exit(1);
});
