// The bar as a small floating pill that never steals focus from the app the person is using,
// in the real app.
//
// The talk key held in another app is played through the control channel
// (BUNGEE_TEST_TALK_KEY=1), as the helper would report it; the real keyboard is
// not listened to. Clicks and keys go to Bungee's own pages only. Other states are
// drawn from views sent to the bar the way the main process sends them.
//
// With BUNGEE_UI_SHOTS set, every state is saved in light and dark, on a clear
// background (omitBackground), so the pill's own edge and shadow can be judged.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type * as Electron from 'electron';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BarView, TimelineRow } from '../../src/shared/ipc';
import { Bungee, ENABLED, screenLocked, waitFor } from './harness';

const shotFailures: string[] = [];

function view(over: Partial<BarView> = {}): BarView {
  return {
    busy: false,
    paused: false,
    status: 'Ready',
    step: '',
    message: '',
    tone: 'neutral',
    mode: 'background',
    from: null,
    permissions: { accessibility: 'granted', screenRecording: 'granted' },
    shortcut: '⌘⇧Space',
    shortcutProblem: null,
    model: { label: 'Claude Sonnet', local: false, problem: null },
    timeline: null,
    voice: { on: true, ready: true, speakReplies: false, globalKey: true },
    offer: null,
    asking: false,
    hint: '',
    ...over,
  };
}

const ROWS: TimelineRow[] = [
  { step: 1, label: 'Switched to Chrome', mark: 'can', why: null, back: null },
  { step: 2, label: 'Found the YouTube tab “Lo-fi beats to study to”', mark: 'can', why: null, back: null },
  { step: 3, label: 'Clicked the progress bar at 2:30', mark: 'may-not', why: 'A video’s place can move on by itself while it plays.', back: null },
  { step: 4, label: 'Pressed Space to play', mark: 'can', why: null, back: null },
];

const TRIED = [
  { what: 'Clicking "Captions"', why: 'Nothing changed.' },
  { what: 'Pressing c', why: 'The app did not take the key.' },
];

function rows(n: number): TimelineRow[] {
  return Array.from({ length: n }, (_, i) => ({ step: i + 1, label: `Step number ${i + 1} of a long task`, mark: 'can' as const, why: null, back: null }));
}

/** The bar page's own measure of itself, and whether it scrolls. */
const measure = (p: Page) =>
  p.evaluate(() => {
    const s = document.getElementById('shell')!.getBoundingClientRect();
    const cs = getComputedStyle(document.body);
    const root = document.scrollingElement!;
    return {
      width: Math.ceil(s.width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)),
      height: Math.ceil(s.height + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)),
      scrolls: root.scrollHeight > root.clientHeight || root.scrollWidth > root.clientWidth,
      overflow: [getComputedStyle(document.documentElement).overflow, cs.overflow],
      face: document.getElementById('bar')!.dataset.face,
      open: document.getElementById('bar')!.classList.contains('open'),
    };
  });

