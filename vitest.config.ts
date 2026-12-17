import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'references/**', 'apps/*/test/e2e/**', 'apps/*/test/ui/**'],
    environment: 'node',
    testTimeout: 15_000,
    pool: 'forks',
  },
});
