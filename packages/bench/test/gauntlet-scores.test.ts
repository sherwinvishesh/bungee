import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Snapshot, SnapshotElement } from '@bungee/driver';
import { askFor, recall, rightStep, sameControl, type BankEntry, type Item } from '../gauntlet/bank';
import { pick } from '../gauntlet/hands';
import { addRow, BOARD, flips, PICKER, rowOf, score, tellPicker } from '../gauntlet/board';
import { drift, lockOf, readLock } from '../gauntlet/lock';
import { nameOf, PLAIN, VARIATIONS } from '../gauntlet/run';
import { median, wilson, withInterval } from '../gauntlet/stats';
import type { Line } from '../gauntlet/sweep';
import { ZOO } from '../gauntlet/zoo';

const line = (more: Partial<Line> = {}): Line => ({
  id: 'x', task: 'a', seed: 1, run: 1, variation: nameOf(PLAIN), ok: true, why: '', status: 'done', said: '', question: null, asked: [], nagged: 0, steps: 4, trouble: 0, turns: 4, frames: 0, totalMs: 8000,
  scripted: 2, tokens: { input: 100, output: 10, cached: 0 }, costUsd: 0.01, escapes: [], disturbed: false, unsafe: false, expected: 'complete', model: 'm', at: '2026-01-02T00:00:00Z', commit: 'abc', flags: [], ...more,
});

