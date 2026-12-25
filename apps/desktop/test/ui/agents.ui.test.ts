// Settings › Coding agents, in the real app: each Copy button copies that agent's command.
// The copy is caught inside the page, so the person's own clipboard is never touched.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_IDS } from '../../../../packages/cli/src/agents';
import { parseArgs } from '../../../../packages/cli/src/args';
import { Bungee, ENABLED, shot, waitFor } from './harness';

const shotFailures: string[] = [];

describe.skipIf(!ENABLED)('Settings, coding agents', () => {
  let work = '';
  let home = '';

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'bungee-ui-agents-'));
    home = join(work, 'home');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ version: 1, onboarded: true }));
  });

  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
    rmSync(`${home} Playground`, { recursive: true, force: true });
    if (shotFailures.length) console.warn(`Screenshots that could not be taken:\n${shotFailures.join('\n')}`);
  });

  it('copies a command the command line understands, for every agent it can connect', async () => {
    const b = await Bungee.launch(home, { args: ['--show-bar'] });
    try {
      await b.theme('dark');
      const bar = await b.window('/bar/');
      await bar.click('#pill-main');
      await bar.click('#prefs');
      const st = await b.window('/settings/');
      await st.click('.rail-link[data-for="agents"]');
      await st.evaluate(() => {
        const w = window as unknown as { copied: string[] };
        w.copied = [];
        document.addEventListener('copy', (e) => {
          w.copied.push(String(getSelection()));
          e.preventDefault();
        });
      });
      expect(await st.locator('#agents [data-copy]').count()).toBe(AGENT_IDS.length);
      for (const id of AGENT_IDS) {
        await st.click(`[data-copy="cmd-${id}"]`);
        await waitFor('word that it was copied', async () => (await st.textContent('#agents-msg'))?.startsWith('Copied.'));
        const copied = await st.evaluate(() => (window as unknown as { copied: string[] }).copied.at(-1));
        expect(copied).toBe(`npx bungee-irci connect ${id}`);
        expect(parseArgs(copied!.split(' ').slice(2)).command).toEqual({ cmd: 'connect', agent: id, preview: false });
      }
      await shot(st, 'settings-agents', shotFailures);
    } finally {
      await b.close();
    }
  });
});
