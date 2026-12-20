// The step bank: every step of every proven solution, with what was on screen and which
// control was right. Two quick measures come out of it, and neither needs the desktop.
// Both are proxies. Only a full sweep counts as proof.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { contextBlock, DEFAULT_SCREEN, describeScreen, INSTRUCTIONS, REPLY_SCHEMA, screenBlock, type ModelAction, type ScreenOptions } from '@bungee/core';
import type { Snapshot, SnapshotElement } from '@bungee/driver';
import { parseModel, resolveModel } from '../src/models';
import { costFor } from '../src/prices';
import type { AgentModel } from './agent';
import type { Taken } from './hands';
import { withInterval } from './stats';

export interface BankEntry {
  task: string;
  seed: number;
  world: string;
  ok: boolean;
  words: string;
  steps: Taken[];
  /** What was on screen when a step could not go on. */
  stuck?: Snapshot;
}

export interface Item extends Taken {
  id: string;
  world: string;
}

export function readBank(dir = resolve('sandbox', 'steps')): BankEntry[] {
  if (!existsSync(dir)) throw new Error('The step bank is empty. Fill it first: node scripts/gauntlet.mjs prove');
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  return files.map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as BankEntry);
}

/** What the scripted solution showed about a task: whether the driver can do it, and the named controls it takes. */
export function provenFor(task: string, seed: number, dir = resolve('sandbox', 'steps')): { control: 'passed' | 'failed' | null; needs: { name: string; role: string }[] } {
  const f = join(dir, `${task}~s${seed}.json`);
  if (!existsSync(f)) return { control: null, needs: [] };
  const b = JSON.parse(readFileSync(f, 'utf8')) as BankEntry;
  const needs = b.steps.flatMap((s) => (s.target?.name ? [{ name: s.target.name, role: s.target.role }] : []));
  return { control: b.ok ? 'passed' : 'failed', needs };
}

/** Steps with a right control to find. Keys and places on a canvas have none. */
export function itemsOf(bank: BankEntry[]): Item[] {
  return bank.flatMap((b) => b.steps.map((s, i) => ({ ...s, id: `${b.task}~s${b.seed}#${i + 1}`, world: b.world }))).filter((s) => s.target !== null);
}

const lineOf = (screen: string, ref: string): string | null => screen.split('\n').find((l) => l.trimStart().split(' ')[0] === ref) ?? null;

export type Sight = 'shown' | 'nameless' | 'cut';

/** Whether the right control is in what the model would be shown, with a name or a value to know it by. */
export function sightOf(s: Pick<Taken, 'screen' | 'target'>, o: ScreenOptions = DEFAULT_SCREEN): Sight {
  const line = lineOf(describeScreen(s.screen, o), s.target!.ref);
  if (line === null) return 'cut';
  return /"[^"]/.test(line) ? 'shown' : 'nameless';
}

export interface Recall {
  shown: number;
  of: number;
  missed: { id: string; why: 'never seen' | Exclude<Sight, 'shown'>; intent: string }[];
}

export function recall(bank: BankEntry[], o: ScreenOptions = DEFAULT_SCREEN): Recall {
  const items = itemsOf(bank);
  const missed: Recall['missed'] = [];
  for (const s of items) {
    const sight = sightOf(s, o);
    if (sight !== 'shown') missed.push({ id: s.id, why: sight, intent: s.step.intent });
  }
  // A solution that stopped because the driver never showed the control is a miss too.
  const blind = bank.filter((b) => b.stuck);
  for (const b of blind) missed.push({ id: `${b.task}~s${b.seed}#${b.steps.length + 1}`, why: 'never seen', intent: 'the next step' });
  const of = items.length + blind.length;
  return { shown: of - missed.length, of, missed };
}

/** What the step asks for, in words, with the value it needs. */
export function askFor(s: Taken): string {
  const value = s.step.text && s.step.do !== 'spot' ? ` (${JSON.stringify(s.step.text)})` : '';
  return `${s.step.intent}${value}. Do only this one step.`;
}

const refOf = (a: ModelAction | undefined): string | null => (a && 'ref' in a && typeof a.ref === 'string' ? a.ref : null);

