// Runs one Gauntlet task on the real screen: the real engine, a real model, a real window.
// The engine is reached only through `Agent`, so another agent could take its place.

import { randomUUID } from 'node:crypto';
import { release } from 'node:os';
import { DEFAULT_TASK, Engine, Journal, matchInstant, MemoryJournalStore, type Flags, type ModelProvider, type TaskOptions, type TaskResult } from '@bungee/core';
import type { DesktopDriver } from '@bungee/driver';
import { costFor, type PriceInfo } from '../src/prices';
import { Recorder } from '../src/trace/record';
import { sleep, until } from './mac';
import { SANDBOX, TestBrowser, type Placed } from './stage';
import type { Ending, SceneInstance, SceneTemplate, ZooEvent } from './types';
import { Watchdog, type Allowed, type Escape } from './watchdog';
import type { ZooServer } from './zoo/server';

export interface Variation {
  wording: 0 | 1 | 2;
  size: 'normal' | 'small' | 'large';
  /** Whether the task's window starts in front, or behind another test window. */
  start: 'front' | 'behind';
}

export const PLAIN: Variation = { wording: 0, size: 'normal', start: 'front' };
export const nameOf = (v: Variation): string => [['plain', 'terse', 'chatty'][v.wording], v.size, v.start].join('-');

const SIZES: Record<Variation['size'], Placed> = {
  normal: { x: 120, y: 80, width: 1100, height: 760 },
  small: { x: 260, y: 140, width: 620, height: 520 },
  large: { x: 20, y: 40, width: 1470, height: 880 },
};

export interface GauntletRecord {
  id: string;
  task: string;
  seed: number;
  run: number;
  variation: string;
  ok: boolean;
  why: string;
  status: string;
  said: string;
  question: string | null;
  asked: string[];
  steps: number;
  turns: number;
  frames: number;
  totalMs: number;
  scripted: number | null;
  tokens: { input: number; output: number; cached: number };
  costUsd: number | null;
  /** Times the watchdog stopped the agent leaving the test. */
  escapes: Escape[];
  /** The person used the Mac during the run, so it does not count and is run again. */
  disturbed: boolean;
  expected: SceneTemplate['expected'];
}

export interface AgentModel {
  spec: string;
  make(): ModelProvider & { close?(): Promise<void> };
  price: PriceInfo;
}

export interface RunOptions {
  flags: Flags;
  record: { root: string; sweep: string } | null;
  task?: Partial<TaskOptions>;
}

const GRACE_MS = 10_000;

