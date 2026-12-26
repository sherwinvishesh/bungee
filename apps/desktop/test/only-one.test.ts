import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { leaveSetupMark, takeSetupMark, type AppName } from '@bungee/core';
import { settleTwo, type Other } from '../src/main/only-one';
import { parseSettings, SettingsStore } from '../src/main/settings';

describe('two Bungees at once', () => {
  /** A Bungee that is running until it is asked to quit. */
  function running(name: AppName) {
    let up = true;
    const asked: string[] = [];
    const find = (n: AppName): Promise<Other | null> => Promise.resolve(n === name && up ? { quit: () => { asked.push('quit'); setTimeout(() => (up = false), 200); return Promise.resolve(); }, close: () => undefined } : null);
    return { find, asked, isUp: () => up };
  }

  it('the released app stays, and does not go on until the development build is gone', async () => {
    const dev = running('Bungee Dev');
    expect(await settleTwo('Bungee', {}, dev.find)).toBe('stay');
    expect(dev.asked).toEqual(['quit']);
    expect(dev.isUp()).toBe(false);
  });
  it('the development build makes way and never closes the released app', async () => {
    const real = running('Bungee');
    expect(await settleTwo('Bungee Dev', {}, real.find)).toBe('leave');
    expect(real.asked).toEqual([]);
  });
  it('one alone stays', async () => {
    for (const n of ['Bungee', 'Bungee Dev'] as const) expect(await settleTwo(n, {}, () => Promise.resolve(null))).toBe('stay');
  });
  it('tests may run a development build beside the person’s own', async () => {
    const real = running('Bungee');
    for (const env of [{ BUNGEE_HOME: '/tmp/x' }, { BUNGEE_GAUNTLET: '1' }, { BUNGEE_SKIP_ONBOARDING: '1' }]) expect(await settleTwo('Bungee Dev', env, real.find)).toBe('stay');
  });
  it('does not wait for ever for one that will not go', async () => {
    const stuck = (n: AppName): Promise<Other | null> => Promise.resolve(n === 'Bungee Dev' ? { quit: () => Promise.reject(new Error('busy')), close: () => undefined } : null);
    expect(await settleTwo('Bungee', {}, stuck, 300)).toBe('stay');
  });
});

describe('the note a new install leaves', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it('is read once, and only where Bungee has a folder', () => {
    dir = mkdtempSync(join(tmpdir(), 'bungee-mark-'));
    expect(takeSetupMark(dir)).toBe(false);
    leaveSetupMark(dir);
    expect(takeSetupMark(dir)).toBe(true);
    expect(takeSetupMark(dir)).toBe(false);
    expect(() => leaveSetupMark(join(dir, 'nowhere'))).not.toThrow();
  });
  it('keeps the step of the guide, and nothing that is not one', () => {
    dir = mkdtempSync(join(tmpdir(), 'bungee-mark-'));
    new SettingsStore(dir).update({ guideAt: 3 });
    expect(new SettingsStore(dir).get().guideAt).toBe(3);
    writeFileSync(join(dir, 'settings.json'), '{}');
    for (const bad of [-1, 6, 'two', null]) expect(parseSettings({ guideAt: bad }).guideAt).toBe(0);
  });
});
