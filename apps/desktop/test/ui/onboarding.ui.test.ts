// The set-up guide, in the real app.
// Each test starts Bungee with an empty data folder of its own, so it sees the
// guide as a new person would, and quits it afterwards.

import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Electron from 'electron';
import type { Page } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';
import { leaveSetupMark } from '@bungee/core';
import { Bungee, ENABLED, filesUnder, paste, projectHelpers, readSettings, shot, tabTo, waitFor } from './harness';

const [HELLO, SWITCHES, BRAIN, VOICE, PRACTISE] = [0, 1, 2, 3, 4];
const shotFailures: string[] = [];
const homes: string[] = [];

function freshHome(): string {
  const d = mkdtempSync(join(tmpdir(), 'bungee-ui-'));
  homes.push(d);
  return d;
}

const onStep = (page: Page, n: number) => waitFor(`step ${n + 1}`, () => page.isVisible(`section.step[data-step="${n}"]`));

/** Presses Enter on a button that closes the window; the page going away mid-press is the expected end. */
async function enterAndClose(page: Page): Promise<void> {
  await Promise.all([page.waitForEvent('close', { timeout: 10_000 }), page.keyboard.press('Enter').catch((e: unknown) => {
    if (!page.isClosed()) throw e;
  })]);
}

/** Presses the footer button with the keyboard. */
async function next(page: Page): Promise<void> {
  await tabTo(page, '#next');
  await page.keyboard.press('Enter');
}

