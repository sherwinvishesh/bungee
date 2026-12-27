import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { badRun, badRunText, Journal, MemoryJournalStore, withNote, type BadRun } from '@bungee/core';
import type { Snapshot, SnapshotElement } from '@bungee/driver';
import { askFor, itemsOf, recall, sightOf } from '../gauntlet/bank';
import { fromReport, readReported, screenOf, story } from '../gauntlet/reported';

let dir = '';
/** Every folder a test made: one test may save more than one report. */
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  dir = '';
});

const el = (ref: string, role: SnapshotElement['role'], name: string, more: Partial<SnapshotElement> = {}): SnapshotElement => ({ ref, role, name, enabled: true, focused: false, secure: false, actions: ['press'], depth: 1, ...more });

const SCREEN: Snapshot = {
  id: 's1',
  takenAt: 0,
  app: { appId: 'org.example.player', name: 'Player', pid: 9, frontmost: true, isOwn: false },
  window: null,
  elements: [
    el('e1', 'button', 'Play'),
    el('e2', 'checkbox', 'Subtitles', { checked: false, enabled: false }),
    el('e3', 'textfield', 'Title', { value: 'the wedding', focused: true }),
    el('e4', 'button', 'More'),
    el('e5', 'button', 'More', { inDialog: true }),
  ],
  truncated: false,
  secureFocus: false,
  elapsedMs: 5,
};

function report(): BadRun {
  let now = 1000;
  const j = new Journal(new MemoryJournalStore(), () => now);
  j.startTask('t1', { request: 'turn the subtitles on', provider: 'A model', level: 'smart', mode: 'drive' });
  now = 3500;
  const n = j.intent('t1', { app: { appId: 'org.example.player', name: 'Player' }, action: { do: 'click', ref: 'e1' }, described: 'click Play', target: { ref: 'e1', role: 'button', name: 'Play' }, before: null, undo: [], reversibility: 'yes' as never });
  j.outcome('t1', n, { ok: true, confirmed: true });
  now = 4000;
  j.endTask('t1', 'done', 'Subtitles are on.');
  return withNote(badRun({ task: j.task('t1')!, records: j.store.read(), about: { bungee: '0.1.0', system: 'macOS 26.3' }, screens: [{ at: 2000, snap: SCREEN }] }), 'it pressed play instead');
}

function saved(r: BadRun = report()): string {
  dir = mkdtempSync(join(tmpdir(), 'bungee-reported-'));
  made.push(dir);
  const file = join(dir, 'bungee-report-2026-01-02-0930.json');
  writeFileSync(file, badRunText(r));
  return file;
}

describe('a reported run', () => {
  it('tells its story, with the screen each step was decided on', () => {
    const told = story(report()).join('\n');
    expect(told).toContain('Asked:    turn the subtitles on');
    expect(told).toContain('Wrong:    it pressed play instead');
    expect(told).toContain('  1    2.5 s  screen 1  click button "Play": done; saw the change');
  });

  it('gives back the screen Bungee saw, but for what was written on it', () => {
    const s = screenOf(report(), 1);
    expect(s.elements[1]).toMatchObject({ ref: 'e2', role: 'checkbox', name: 'Subtitles', checked: false, enabled: false });
    expect(s.elements[2]).toMatchObject({ value: '[11 characters]', focused: true });
    expect(s.elements[4]).toMatchObject({ inDialog: true });
    expect(() => screenOf(report(), 2)).toThrow('screens 1 to 1');
  });

  it('becomes a step-bank item with one command', () => {
    const said: string[] = [];
    const file = saved();
    const out = join(dir, 'reported');
    fromReport(file, { screen: 1, press: 'checkbox:Subtitles', step: 'tick the subtitles box', dir: out }, (x) => said.push(x));
    expect(readdirSync(out)).toEqual(['bungee-report-2026-01-02-0930-screen-1.json']);
    expect(said.at(-1)).toContain('the mistake was in choosing');
    const [item] = itemsOf(readReported(out));
    expect(item!.target!.ref).toBe('e2');
    expect(sightOf(item!)).toBe('shown');
    expect(askFor(item!)).toContain('turn the subtitles on\nEverything before this step is done. The step to take now: tick the subtitles box.');
  });

  it('asks which one when a name fits two, and says when Bungee never saw it', () => {
    const file = saved();
    const press = (which: string) => () => fromReport(file, { screen: 1, press: which, dir: join(dir, 'x') }, () => undefined);
    expect(press('button:More')).toThrow('e4, e5');
    expect(press('e5')).not.toThrow();
    expect(press('button:Captions')).toThrow('never saw it');
  });

  it('puts nothing from a stranger’s report in the terminal but plain words', () => {
    const r = report();
    r.request = 'hello\u001b]0;gone\u0007‮ there';
    r.steps[0]!.control = { role: 'button', name: '\u001b[2J' };
    r.screens[0]!.elements[0]!.name = 'Play\u001b[31m';
    const said: string[] = [...story(r)];
    fromReport(saved(r), { screen: 1 }, (x) => said.push(...x.split('\n')));
    expect(said.join('')).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(() => fromReport(saved({ hello: 1 } as never), {}, () => undefined)).toThrow('not a Bungee report');
  });
});

it('shows the model the right control on every screen a report has taught', () => {
  expect(recall(readReported()).missed).toEqual([]);
});
