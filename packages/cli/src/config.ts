import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const HubConfigSchema = z.object({
  dataDir: z.string().min(1),
  host: z.string().default('127.0.0.1'),
  port: z.number().int().min(1).max(65535).default(7777),
  adminUsername: z.string().default('admin'),
  secureCookies: z.boolean().default(false),
  allowedOrigins: z.array(z.string()).default([]),
});

export type HubConfig = z.infer<typeof HubConfigSchema>;

export function getDefaultDataDir(): string {
  return process.env['AGENT_HUB_DATA_DIR'] ?? path.join(os.homedir(), '.agent-hub');
}

export function getConfigPath(dataDir: string): string {
  return path.join(dataDir, 'config.json');
}

export function loadHubConfig(dataDir = getDefaultDataDir()): HubConfig {
  const configPath = getConfigPath(dataDir);
  if (!fs.existsSync(configPath)) {
    return HubConfigSchema.parse({ dataDir });
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as unknown;
  return HubConfigSchema.parse({ dataDir, ...(typeof raw === 'object' && raw ? raw : {}) });
}

export function saveHubConfig(config: HubConfig): void {
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const configPath = getConfigPath(config.dataDir);
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}
