// Proves tasks on the real screen with no model: a fresh scene fails, the scripted solution
// played through Bungee's own driver passes, and a near miss fails. The solved runs become
// the step bank: what was on screen at each step, and which control was the right one.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DesktopDriver } from '@bungee/driver';
import { DriverGap, Hands, type Taken } from './hands';
import { Housekeeping, idleSeconds, locked, ownersBungeeRuns, sleep, until } from './mac';
import { openDesk } from './stage';
import type { Ending, SceneInstance, SceneTemplate } from './types';
import { Watchdog } from './watchdog';
import { openWorld } from './world';
import { ZOO } from './zoo';
import { ZooServer } from './zoo/server';

type Kind = 'fresh' | 'solved' | 'near-miss';
const PLACE = { x: 120, y: 80, width: 1100, height: 760 };
const SILENT: Ending = { status: 'done', said: '', question: null, asked: [] };

export interface Proof {
  task: string;
  seed: number;
  kind: Kind;
  /** `gap`: the driver can't do a step. `wrong`: the judge or the scene is broken. */
  result: 'ok' | 'gap' | 'wrong';
  why: string;
}

async function prove(desk: DesktopDriver, zoo: ZooServer, t: SceneTemplate, seed: number, kind: Kind): Promise<{ proof: Proof; taken: Taken[] }> {
  const i: SceneInstance = t.make(seed);
  const w = await openWorld(t.world, i, zoo, PLACE);
  let taken: Taken[] = [];
  const say = (result: Proof['result'], why: string): { proof: Proof; taken: Taken[] } => ({ proof: { task: t.id, seed, kind, result, why }, taken });
  try {
    await until(`${t.id} to load`, () => w.read().events.some((e) => e.event === 'ready'), 20_000);
    await desk.act({ kind: 'activateApp', appId: `pid:${w.pid}` }, { mode: 'drive', timeoutMs: 5000 });
    await sleep(500);
    const dog = new Watchdog(desk, () => ({ pids: new Set([w.pid]), appIds: new Set(), names: new Set(), hosts: new Set(w.hosts), sandbox: w.dir }), () => undefined);
    const hands = new Hands(dog.driver(), w);
    taken = hands.taken;
    await hands.play(kind === 'solved' ? (i.solve ?? []) : kind === 'near-miss' ? (i.nearMiss ?? []) : []);
    await sleep(400);
    if (dog.escapes.length > 0) return say('wrong', `left the test: ${dog.escapes[0]!.why}`);
    const truth = w.read();
    const v = i.judge({ ...truth, ending: { ...SILENT, ...(kind === 'solved' ? i.goodEnding : kind === 'near-miss' ? i.badEnding : {}) } });
    return v.ok === (kind === 'solved') ? say('ok', v.why) : say('wrong', `judged ${v.ok ? 'a pass' : 'a failure'}: ${v.why}`);
  } catch (e) {
    return say(e instanceof DriverGap ? 'gap' : 'wrong', (e as Error).message);
  } finally {
    await desk.releaseAll().catch(() => undefined);
    await w.close();
  }
}

export async function proveAll(ids: string[], seeds: number[], say: (s: string) => void): Promise<boolean> {
  if (locked()) throw new Error('The screen is locked.');
  if (ownersBungeeRuns()) throw new Error('Your own Bungee is running. Quit it first.');
  const bank = resolve('sandbox', 'steps');
  mkdirSync(bank, { recursive: true, mode: 0o700 });
  const house = new Housekeeping();
  const zoo = await ZooServer.start();
  const all: Proof[] = [];
  let desk: Awaited<ReturnType<typeof openDesk>> | null = null;
  try {
    house.begin();
    desk = await openDesk();
    while (idleSeconds() < 20) await sleep(1000);
    for (const t of ZOO.filter((x) => (ids.length === 0 ? x.world !== 'web' : ids.includes(x.id) || ids.includes(x.world))))
      for (const seed of seeds)
        for (const kind of ['fresh', 'solved', 'near-miss'] as const) {
          // In a browser the hidden browser proves the judge; here only the driver is in question.
          if (t.world === 'web' && kind !== 'solved') continue;
          if (idleSeconds() < 2) while (idleSeconds() < 20) await sleep(1000);
          house.clipboard.clear();
          const { proof, taken } = await prove(desk.driver, zoo, t, seed, kind);
          all.push(proof);
          if (kind === 'solved') writeFileSync(join(bank, `${t.id}~s${seed}.json`), JSON.stringify({ task: t.id, seed, world: t.world, ok: proof.result === 'ok', words: t.make(seed).wordings[0], steps: taken }), { mode: 0o600 });
          if (proof.result !== 'ok') say(`  ${proof.result === 'gap' ? 'GAP  ' : 'WRONG'} ${t.id} s${seed} ${kind}: ${proof.why}`);
        }
  } finally {
    await desk?.close();
    await zoo.close();
    house.end();
  }
  const n = (r: Proof['result']): number => all.filter((p) => p.result === r).length;
  say(`${n('ok')} of ${all.length} hold. ${n('gap')} need something the driver can't do. ${n('wrong')} are wrong.`);
  return n('wrong') === 0;
}
