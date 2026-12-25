// The one narrow door between the runner and whatever is being tested. The runner starts a
// task, hears what happens, and gets the final answer. Bungee is the only agent today.

import { DEFAULT_TASK, Engine, Journal, matchInstant, MemoryJournalStore, ProviderError, type Flags, type JournalRecord, type ModelProvider, type TaskOptions, type TaskStatus, type Usage } from '@bungee/core';
import type { DesktopDriver } from '@bungee/driver';
import type { PriceInfo } from '../src/prices';
import type { Recorder } from '../src/trace/record';

export interface AgentTask {
  /** What the person asked, and what they asked just before it, if anything. */
  words: string;
  first: string | null;
  driver: DesktopDriver;
  maxSteps: number;
  maxMs: number;
  /** One thing got done. */
  onStep(): void;
  /** The agent wants a yes or no from the person about this control. */
  onAsk(control: string): boolean;
}

export interface Answer {
  status: TaskStatus | 'error';
  said: string;
  question: string | null;
  steps: number;
  /** Steps that failed, or could not be seen to work. */
  trouble: number;
  turns: number;
  frames: number;
  totalMs: number;
  usage: Usage;
}

export interface Running {
  answer: Promise<Answer>;
  /** The person says something more while it works. */
  say(words: string): void;
  stop(): void;
}

export interface Agent {
  start(t: AgentTask): Running;
  close(): Promise<void>;
}

export interface AgentModel {
  spec: string;
  make(): ModelProvider & { close?(): Promise<void> };
  price: PriceInfo;
}

const GRACE_MS = 10_000;

/**
 * The model could not be asked, for a reason that has nothing to do with the task: no credit, a
 * key that was turned down, no connection. A run made like that says nothing about Bungee, so it
 * is not a result. On 23 December 2026 an account ran out of credit in the middle of a sweep and
 * 681 runs were written down as failures before anyone looked.
 */
export class ModelDown extends Error {}
const DOWN: ReadonlySet<string> = new Set(['quota', 'auth', 'model-missing', 'not-running', 'network']);

/** Bungee's real engine with a real model, as the app runs them. */
export function bungee(model: ModelProvider & { close?(): Promise<void> }, flags: Flags, rec: Recorder | null, more: Partial<TaskOptions> = {}): Agent {
  return {
    start: (t) => {
      let ask: (control: string) => boolean = () => false;
      let step = (): void => undefined;
      let down: string | null = null;
      const watched: ModelProvider = Object.assign(Object.create(model) as ModelProvider, {
        async *stream(...args: Parameters<ModelProvider['stream']>) {
          try {
            yield* model.stream(...args);
          } catch (e) {
            if (e instanceof ProviderError && DOWN.has(e.code)) down = e.message;
            throw e;
          }
        },
      });
      const store = new MemoryJournalStore();
      let from = 0;
      const engine: Engine = new Engine({
        driver: rec ? rec.driver(t.driver) : t.driver,
        model: rec ? rec.model(watched) : watched,
        journal: new Journal(store), os: 'mac', files: null,
        onEvent: (e) => {
          rec?.event(e);
          if (e.type === 'step' && e.status === 'done') step();
        },
        approver: {
          request: async (r) => {
            const answer = ask(r.target?.name ?? r.described) ? 'yes' : 'no';
            rec?.asked(r, answer);
            return answer;
          },
        },
      });
      const stop = (): void => void engine.stop('time').catch(() => undefined);
      const opts: Partial<TaskOptions> = { source: 'person', mode: 'drive', flags, maxMs: t.maxMs, maxSteps: t.maxSteps, level: DEFAULT_TASK.level, ...more };
      const go = async (): Promise<Answer> => {
        if (t.first) {
          await inTime(engine.run(t.first, opts), t.maxMs + GRACE_MS, stop);
          await new Promise((r) => setTimeout(r, 350));
        }
        ask = t.onAsk;
        step = t.onStep;
        from = store.records.length;
        const began = performance.now();
        const short = matchInstant(t.words, { os: 'mac' });
        const fits = short && !short.steps.some((x) => x.kind === 'control') && (await engine.instantFits(short.steps, opts));
        const r = await inTime(fits ? engine.runInstant(t.words, short.steps, { ...opts, orModel: true }) : engine.run(t.words, opts), t.maxMs + GRACE_MS, stop);
        if (down) throw new ModelDown(down);
        return { status: r.status, said: r.summary, question: r.question ?? null, steps: r.steps, trouble: troubled(store.records.slice(from)), turns: r.turns, frames: r.frames, totalMs: Math.round(performance.now() - began), usage: r.usage };
      };
      return { answer: go(), say: (w) => void engine.steer(w, 'person'), stop };
    },
    close: async () => model.close?.(),
  };
}

/** Steps that failed, or that the look afterwards could not see working. */
const troubled = (records: readonly JournalRecord[]): number => records.filter((x) => x.type === 'outcome' && (!x.ok || x.confirmed === false)).length;

async function inTime<T>(run: Promise<T>, ms: number, stop: () => void): Promise<T> {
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
