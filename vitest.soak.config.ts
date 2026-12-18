import { defineConfig } from 'vitest/config';

// Long runs that look for leaks: many tasks back to back on FakeDesktop, then a look
// at memory, open handles and the journal. They take a while, so they run only on
// request: npm run test:soak. Node is started with --expose-gc so the test can force
// a collection before each memory reading.
export default defineConfig({
  test: {
    include: ['packages/*/test/soak/**/*.soak.ts'],
    environment: 'node',
    testTimeout: 180_000,
    pool: 'forks',
    fileParallelism: false,
    execArgv: ['--expose-gc'],
    // The table of figures is printed from a passing test; some reporters hide that.
    reporters: ['default'],
  },
});
