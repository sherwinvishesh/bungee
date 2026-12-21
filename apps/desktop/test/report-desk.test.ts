import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BadRun } from '@bungee/core';
import { ReportDesk } from '../src/main/report-desk';
import * as check from '../src/main/validate';

const run = (task: string, request = 'tick the late ones') => ({
  task,
  report: { report: 1, about: { bungee: '0.1.0', system: 'macOS', model: 'A model' }, request, words: [], status: 'failed', summary: 'No.', steps: [], time: {}, screens: [], left: 0 } as BadRun,
});

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('ReportDesk', () => {
  it('saves exactly the text last shown, even when a newer task has ended since', async () => {
    dir = mkdtempSync(join(tmpdir(), 'bungee-report-'));
    let newest = run('t1');
    const desk = new ReportDesk(async () => newest);
    const seen = await desk.show('It ticked the wrong row');
    expect(seen).toMatchObject({ request: 'tick the late ones', status: 'failed', steps: 0, screens: 0 });
    expect(seen!.text).toContain('"note": "It ticked the wrong row"');
    newest = run('t2', 'something private');
    const path = desk.save(dir);
    expect(readFileSync(path, 'utf8')).toBe(seen!.text);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('keeps the note’s task until a newer one is taken, and says when it changed', async () => {
    let newest = run('t1');
    const desk = new ReportDesk(async () => newest);
    expect(await desk.take()).toBe(true);
    expect(await desk.take()).toBe(false);
    newest = run('t2', 'the next task');
    expect((await desk.show(''))!.request).toBe('tick the late ones');
    expect(await desk.take()).toBe(true);
    // Nothing of the new task has been on screen, so nothing can be saved.
    expect(() => desk.save(tmpdir())).toThrow('nothing to save');
    expect((await desk.show(''))!.request).toBe('the next task');
  });

  it('has nothing to show or save before the first task, and passes on a failure', async () => {
    const none = new ReportDesk(async () => null);
    expect(await none.show('')).toBeNull();
    expect(() => none.save(tmpdir())).toThrow('nothing to save');
    const broken = new ReportDesk(() => Promise.reject(new Error('gone')));
    await expect(broken.show('')).rejects.toThrow('gone');
    // It asks again next time rather than staying broken.
    await expect(broken.show('')).rejects.toThrow('gone');
  });
});

it('takes a note of any shape safely', () => {
  expect(check.note({ note: '  wrong row ' })).toBe('wrong row');
  expect(check.note({})).toBe('');
  expect(check.note(null)).toBe('');
  expect(check.note({ note: 5 })).toBeNull();
  expect(check.note({ note: 'x'.repeat(4001) })).toBeNull();
});