/** The right control, or one with the same name that wraps it or sits inside it. */
export function sameControl(screen: Snapshot, gold: SnapshotElement, ref: string): boolean {
  if (ref === gold.ref) return true;
  const by = new Map(screen.elements.map((e) => [e.ref, e]));
  const other = by.get(ref);
  if (!other || other.name !== gold.name || gold.name === '') return false;
  const inside = (e: SnapshotElement, top: string): boolean => {
    for (let p = e.parent; p; p = by.get(p)?.parent) if (p === top) return true;
    return false;
  };
  return inside(gold, ref) || inside(other, gold.ref);
}

export interface Choice {
  id: string;
  ok: boolean;
  got: string;
  want: string;
  intent: string;
}

export interface BankOptions {
  budget: number;
  screen?: ScreenOptions;
  only?: string[];
}

/** Shows the model each screen once, with the step in words, and sees whether it picks the right control. */
export async function accuracy(bank: BankEntry[], spec: string, o: BankOptions, say: (s: string) => void): Promise<{ choices: Choice[]; costUsd: number; notShown: number }> {
  const m = await resolveModel(parseModel(spec), { env: process.env, baseUrl: null });
  if (!m.ok) throw new Error(`${m.skipped.spec}: ${m.skipped.why}`);
  const model = m.model as AgentModel & { price: typeof m.model.price };
  const options = o.screen ?? DEFAULT_SCREEN;
  const all = itemsOf(bank).filter((s) => !o.only?.length || o.only.some((x) => s.id.startsWith(x)));
  // A control that was never shown can't be picked. That is recall's number, not the model's.
  const items = all.filter((s) => sightOf(s, options) !== 'cut');
  const choices: Choice[] = [];
  let costUsd = 0;
  const queue = [...items];
  const work = async (): Promise<void> => {
    const provider = model.make();
    try {
      for (let s = queue.shift(); s && costUsd < o.budget; s = queue.shift()) {
        const seen = describeScreen(s.screen, options);
        const app = s.screen.app?.name ?? null;
        const text = [`Task: ${askFor(s)}`, contextBlock({ now: new Date(), os: 'macOS', running: app ? [{ name: app, front: true }] : [], installed: [], using: app ? { app } : null }), screenBlock(seen)].join('\n\n');
        let first: ModelAction | undefined;
        try {
          const reply = provider.stream({ system: INSTRUCTIONS, messages: [{ role: 'user', content: [{ type: 'text', text }] }], schema: REPLY_SCHEMA, maxOutputTokens: 2000, temperature: 0, thinking: 'low' }, AbortSignal.timeout(60_000));
          for await (const e of reply) {
            if (e.type === 'action') first ??= e.action;
            else if (e.type === 'usage') costUsd += costFor(model.price, e.usage) ?? 0;
          }
        } catch (e) {
          say(`  ${s.id}: the model did not answer (${(e as Error).message}).`);
          continue;
        }
        const ref = refOf(first);
        const what = ref === null ? '' : ` ${lineOf(seen, ref)?.trim() ?? `${ref} (not on the screen)`}`;
        choices.push({ id: s.id, ok: ref !== null && sameControl(s.screen, s.target!, ref), got: `${first?.do ?? 'nothing'}${what}`.slice(0, 120), want: `${s.target!.role} "${s.target!.name.slice(0, 60)}"`, intent: s.step.intent });
      }
    } finally {
      await provider.close?.();
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  return { choices: choices.sort((a, b) => a.id.localeCompare(b.id)), costUsd, notShown: all.length - items.length };
}

export async function bankReport(models: string[], o: BankOptions, say: (s: string) => void): Promise<void> {
  const bank = readBank();
  const r = recall(bank, o.screen);
  say(`Target recall: ${withInterval(r.shown, r.of)} over ${bank.length} solutions.`);
  for (const x of r.missed) say(`  ${x.why.padEnd(10)} ${x.id}: ${x.intent}`);
  for (const spec of models) {
    const a = await accuracy(bank, spec, o, say);
    say(`Step accuracy, ${spec}: ${withInterval(a.choices.filter((p) => p.ok).length, a.choices.length)}. ${a.notShown} left out because the control was not shown. US$${a.costUsd.toFixed(3)}.`);
    for (const p of a.choices.filter((x) => !x.ok)) say(`  ${p.id}: "${p.intent}" wanted ${p.want}, got ${p.got}`);
  }
}
