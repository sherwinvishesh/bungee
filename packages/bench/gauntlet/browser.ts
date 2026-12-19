// Finds a test browser that is already on this computer, so no download is needed when
// Playwright moves to a newer build. Never the owner's own browser.

import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const CACHE = join(homedir(), 'Library', 'Caches', 'ms-playwright');

function inside(dir: string, depth: number): string | null {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isFile() && /^(Google Chrome for Testing|Chromium)$/.test(e.name) && p.includes('/Contents/MacOS/')) return p;
    if (e.isDirectory() && depth > 0 && !/Frameworks|Resources/.test(e.name)) {
      const f = inside(p, depth - 1);
      if (f) return f;
    }
  }
  return null;
}

/** The newest full test browser, or Playwright's own answer when it is installed. */
export function throwawayBrowser(): string {
  const own = chromium.executablePath();
  if (existsSync(own)) return own;
  const builds = existsSync(CACHE) ? readdirSync(CACHE).filter((n) => /^chromium-\d+$/.test(n)) : [];
  builds.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const b of builds) {
    const f = inside(join(CACHE, b), 5);
    if (f) return f;
  }
  throw new Error('No test browser is installed. Run: npx playwright install chromium');
}