describe.skipIf(!ENABLED)('the pill, in Bungee itself', () => {
  let work = '';
  let home = '';
  let b: Bungee;
  let bar: Page;

  /** Waits for the window to follow the page, then checks it does exactly. */
  async function fitted(): Promise<{ x: number; y: number; width: number; height: number; focused: boolean }> {
    await bar.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    return waitFor('the window to fit the pill', async () => {
      const [m, r] = await Promise.all([measure(bar), b.barBounds()]);
      return m.width === r.width && m.height === r.height && !m.scrolls ? r : null;
    });
  }

  async function workArea(r: { x: number; y: number; width: number; height: number }): Promise<Electron.Rectangle> {
    return b.app.evaluate(({ screen }: typeof Electron, rect: Electron.Rectangle) => screen.getDisplayMatching(rect).workArea, r);
  }

  async function face(f: string): Promise<void> {
    try {
      await waitFor(`the pill to show ${f}`, async () => (await measure(bar)).face === f);
    } catch (e) {
      const m = await measure(bar);
      throw new Error(`${(e as Error).message} It shows ${m.face}${m.open ? ', with the panel open' : ''}: “${await bar.textContent('#pill-text')}”.`, { cause: e });
    }
  }

  /** Back to the pill, so one test that stopped half way does not leave the panel open for the next. */
  async function closed(): Promise<void> {
    if (!(await measure(bar)).open) return;
    await bar.keyboard.press('Escape');
    await waitFor('the pill again', async () => !(await measure(bar)).open);
  }

  /** Saved with no background: the pill's own border and shadow over nothing. */
  async function snap(name: string): Promise<void> {
    const dir = process.env.BUNGEE_UI_SHOTS;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    await fitted();
    // The entrance has finished; nothing half-drawn.
    await bar.waitForTimeout(320);
    try {
      await bar.screenshot({ path: join(dir, `${name}.png`), omitBackground: true, timeout: 10_000 });
    } catch (e) {
      shotFailures.push(`${name}: ${(e as Error).message.split('\n')[0]}`);
    }
  }

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'bungee-ui-pill-'));
    home = join(work, 'home');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ version: 1, onboarded: true }));
    b = await Bungee.launch(home, { testEnv: { BUNGEE_TEST_TALK_KEY: '1' } });
    bar = await b.window('/bar/');
  });

  afterAll(async () => {
    await b.close();
    rmSync(work, { recursive: true, force: true });
    rmSync(`${home} Playground`, { recursive: true, force: true });
    if (shotFailures.length) console.warn(`Screenshots that could not be taken:\n${shotFailures.join('\n')}`);
  });

  it('stands at the bottom centre at launch, without the keyboard, in a window exactly its size', async () => {
    await waitFor('the pill on screen', async () => (await b.barBounds()).visible, 20_000);
    await b.barView(view());
    await face('rest');
    const r = await fitted();
    expect(r.focused).toBe(false);
    const wa = await workArea(r);
    expect(Math.abs(r.x + r.width / 2 - (wa.x + wa.width / 2))).toBeLessThanOrEqual(1);
    expect(wa.y + wa.height - (r.y + r.height)).toBe(14);
    // Small: Bungee's mark, and room for its shadow.
    expect(r.width).toBeLessThan(90);
    expect(r.height).toBeLessThan(80);
    const m = await measure(bar);
    expect(m.overflow).toEqual(['hidden', 'hidden']);
    expect(await bar.getAttribute('#pill-main', 'aria-label')).toBe('Bungee. Hold ⌥ to talk, or click to type.');
    // The local key handler stands aside: the talk key is heard in any app.
    expect(await bar.evaluate(() => document.body.dataset.talkKey)).toBe('any-app');
  });

  it('grows from the same bottom centre for each state, and shows the hint on hover', async () => {
    const rest = await fitted();
    const bottom = rest.y + rest.height;
    const centre = rest.x + rest.width / 2;
    await bar.hover('#pill-main');
    await waitFor('the hint', async () => (await bar.textContent('#pill-text')) === 'Hold ⌥ to talk · Click to type' && bar.isVisible('#pill-text'));
    let r = await fitted();
    expect(r.width).toBeGreaterThan(rest.width);
    expect(r.y + r.height).toBe(bottom);
    expect(Math.abs(r.x + r.width / 2 - centre)).toBeLessThanOrEqual(1);
    await bar.mouse.move(0, 0);

    await b.barView(view({ busy: true, status: 'Working', step: 'Clicking the progress bar at 2:30' }));
    await face('work');
    expect(await bar.isVisible('#pill-stop')).toBe(true);
    expect(await bar.getAttribute('#pill-stop', 'aria-label')).toBe('Stop');
    expect(await bar.textContent('#pill-text')).toBe('Clicking the progress bar at 2:30');
    expect(await bar.textContent('#pill-mode')).toBe('Background');
    r = await fitted();
    expect(r.y + r.height).toBe(bottom);
    expect(Math.abs(r.x + r.width / 2 - centre)).toBeLessThanOrEqual(1);
    expect(await bar.textContent('#live')).toBe('Working');

    await b.barView(view({ status: 'Done', tone: 'good', message: 'Moved the video to 2:30.' }));
    await face('result');
    expect(await bar.textContent('#pill-status')).toBe('Done');
    expect(await bar.textContent('#live')).toBe('Done. Moved the video to 2:30.');
    r = await fitted();
    expect(r.y + r.height).toBe(bottom);
    // A few seconds later, back to the mark alone.
    await face('rest');
    r = await fitted();
    expect(r.width).toBe(rest.width);
  });

  it('while paused says only that, stands still, and carries on from its own button', async () => {
    await b.barView(view({ busy: true, status: 'Working', step: 'Pressing enter' }));
    await face('work');
    expect(await bar.isVisible('#pill-go')).toBe(false);
    await b.barView(view({ busy: true, paused: true, status: 'Paused' }));
    await waitFor('the pause', async () => (await bar.textContent('#pill-status')) === 'Paused');
    expect(await bar.textContent('#pill-text')).toBe('While you use the Mac');
    expect(await bar.isVisible('#pill-go')).toBe(true);
    expect(await bar.getAttribute('#pill-go', 'aria-label')).toBe('Continue now');
    expect(await bar.isVisible('#pill-stop')).toBe(true);
    await fitted();
    await b.app.evaluate(({ ipcMain }: typeof Electron) => {
      const g = globalThis as { resumed?: number };
      g.resumed = 0;
      ipcMain.on('bar:resume', () => (g.resumed = (g.resumed ?? 0) + 1));
    });
    await bar.click('#pill-go');
    await waitFor('Continue to reach Bungee', () => b.app.evaluate(() => (globalThis as { resumed?: number }).resumed === 1));
    await b.barView(view({ busy: true, status: 'Working', step: 'Going to youtube.com' }));
    await waitFor('the button to go', async () => !(await bar.isVisible('#pill-go')));
    await b.barView(view({}));
  });

  it('draws only a small pointer over the screen, in a window that takes no clicks and no keyboard', async () => {
    const over = await b.window('/overlay/');
    const send = (channel: string, m?: unknown) =>
      b.app.evaluate(({ BrowserWindow }: typeof Electron, a: { channel: string; m: unknown }) => {
        for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('/overlay/')) w.webContents.send(a.channel, a.m);
      }, { channel, m });
    await send('overlay:mark', { x: 300, y: 200, note: null });
    await waitFor('the pointer', () => over.evaluate(() => !document.getElementById('pointer')!.classList.contains('away')));
    const drawn = await over.evaluate(() => ({
      at: document.getElementById('pointer')!.style.transform,
      tag: document.getElementById('tag')!.textContent,
      things: [...document.body.children].filter((e) => e.tagName !== 'SCRIPT').map((e) => e.id),
      page: getComputedStyle(document.body).backgroundColor,
    }));
    expect(drawn).toEqual({ at: 'translate(300px, 200px)', tag: 'Bungee', things: ['pointer'], page: 'rgba(0, 0, 0, 0)' });
    await send('overlay:clear');
    await waitFor('the pointer to go', () => over.evaluate(() => document.getElementById('pointer')!.classList.contains('away')));
    const windows = await b.app.evaluate(({ BrowserWindow }: typeof Electron) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('/overlay/')).map((w) => [w.isFocusable(), w.hasShadow()]));
    for (const w of windows) expect(w).toEqual([false, false]);
  });

  it('listens when the talk key is held in another app, and never takes the keyboard for it', async () => {
    await b.barView(view({ voice: { on: true, ready: false, speakReplies: false, globalKey: true } }));
    // A tap is not a hold.
    await b.call('test-talk-key', { state: 'down' });
    await b.call('test-talk-key', { state: 'up' });
    await bar.waitForTimeout(400);
    expect((await measure(bar)).face).toBe('rest');
    // Option held with another key is a chord, not talk.
    await b.call('test-talk-key', { state: 'down' });
    await b.call('test-talk-key', { state: 'cancel' });
    await bar.waitForTimeout(400);
    expect((await measure(bar)).face).toBe('rest');
    // Here the speech model is missing. Held, then a click or another key joins late (⌥-click, ⌥←):
    // a shortcut after all, so nothing is said.
    await b.call('test-talk-key', { state: 'down' });
    await bar.waitForTimeout(400);
    expect((await measure(bar)).face).toBe('rest');
    await b.call('test-talk-key', { state: 'cancel' });
    await bar.waitForTimeout(400);
    expect((await measure(bar)).face).toBe('rest');
    // Held and let go on its own: that was talk, so it says why it couldn't listen, on the pill.
    await b.call('test-talk-key', { state: 'down' });
    await bar.waitForTimeout(400);
    await b.call('test-talk-key', { state: 'up' });
    await face('note');
    expect(await bar.textContent('#pill-text')).toMatch(/needs the speech model/);
    expect((await b.barBounds()).focused).toBe(false);
  });

  it('opens into the panel with the keyboard on a click, closes with Esc, and stays on the same spot', async (ctx) => {
    if (screenLocked()) ctx.skip('the screen is locked, so macOS gives no window the keyboard');
    await closed();
    await b.barView(view());
    await face('rest');
    const rest = await fitted();
    await bar.click('#pill-main');
    await waitFor('the panel', async () => (await measure(bar)).open);
    await waitFor('the box to have the keyboard', () => bar.evaluate(() => document.activeElement?.id === 'ask'));
    let r = await fitted();
    expect(r.width).toBe(600 + 28);
    expect(r.y + r.height).toBe(rest.y + rest.height);
    await waitFor('the window to have the keyboard', async () => (await b.barBounds()).focused);
    await bar.keyboard.press('Escape');
    await waitFor('the pill again', async () => !(await measure(bar)).open);
    r = await fitted();
    expect(r.width).toBe(rest.width);
    expect(r.y + r.height).toBe(rest.y + rest.height);
    await waitFor('the keyboard given back', async () => !(await b.barBounds()).focused);
    expect((await b.barBounds()).visible).toBe(true);
  });

  it('answers whatever Bungee waits for with Y or N, and leaves words alone', async (ctx) => {
    if (await screenLocked()) return ctx.skip();
    // What reaches the main process is what counts. Each kept as "channel:words".
    const said = () => b.app.evaluate(() => (globalThis as { said?: string[] }).said ?? []);
    await b.app.evaluate(({ ipcMain }: typeof Electron) => {
      const all: string[] = ((globalThis as { said?: string[] }).said = []);
      for (const ch of ['bar:submit', 'bar:accept-offer', 'bar:resume', 'bar:stop']) ipcMain.prependListener(ch, (_e, m?: { text?: string }) => void all.push(m?.text ? `${ch}:${m.text}` : ch));
    });
    const ask = async (v: BarView) => {
      await b.barView(view());
      if (!(await measure(bar)).open) await bar.click('#pill-main');
      await waitFor('the panel', async () => (await measure(bar)).open);
      await b.barView(v);
      await bar.focus('#ask');
      await bar.waitForTimeout(700); // a key right after another is typing, not an answer
    };
    const question = view({ status: 'Needs you', tone: 'warn', message: 'The pin is on Turkey. Should I press Guess?', asking: true });

    await ask(question);
    expect(await bar.isVisible('#yes')).toBe(true);
    expect(await bar.textContent('#hint')).toBe('Press Y or N, or type an answer');
    await snap('answer-1-question');
    await bar.keyboard.press('y');
    await waitFor('the yes', async () => (await said()).at(-1) === 'bar:submit:yes');

    await ask(question);
    await bar.keyboard.press('n');
    await waitFor('the no', async () => (await said()).at(-1) === 'bar:submit:no');

    // The first letter of a word is a word.
    await ask(question);
    const before = (await said()).length;
    await bar.keyboard.type('yesterday', { delay: 60 });
    await bar.waitForTimeout(700);
    expect(await bar.inputValue('#ask')).toBe('yesterday');
    expect((await said()).length).toBe(before);
    await bar.fill('#ask', '');

    // A question that needs words has no yes and no.
    await ask(view({ status: 'Needs you', tone: 'warn', message: 'Which one did you mean?', asking: true }));
    expect(await bar.isVisible('#yes')).toBe(false);

    await ask(view({ status: 'Needs you', tone: 'warn', message: 'This needs the real pointer.', offer: { label: 'Switch to Drive mode', request: 'x', tried: [] } }));
    expect(await bar.textContent('#offer')).toMatch(/Switch to Drive mode\s*Y/);
    await snap('answer-2-offer');
    await bar.keyboard.press('y');
    await waitFor('the offer to be taken', async () => (await said()).at(-1) === 'bar:accept-offer');

    await ask(view({ busy: true, paused: true, status: 'Paused', tone: 'neutral' }));
    await snap('answer-3-paused');
    await bar.keyboard.press('y');
    await waitFor('it to carry on', async () => (await said()).at(-1) === 'bar:resume');
    await b.barView(view());
    await bar.keyboard.press('Escape');
  });

  it('hands back a task it could not finish, with what was tried and three choices', async (ctx) => {
    if (await screenLocked()) return ctx.skip();
    const timeline = { task: 't-back', request: 'Turn on captions', rows: rows(2), canSnapBack: true, snapping: false, snapped: null };
    const failed = view({ status: 'Could not finish', tone: 'bad', message: 'I could not find captions on this video.', offer: { label: 'Try another way', request: 'Turn on captions', tried: TRIED }, timeline });
    await b.barView(failed);
    await face('result');
    await bar.click('#pill-main');
    await waitFor('the panel', async () => (await measure(bar)).open);
    expect(await bar.locator('#tried-rows li').allInnerTexts()).toHaveLength(2);
    expect(await bar.textContent('#tried-rows')).toContain('Nothing changed.');
    const choices = () => bar.locator('#status .actions .btn:visible').allInnerTexts();
    // Two of them show the key that does the same.
    expect((await choices()).map((t) => t.replace(/\s+/g, ' '))).toEqual(['Try another way Y', 'Snap back', 'I’ll take it from here N', 'Report…']);
    // Nothing is said of the model unless there is something to say.
    expect(await bar.isVisible('#beyond')).toBe(false);
    await b.barView({ ...failed, hint: 'Long tasks are hard for this model.' });
    await waitFor('the word on the model', () => bar.isVisible('#beyond'));
    await b.barView(failed);
    // One Snap back on show, not two.
    expect(await bar.isVisible('#tl-snap')).toBe(false);
    // Nothing to put back: two choices, and the report.
    await b.barView({ ...failed, timeline: { ...timeline, canSnapBack: false } });
    await waitFor('two choices', async () => (await choices()).map((t) => t.replace(/\s+/g, ' ')).join() === ['Try another way Y', 'I’ll take it from here N', 'Report…'].join());
    // A finished task has none of it.
    await b.barView(view({ status: 'Done', tone: 'good', message: 'Captions are on.', timeline }));
    await waitFor('no choices', async () => (await choices()).length === 0);
    expect(await bar.isVisible('#tried')).toBe(false);
    expect(await bar.isVisible('#tl-snap')).toBe(true);
    await b.barView(failed);
    await bar.click('#hand-over');
    await waitFor('the pill again', async () => !(await measure(bar)).open);
    await b.barView(view({}));
  });

  it('keeps a long list of steps inside the panel, with no scroll bar, and never scrolls the page', async () => {
    await closed();
    await b.barView(view({ status: 'Done', tone: 'good', message: 'Did all of it.', timeline: { task: 't-long', request: 'Do a long thing', rows: rows(40), canSnapBack: true, snapping: false, snapped: null } }));
    await bar.click('#pill-main');
    await waitFor('the panel', async () => (await measure(bar)).open);
    const r = await fitted();
    expect(r.height).toBeLessThanOrEqual(680);
    const list = await bar.evaluate(() => {
      const l = document.getElementById('tl-rows')!;
      return { more: l.scrollHeight > l.clientHeight, bar: l.offsetWidth - l.clientWidth, style: getComputedStyle(l).scrollbarWidth };
    });
    expect(list).toEqual({ more: true, bar: 0, style: 'none' });
    // Only one surface has a border: the bar itself.
    const borders = await bar.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('body *')]
        .filter((e) => e.offsetParent !== null || e.id === 'bar')
        .filter((e) => {
          const s = getComputedStyle(e);
          const all = ['Top', 'Right', 'Bottom', 'Left'].map((k) => parseFloat(s.getPropertyValue(`border-${k.toLowerCase()}-width`)));
          return all.every((w) => w > 0) && s.borderTopStyle !== 'none' && !e.matches('button, select, input, .btn, .tl-here, #mode');
        })
        .map((e) => e.id || e.className),
    );
    expect(borders).toEqual(['bar']);
    await bar.keyboard.press('Escape');
    await waitFor('the pill again', async () => !(await measure(bar)).open);
  });

  it.skipIf(!process.env.BUNGEE_UI_SHOTS)('draws every state in light and dark', async () => {
    const timeline = { task: 't-video', request: 'Go to 2:30 in this video', rows: ROWS, canSnapBack: true, snapping: false, snapped: null };
    await closed();
    for (const theme of ['dark', 'light'] as const) {
      await b.theme(theme);
      await bar.mouse.move(0, 0);

      await b.barView(view());
      await face('rest');
      await snap(`${theme}-1-idle`);

      await bar.hover('#pill-main');
      await waitFor('the hint', () => bar.isVisible('#pill-text'));
      await snap(`${theme}-2-idle-hover`);
      await bar.mouse.move(0, 0);
      await face('rest');

      // Listening and hearing are drawn as the voice code draws them, with the bars at a speaking level.
      await bar.evaluate(() => {
        const el = document.getElementById('bar')!;
        el.dataset.face = 'listen';
        el.style.setProperty('--l1', '0.55');
        el.style.setProperty('--l2', '0.95');
        el.style.setProperty('--l3', '0.4');
      });
      await snap(`${theme}-3-listening`);
      await bar.evaluate(() => {
        const el = document.getElementById('bar')!;
        el.dataset.face = 'heard';
        document.getElementById('pill-text')!.textContent = '“Go to 2:30 in this video”';
      });
      await snap(`${theme}-4-heard`);

      await b.barView(view({ busy: true, status: 'Working', step: 'Clicking the progress bar at 2:30', timeline: { ...timeline, rows: ROWS.slice(0, 3) } }));
      await face('work');
      await snap(`${theme}-5-working`);

      await b.barView(view({ status: 'Needs you', tone: 'warn', message: 'There are videos in Chrome and in Brave. Which one?', asking: true, timeline }));
      await face('result');
      await bar.click('#pill-main');
      await waitFor('the panel', async () => (await measure(bar)).open);
      await snap(`${theme}-6-asking`);
      await bar.keyboard.press('Escape');
      await waitFor('the pill again', async () => !(await measure(bar)).open);

      await b.barView(view({ status: 'Done', tone: 'good', message: 'Moved the video to 2:30.', timeline }));
      await face('result');
      await snap(`${theme}-7-done`);

      await b.barView(view({ status: 'Could not finish', tone: 'bad', message: 'No video was playing in Chrome.', offer: { label: 'Try another way', request: 'x', tried: TRIED }, timeline: { ...timeline, rows: ROWS.slice(0, 2) } }));
      await face('result');
      await snap(`${theme}-8-failed`);
      await bar.click('#pill-main');
      await waitFor('the panel', async () => (await measure(bar)).open);
      await bar.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await snap(`${theme}-8-handed-back`);
      await bar.keyboard.press('Escape');
      await waitFor('the pill again', async () => !(await measure(bar)).open);

      await b.barView(view({ status: 'Done', tone: 'good', message: 'Moved the video to 2:30.', timeline }));
      await bar.click('#pill-main');
      await waitFor('the panel', async () => (await measure(bar)).open);
      await bar.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await snap(`${theme}-9-expanded-timeline`);
      await bar.keyboard.press('Escape');
      await waitFor('the pill again', async () => !(await measure(bar)).open);
    }
  });
});
