// The first-run guide, in the real app (brief sections 9.7 and 16.7, acceptance 27).
// Each test starts Bungee with an empty data folder of its own, so it sees the
// guide as a new person would, and quits it afterwards.

import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Electron from 'electron';
import type { Page } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';
import { Bungee, ENABLED, filesUnder, paste, projectHelpers, readSettings, shot, tabTo, waitFor } from './harness';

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

describe.skipIf(!ENABLED)('first-run guide, in Bungee itself', () => {
  const helpersBefore = projectHelpers();

  afterAll(() => {
    for (const d of homes) {
      rmSync(d, { recursive: true, force: true });
      rmSync(`${d} Playground`, { recursive: true, force: true });
    }
    if (shotFailures.length) console.warn(`Screenshots that could not be taken:\n${shotFailures.join('\n')}`);
  });

  it('completes on the local path using only the keyboard, with nothing leaving this computer, and shows once', async (ctx) => {
    const home = freshHome();
    let model: string;
    const b = await Bungee.launch(home);
    try {
      await b.theme('light');
      const page = await b.window('/onboarding/');
      await onStep(page, 0);
      await shot(page, 'light-0-welcome', shotFailures);
      expect(await page.textContent('#next')).toBe('Get started');
      await next(page);

      await onStep(page, 1);
      await tabTo(page, '.brain[data-brain="local"]');
      await page.keyboard.press('Space');
      const state = await waitFor('the local model check', async () => {
        for (const id of ['local-pick', 'local-get', 'local-missing']) if (await page.isVisible(`#${id}`)) return id;
        return null;
      });
      // What shows depends on this computer's Ollama; the guide's other states are covered in the browser preview.
      if (state !== 'local-pick') ctx.skip(`Ollama here has no model that can see pictures (${state}).`);
      model = await page.inputValue('#local-model');
      expect(model).toMatch(/^qwen3-vl:/);
      await shot(page, 'light-1-local', shotFailures);
      await next(page);

      await onStep(page, 2);
      const ax = await waitFor('the Accessibility state', async () => {
        if (await page.isVisible('#perm-none')) return 'none';
        const t = (await page.textContent('#perm-ax'))?.trim();
        return t && t !== 'Checking' ? t : null;
      });
      console.log(`Accessibility, as the guide shows it for this Electron: ${ax}`);
      expect(['On', 'Off', 'Unknown']).toContain(ax);
      await shot(page, `light-2-permissions-${ax.toLowerCase()}`, shotFailures);
      await next(page);
      if (ax !== 'On') {
        // Not granted: one plain warning, and the person can still go on.
        await waitFor('the warning', async () => /can’t click or type until Accessibility is on/.test((await page.textContent('#nav-msg')) ?? ''));
        expect(await page.isVisible('section.step[data-step="2"]')).toBe(true);
        await shot(page, 'light-2-not-granted-warning', shotFailures);
        await next(page);
      }

      await onStep(page, 3);
      await shot(page, 'light-3-playground', shotFailures);
      await next(page);
      await onStep(page, 4);
      expect(await page.textContent('#summary')).toContain(`Brain: ${model} · Ollama on this computer.`);
      expect(await page.textContent('#next')).toBe('Finish');
      await shot(page, 'light-4-first-task', shotFailures);

      const s = await b.status();
      expect(s.model).toMatchObject({ label: `${model} · Ollama on this computer`, where: 'this-computer', problem: null });
      // Outbound connections from the main and engine processes go through the guard; pages can only load Bungee's own.
      expect(s.networkGuard).not.toBeNull();
      expect(s.networkGuard?.refused).toEqual([]);
      expect(s.networkGuard?.allowedHere).toContain('http://127.0.0.1:11434');

      await tabTo(page, '#next');
      await enterAndClose(page);
      expect(readSettings(home)).toMatchObject({ onboarded: true, model: { kind: 'ollama', model } });
    } finally {
      await b.close();
    }
    expect(projectHelpers()).toEqual(helpersBefore);

    const again = await Bungee.launch(home);
    try {
      await again.status();
      await new Promise((r) => setTimeout(r, 1500));
      expect(again.hasWindow('/onboarding/')).toBe(false);
    } finally {
      await again.close();
    }
  });

  it('takes a pasted key, keeps it off the disk when asked, and sends it nowhere', async () => {
    const home = freshHome();
    const key = `sk-test-FAKE-${randomBytes(16).toString('hex')}`;
    const b = await Bungee.launch(home);
    try {
      await b.theme('dark');
      const page = await b.window('/onboarding/');
      await onStep(page, 0);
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
      await onStep(page, 1);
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
      await onStep(page, 2);
      await shot(page, 'dark-2-permissions', shotFailures);

      await tabTo(page, '#skip', true);
      await enterAndClose(page);
      expect(readSettings(home)).toMatchObject({ onboarded: true, model: { kind: 'openai', model: 'gpt-6-luna' } });
    } finally {
      await b.close();
    }
    for (const f of filesUnder(home)) expect(readFileSync(f).includes(key), f).toBe(false);
    expect(projectHelpers()).toEqual(helpersBefore);
  });
});
