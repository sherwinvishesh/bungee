// The approval prompt, answered from the keyboard: the real page and the real preload, in the real app.
// The window is opened by the test without a task behind it, so a yes here allows nothing. Its keys are
// pressed inside it through the DevTools protocol, never on the desktop.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Electron from 'electron';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUIET_BEFORE_MS, SETTLE_MS } from '../../src/shared/answer';
import { APPROVE, type ApprovalView } from '../../src/shared/ipc';
import { Bungee, ENABLED, shot, waitFor } from './harness';

const ARM_MS = 700;
const shotFailures: string[] = [];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!ENABLED)('The approval prompt, from the keyboard', () => {
  let work = '';
  let b: Bungee;

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'bungee-ui-approve-'));
    const home = join(work, 'home');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ version: 1, onboarded: true }));
    b = await Bungee.launch(home);
    await b.app.evaluate(({ ipcMain }: typeof Electron, channel: string) => {
      const g = globalThis as unknown as { heard: unknown[] };
      g.heard = [];
      ipcMain.on(channel, (_e, m: unknown) => g.heard.push(m));
    }, APPROVE.answer);
  });

  afterAll(async () => {
    await b?.close();
    rmSync(work, { recursive: true, force: true });
    if (shotFailures.length) console.warn(`Screenshots that could not be taken:\n${shotFailures.join('\n')}`);
  });

  /** Opens a prompt as the main process does, and returns its page once it is asking. */
  let n = 0;
  async function ask(): Promise<Page> {
    const view: ApprovalView = { id: `a${++n}`, action: 'Click “Send”', app: 'Letters', target: 'Send (button)', why: 'Sending is something Bungee always asks about.', armMs: ARM_MS, timeoutMs: 60_000, speak: false };
    await b.app.evaluate(
      async ({ BrowserWindow, app }: typeof Electron, o: { view: unknown; show: string }) => {
        const g = globalThis as unknown as { heard: unknown[]; prompt?: Electron.BrowserWindow };
        g.heard.length = 0;
        g.prompt?.destroy();
        const w = new BrowserWindow({ width: 400, height: 388, show: false, frame: false, webPreferences: { preload: `${app.getAppPath()}/dist/preload-approve.cjs`, contextIsolation: true, sandbox: true, nodeIntegration: false } });
        g.prompt = w;
        const bar = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/bar/'))!;
        await w.loadURL(bar.webContents.getURL().replace('/bar/', '/approve/').replace(/[?#].*$/, ''));
        w.webContents.send(o.show, o.view);
        w.show();
        w.focus();
      },
      { view, show: APPROVE.show },
    );
    const page = await b.window('/approve/');
    await page.waitForFunction(() => document.getElementById('what')!.textContent !== '');
    return page;
  }
  const heard = () => b.app.evaluate(() => (globalThis as unknown as { heard: { answer: string; trusted: boolean }[] }).heard);
  const line = (p: Page) => p.textContent('#keys');

  it('says which keys answer it, on screen and to a screen reader', async () => {
    const p = await ask();
    expect(await line(p)).toBe('Press Y to allow it once, or N to say no.');
    expect((await p.textContent('#yes'))!.replace(/\s+/g, ' ')).toBe('Allow once Y');
    expect((await p.textContent('#no'))!.replace(/\s+/g, ' ')).toBe('Don’t allow N');
    expect(await p.getAttribute('#yes', 'aria-keyshortcuts')).toBe('Y');
    expect((await p.getAttribute('main', 'aria-describedby'))!.split(' ')).toContain('keys');
    const cut = await p.evaluate(() => { const c = document.querySelector('.card')!; return c.scrollHeight - c.clientHeight; });
    expect(cut).toBeLessThanOrEqual(0);
    await b.theme('dark');
    await pause(ARM_MS + 100);
    await shot(p, 'approve-keys', shotFailures);
  });

  it('allows once on Y, after a moment in which another key would stop it', async () => {
    const p = await ask();
    await pause(ARM_MS + 100);
    await p.keyboard.press('y');
    expect(await line(p)).toBe('Allowing it. Press any other key to stop.');
    expect(await heard()).toEqual([]);
    await waitFor('the yes', async () => (await heard()).length > 0, SETTLE_MS + 1500);
    expect(await heard()).toEqual([{ id: `a${n}`, answer: 'yes', trusted: true }]);
  });

  it('does not allow anything when someone types a word that starts with y', async () => {
    const p = await ask();
    await pause(ARM_MS + 100);
    await p.keyboard.type('you', { delay: 90 });
    await pause(SETTLE_MS + 300);
    expect(await heard()).toEqual([]);
    expect(await line(p)).toMatch(/nothing was allowed/);
  });

  it('stays open, unanswered, while someone types a sentence with spaces and Enter', async () => {
    const p = await ask();
    await pause(ARM_MS + 100);
    await p.keyboard.type('hello there', { delay: 80 });
    await p.keyboard.press('Enter');
    await pause(SETTLE_MS + 200);
    expect(await heard()).toEqual([]);
    // After a pause, Enter is a no again: Don't allow has the focus.
    await pause(QUIET_BEFORE_MS);
    await p.keyboard.press('Enter');
    await waitFor('the no', async () => (await heard()).length > 0, 1500);
    expect((await heard())[0]!.answer).toBe('no');
  });

  it('does not take a Y from the middle of a word, or before it is armed', async () => {
    const p = await ask();
    await p.keyboard.press('y');
    expect(await line(p)).toMatch(/too soon/);
    await pause(ARM_MS + 100);
    await p.keyboard.type('may', { delay: 90 });
    await pause(SETTLE_MS + 300);
    expect(await heard()).toEqual([]);
    // Left alone for a moment, the same key counts.
    await pause(QUIET_BEFORE_MS);
    await p.keyboard.press('Y');
    await waitFor('the yes', async () => (await heard()).length > 0, SETTLE_MS + 1500);
  });

  it('says no on N and on Esc, and takes back a Y that has not counted yet', async () => {
    for (const k of ['n', 'Escape']) {
      const p = await ask();
      await p.keyboard.press(k);
      await waitFor(`the no from ${k}`, async () => (await heard()).length > 0, 1500);
      expect(await heard()).toEqual([{ id: `a${n}`, answer: 'no', trusted: true }]);
    }
    const p = await ask();
    await pause(ARM_MS + 100);
    await p.keyboard.press('y');
    await p.keyboard.press('Escape');
    await pause(SETTLE_MS + 300);
    expect(await heard()).toEqual([{ id: `a${n}`, answer: 'no', trusted: true }]);
  });

  it('ignores a Y made by a script in the page', async () => {
    const p = await ask();
    await pause(ARM_MS + 100);
    await p.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', code: 'KeyY', bubbles: true }));
      (window as unknown as { bungee: { answer(id: string, a: string): void } }).bungee.answer('a1', 'yes');
    });
    await pause(SETTLE_MS + 300);
    expect((await heard()).filter((m) => m.answer === 'yes' && m.trusted)).toEqual([]);
  });
});
