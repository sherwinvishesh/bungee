// Changing the bar's shortcut in Settings, in the real app (brief section 9.7:
// "shortcuts (rebindable, with a clear message if one is taken)").
//
// Keys are pressed with Playwright, which delivers them to the Settings page
// only; nothing reaches the rest of the system. Whether a shortcut is registered
// is read from Electron's own globalShortcut in the main process.
//
// Limit: macOS accepts a second app's claim on the same keys without an error
// (measured with two processes calling RegisterEventHotKey), so no app can learn
// that another app holds a shortcut. The "taken" case here is a shortcut the
// system refuses to Bungee: one already registered in the same process.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type * as Electron from 'electron';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Bungee, ENABLED, readSettings, shot, waitFor } from './harness';

const DEFAULT = 'CommandOrControl+Shift+Space';
const MINE = 'Command+Control+Alt+J';
const HELD = 'Command+Control+Alt+H';
const shotFailures: string[] = [];

const registered = (b: Bungee, acc: string) => b.app.evaluate(({ globalShortcut }: typeof Electron, a: string) => globalShortcut.isRegistered(a), acc);
const text = async (p: Page, sel: string) => (await p.textContent(sel))?.trim() ?? '';
const listening = (p: Page) => p.evaluate(() => document.getElementById('shortcut')?.classList.contains('listening') ?? false);

describe.skipIf(!ENABLED)('changing the shortcut, in Bungee itself', () => {
  let work = '';
  let home = '';

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'bungee-ui-shortcut-'));
    home = join(work, 'home');
    mkdirSync(home, { recursive: true });
    // Push-to-talk off, so the bar's hint names the shortcut.
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ version: 1, onboarded: true, talk: false }));
  });

  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
    rmSync(`${home} Playground`, { recursive: true, force: true });
    if (shotFailures.length) console.warn(`Screenshots that could not be taken:\n${shotFailures.join('\n')}`);
  });

  it('refuses system and app keys with a reason, saves a new one, keeps it after a restart, and goes back to the default', async () => {
    let b = await Bungee.launch(home, { args: ['--show-bar'] });
    try {
      await b.theme('dark');
      const bar = await b.window('/bar/');
      await waitFor('the bar hint', async () => (await text(bar, '#hint')).includes('⌘⇧Space'));
      expect(await registered(b, DEFAULT)).toBe(true);

      // Settings is in the panel: a click on the pill opens it.
      await bar.click('#pill-main');
      await bar.click('#prefs');
      const st = await b.window('/settings/');
      await waitFor('the shortcut', async () => (await text(st, '#shortcut')) === '⌘⇧Space', 20_000);
      expect(await st.isHidden('#sc-default')).toBe(true);
      expect(await text(st, '#sc-note')).toMatch(/macOS doesn’t tell Bungee/);

      // Listening pauses the current shortcut, so pressing it would reach this window.
      await st.click('#sc-change');
      expect(await listening(st)).toBe(true);
      expect(await text(st, '#shortcut')).toBe('Press keys…');
      await waitFor('the shortcut to pause', async () => !(await registered(b, DEFAULT)));

      // Refused, with the reason, and still listening.
      const refusals: [string, RegExp][] = [
        ['Meta+KeyC', /⌘C is used by many apps/],
        ['Meta+Space', /⌘Space belongs to the system/],
        ['Alt+KeyK', /⌥K types a character on a Mac/],
        ['KeyK', /K types in every app/],
        ['Meta+Shift+KeyZ', /common app command/],
      ];
      for (const [keys, why] of refusals) {
        await st.keyboard.press(keys);
        await waitFor(`the reason for ${keys}`, async () => why.test(await text(st, '#sc-msg')));
        expect(await listening(st)).toBe(true);
      }
      await shot(st, 'shortcut-refused', shotFailures);
      expect(readSettings(home).shortcut).toBeUndefined();

      // Esc cancels and the old shortcut works again.
      await st.keyboard.press('Escape');
      expect(await listening(st)).toBe(false);
      expect(await text(st, '#sc-msg')).toBe('Kept ⌘⇧Space.');
      await waitFor('the shortcut to come back', () => registered(b, DEFAULT));

      // A new one.
      await st.click('#sc-change');
      await st.keyboard.press('Meta+Control+Alt+KeyJ');
      await waitFor('the new shortcut', async () => (await text(st, '#sc-msg')) === 'The bar now opens with ⌘⌃⌥J.');
      expect(await text(st, '#shortcut')).toBe('⌘⌃⌥J');
      expect(await listening(st)).toBe(false);
      expect(await registered(b, MINE)).toBe(true);
      expect(await registered(b, DEFAULT)).toBe(false);
      expect(readSettings(home).shortcut).toBe(MINE);
      expect(await text(st, '#sc-default')).toBe('Use ⌘⇧Space');
      await waitFor('the bar hint to follow', async () => (await text(bar, '#hint')).includes('⌘⌃⌥J'));
      await shot(st, 'shortcut-changed', shotFailures);

      // A shortcut the system won't give Bungee: the message says so and the current one keeps working.
      expect(await b.app.evaluate(({ globalShortcut }: typeof Electron, a: string) => globalShortcut.register(a, () => undefined), HELD)).toBe(true);
      await st.click('#sc-change');
      await st.keyboard.press('Meta+Control+Alt+KeyH');
      await waitFor('the taken message', async () => (await text(st, '#sc-msg')) === '⌘⌃⌥H is already used by another app. Pick another, or keep ⌘⌃⌥J.');
      expect(readSettings(home).shortcut).toBe(MINE);
      await st.keyboard.press('Escape');
      await waitFor('the current shortcut to come back', () => registered(b, MINE));
      await b.app.evaluate(({ globalShortcut }: typeof Electron, a: string) => globalShortcut.unregister(a), HELD);

      // Closing Settings while it listens must not leave Bungee without a shortcut.
      await st.click('#sc-change');
      await waitFor('the shortcut to pause', async () => !(await registered(b, MINE)));
      await st.close();
      await waitFor('the shortcut back after closing Settings', () => registered(b, MINE));
    } finally {
      await b.close();
    }

    // After a restart.
    b = await Bungee.launch(home, { args: ['--show-bar'] });
    try {
      const bar = await b.window('/bar/');
      await waitFor('the bar hint after a restart', async () => (await text(bar, '#hint')).includes('⌘⌃⌥J'));
      expect(await registered(b, MINE)).toBe(true);
      expect(await registered(b, DEFAULT)).toBe(false);

      await bar.click('#pill-main');
      await bar.click('#prefs');
      const st = await b.window('/settings/');
      await waitFor('the saved shortcut', async () => (await text(st, '#shortcut')) === '⌘⌃⌥J', 20_000);
      await st.click('#sc-default');
      await waitFor('the default again', async () => (await text(st, '#shortcut')) === '⌘⇧Space');
      expect(await text(st, '#sc-msg')).toBe('The bar now opens with ⌘⇧Space.');
      expect(await st.isHidden('#sc-default')).toBe(true);
      expect(await registered(b, DEFAULT)).toBe(true);
      expect(await registered(b, MINE)).toBe(false);
      expect(readSettings(home).shortcut).toBe(DEFAULT);
    } finally {
      await b.close();
    }
  });
});
