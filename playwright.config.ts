import fs from 'node:fs';
import { defineConfig } from '@playwright/test';

const hasSystemChrome =
  process.platform === 'darwin' &&
  fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');

export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  retries: 0,
  use: {
    headless: true,
    viewport: { width: 1440, height: 900 },
    ...(hasSystemChrome ? { channel: 'chrome' } : {}),
  },
});
