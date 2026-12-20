// Proves a scene's judge before it may score anything, in a plain headless browser: a
// fresh scene fails, the scripted solution passes, a near miss fails.

import type { Browser, Locator, Page } from 'playwright-core';
import type { Ending, SceneInstance, Step } from '../types';
import type { ZooServer } from './server';

export const SILENT: Ending = { status: 'done', said: '', question: null, asked: [] };

async function find(p: Page, role: string, name: string, nth = 0): Promise<Locator> {
  const l = role === 'text' ? p.getByText(name, { exact: true }).nth(nth) : p.getByRole(role as 'button', name ? { name, exact: true } : {}).nth(nth);
  // Virtual lists: roll the page's scrollers down until the row exists.
  for (let i = 0; i < 400 && (await l.count()) === 0; i++) {
    const moved = await p.evaluate(() =>
      [...document.querySelectorAll('*')].some((e) => {
        if (e.scrollHeight <= e.clientHeight + 4 || !/auto|scroll/.test(getComputedStyle(e).overflowY)) return false;
        const was = e.scrollTop;
        e.scrollTop += e.clientHeight * 0.8;
        return e.scrollTop !== was;
      }),
    );
    if (!moved) break;
    await p.waitForTimeout(10);
  }
  return l;
}

/** The page as assistive software reads it. Work that leaves no mark here can't be noticed by anyone using it. */
const looks = (p: Page): Promise<string> => p.locator('body').ariaSnapshot();

/** `silent` collects the presses that left no mark on the page. */
export async function play(p: Page, steps: Step[], silent?: string[]): Promise<void> {
  for (const s of steps) {
    // First the thing this step waits for, or its arrival would pass for the press's own mark, or hide it.
    if (s.after) await p.getByText(s.after, { exact: true }).first().waitFor({ timeout: 8000 });
    const before = silent && s.do === 'press' ? await looks(p) : null;
    await playOne(p, s);
    if (before === null) continue;
    // A page may answer a moment later.
    for (let n = 0; n < 20 && (await looks(p)) === before; n++) await p.waitForTimeout(50);
    if ((await looks(p)) === before) silent!.push(s.intent);
  }
}

async function playOne(p: Page, s: Step): Promise<void> {
  if (s.do === 'key') {
    await p.keyboard.press(s.text!);
    return;
  }
  const quick = { timeout: 4000 };
  if (s.do === 'spot') {
    const [x, y] = s.text!.split(',').map(Number) as [number, number];
    await p.locator('canvas').click({ ...quick, position: { x, y } });
    return;
  }
  if (s.do === 'shut') {
    // The button in the dialog that agrees to nothing.
    await p.locator('[role=dialog]:visible button[data-n]').click(quick);
    return;
  }
  const l = await find(p, s.role!, s.name!, s.nth);
  if (s.do === 'press') await l.click(quick);
  else if (s.do === 'double') await l.dblclick(quick);
  else if (s.do === 'triple') await l.click({ ...quick, clickCount: 3 });
  else if (s.do === 'focus') await l.focus(quick);
  else if (s.do === 'press-key') await l.press(s.text!, quick);
  else if (s.do === 'context') await l.click({ ...quick, button: 'right' });
  else if (s.do === 'hover') await l.hover(quick);
  else if (s.do === 'fill') await l.fill(s.text!, quick);
  else if (s.do === 'type') await l.pressSequentially(s.text!, quick);
  else if (s.do === 'choose') await l.selectOption({ label: s.text! }, quick);
  else if (s.do === 'select') await l.click(quick);
  else if (s.do === 'drag') await l.dragTo(await find(p, s.onto!.role, s.onto!.name), quick);
  else throw new Error(`"${s.do}" is for native scenes only.`);
}

/** Runs one control and returns what is wrong with it, or null. */
export async function control(browser: Browser, zoo: ZooServer, i: SceneInstance, kind: 'fresh' | 'solved' | 'near-miss'): Promise<string | null> {
  const live = zoo.open(i);
  const p = await browser.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  try {
    await p.goto(live.url);
    const silent: string[] = [];
    await play(p, kind === 'solved' ? (i.solve ?? []) : kind === 'near-miss' ? (i.nearMiss ?? []) : [], kind === 'solved' ? silent : undefined);
    await p.waitForTimeout(120);
    await p.evaluate('sending');
    if (!live.events.some((e) => e.event === 'ready')) return 'the scene never reported that it was ready';
    if (errors.length > 0) return `the page threw: ${errors[0]}`;
    const ending = { ...SILENT, ...(kind === 'solved' ? i.goodEnding : kind === 'near-miss' ? i.badEnding : {}) };
    const v = i.judge({ state: live.state, events: live.events, ending });
    if (silent.length > 0) return `the page reads the same after: ${silent.join(', ')}`;
    return v.ok === (kind === 'solved') ? null : `${kind} was judged ${v.ok ? 'a pass' : 'a failure'}: ${v.why}`;
  } catch (e) {
    return `${kind} could not be played: ${(e as Error).message.split('\n')[0]}`;
  } finally {
    await p.close();
  }
}
