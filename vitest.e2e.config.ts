import { defineConfig } from 'vitest/config';

// Real desktop tests: one file at a time, never in parallel, and only with BUNGEE_E2E=1.
export default defineConfig({
  test: {
    include: ['apps/*/test/e2e/**/*.e2e.test.ts'],
    environment: 'node',
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
