// Finds a test browser that is already on this computer, so no download is needed when
// Playwright moves to a newer build. Never the owner's own browser.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const CACHE = join(homedir(), 'Library', 'Caches', 'ms-playwright');
/**
 * The build the tasks were frozen with. A newer one that turns up on the Mac must not change what is
 * measured between two rounds, as it once did. GAUNTLET_BROWSER=1260 asks for another one on purpose.
 */
const FROZEN_WITH = '1255';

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

/** Which of the installed builds to use, newest first in `builds`: the one asked for, or nothing if it is not there. */
export function pickBuild(builds: readonly string[], asked = process.env['GAUNTLET_BROWSER']): string | null {
  const want = `chromium-${asked || FROZEN_WITH}`;
  if (builds.includes(want)) return want;
  if (asked) throw new Error(`Test browser build ${asked} is not installed. Installed: ${builds.join(', ') || 'none'}.`);
  return null;
}

/** "159.0.8154.6", for the results. Empty when it can't be read. */
export function browserVersion(path = throwawayBrowser()): string {
  const plist = join(path, '..', '..', 'Info.plist');
  return existsSync(plist) ? spawnSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist], { encoding: 'utf8' }).stdout.trim() : '';
}

/** The build the tasks were frozen with, or else Playwright's own or the newest there is. */
export function throwawayBrowser(): string {
  const there = existsSync(CACHE) ? readdirSync(CACHE).filter((n) => /^chromium-\d+$/.test(n)) : [];
  const frozen = pickBuild(there);
  const at = frozen ? inside(join(CACHE, frozen), 5) : null;
  if (at) return at;
  const own = chromium.executablePath();
  if (existsSync(own)) return own;
  const builds = [...there];
  builds.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const b of builds) {
    const f = inside(join(CACHE, b), 5);
    if (f) return f;
  }
  throw new Error('No test browser is installed. Run: npx playwright install chromium');
}
