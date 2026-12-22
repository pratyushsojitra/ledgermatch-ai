import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@ledgermatch/domain': resolve(import.meta.dirname, 'packages/domain/src/index.ts'),
      '@ledgermatch/application': resolve(import.meta.dirname, 'packages/application/src/index.ts'),
      '@ledgermatch/infrastructure': resolve(import.meta.dirname, 'packages/infrastructure/src/index.ts'),
      '@ledgermatch/config': resolve(import.meta.dirname, 'packages/config/src/index.ts'),
    },
  },
  test: {
    include: ['tests/integration/**/*.integration.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
