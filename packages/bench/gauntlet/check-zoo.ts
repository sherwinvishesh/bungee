// Runs every judge control of the scenes that are pages. An Electron scene is the same page in
// another window, so its judge is proved here too. `node scripts/gauntlet.mjs controls [ids] [--seeds n]`

import { chromium } from 'playwright-core';
import { throwawayBrowser } from './browser';
import { ZOO } from './zoo';
import { control } from './zoo/controls';
import { ZooServer } from './zoo/server';

export async function checkZoo(ids: string[], seeds: number, say: (s: string) => void): Promise<boolean> {
  const zoo = await ZooServer.start();
  const browser = await chromium.launch({ executablePath: throwawayBrowser() });
  let bad = 0;
  let ran = 0;
  try {
    for (const t of ZOO.filter((x) => (x.world === 'web' || x.world === 'electron') && (ids.length === 0 || ids.includes(x.id)))) {
      for (let seed = 1; seed <= seeds; seed++) {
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
    }
  } finally {
    await browser.close();
    await zoo.close();
  }
  say(`${ran - bad} of ${ran} controls pass.`);
  return bad === 0;
}