describe.skipIf(!ENABLED)('the set-up guide, in Bungee itself', () => {
  const helpersBefore = projectHelpers();

  afterAll(() => {
    for (const d of homes) {
      rmSync(d, { recursive: true, force: true });
      rmSync(`${d} Playground`, { recursive: true, force: true });
    }
    if (shotFailures.length) console.warn(`Screenshots that could not be taken:\n${shotFailures.join('\n')}`);
  });

  const setPrompts = { BUNGEE_TEST_PERMISSIONS: 'granted' };

  it('does not let anyone past the switches while Accessibility is off, and comes back the next time', async () => {
    const home = freshHome();
    for (const round of [1, 2]) {
      const b = await Bungee.launch(home, { guide: true });
      try {
        const page = await b.window('/onboarding/');
        await onStep(page, HELLO);
        expect(await page.textContent('#next')).toBe(round === 1 ? 'Start' : 'Carry on');
        await shot(page, `guide-hello-${round}`, shotFailures);
        await next(page);
        await onStep(page, SWITCHES);
        await waitFor('the button to wait for the switch', () => page.isDisabled('#next'));
        expect(await page.textContent('#nav-msg')).toBe('Waiting for Accessibility.');
        expect(await page.isVisible('#open-sr')).toBe(false);
        await shot(page, 'guide-switches', shotFailures);
        // Putting it off closes the guide and leaves it unfinished.
        await tabTo(page, '#later', true);
        await enterAndClose(page);
        await waitFor('the step to be kept', () => (readSettings(home) as { guideAt?: number }).guideAt === SWITCHES);
        expect(readSettings(home)).toMatchObject({ onboarded: false });
      } finally {
        await b.close();
      }
    }
    expect(projectHelpers()).toEqual(helpersBefore);
  });

  it('is only the switches for a new build of a Bungee that was set up, and the whole guide after a new install', async () => {
    const home = freshHome();
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ version: 1, onboarded: true }));
    const build = await Bungee.launch(home, { guide: true });
    try {
      const page = await build.window('/onboarding/');
      await onStep(page, SWITCHES);
      expect(await page.textContent('#h1')).toBe('Bungee needs its switches again');
    } finally {
      await build.close();
    }
    leaveSetupMark(home);
    const install = await Bungee.launch(home, { guide: true });
    try {
      await onStep(await install.window('/onboarding/'), HELLO);
      await waitFor('it to count as not set up', () => (readSettings(home) as { onboarded?: boolean }).onboarded === false);
    } finally {
      await install.close();
    }
    // Set up, with its switches on: nothing opens.
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ version: 1, onboarded: true }));
    const ready = await Bungee.launch(home, { guide: true, testEnv: setPrompts });
    try {
      await ready.status();
      await new Promise((r) => setTimeout(r, 1500));
      expect(ready.hasWindow('/onboarding/')).toBe(false);
    } finally {
      await ready.close();
    }
  });

  it('opens the practice app at the right place for each job, and says plainly when a job could not be done', async () => {
    const home = freshHome();
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ version: 1, onboarded: false, guideAt: PRACTISE }));
    const b = await Bungee.launch(home, { guide: true, testEnv: setPrompts });
    try {
      const page = await b.window('/onboarding/');
      await onStep(page, HELLO);
      await waitFor('the switches to be read', () => page.evaluate(() => document.querySelector('.plan li')!.classList.contains('done')));
      await next(page);
      await onStep(page, PRACTISE);
      // Practice is offered, never required.
      expect(await page.textContent('#next')).toBe('Skip practice');
      expect(await page.isDisabled('#next')).toBe(false);
      expect(await page.isDisabled('[data-do="job"]')).toBe(true);
      await page.click('[data-do="press"]');
      // This Electron may not touch other apps, so the job itself fails. What it says, and where it was tried, are what is checked.
      const said = await waitFor('the job to end', async () => { const t = (await page.textContent('.job[data-job="press"] .job-say')) ?? ''; return /Press the button to try again/.test(t) ? t : null; }, 25_000);
      console.log(`What the guide says when a practice job can't run: ${said}`);
      expect(readFileSync(join(`${home} Playground`, 'state.jsonl'), 'utf8')).toMatch(/"scene":"grid"/);
      expect(await page.isDisabled('[data-do="press"]')).toBe(false);
      await shot(page, 'guide-practice', shotFailures);
    } finally {
      await b.close();
    }
  });

  it('takes a pasted key, keeps it off the disk when asked, and sends it nowhere', async () => {
    const home = freshHome();
    const key = `sk-test-FAKE-${randomBytes(16).toString('hex')}`;
    const b = await Bungee.launch(home, { guide: true, testEnv: setPrompts });
    try {
      await b.theme('dark');
      const page = await b.window('/onboarding/');
      await onStep(page, HELLO);
      await shot(page, 'dark-0-welcome', shotFailures);

      // ⌘V needs an Edit menu; the default one would also bring reload and developer tools.
      const roles = await b.app.evaluate(({ Menu }: typeof Electron) => {
        const all: string[] = [];
        const walk = (items: Electron.MenuItem[]) => {
          for (const i of items) {
            if (i.role) all.push(String(i.role).toLowerCase());
            if (i.submenu) walk(i.submenu.items);
          }
        };
        walk(Menu.getApplicationMenu()?.items ?? []);
        return all;
      });
      expect(roles).toEqual(expect.arrayContaining(['paste', 'copy', 'cut', 'selectall', 'undo']));
      expect(roles).not.toContain('reload');
      expect(roles).not.toContain('toggledevtools');

      await next(page);
      await onStep(page, SWITCHES);
      await waitFor('the switches to be read', async () => !(await page.isDisabled('#next')));
      await next(page);
      await onStep(page, BRAIN);
      await tabTo(page, '.brain[data-brain="local"]');
      await page.keyboard.press('ArrowRight');
      await waitFor('the key panel', () => page.isVisible('#panel-key'));
      expect(await page.getAttribute('.brain[data-brain="key"]', 'aria-checked')).toBe('true');

      await tabTo(page, '#key-session');
      await page.keyboard.press('Space');
      expect(await page.isChecked('#key-session')).toBe(true);
      await tabTo(page, '#key-input', true);
      expect(await page.isDisabled('#key-save')).toBe(true);

      const how = await paste(b, page, `  ${key}  `);
      console.log(`The key went in by: ${how === 'pasted' ? 'a real paste from the clipboard' : 'typing, because the clipboard held something that could not be put back'}`);
      await waitFor('Save to turn on', async () => !(await page.isDisabled('#key-save')));
      await shot(page, 'dark-1-key-pasted', shotFailures);
      await page.keyboard.press('Enter');

      const msg = await waitFor('the key to be taken', async () => {
        const t = (await page.textContent('#key-msg')) ?? '';
        return t.includes('Bungee will use') ? t : null;
      });
      expect(msg).toContain('Key kept until Bungee quits.');
      expect(msg).toContain('gpt-6-luna');
      // The check request was the only way out, and the test's guard blocked it, so setup
      // must not claim the key works.
      expect(msg).toContain('couldn’t check the key just now');
      expect(msg).not.toContain('It works');
      expect(await page.inputValue('#key-input')).toBe('');
      expect(await page.textContent('#key-help')).toBe('A key for OpenAI is kept until Bungee quits. Paste a new one to replace it, or continue.');
      await shot(page, 'dark-1-key-saved', shotFailures);

      const s = await b.status();
      expect(s.model).toMatchObject({ label: 'gpt-6-luna · OpenAI', where: 'cloud', problem: null });
      // The key may go to its own provider and nowhere else.
      expect(s.networkGuard?.refused).toEqual(['api.openai.com:443']);

      await next(page);
      await onStep(page, VOICE);
      await waitFor('the voice step to wait', () => page.isDisabled('#next'));
      await shot(page, 'dark-3-voice', shotFailures);
      await tabTo(page, '#v-skip', true);
      await page.keyboard.press('Enter');
      await waitFor('typing instead to count', async () => !(await page.isDisabled('#next')));

      await tabTo(page, '#later', true);
      await enterAndClose(page);
      expect(readSettings(home)).toMatchObject({ onboarded: false, guideAt: VOICE, model: { kind: 'openai', model: 'gpt-6-luna' } });
    } finally {
      await b.close();
    }
    for (const f of filesUnder(home)) expect(readFileSync(f).includes(key), f).toBe(false);
    expect(projectHelpers()).toEqual(helpersBefore);
  });
});
