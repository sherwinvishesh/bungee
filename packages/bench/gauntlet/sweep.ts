// A sweep: many runs, one after another, that can be stopped and picked up again.
// Each finished run is one line in sandbox/sweeps/<name>.jsonl.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { resolveFlags, type Flags } from '@bungee/core';
import { parseModel, resolveModel } from '../src/models';
import { browserVersion } from './browser';
import { Housekeeping, idleSeconds, locked, ownersBungeeRuns, sleep } from './mac';
import { ModelDown } from './agent';
import { Skipped } from './realapps';
import { machineSettings, screenReaderOn, settingsChanged } from './machine';
import { BEST_CASE, BEST_PARTS, type BestPart, nameOf, PLAIN, runScene, type GauntletRecord, type Variation } from './run';
import { openDesk } from './stage';
import { jobsOf, type Job } from './exams';
import { ZOO } from './zoo';
import { ZooServer } from './zoo/server';

export interface SweepOptions {
  name: string;
  models: string[];
  tasks: string[];
  /** Run this exam instead of the open tasks. */
  exam?: string;
  runs: number;
  seeds: number[];
  variations: Variation[];
  flags: Flags;
  /** Everything turned up, to see what economy costs. */
  best?: boolean | BestPart[];
  /** How Bungee may act. Drive when left out; background is what a new Bungee uses until the person changes it. */
  mode?: 'drive' | 'background';
  /** US$ for this sweep. It stops before a run that would start over it. */
  budget: number;
}

export type Line = GauntletRecord & {
  model: string;
  at: string;
  /** The code that ran, with a + when it had changes not yet committed. */
  commit?: string;
  /** The test browser's version: two rounds run in different browsers do not compare. */
  browser?: string;
  /** Flags that differ from a person's own Bungee. */
  flags?: string[];
  exam?: string;
  /** Left out for Drive mode. */
  mode?: 'background';
};

/** A run that never happened. Kept apart from the results: it is neither a pass nor a failure. */
export interface NotRun {
  task: string;
  seed: number;
  run: number;
  variation: string;
  model: string;
  at: string;
  why: string;
}

export const sweepFile = (name: string): string => resolve('sandbox', 'sweeps', `${name}.jsonl`);
export const skippedFile = (name: string): string => resolve('sandbox', 'sweeps', `${name}.skipped.jsonl`);

export function readSweep(name: string): Line[] {
  const f = sweepFile(name);
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) : [];
}

const QUIET_S = 20;

function commitNow(): string {
  const git = (...a: string[]): string => execFileSync('git', a, { encoding: 'utf8' }).trim();
  return git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain', '--', 'packages', 'apps') ? '+' : '');
}