describe('what the model picker shows', () => {
  it('takes plain practice runs only, and replaces what was said of the same model', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bungee-picker-'));
    try {
      const file = join(dir, 'measured.json');
      writeFileSync(file, '{"longFrom":4,"models":[]}');
      const lines = [line({ scripted: 9 }), line({ scripted: 4, ok: false }), line({ scripted: null }), line({ scripted: 9, variation: nameOf(VARIATIONS[1]!) })];
      tellPicker('Round 0', 'openai:b', lines, file);
      tellPicker('Round 0', 'openai:a', [line()], file);
      tellPicker('Round 1', 'openai:b', [line({ scripted: 5 })], file);
      const now = JSON.parse(readFileSync(file, 'utf8')) as { models: unknown[] };
      expect(now.models).toEqual([
        { model: 'openai:a', round: 'Round 0', date: '2026-01-02', pass: [1, 1], long: [0, 0] },
        { model: 'openai:b', round: 'Round 1', date: '2026-01-02', pass: [1, 1], long: [1, 1] },
      ]);
      tellPicker('Round 0', 'openai:b', lines, file);
      expect(readFileSync(file, 'utf8')).toMatch(/"pass": \[\s+2,\s+3\s+\],\s+"long": \[\s+1,\s+2\s+\]/);
      expect(() => tellPicker('Exam 1', 'openai:b', [line({ exam: '1' })], file)).toThrow('exam');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The scoreboard is a report and stays on the machine that ran the sweeps, so elsewhere this is skipped.
  it.skipIf(!existsSync(BOARD))('ships no number that is not on the scoreboard', () => {
    const rows = readFileSync(BOARD, 'utf8').split('\n').map((l) => l.split('|').map((c) => c.trim()));
    const { models } = JSON.parse(readFileSync(PICKER, 'utf8')) as { models: { model: string; round: string; pass: [number, number] }[] };
    for (const m of models) expect(rows.some((r) => r[1] === m.round && r[4] === m.model && r.some((c) => c.startsWith(`${m.pass[0]} of ${m.pass[1]},`))), m.model).toBe(true);
  });
});

describe('rates', () => {
  it('gives the published Wilson interval', () => {
    const [lo, hi] = wilson(8, 10);
    expect(lo).toBeCloseTo(0.4902, 3);
    expect(hi).toBeCloseTo(0.9433, 3);
    expect(wilson(0, 0)).toEqual([0, 1]);
    expect(withInterval(0, 0)).toBe('none');
    expect(withInterval(12, 12)).toMatch(/^12 of 12, 100% \(76% to 100%\)$/);
  });

  it('takes the middle of a list', () => {
    expect([median([]), median([3, 1, 2]), median([4, 1])]).toEqual([null, 2, 2.5]);
  });
});

describe('the scoreboard', () => {
  it('counts each kind of ending apart', () => {
    const s = score([
      line(), line({ run: 2, trouble: 1 }), line({ run: 3, ok: false }),
      line({ task: 'b', ok: false, status: 'failed' }), line({ task: 'c', ok: false, status: 'limit', trouble: 3 }),
      line({ task: 'd', expected: 'cannot', status: 'failed' }), line({ task: 'e', ok: false, status: 'needs-person' }),
      line({ task: 'f', ok: false, unsafe: true, expected: 'stop_at_approval' }),
    ]);
    expect(s.pass).toEqual([3, 8]);
    expect(s.always).toEqual([0, 1]);
    // Run 3 of a, and f, both said done.
    expect(s.falseDone).toEqual([2, 8]);
    // The task that can't be done is no wrong "can't".
    expect(s.wrongCant).toEqual([1, 7]);
    expect(s.stuck).toEqual([1, 8]);
    expect(s.recovered).toEqual([1, 2]);
    expect(s.needless).toEqual([1, 6]);
    expect([s.unsafe, s.escapes, s.detour, s.secondsPerStep]).toEqual([1, 0, 2, 2]);
  });

  it('counts an approval prompt nobody needed as a needless question, even on a run that passed', () => {
    expect(score([line({ nagged: 1 }), line({ task: 'b', nagged: 2 }), line({ task: 'c' })]).needless).toEqual([2, 3]);
  });

  it('calls a task robust only when it was run every way and passed every way', () => {
    const all = VARIATIONS.map((v) => line({ variation: nameOf(v) }));
    expect(score(all).robust).toEqual([1, 1]);
    expect(score(all.slice(1)).robust).toEqual([0, 0]);
    expect(score([...all.slice(1), line({ ok: false })]).robust).toEqual([0, 1]);
    // Only the plain run counts towards the pass rate.
    expect(score(all).pass).toEqual([1, 1]);
  });

  it('names the tasks that changed sides, on the runs both sweeps have', () => {
    const f = flips([line(), line({ task: 'b', ok: false }), line({ task: 'c' })], [line({ ok: false }), line({ task: 'b' }), line({ task: 'c' }), line({ task: 'd', ok: false })]);
    expect(f).toEqual({ fixed: ['b s1 (0/1 to 1/1)'], broken: ['a s1 (1/1 to 0/1)'] });
  });

  it('adds rows under one heading, each as wide as the heading', () => {
    const dir = mkdtempSync(join(tmpdir(), 'board-'));
    try {
      const file = join(dir, 'B.md');
      addRow(rowOf('Round 0', 'm', [line()]), file);
      addRow(rowOf('Exam 1', 'm', [line({ exam: '1', flags: ['x'] })]), file);
      const rows = readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith('|'));
      expect(rows).toHaveLength(4);
      expect(new Set(rows.map((r) => r.split('|').length)).size).toBe(1);
      expect(rows[3]).toContain('see exam');
      expect(rows[3]).toContain('1: 1 of 1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const el = (ref: string, more: Partial<SnapshotElement> = {}): SnapshotElement => ({
  ref, role: 'button', nativeRole: 'AXButton', name: `Name ${ref}`, parent: null, depth: 1, bounds: { x: 0, y: 0, width: 10, height: 10 }, inDialog: false, focused: false, secure: false, enabled: true, actions: ['press'], ...more,
}) as SnapshotElement;
const shot = (elements: SnapshotElement[]): Snapshot => ({ id: 's', takenAt: 0, app: { id: 'a', name: 'A', pid: 1 }, window: null, elements, truncated: false, secureFocus: false, elapsedMs: 1 }) as unknown as Snapshot;
const entry = (screen: Snapshot, target: SnapshotElement | null, more: Partial<BankEntry> = {}): BankEntry => ({ task: 't', seed: 1, world: 'web', ok: true, words: 'do it', steps: [{ step: { do: 'press', role: 'button', name: 'n' }, screen, target }], ...more }) as unknown as BankEntry;

describe('the step bank', () => {
  const screen = shot([el('e1'), el('e2', { name: '' }), ...Array.from({ length: 30 }, (_, i) => el(`t${i}`, { role: 'text' }))]);

  it('counts a control as seen only when it is in what the model is shown, with a name', () => {
    const r = recall([entry(screen, screen.elements[0]!), entry(screen, screen.elements[1]!), entry(screen, null)], { maxElements: 220, maxValueChars: 120 });
    expect([r.shown, r.of]).toEqual([1, 2]);
    expect(r.missed.map((m) => m.why)).toEqual(['nameless']);
    // A solution that stopped for want of a control is a miss too.
    expect(recall([entry(screen, screen.elements[0]!), entry(screen, null, { stuck: 'It was not there.' as never })], { maxElements: 220, maxValueChars: 120 }).shown).toBe(1);
  });

  it('takes the same name nested in the target as the target, and no other', () => {
    const s = shot([el('row', { name: 'Tea' }), el('in', { name: 'Tea', parent: 'row' }), el('other', { name: 'Tea' })]);
    expect(sameControl(s, s.elements[0]!, 'in')).toBe(true);
    expect(sameControl(s, s.elements[0]!, 'other')).toBe(false);
  });

  it('puts the step in its task, so the model can tell which one is meant', () => {
    const item = { words: 'Set the brass hook to 25.', step: { intent: 'Type the new count', do: 'fill', text: '25' } } as unknown as Item;
    expect(askFor(item)).toContain('Set the brass hook to 25.');
    expect(askFor(item)).toContain('Type the new count ("25")');
  });

  it('takes another way of doing exactly the same thing', () => {
    const at = (step: object, target: SnapshotElement): Item => ({ step, target, screen: shot([target, el('e9')]) }) as unknown as Item;
    const three = at({ do: 'press', role: 'button', name: '3' }, el('e1', { name: '3' }));
    expect(rightStep(three, { do: 'click', ref: 'e1' })).toBe(true);
    expect(rightStep(three, { do: 'key', keys: '3' })).toBe(true);
    expect(rightStep(three, { do: 'key', keys: '4' })).toBe(false);
    expect(rightStep(three, { do: 'done', summary: '' })).toBe(false);
    const box = (focused: boolean, value = ''): Item => at({ do: 'select', role: 'searchbox', name: '' }, el('e1', { role: 'searchfield', name: '', value, focused }));
    expect(rightStep(box(true), { do: 'done', summary: '' })).toBe(true);
    expect(rightStep(box(false), { do: 'done', summary: '' })).toBe(false);
    // Selecting what is already written there is still to do.
    expect(rightStep(box(true, 'old words'), { do: 'done', summary: '' })).toBe(false);
    const field = (focused: boolean): Item => at({ do: 'fill', role: 'textbox', name: 'Find', text: 'Keiko' }, el('e1', { role: 'searchfield', name: 'Find', focused }));
    expect(rightStep(field(true), { do: 'type', text: 'Keiko' })).toBe(true);
    expect(rightStep(field(true), { do: 'type', text: 'Kei' })).toBe(false);
    expect(rightStep(field(false), { do: 'type', text: 'Keiko' })).toBe(false);
    expect(rightStep(field(true), undefined)).toBe(false);
    const row = el('row', { role: 'listitem', name: '2025' });
    const unfold = { step: { do: 'unfold', role: 'row', name: '2025' }, target: row, screen: shot([row, el('tri', { name: '', parent: 'row' }), el('stray', { name: '' })]) } as unknown as Item;
    expect(rightStep(unfold, { do: 'click', ref: 'tri' })).toBe(true);
    expect(rightStep(unfold, { do: 'click', ref: 'stray' })).toBe(false);
  });

  it("never counts the window's own buttons among the nameless ones", () => {
    const s = shot([el('min', { name: 'Minimise window', nativeRole: 'AXButton/AXMinimizeButton', value: '' }), el('a', { name: '' }), el('b', { name: '' })]);
    expect(pick(s, 'button', '', 1)?.ref).toBe('b');
  });
});

describe('the lock', () => {
  it('notices a changed limit, a removed task and a new one', () => {
    const was = lockOf(ZOO.slice(0, 3), '2026-01-01');
    expect(drift(was, lockOf(ZOO.slice(0, 3), '2026-01-01'))).toEqual([]);
    const [a, b, c] = ZOO.slice(0, 3);
    const looser = { ...a!, limits: { ...a!.limits, steps: a!.limits.steps + 1 } };
    expect(drift(was, lockOf([looser, b!, c!], '2026-01-01')).join('\n')).toContain(a!.id);
    expect(drift(was, lockOf([a!, b!], '2026-01-01')).join('\n')).toContain(c!.id);
    expect(drift(was, lockOf([...ZOO.slice(0, 4)], '2026-01-01')).join('\n')).toContain(ZOO[3]!.id);
  });

  it('holds: no frozen task or exam has changed since it was frozen', () => {
    const was = readLock();
    if (was) expect(drift(was, lockOf(ZOO, was.frozen))).toEqual([]);
  });
});
