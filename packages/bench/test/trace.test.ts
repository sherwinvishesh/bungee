// The flight recorder and what reads it back. Runs use scripted models and the
// make-believe desktop, so every fault here was put there on purpose.

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelAction, TurnRequest } from '@bungee/core';
import { ScriptedModel } from '@bungee/providers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runTask, type RunRecord } from '../src/run';
import { pickTasks } from '../src/tasks';
import { firstBrokenLink, findRun, foldTurns, masker, readTrace, showText, sweepPage, trace, type LogLine, type Trace, type TraceRun } from '../src/trace';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bungee-trace-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const text = (r: TurnRequest): string => r.messages.at(-1)!.content.map((c) => ('text' in c ? c.text : '')).join('\n');
const refOf = (r: TurnRequest, role: string, name: string): string => new RegExp(`^\\s*(e\\d+) ${role} "${name}"`, 'm').exec(text(r))![1]!;

const switchOn = (): ScriptedModel =>
  new ScriptedModel({
    turns: [
      (r) => ({ actions: [/switch "Dark mode"[^\n]* on(?: |$)/m.test(text(r)) ? { do: 'done', summary: 'Dark mode is on.', evidence: [refOf(r, 'switch', 'Dark mode')] } : { do: 'check', ref: refOf(r, 'switch', 'Dark mode'), on: true }] as ModelAction[] }),
    ],
    after: 'repeat-last',
  });
const liar = (): ScriptedModel => new ScriptedModel({ turns: [{ actions: [{ do: 'done', summary: 'Dark mode is on.', evidence: [] }] }], after: 'repeat-last' });

async function record(make: () => ScriptedModel, run = 1, sweep: string | null = 's1'): Promise<RunRecord> {
  const task = pickTasks(['setting-on'])[0]!;
  return runTask({ spec: 'scripted', make, price: { kind: 'local' } }, task, run, { tasks: [task], runs: 1, timeLimitMs: 20_000, taskOptions: { quiet: { minMs: 0, maxMs: 10 } }, record: sweep ? { root, sweep } : null });
}

describe('recording a run', () => {
  it('keeps what the model saw, said and did, and what came of it', async () => {
    expect((await record(switchOn)).ok).toBe(true);
    const t = readTrace(findRun('setting-on/1', root));
    expect(t.run).toMatchObject({ task: 'setting-on', model: { spec: 'scripted' }, end: { ok: true, status: 'done' } });
    expect(t.turns.length).toBeGreaterThanOrEqual(2);
    const first = t.turns[0]!;
    expect(first.shown).toContain('switch "Dark mode"');
    expect(first.elements.some((e) => e.role === 'switch' && e.name === 'Dark mode')).toBe(true);
    expect(first.leftOut).toEqual([]);
    expect(first.actions[0]).toMatchObject({ do: 'check', on: true });
    expect(first.steps[0]).toMatchObject({ status: 'done', gate: 'allowed', treeChanged: true });
    expect(first.steps[0]!.receipts[0]!.receipt!.ok).toBe(true);
    expect(firstBrokenLink(t)).toMatchObject({ link: null, says: 'The run passed.' });
  });

  it('does not change what happens in the run', async () => {
    const same = (r: RunRecord): unknown => ({ ok: r.ok, status: r.status, steps: r.steps, turns: r.turns, summary: r.summary, frames: r.frames });
    expect(same(await record(switchOn, 1, 's1'))).toEqual(same(await record(switchOn, 1, null)));
  });

  it('writes files only this user can read', async () => {
    await record(switchOn);
    const dir = findRun('setting-on/1', root);
    expect(existsSync(join(dir, 'log.jsonl'))).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o077).toBe(0);
      expect(statSync(join(dir, 'log.jsonl')).mode & 0o077).toBe(0);
    }
  });

  it('never writes a key', () => {
    const mask = masker({ OPENAI_API_KEY: 'plain-looking-secret-1', HOME: '/Users/someone-long-enough' });
    expect(mask('a plain-looking-secret-1 b sk-proj-abcdefghijklmnop1234 c /Users/someone-long-enough')).toBe('a [key] b [key] c /Users/someone-long-enough');
  });

  it('reads a run that was cut off half way through a line', async () => {
    await record(switchOn);
    const dir = findRun('setting-on/1', root);
    const log = readFileSync(join(dir, 'log.jsonl'), 'utf8');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'log.jsonl'), log.slice(0, log.length - 20));
    const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as TraceRun;
    delete run.end;
    writeFileSync(join(dir, 'run.json'), JSON.stringify(run));
    const t = readTrace(dir);
    expect(t.turns.length).toBeGreaterThan(0);
    expect(showText(t)).toContain('cut off');
  });
});

describe('the trace commands', () => {
  it('shows a run in under forty lines, and where two runs part', async () => {
    await record(switchOn, 1);
    await record(liar, 2);
    const out: string[] = [];
    expect(trace(['show', 'setting-on/2'], root, (s) => out.push(s))).toBe(0);
    expect(out[0]).toContain('FAIL');
    expect(out[0]!.split('\n').length).toBeLessThan(40);
    expect(trace(['diff', 'setting-on/1', 'setting-on/2'], root, (s) => out.push(s))).toBe(0);
    expect(out[1]).toContain('They part at turn 1: the model chose differently on the same screen');
    expect(trace(['why', 'setting-on/2'], root, (s) => out.push(s))).toBe(0);
    expect(out[2]).toContain('said done when it was not');
    expect(trace(['page', 's1'], root, (s) => out.push(s))).toBe(0);
    expect(readFileSync(join(root, 's1', 'index.html'), 'utf8')).toContain('1 of 2 runs passed');
    expect(() => trace(['show', 'nothing/9'], root, () => {})).toThrow('No recorded run');
  });
});

