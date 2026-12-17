import { defineConfig } from 'vitest/config';

// Bungee's own windows, driven through Playwright's Electron support. They open
// on screen but act on nothing outside Bungee. One file at a time, only with BUNGEE_UI=1.
export default defineConfig({
  test: {
    include: ['apps/*/test/ui/**/*.ui.test.ts'],
    environment: 'node',
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
