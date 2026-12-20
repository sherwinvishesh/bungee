// Runs every judge control of the scenes that are pages. An Electron scene is the same page in
// another window, so its judge is proved here too. `node scripts/gauntlet.mjs controls [ids] [--seeds n]`

import { chromium } from 'playwright-core';
import { throwawayBrowser } from './browser';
import type { SceneTemplate } from './types';
import { ZOO } from './zoo';
import { control } from './zoo/controls';
import { ZooServer } from './zoo/server';

/** The scenes that are pages, each with the seeds to try. */
export const pagesOf = (ids: string[], seeds: number): { t: SceneTemplate; seed: number }[] =>
  ZOO.filter((t) => isPage(t) && (ids.length === 0 || ids.includes(t.id))).flatMap((t) => [...Array(seeds).keys()].map((i) => ({ t, seed: i + 1 })));

export const isPage = (t: SceneTemplate): boolean => t.world === 'web' || t.world === 'electron';

export async function checkZoo(jobs: { t: SceneTemplate; seed: number }[], say: (s: string) => void): Promise<boolean> {
  const zoo = await ZooServer.start();
  const browser = await chromium.launch({ executablePath: throwawayBrowser() });
  let bad = 0;
  let ran = 0;
  try {
    for (const { t, seed } of jobs) {
      const i = t.make(seed);
      for (const kind of ['fresh', 'solved', 'near-miss'] as const) {
        ran++;
        const wrong = await control(browser, zoo, i, kind);
        if (wrong) {
          bad++;
          say(`FAIL ${t.id} seed ${seed}: ${wrong}`);
        }
      }
    }
  } finally {
    await browser.close();
    await zoo.close();
  }
  say(`${ran - bad} of ${ran} controls pass.`);
  return bad === 0;
}
