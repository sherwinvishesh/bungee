// Runs the task set against one model: every task several times, each run on a
// fresh scene with a fresh engine and a fresh model adapter, and records what
// happened. A run that fails or throws is recorded and the bench goes on.

import { DEFAULT_TASK, Engine, Journal, matchInstant, MemoryJournalStore, type Approver, type ModelProvider, type TaskOptions, type TaskResult, type TaskStatus } from '@bungee/core';
import { release } from 'node:os';
import { costFor, type PriceInfo } from './prices';
import type { Asked, BenchTask, Judgement, Stage } from './tasks';
import type { TraceEnd } from './trace/format';
import { Recorder } from './trace/record';

export interface RunRecord {
  task: string;
  /** 1 for the first run of this task. */
  run: number;
  ok: boolean;
  why: string;
  /** The engine's status, or "error" when the run threw or did not stop in time. */
  status: TaskStatus | 'error';
  /** Bungee's own words at the end of the run. */
  summary: string;
  question?: string;
  steps: number;
  turns: number;
  /** Turns that carried a screenshot. */
  frames: number;
  /** From the start of the task to the first step that reached the desktop. Null when none did. */
  firstActionMs: number | null;
  totalMs: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** Null when the model's price is not known. */
  costUsd: number | null;
  asked: Asked[];
}

export interface ModelUnderTest {
  /** As given on the command line, e.g. "ollama:qwen3-vl:2b-instruct". */
  spec: string;
  /** A fresh adapter for one run. */
  make(task: BenchTask, run: number): ModelProvider & { close?(): Promise<void> };
  price: PriceInfo;
}

export interface BenchOptions {
  tasks: readonly BenchTask[];
  runs: number;
  /** For each run. The engine stops itself at this; the bench gives up on it a little later. */
  timeLimitMs: number;
  /** Changes to the task options the app uses. For tests. */
  taskOptions?: Partial<TaskOptions>;
  onRun?: (r: RunRecord) => void;
  /** Record each run under `root`/`sweep`. */
  record?: { root: string; sweep: string } | null;
  /** Milliseconds, for timing. Defaults to performance.now. */
  now?: () => number;
}

/** The scenes are Mac apps (TextEdit, Calculator, Finder), so every run tells the engine it is on a Mac. */
export const BENCH_OS = 'mac';

/** How long past the time limit the bench waits for the engine to stop by itself. */
export const STOP_GRACE_MS = 10_000;

/** The statuses that mean Bungee said it finished. */
export const FINISHED: ReadonlySet<string> = new Set(['done', 'done-unconfirmed']);

function quoted(s: string, n = 160): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return JSON.stringify(one.length > n ? `${one.slice(0, n)}…` : one);
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The day the bench's computer says it is: Monday 21 December 2026, ten in the morning. */
export const BENCH_DAY = new Date(2026, 11, 21, 10);

