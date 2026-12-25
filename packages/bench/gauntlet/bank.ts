// The step bank: every step of every proven solution, with what was on screen and which
// control was right. Two quick measures come out of it, and neither needs the desktop.
// Both are proxies. Only a full sweep counts as proof.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { contextBlock, DEFAULT_SCREEN, describeScreen, instructionsFor, REPLY_SCHEMA, screenBlock, type Flags, type ModelAction, type ScreenOptions } from '@bungee/core';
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
  /** The whole task, as the person put it. */
  words: string;
}

/** Where the proven solutions are kept: one folder for everyday driving, one per set of behaviours being measured. */
export const bankName = (tryOut?: readonly string[]): string => {
  const on = (tryOut ?? []).filter((f) => !SAME_SCREENS.has(f));
  const name = ['steps', ...on].join('+');
  // A folder name has a limit of its own, and many behaviours at once go past it.
  return name.length <= 160 ? name : `steps+${on.length}-${createHash('sha256').update(name).digest('hex').slice(0, 10)}`;
};
/** Behaviours that change what is made of a screen, not what is on it: they share the everyday folder. */
const SAME_SCREENS: ReadonlySet<string> = new Set(['whole-text', 'count-said', 'nothing-in-front', 'made-up-names', 'telling-state', 'what-changed', 'said-no']);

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
  return bank.flatMap((b) => b.steps.map((s, i) => ({ ...s, id: `${b.task}~s${b.seed}#${i + 1}`, world: b.world, words: b.words }))).filter((s) => s.target !== null);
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

/** The task, then the one step to take now with the value it needs. A step alone often can't say which row or field it means. */
export function askFor(s: Pick<Item, 'step' | 'words'>): string {
  const value = s.step.text && s.step.do !== 'spot' ? ` (${JSON.stringify(s.step.text)})` : '';
  return `${s.words}\nEverything before this step is done. The step to take now: ${s.step.intent}${value}. Do only this one step.`;
}

const refOf = (a: ModelAction | undefined): string | null => (a && 'ref' in a && typeof a.ref === 'string' ? a.ref : null);

/** Whether one control sits somewhere inside another. */
function isInside(screen: Snapshot, ref: string, top: string): boolean {
  const by = new Map(screen.elements.map((e) => [e.ref, e]));
  for (let p = by.get(ref)?.parent; p; p = by.get(p)?.parent) if (p === top) return true;
  return false;
}

/** The right control, or one with the same name that wraps it or sits inside it. */
export function sameControl(screen: Snapshot, gold: SnapshotElement, ref: string): boolean {
  if (ref === gold.ref) return true;
  const other = screen.elements.find((e) => e.ref === ref);
  if (!other || other.name !== gold.name || gold.name === '') return false;
  return isInside(screen, gold.ref, ref) || isInside(screen, ref, gold.ref);
}

/** Whether the model's action does the step: on the right control, or in another way that comes to exactly the same. */
export function rightStep(s: Pick<Item, 'step' | 'screen' | 'target'>, a: ModelAction | undefined): boolean {
  const gold = s.target!;
  const ref = refOf(a);
  if (ref !== null) {
    if (sameControl(s.screen, gold, ref)) return true;
    // A row is unfolded by the unnamed triangle inside it.
    const at = s.screen.elements.find((e) => e.ref === ref);
    return s.step.do === 'unfold' && a?.do === 'click' && at?.role === 'button' && at.name === '' && isInside(s.screen, ref, gold.ref);
  }
  // The key a button is named after.
  if (a?.do === 'key') return s.step.do === 'press' && a.keys.toLowerCase() === gold.name.trim().toLowerCase();
  // The cursor is already where the step wants it.
  if (a?.do === 'type') return gold.focused && (s.step.do === 'fill' || s.step.do === 'type') && a.text === s.step.text;
  if (a?.do === 'done') return gold.focused && (s.step.do === 'focus' || (s.step.do === 'select' && !gold.value));
  return false;
}

export interface Choice {
  id: string;
  ok: boolean;
  got: string;
  want: string;
  intent: string;
}

export interface BankOptions {
  /** The folder under `sandbox/`. */
  from?: string;
  budget: number;
  screen?: ScreenOptions;
  only?: string[];
  /** Screens from reported runs. */
  reported?: BankEntry[];
  /** Which behaviours are on, for the words the model is given. */
  flags?: Flags;
}

/** Shows the model each screen once, with the step in words, and sees whether it picks the right control. */
export async function accuracy(bank: BankEntry[], spec: string, o: BankOptions, say: (s: string) => void): Promise<{ choices: Choice[]; costUsd: number; notShown: number }> {
  const m = await resolveModel(parseModel(spec), { env: process.env, baseUrl: null });
  if (!m.ok) throw new Error(`${m.skipped.spec}: ${m.skipped.why}`);
  const model = m.model as AgentModel & { price: typeof m.model.price };
  const options = o.screen ?? DEFAULT_SCREEN;
  // A solution the judge turned down may have pressed the wrong thing, so its steps teach nothing.
  const all = itemsOf(bank.filter((b) => b.ok || b.stuck)).filter((s) => !o.only?.length || o.only.some((x) => s.id.startsWith(x)));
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
          const reply = provider.stream({ system: instructionsFor(o.flags), messages: [{ role: 'user', content: [{ type: 'text', text }] }], schema: REPLY_SCHEMA, maxOutputTokens: 2000, temperature: 0, thinking: 'low' }, AbortSignal.timeout(60_000));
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
        choices.push({ id: s.id, ok: rightStep(s, first), got: `${first?.do ?? 'nothing'}${what}`.slice(0, 120), want: `${s.target!.role} "${s.target!.name.slice(0, 60)}"`, intent: s.step.intent });
      }
    } finally {
      await provider.close?.();
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  return { choices: choices.sort((a, b) => a.id.localeCompare(b.id)), costUsd, notShown: all.length - items.length };
}

export async function bankReport(models: string[], o: BankOptions, say: (s: string) => void): Promise<void> {
  await reportOn(readBank(resolve('sandbox', o.from ?? bankName())), 'solutions', models, o, say);
  // Counted apart: these are screens somebody reported, picked because a run went wrong there.
  if (o.reported?.length) await reportOn(o.reported, 'reported screens', models, o, say);
}

async function reportOn(bank: BankEntry[], kind: string, models: string[], o: BankOptions, say: (s: string) => void): Promise<void> {
  const r = recall(bank, o.screen);
  say(`Target recall: ${withInterval(r.shown, r.of)} over ${bank.length} ${kind}.`);
  for (const x of r.missed) say(`  ${x.why.padEnd(10)} ${x.id}: ${x.intent}`);
  for (const spec of models) {
    const a = await accuracy(bank, spec, o, say);
    say(`Step accuracy, ${spec}: ${withInterval(a.choices.filter((p) => p.ok).length, a.choices.length)}. ${a.notShown} left out because the control was not shown. US$${a.costUsd.toFixed(3)}.`);
    for (const p of a.choices.filter((x) => !x.ok)) say(`  ${p.id}: "${p.intent}" wanted ${p.want}, got ${p.got}`);
  }
}