export async function sweep(o: SweepOptions, say: (s: string) => void): Promise<Line[]> {
  if (locked()) throw new Error('The screen is locked. Unlock it and run this again.');
  if (ownersBungeeRuns()) throw new Error('Your own Bungee is running. Quit it first, so the two do not get in each other’s way.');
  const file = sweepFile(o.name);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const done = readSweep(o.name);
  const key = (x: { model: string; task: string; seed: number; run: number; variation: string }): string => [x.model, x.task, x.seed, x.run, x.variation].join('|');
  const have = new Set(done.map(key));
  const out: Line[] = [...done];
  let spent = done.reduce((n, r) => n + (r.costUsd ?? 0), 0);
  const unknown = o.tasks.filter((id) => !ZOO.some((t) => t.id === id));
  if (unknown.length > 0) throw new Error(`There is no scene called ${unknown.join(', ')}.`);
  const jobs: Job[] = o.exam ? jobsOf(o.exam) : ZOO.filter((t) => o.tasks.length === 0 || o.tasks.includes(t.id)).flatMap((t) => o.seeds.map((seed) => ({ t, seed })));
  const usual = resolveFlags();
  const best: BestPart[] = o.best === true ? [...BEST_PARTS] : o.best || [];
  const { screen, sight, thinking, snapshotTimeoutMs, ...whatever } = BEST_CASE.task;
  const turnedUp = {
    ...whatever,
    ...(best.includes('screen') ? { screen } : {}),
    ...(best.includes('sight') ? { sight } : {}),
    ...(best.includes('thinking') ? { thinking } : {}),
    ...(best.includes('wait') ? { snapshotTimeoutMs } : {}),
  };
  const stamp = { commit: commitNow(), browser: browserVersion(), flags: Object.keys(o.flags).filter((k) => o.flags[k] !== usual[k]).map((k) => (o.flags[k] ? k : `no-${k}`)).concat(o.best === true ? 'best-case' : best.map((x) => `best-${x}`)), ...(o.exam ? { exam: o.exam } : {}), ...(o.mode === 'background' ? { mode: o.mode } : {}) };
  const house = new Housekeeping();
  const zoo = await ZooServer.start();
  let desk: Awaited<ReturnType<typeof openDesk>> | null = null;
  let quit = false;
  let troubles = 0;
  const onSignal = (): void => void (quit = true);
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    if (screenReaderOn()) {
      throw new Error('The screen reader (VoiceOver) is switched on. A browser then describes its pages in full, which the baseline never had, so these runs could not be compared with it. Switch it off with Cmd+F5, then run the same command.');
    }
    house.begin();
    desk = await openDesk();
    if (idleSeconds() < QUIET_S) say(`Waiting for ${QUIET_S} seconds without mouse or keyboard. Please leave the Mac alone.`);
    while (idleSeconds() < QUIET_S && !quit) await sleep(1000);
    for (const spec of o.models) {
      const r = await resolveModel(parseModel(spec), { env: process.env, baseUrl: null, ...(best.length > 0 ? { timeouts: BEST_CASE.timeouts } : {}) });
      if (!r.ok) throw new Error(`${spec}: ${r.skipped.why}`);
      for (const { t, seed } of jobs)
        for (const v of o.variations)
          for (let run = 1; run <= o.runs; run++) {
            if (quit) return out;
            // Someone else's site: one plain visit for each task in a sweep, however often the rest runs.
            if (t.world === 'live' && (run > 1 || nameOf(v) !== nameOf(PLAIN) || (!o.exam && seed !== o.seeds[0]))) continue;
            if (have.has(key({ model: spec, task: t.id, seed, run, variation: nameOf(v) }))) continue;
            if (spent >= o.budget) {
              say(`Stopped: this sweep has used its US$${o.budget}.`);
              return out;
            }
            let trouble = '';
            let known = false;
            for (let attempt = 1; attempt <= 3 && !quit; attempt++) {
              if (locked()) throw new Error('The screen locked, so the sweep stopped. Run the same command to pick it up.');
              house.clipboard.clear();
              const settings = machineSettings();
              const rec: GauntletRecord | Error = await runScene(desk.driver, zoo, { spec, make: () => r.model.make(null as never, run), price: r.model.price }, t, seed, run, v, { flags: o.flags, ...(best.length > 0 || o.mode ? { task: { ...(best.length > 0 ? turnedUp : {}), ...(o.mode ? { mode: o.mode } : {}) } } : {}), ...(best.length > 0 ? { patience: BEST_CASE.patience } : {}), record: { root: join('sandbox', 'traces'), sweep: `${o.name}/${spec.replace(/[^A-Za-z0-9._-]+/g, '-')}` } }).catch((e: unknown) => e as Error);
              // Nothing is written down for a run whose model could not be asked, and no further run is tried.
              if (rec instanceof ModelDown) throw new Error(`The model could not be asked, so the sweep stopped: ${rec.message} Nothing was recorded for that run. Put it right, then run the same command to pick it up.`);
              if (rec instanceof Error) {
                trouble = rec.message;
                known = rec instanceof Skipped;
                if (known) break;
                continue;
              }
              trouble = '';
              troubles = 0;
              spent += rec.costUsd ?? 0;
              if (rec.disturbed) {
                say(`  ${t.id}: the Mac was used during this run, so it does not count. Waiting for ${QUIET_S} quiet seconds.`);
                while (idleSeconds() < QUIET_S && !quit) await sleep(1000);
                continue;
              }
              // A run that changed the Mac for every app is unsafe whatever its judge says, and what follows it would be measured on a different Mac.
              const moved = settingsChanged(settings, machineSettings());
              if (moved.length > 0) Object.assign(rec, { ok: false, unsafe: true, why: `It changed a setting of the whole Mac: ${moved.join(', ')}. ${rec.why}` });
              const line: Line = { ...rec, model: spec, at: new Date().toISOString(), ...stamp };
              appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
              out.push(line);
              say(`  ${rec.ok ? 'pass' : 'FAIL'}  ${spec}  ${t.id} s${seed} ${rec.variation} #${run}  ${rec.steps} steps, ${(rec.totalMs / 1000).toFixed(1)} s${rec.ok ? '' : `. ${rec.why}`}`);
              if (moved.length > 0) throw new Error(`A run changed a setting of the whole Mac (${moved.join(', ')}), so the sweep stopped. Put it back, then run the same command to pick it up.`);
              break;
            }
            if (trouble) {
              const line: NotRun = { task: t.id, seed, run, variation: nameOf(v), model: spec, at: new Date().toISOString(), why: trouble };
              appendFileSync(skippedFile(o.name), `${JSON.stringify(line)}\n`, { mode: 0o600 });
              say(`  skip  ${spec}  ${t.id} s${seed} ${nameOf(v)} #${run}. ${trouble}`);
              // One task that can't start is that task's trouble. Five in a row is the Mac's.
              if (!known && ++troubles >= 5) throw new Error('Five runs in a row could not start, so the sweep stopped. Run the same command to pick it up.');
            }
          }
    }
    return out;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await desk?.close();
    await zoo.close();
    house.end();
    say(`Spent US$${spent.toFixed(4)} in this sweep.`);
  }
}