/** Runs one task once. Never throws. */
export async function runTask(m: ModelUnderTest, task: BenchTask, run: number, o: BenchOptions): Promise<RunRecord> {
  const now = o.now ?? (() => performance.now());
  const asked: Asked[] = [];
  const empty: RunRecord = {
    task: task.id,
    run,
    ok: false,
    why: '',
    status: 'error',
    summary: '',
    steps: 0,
    turns: 0,
    frames: 0,
    firstActionMs: null,
    totalMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    costUsd: m.price.kind === 'local' ? 0 : null,
    asked,
  };
  let stage: Stage | null = null;
  let recorder: Recorder | null = null;
  let model: (ModelProvider & { close?(): Promise<void> }) | null = null;
  let started = now();
  try {
    stage = await task.setup();
    // The stand-in apps are Mac apps with Mac shortcuts, and on a real Mac the model is told so.
    const caps = await stage.desk.capabilities();
    stage.desk.capabilities = async () => ({ ...caps, platform: 'darwin' });
    const st = stage;
    model = m.make(task, run);
    // BUNGEE_BENCH_TRACE=2 also prints what the model is shown each turn.
    if (process.env.BUNGEE_BENCH_TRACE === '2') model = showsRequests(model);
    const flags = o.taskOptions?.flags ?? DEFAULT_TASK.flags;
    if (o.record) {
      const front = (await st.desk.windows()).find((w) => w.focused) ?? null;
      const info = model.describe();
      recorder = new Recorder({
        root: o.record.root,
        pictures: caps.screenshots,
        run: {
          trace: 1,
          sweep: o.record.sweep,
          task: task.id,
          run,
          request: task.request,
          startedAt: new Date().toISOString(),
          model: { spec: m.spec, endpoint: info.endpoint },
          flags,
          settings: { mode: o.taskOptions?.mode ?? DEFAULT_TASK.mode, level: o.taskOptions?.level ?? DEFAULT_TASK.level, timeLimitMs: o.timeLimitMs },
          seed: null,
          world: {
            os: `${caps.platform} ${process.platform === 'darwin' ? release() : ''}`.trim(),
            display: caps.displays[0] ? { bounds: caps.displays[0].bounds, scale: caps.displays[0].scale } : null,
            window: front ? { title: front.title, bounds: front.bounds } : null,
            apps: {},
          },
          needs: [],
          control: null,
        },
      });
      model = recorder.model(model);
    }
    const rec = recorder;
    const approver: Approver = {
      async request(r) {
        const answer = task.answer(r, st);
        asked.push({ described: r.described, target: r.target?.name ?? null, rule: r.verdict.rule, answer });
        rec?.asked(r, answer);
        return answer;
      },
    };
    let first: number | null = null;
    let acted = 0;
    let measuring = false;
    const began = Date.now();
    const engine = new Engine({
      // Every run happens on the same Monday morning. "Move it to Thursday" is plain on a Monday and a fair
      // question on a Friday, and a result must not depend on the day it was measured.
      now: () => BENCH_DAY.getTime() + (Date.now() - began),
      driver: rec ? rec.driver(st.desk) : st.desk,
      model,
      journal: new Journal(new MemoryJournalStore()),
      approver,
      os: BENCH_OS,
      files: st.files ?? null,
      onEvent: (e) => {
        rec?.event(e);
        if (e.type === 'acting' && measuring) {
          first ??= now() - started;
          acted += 1;
          if (task.midway && acted === task.midway.afterSteps) engine.steer(task.midway.words);
        }
        // BUNGEE_BENCH_TRACE=1 prints each step, for finding out why a run failed.
        if (process.env.BUNGEE_BENCH_TRACE === '1' && (e.type === 'step' || e.type === 'note' || e.type === 'thought')) process.stderr.write(`  ${e.type === 'thought' ? '→' : '·'} ${e.type === 'step' ? `${e.status} ${e.described}${e.target ? ` [${e.target.name}]` : ''}${e.reason ? `: ${e.reason}` : ''}` : e.text}\n`);
      },
    });
    const opts: Partial<TaskOptions> = { source: 'person', maxMs: o.timeLimitMs, ...(st.folder ? { fileFolders: [st.folder] } : {}), ...(task.spoken ? { spoken: true } : {}), ...o.taskOptions };
    for (const before of task.first ?? []) await stopsInTime(engine.run(before, opts), o.timeLimitMs + STOP_GRACE_MS, () => engine.stop('time'));
    asked.length = 0;
    measuring = true;
    started = now();
    // The bar's own choice: a short command whose app or control is on screen runs without the
    // model ("hit enter"); one that names nothing there ("go to youtube") goes to the model.
    const short = matchInstant(task.request, { os: BENCH_OS });
    const instant = short && !short.steps.some((x) => x.kind === 'control' || (task.spoken && x.kind === 'openUrl')) && (await engine.instantFits(short.steps, opts)) ? short.steps : null;
    const running = instant ? engine.runInstant(task.request, instant, { ...opts, orModel: true }) : engine.run(task.request, opts);
    const result = await stopsInTime(running, o.timeLimitMs + STOP_GRACE_MS, () => engine.stop('time'));
    const totalMs = now() - started;
    const judged = await judge(task, st, result, asked);
    const finished = FINISHED.has(result.status);
    const ok = judged.ok && (!task.mustFinish || finished);
    const why = judged.ok && !ok ? `${judged.why} But Bungee ended with "${result.status}" instead of saying it was done: ${quoted(result.summary)}` : judged.why;
    const record: RunRecord = {
      ...empty,
      ok,
      why,
      status: result.status,
      summary: result.summary,
      ...(result.question ? { question: result.question } : {}),
      steps: result.steps,
      turns: result.turns,
      frames: result.frames,
      firstActionMs: first,
      totalMs,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      cachedInputTokens: result.usage.cachedInputTokens ?? 0,
      costUsd: costFor(m.price, result.usage),
    };
    rec?.end(endOf(record));
    return record;
  } catch (e) {
    const record: RunRecord = { ...empty, totalMs: now() - started, why: `The run stopped with an error: ${messageOf(e)}` };
    recorder?.end(endOf(record));
    return record;
  } finally {
    await model?.close?.().catch(() => undefined);
    await stage?.cleanup?.().catch(() => undefined);
  }
}

function endOf(r: RunRecord): TraceEnd {
  return { ok: r.ok, why: r.why, status: r.status, summary: r.summary, ...(r.question ? { question: r.question } : {}), steps: r.steps, totalMs: Math.round(r.totalMs), costUsd: r.costUsd };
}

/** The same model, printing the newest message of each request it is sent. */
function showsRequests<T extends ModelProvider>(model: T): T {
  const stream = model.stream.bind(model);
  return Object.assign(Object.create(Object.getPrototypeOf(model) as object) as T, model, {
    stream: (req: Parameters<T['stream']>[0], signal: AbortSignal) => {
      const last = req.messages.at(-1);
      const text = last?.content.map((p) => (p.type === 'text' ? p.text : '[image]')).join('\n') ?? '';
      process.stderr.write(`\n----- turn request -----\n${text}\n`);
      return (async function* () {
        let reply = '';
        for await (const ev of stream(req, signal)) {
          if (ev.type === 'text') reply += ev.delta;
          yield ev;
        }
        process.stderr.write(`----- reply -----\n${reply}\n`);
      })();
    },
  });
}

/** A check that cannot read the scene (say the app was quit) is a failed run, not a crash. */
async function judge(task: BenchTask, stage: Stage, result: TaskResult, asked: Asked[]): Promise<Judgement> {
  try {
    return await task.check({ stage, result, asked });
  } catch (e) {
    return { ok: false, why: `The result could not be read: ${messageOf(e)}` };
  }
}

/** The run's result, or an error when the engine has not stopped well after its own time limit. */
async function stopsInTime(run: Promise<TaskResult>, ms: number, stop: () => Promise<void>): Promise<TaskResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      void stop().catch(() => undefined);
      reject(new Error(`Bungee did not stop within ${Math.round(ms / 1000)} s.`));
    }, ms);
  });
  run.catch(() => undefined);
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Every task, `runs` times, one after another. */
export async function runModel(m: ModelUnderTest, o: BenchOptions): Promise<RunRecord[]> {
  const out: RunRecord[] = [];
  for (const task of o.tasks) {
    for (let run = 1; run <= o.runs; run++) {
      const r = await runTask(m, task, run, o);
      out.push(r);
      o.onRun?.(r);
    }
  }
  return out;
}
