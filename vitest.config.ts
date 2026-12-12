import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@agent-hub/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@agent-hub/node': path.resolve(__dirname, 'packages/node/src/index.ts'),
      '@agent-hub/hub': path.resolve(__dirname, 'packages/hub/src/index.ts'),
    },
  },
  test: {
    globals: false,
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'packages/*/src/**/*.test.tsx'],
    testTimeout: 15_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      include: ['packages/shared/src/**/*.ts', 'packages/node/src/**/*.ts', 'packages/hub/src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/index.ts', '**/types.ts'],
    },
  },
});