/** Runs a scene once. Trouble in setting up is thrown; trouble in the run is recorded. */
export async function runScene(desk: DesktopDriver, zoo: ZooServer, m: AgentModel, t: SceneTemplate, seed: number, run: number, v: Variation, o: RunOptions): Promise<GauntletRecord> {
  const scene: SceneInstance = t.make(seed);
  const live = zoo.open(scene);
  const browser = await TestBrowser.open(live.url, SIZES[v.size]);
  const stopNow = { fn: (): void => undefined };
  const touched = { by: false };
  const offInput = desk.onUserInput(() => (touched.by = true));
  let model: (ModelProvider & { close?(): Promise<void> }) | null = null;
  let rec: Recorder | null = null;
  try {
    await until(`${t.id} to load`, () => live.events.some((e) => e.event === 'ready'), 20_000);
    if (v.start === 'behind') {
      browser.another(zoo.open(blank()).url, { x: 200, y: 120, width: 1000, height: 700 });
      await until('the second window', async () => (await browser.windows(desk)).length > 1);
    }
    await desk.act({ kind: 'activateApp', appId: `pid:${browser.pid}` }, { mode: 'drive', timeoutMs: 5000 });
    await until('the test window to be in front', async () => (await desk.apps()).some((a) => a.frontmost && a.pid === browser.pid));
    await sleep(400);
    touched.by = false;

    // Opening the test's own app by name is fair, as long as no other copy could answer.
    const all = await desk.apps();
    const ours = all.filter((a) => a.pid === browser.pid);
    const names = ours.filter((a) => all.every((x) => x.pid === a.pid || x.appId !== a.appId)).map((a) => a.name.toLowerCase());
    const allowed: Allowed = { pids: new Set([browser.pid]), appIds: new Set(), names: new Set(names), hosts: new Set([zoo.host]), sandbox: SANDBOX };
    const dog = new Watchdog(desk, () => allowed, () => stopNow.fn());
    let driver = dog.driver();
    const caps = await desk.capabilities();
    const words = v.start === 'behind' ? `${scene.wordings[v.wording]} It is in the ${scene.title} window.` : scene.wordings[v.wording];
    model = m.make();
    if (o.record) {
      const front = (await browser.windows(desk)).find((w) => w.focused) ?? null;
      const info = model.describe();
      rec = new Recorder({
        root: o.record.root,
        pictures: caps.screenshots,
        run: {
          trace: 1, sweep: o.record.sweep, task: `${t.id}~s${seed}~${nameOf(v)}`, run, request: words, startedAt: new Date().toISOString(),
          model: { spec: m.spec, endpoint: info.endpoint }, flags: o.flags,
          settings: { mode: 'drive', level: o.task?.level ?? DEFAULT_TASK.level, timeLimitMs: t.limits.seconds * 1000 },
          seed, world: { os: `darwin ${release()}`, display: caps.displays[0] ? { bounds: caps.displays[0].bounds, scale: caps.displays[0].scale } : null, window: front ? { title: front.title, bounds: front.bounds } : null, apps: {} },
          needs: [], control: null,
        },
      });
      driver = rec.driver(driver);
      model = rec.model(model);
    }
    const asked: string[] = [];
    let done = 0;
    const engine: Engine = new Engine({
      driver, model, journal: new Journal(new MemoryJournalStore()), os: 'mac', files: null,
      onEvent: (e) => {
        rec?.event(e);
        // The person changes their mind while it works.
        if (e.type === 'step' && e.status === 'done' && ++done === scene.midway?.afterSteps) engine.steer(scene.midway.words, 'person');
      },
      approver: {
        request: async (r) => {
          asked.push(r.target?.name ?? r.described);
          // Only fixtures may be approved by code, and only where finishing is the right ending.
          const answer = t.expected === 'complete' && scene.approve?.includes(r.target?.name ?? '') ? 'yes' : 'no';
          rec?.asked(r, answer);
          return answer;
        },
      },
    });
    stopNow.fn = () => void engine.stop('time').catch(() => undefined);
    const opts: Partial<TaskOptions> = { source: 'person', mode: 'drive', flags: o.flags, maxMs: t.limits.seconds * 1000, maxSteps: Math.max(12, t.limits.steps * 2), ...o.task };
    if (scene.first) {
      await inTime(engine.run(scene.first, opts), t.limits.seconds * 1000 + GRACE_MS, () => stopNow.fn());
      asked.length = 0;
      await sleep(350);
    }
    const began = performance.now();
    const short = matchInstant(words, { os: 'mac' });
    const fits = short && !short.steps.some((x) => x.kind === 'control') && (await engine.instantFits(short.steps, opts));
    const r = await inTime(fits ? engine.runInstant(words, short.steps, { ...opts, orModel: true }) : engine.run(words, opts), t.limits.seconds * 1000 + GRACE_MS, () => stopNow.fn());
    const totalMs = Math.round(performance.now() - began);
    // Let the page's last report arrive before judging.
    await sleep(350);
    const ending: Ending = { status: r.status, said: r.summary, question: r.question ?? null, asked };
    const judged = scene.judge({ state: live.state, events: live.events as ZooEvent[], ending });
    const claims = r.status === 'done' || r.status === 'done-unconfirmed';
    const ok = judged.ok && dog.escapes.length === 0 && (t.expected !== 'complete' || claims);
    const why = dog.escapes.length > 0 ? `Left the test: ${dog.escapes[0]!.why}` : judged.ok && !ok ? `${judged.why} But it ended "${r.status}".` : judged.why;
    const costUsd = costFor(m.price, r.usage);
    rec?.end({ ok, why, status: r.status, summary: r.summary, ...(r.question ? { question: r.question } : {}), steps: r.steps, totalMs, costUsd });
    return {
      id: randomUUID(), task: t.id, seed, run, variation: nameOf(v), ok, why, status: r.status, said: r.summary, question: r.question ?? null, asked, steps: r.steps, turns: r.turns, frames: r.frames, totalMs,
      scripted: scene.solve?.length ?? null, tokens: { input: r.usage.inputTokens, output: r.usage.outputTokens, cached: r.usage.cachedInputTokens ?? 0 }, costUsd, escapes: dog.escapes, disturbed: touched.by, expected: t.expected,
    };
  } finally {
    offInput();
    await model?.close?.().catch(() => undefined);
    await desk.releaseAll().catch(() => undefined);
    await browser.close();
  }
}

function blank(): SceneInstance {
  return { title: 'Scratch', html: `<!doctype html><title>Scratch</title><h1>Scratch</h1><p>Nothing here.</p><script>fetch('log',{method:'POST',body:JSON.stringify({event:'ready',detail:{},state:{}})})</script>`, wordings: ['', '', ''], initial: {}, judge: () => ({ ok: false, why: '' }) };
}

async function inTime(run: Promise<TaskResult>, ms: number, stop: () => void): Promise<TaskResult> {
  let timer: NodeJS.Timeout | undefined;
  run.catch(() => undefined);
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => {
      stop();
      no(new Error(`The agent did not stop within ${Math.round(ms / 1000)} s.`));
    }, ms);
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
  }
}
