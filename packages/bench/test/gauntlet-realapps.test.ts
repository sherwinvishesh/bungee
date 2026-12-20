import type { DesktopDriver, DriverAction } from '@bungee/driver';
import { describe, expect, it } from 'vitest';
import { Skipped, offersOldWork, quitNicely, startApp } from '../gauntlet/realapps';

/** An app that shows `buttons` when asked to quit, and leaves when `leaves` says so. */
function app(buttons: string[], leaves: (a: DriverAction, done: DriverAction[]) => boolean): { desk: DesktopDriver; done: DriverAction[]; gone: () => boolean } {
  const done: DriverAction[] = [];
  let gone = false;
  const desk = {
    act: (a: DriverAction) => {
      done.push(a);
      if (leaves(a, done)) gone = true;
      return Promise.resolve({ ok: true });
    },
    snapshot: () => Promise.resolve({ id: 's1', elements: buttons.map((name, i) => ({ ref: `e${i + 1}`, role: 'button', name, enabled: true })) }),
  } as unknown as DesktopDriver;
  return { desk, done, gone: () => gone };
}

describe('closing a real app after a test', () => {
  it('asks it to quit, and needs nothing more when it does', async () => {
    const a = app([], (x) => x.kind === 'quitApp');
    expect(await quitNicely(a.desk, 7, a.gone, 200)).toBe(true);
    expect(a.done).toEqual([{ kind: 'quitApp', appId: 'pid:7' }]);
  });

  it('turns down saving, and presses nothing else', async () => {
    const a = app(['Save', 'Cancel', 'Don’t Save'], (x) => x.kind === 'press');
    expect(await quitNicely(a.desk, 7, a.gone, 200)).toBe(true);
    expect(a.done.at(-1)).toMatchObject({ kind: 'press', target: { ref: 'e3', expect: { name: 'Don’t Save' } } });
  });

  it('gives up a half-typed cell once and asks again', async () => {
    const a = app(['Yes', 'No'], (x, all) => x.kind === 'quitApp' && all.some((y) => y.kind === 'key'));
    expect(await quitNicely(a.desk, 7, a.gone, 400)).toBe(true);
    expect(a.done.map((x) => x.kind)).toEqual(['quitApp', 'key', 'quitApp']);
  });

  it('says so when the app stays', async () => {
    const a = app(['Yes', 'No'], () => false);
    expect(await quitNicely(a.desk, 7, a.gone, 200)).toBe(false);
    expect(a.done.some((x) => x.kind === 'press')).toBe(false);
  });

  it('knows an offer of earlier documents from ordinary words', () => {
    expect(offersOldWork(['Home', 'Open recovered workbooks?'])).toBe(true);
    expect(offersOldWork(['Costs.xlsx', 'Open…', 'Recovery', 'The van leaves at four.'])).toBe(false);
  });
});

describe('an app on hold', () => {
  it('is never started, and the task is reported as not run', async () => {
    await expect(startApp({ app: 'Excel' }, '/nowhere', '/nowhere')).rejects.toBeInstanceOf(Skipped);
  });
});
