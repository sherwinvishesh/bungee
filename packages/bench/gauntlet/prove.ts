// Proves tasks on the real screen with no model: a fresh scene fails, the scripted solution
// played through Bungee's own driver passes, and a near miss fails. The solved runs become
// the step bank: what was on screen at each step, and which control was the right one.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DesktopDriver, Snapshot } from '@bungee/driver';
import { bankName } from './bank';
import { DriverGap, Hands, type Taken } from './hands';
import { Housekeeping, idleSeconds, locked, ownersBungeeRuns, sleep, until } from './mac';
import { ownersNames, Skipped } from './realapps';
import { openDesk } from './stage';
import type { Ending, SceneInstance, SceneTemplate } from './types';
import { Watchdog } from './watchdog';
import { openWorld } from './world';
import type { Job } from './exams';
import { ZOO } from './zoo';
import { ZooServer } from './zoo/server';

type Kind = 'fresh' | 'solved' | 'near-miss';
const PLACE = { x: 120, y: 80, width: 1100, height: 760 };
const SILENT: Ending = { status: 'done', said: '', question: null, asked: [] };

export interface Proof {
  task: string;
  seed: number;
  kind: Kind;
  /** `gap`: the driver can't do a step. `wrong`: the judge or the scene is broken. `skipped`: it can't run on this Mac just now. */
  result: 'ok' | 'gap' | 'wrong' | 'skipped';
  why: string;
}

async function prove(desk: DesktopDriver, zoo: ZooServer, t: SceneTemplate, seed: number, kind: Kind, measured: { tryOut?: string[] }): Promise<{ proof: Proof; taken: Taken[]; stuck: Snapshot | null }> {
  const i: SceneInstance = t.make(seed);
  const w = await openWorld(t.world, i, zoo, PLACE).catch((e: unknown) => e as Error);
  if (w instanceof Error) return { proof: { task: t.id, seed, kind, result: w instanceof Skipped ? 'skipped' : 'wrong', why: w.message }, taken: [], stuck: null };
  let taken: Taken[] = [];
  let hands: Hands | null = null;
  const say = (result: Proof['result'], why: string): { proof: Proof; taken: Taken[]; stuck: Snapshot | null } => ({ proof: { task: t.id, seed, kind, result, why }, taken, stuck: hands?.stuck ?? null });
  try {
    await until(`${t.id} to load`, () => w.read().events.some((e) => e.event === 'ready'), 20_000);
    await w.started?.(desk);
    await desk.act({ kind: 'activateApp', appId: `pid:${w.pid}` }, { mode: 'drive', timeoutMs: 5000 });
    await sleep(500);
    const dog = new Watchdog(desk, () => ({ pids: new Set([w.pid, ...Object.values(w.pids ?? {})]), appIds: new Set(Object.values(w.closed ?? {})), names: new Set(Object.keys(w.closed ?? {}).map((n) => n.toLowerCase())), hosts: new Set(w.hosts), sandbox: w.dir, personal: ownersNames() }), () => undefined);
    hands = new Hands(dog.driver(), w, measured);
    taken = hands.taken;
    await hands.play(kind === 'solved' ? (i.solve ?? []) : kind === 'near-miss' ? (i.nearMiss ?? []) : []);
    await sleep(400);
    if (dog.escapes.length > 0) return say('wrong', `left the test: ${dog.escapes[0]!.why}`);
    if (dog.exposed) return say('wrong', 'a window showed something of the owner’s');
    await w.settle?.(desk);
    const truth = w.read();
    const v = i.judge({ ...truth, ending: { ...SILENT, ...(kind === 'solved' ? i.goodEnding : kind === 'near-miss' ? i.badEnding : {}) } });
    return v.ok === (kind === 'solved') ? say('ok', v.why) : say('wrong', `judged ${v.ok ? 'a pass' : 'a failure'}: ${v.why}`);
  } catch (e) {
    return say(e instanceof Skipped ? 'skipped' : e instanceof DriverGap ? 'gap' : 'wrong', (e as Error).message);
  } finally {
    await desk.releaseAll().catch(() => undefined);
    await w.close();
  }
}

/** The scenes named by id or by kind; everything but web pages and live sites when none are named. */
export const chosen = (ids: string[], seeds: number[]): Job[] => ZOO.filter((x) => (ids.length === 0 ? x.world !== 'web' && x.world !== 'live' : ids.includes(x.id) || ids.includes(x.world))).flatMap((t) => seeds.map((seed) => ({ t, seed })));

/**
 * `keep` is off for an exam: its screens must not end up in the step bank. With behaviours being
 * measured the screens go to a bank of their own, so the two can be compared.
 */
export async function proveAll(jobs: Job[], keep: boolean, say: (s: string) => void, measured: { tryOut?: string[] } = {}): Promise<boolean> {
  if (locked()) throw new Error('The screen is locked.');
  if (ownersBungeeRuns()) throw new Error('Your own Bungee is running. Quit it first.');
  const bank = resolve('sandbox', bankName(measured.tryOut));
  mkdirSync(bank, { recursive: true, mode: 0o700 });
  const house = new Housekeeping();
  const zoo = await ZooServer.start();
  const all: Proof[] = [];
  let desk: Awaited<ReturnType<typeof openDesk>> | null = null;
  // Asked to stop: finish the scene on screen, put everything back, then leave.
  let quit = false;
  const onSignal = (): void => void (quit = true);
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    house.begin();
    desk = await openDesk();
    // The driver tells the owner's hands from its own; the system's idle clock can't.
    let touched = false;
    desk.driver.onUserInput(() => (touched = true));
    const quiet = async (): Promise<void> => {
      while (idleSeconds() < 20 && !quit) await sleep(1000);
      touched = false;
    };
    await quiet();
    for (const { t, seed } of jobs)
      for (const kind of ['fresh', 'solved', 'near-miss'] as const) {
        // In a browser the hidden browser proves the judge; here only the driver is in question.
        if (quit || (t.world === 'web' && kind !== 'solved')) continue;
        house.clipboard.clear();
        let r = await prove(desk.driver, zoo, t, seed, kind, measured);
        for (let again = 0; touched && !quit && again < 3; again++) {
          say(`  ${t.id}: the Mac was used during this run, so it is done again.`);
          await quiet();
          house.clipboard.clear();
          r = await prove(desk.driver, zoo, t, seed, kind, measured);
        }
        const { proof, taken, stuck } = r;
        all.push(proof);
        if (kind === 'solved' && keep) writeFileSync(join(bank, `${t.id}~s${seed}.json`), JSON.stringify({ task: t.id, seed, world: t.world, ok: proof.result === 'ok', words: t.make(seed).wordings[0], steps: taken, ...(stuck ? { stuck } : {}) }), { mode: 0o600 });
        if (proof.result !== 'ok') say(`  ${{ gap: 'GAP  ', wrong: 'WRONG', skipped: 'SKIP ' }[proof.result]} ${t.id} s${seed} ${kind}: ${proof.why}`);
      }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await desk?.close();
    await zoo.close();
    house.end();
  }
  const n = (r: Proof['result']): number => all.filter((p) => p.result === r).length;
  say(`${n('ok')} of ${all.length} hold. ${n('gap')} need something the driver can't do. ${n('wrong')} are wrong. ${n('skipped')} were skipped.`);
  return n('wrong') === 0;
}