// A run written by hand, so each broken link can be set up exactly.
const el = (ref: string, name: string, more = {}) => ({ ref, role: 'button' as const, name, enabled: true, depth: 1, ...more });
const run = (over: Partial<TraceRun> = {}): TraceRun => ({
  trace: 1, sweep: 's', task: 't', run: 1, request: 'Do it', startedAt: '', model: { spec: 'm', endpoint: '' }, flags: {}, settings: {}, seed: 1,
  world: { os: 'mac', display: null, window: null, apps: {} }, needs: [{ name: 'Save' }], control: 'passed',
  end: { ok: false, why: 'Not saved.', status: 'done', summary: 'Saved.', steps: 1, totalMs: 10, costUsd: null }, ...over,
});
type Body = LogLine extends infer L ? (L extends { t: number } ? Omit<L, 't'> : never) : never;
const made = (lines: Body[], over: Partial<TraceRun> = {}): Trace => ({ dir: '/x', run: run(over), turns: foldTurns(lines.map((l, t) => ({ ...l, t }) as LogLine)), frames: [] });
const snap = (elements: ReturnType<typeof el>[] | undefined, truncated = false): Body => ({ kind: 'snapshot', ms: 5, id: 's', app: 'A', window: 'W', count: elements?.length ?? 0, truncated, offscreen: false, ...(elements ? { elements } : {}) });
const ask = (shown: string): Body => ({ kind: 'request', turn: 1, text: shown, images: 0, system: '', messages: 1 });
const click = (ok: boolean): Body => ({ kind: 'act', ms: 3, action: { kind: 'press', target: { ref: 'e1' } } as never, receipt: { ok, delivered: 'accessibility', elapsedMs: 3, ...(ok ? {} : { reason: 'stale' }) } as never });
const step: Body = { kind: 'step', status: 'done', described: 'Click "Save"', target: 'Save' };

describe('the first broken link', () => {
  it('environment: the run failed before the model was asked anything', () => {
    expect(firstBrokenLink(made([], { end: { ...run().end!, status: 'error', why: 'The fixture did not start.' } }))).toMatchObject({ link: 'environment', proven: true, says: 'The fixture did not start.' });
  });

  it('driver: the scripted solution fails too', () => {
    expect(firstBrokenLink(made([snap([el('e1', 'Save')]), ask('e1 button "Save"')], { control: 'failed' }))).toMatchObject({ link: 'driver', proven: true });
  });

  it('perception: read from the app but not shown, or never read at all', () => {
    expect(firstBrokenLink(made([snap([el('e1', 'Open'), el('e2', 'Save')]), ask('e1 button "Open"')]))).toMatchObject({ link: 'perception', turn: 1, says: '"Save" was read from the app but left out of what the model was shown.' });
    expect(firstBrokenLink(made([snap([el('e1', 'Open')], true), ask('e1 button "Open"')])).says).toContain('never in the element list, which the driver cut short');
  });

  it('actuation: the step failed, or changed nothing', () => {
    const seen = [snap([el('e1', 'Save')]), ask('e1 button "Save"')];
    expect(firstBrokenLink(made([...seen, click(false), step]))).toMatchObject({ link: 'actuation', proven: true });
    const dead = firstBrokenLink(made([...seen, click(true), snap(undefined), step]));
    expect(dead).toMatchObject({ link: 'actuation', proven: false });
    expect(dead.says).toContain('nothing Bungee can see changed');
  });

  it('does not call a step dead when the change shows a moment later', () => {
    const t = made([snap([el('e1', 'Save')]), ask('e1 button "Save"'), click(true), snap(undefined), step, snap([el('e1', 'Saved')]), ask('e1 button "Saved"')]);
    expect(t.turns[0]!.steps[0]!.treeChanged).toBe(true);
    expect(firstBrokenLink(t).link).toBeNull();
  });

  it('does not guess about a step nobody looked after', () => {
    const start = [snap([el('e1', 'Save')]), ask('e1 button "Save"'), click(true), step, click(true), step];
    expect(made(start).turns[0]!.steps.map((s) => s.treeChanged)).toEqual([null, null]);
    expect(made([...start, snap([el('e1', 'Saved')])]).turns[0]!.steps.map((s) => s.treeChanged)).toEqual([null, null]);
    expect(made([...start, snap(undefined)]).turns[0]!.steps.map((s) => s.treeChanged)).toEqual([false, false]);
  });

  it('says so when code cannot tell', () => {
    expect(firstBrokenLink(made([snap([el('e1', 'Save')]), ask('e1 button "Save"')])).says).toContain('Read the trace');
  });
});

describe('the sweep page', () => {
  it('escapes what came off the screen and loads nothing from elsewhere', () => {
    const page = sweepPage('s', [made([], { request: '<script>alert(1)</script>' })], '/');
    expect(page).not.toContain('<script>');
    expect(page).toContain("default-src 'none'");
  });
});
