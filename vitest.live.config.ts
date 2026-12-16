import { defineConfig } from 'vitest/config';

// Tests against real model APIs. They cost money and need keys, so they run
// only on request: npm run test:live. Keys come from the environment.
export default defineConfig({
  test: {
    include: ['packages/*/test/live/**/*.live.ts'],
    environment: 'node',
    testTimeout: 90_000,
    pool: 'forks',
    fileParallelism: false,
  },
});
