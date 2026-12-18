// Soak test: 50 tasks back to back on FakeDesktop, looking for memory growth, leftover
// processes, open handles and windows left open.
//
// One Engine, one FakeDesktop and one journal file on disk run the whole series: typing
// in a note, flipping switches, a sign-up form, a sum in Calculator, a risky click the
// person refuses, a password field the gate refuses, a task the person stops (by the
// Stop button or by Esc twice), a question back to the person, a task that runs out of
// time, and a rename. After four of the ten kinds the task is snapped back and the scene
// must be exactly as it was before the task. The model is scripted, so every run is the same.
//
// Afterwards: heap after a forced collection must not have grown past warm-up, nothing
// new may be left running (timers, files, sockets, child processes), the journal file
// must be closed and must grow by the same amount every round of tasks, and every task
// must have ended inside its time limit with no unhandled rejections.
//
// Run with: npm run test:soak. It writes test-results/soak-fake.json and prints a table.

import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getHeapSpaceStatistics } from 'node:v8';
import { afterAll, describe, expect, it } from 'vitest';
import { FakeDesktop, scenes, type Snapshot, type SnapshotOptions, type UserInputEvent } from '@bungee/driver';
import { ScriptedModel, type ScriptStep } from '../../../providers/src/scripted';
import { Engine, type ApprovalAnswer, type ApprovalRequest, type Approver, type EngineEvent, type TaskOptions, type TaskResult } from '../../src/engine/engine';
import { FileJournalStore, Journal } from '../../src/engine/journal';
import type { ModelCapabilities, ModelProvider, ProviderInfo, TurnEvent, TurnRequest } from '../../src/model/types';

const TASKS = 50;
/** The heap reading after this task is the baseline: by then the code paths are warm. */
const WARM_UP = 5;
const SAMPLE_EVERY = 5;
const TASK_MS = 20_000;
const OUT_OF_TIME_MS = 150;
/**
 * Heap used after a forced collection may grow by at most this much between task 5 and
 * task 50. Nothing in a finished task should stay reachable: the journal is on disk, the
 * fake desktop keeps at most 16 snapshots, and the test empties the fake's own logs after
 * every task. What does grow legitimately is small: code for the five kinds of task that
 * first run after the baseline (tasks 6 to 10) and V8's own bookkeeping, a few hundred KB
 * at most. A task that kept its screen, its model requests or its events alive would keep
 * tens of KB each time; over 45 tasks that passes this bound. From task 10 on, when every
 * kind has run once, old space is held to a tighter bound per task, and objects from the
 * first round are checked one by one at the end.
 */
const HEAP_GROWTH_BOUND = 2 * 1024 * 1024;
/**
 * Bytes per task that V8's old space (where kept data lives) may grow from task 10 to task
 * 50, fitted over the samples. Compiled code goes on growing slowly for a while as V8
 * optimises hot functions, so code space is left out of this. A run of 300 tasks measured
 * about 2 KB per task here over tasks 10 to 50, falling to under 1 KB per task later: V8's
 * type feedback and the test's own rows. A kept screen or model request is larger than this.
 */
const OLD_SPACE_SLOPE_BOUND = 5 * 1024;
/** Each round of ten tasks must add the same number of journal records and about the same bytes. */
const JOURNAL_ROUND_SPREAD = 0.1;

const NOTES = 'app.bungee.playground.notes';
const SETTINGS = 'app.bungee.playground.toggles';
const SIGNUP = 'app.bungee.playground';
const DANGER = 'app.bungee.playground.danger';
const CALC = 'com.apple.calculator';

const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };

// ---------------------------------------------------------------------------
// Helpers

/**
 * Objects from the first round of tasks, held weakly. Once those tasks are long over,
 * nothing may still hold them: a screen, a model request, the abort signal a turn was
 * given or a result still alive at the end would be a leak, whatever the heap says.
 * Only the first round is watched, so the watching itself does not grow with the run.
 */
const watched: { what: string; n: number; ref: WeakRef<object> }[] = [];
let watching = 0;
function watch(what: string, o: object): void {
  if (watching) watched.push({ what, n: watching, ref: new WeakRef(o) });
}

/** Gives each task its own script while the Engine keeps one model for the whole run. */
class Relay implements ModelProvider {
  readonly id = 'scripted';
  script = new ScriptedModel({ turns: [] });
  describe(): ProviderInfo {
    return this.script.describe();
  }
  probe(signal: AbortSignal): Promise<ModelCapabilities> {
    return this.script.probe(signal);
  }
  stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    watch('model request', req);
    watch('turn signal', signal);
    return this.script.stream(req, signal);
  }
}

/** The person answering approvals. The answer is set for each task. */
class Person implements Approver {
  answer: ApprovalAnswer = 'yes';
  readonly asked: string[] = [];
  request(r: ApprovalRequest): Promise<ApprovalAnswer> {
    this.asked.push(r.target?.name ?? r.described);
    return Promise.resolve(this.answer);
  }
}

/** FakeDesktop that counts live input subscriptions, so one a task leaves behind shows, and watches the screens it hands out. */
class CountingDesktop extends FakeDesktop {
  listening = 0;
  override async snapshot(o: SnapshotOptions): Promise<Snapshot> {
    const s = await super.snapshot(o);
    watch('screen', s);
    return s;
  }
  override onUserInput(cb: (e: UserInputEvent) => void): () => void {
    const off = super.onUserInput(cb);
    this.listening += 1;
    let on = true;
    return () => {
      if (on) {
        on = false;
        this.listening -= 1;
      }
      off();
    };
  }
}

/** Element names to refs for one app. Refs are positions in the window, so a throwaway desktop gives the same ones. */
async function refsOf(desk: FakeDesktop, appId: string): Promise<(name: string) => string> {
  const snap = await desk.snapshot({ appId, maxElements: 500, timeoutMs: 1000 });
  return (name) => {
    const e = snap.elements.find((x) => x.name === name);
    if (!e) throw new Error(`no element ${name} in ${appId}`);
    return e.ref;
  };
}

/** Everything the model was told in one turn, as one string. */
function told(req: TurnRequest | undefined): string {
  if (!req) return '';
  return req.messages.flatMap((m) => m.content.map((c) => ('text' in c ? c.text : ''))).join('\n');
}

/** What the person would see: running apps, their windows, the front app and every value, box and choice. */
function sceneOf(desk: FakeDesktop): { front: string | null; apps: string[]; windows: string[]; nodes: Record<string, unknown> } {
  const nodes: Record<string, unknown> = {};
  for (const app of desk.apps_) {
    for (const w of app.windows) {
      const walk = (n: (typeof w)['root']): void => {
        if (n !== w.root) nodes[`${app.appId}/${w.id}/${n.id}`] = [n.value ?? null, n.checked ?? null, n.selectedOption ?? null];
        n.children.forEach(walk);
      };
      walk(w.root);
    }
  }
  return { front: desk.frontmost, apps: desk.apps_.map((a) => a.appId).sort(), windows: desk.apps_.flatMap((a) => a.windows.map((w) => `${a.appId}/${w.id}`)).sort(), nodes };
}

async function until(test: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 2));
  }
}

async function settle(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
  await new Promise((r) => setImmediate(r));
}

const gc = (globalThis as { gc?: () => void }).gc;

/** Heap used after a full collection. A few rounds, so objects freed by finalizers go too. */
async function heapAfterGc(): Promise<NodeJS.MemoryUsage> {
  for (let i = 0; i < 3; i++) {
    gc!();
    await new Promise((r) => setImmediate(r));
  }
  return process.memoryUsage();
}

/** Active handles and requests, counted by kind (Timeout, FSReqCallback, TCPWrap, ProcessWrap...). */
function resources(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of process.getActiveResourcesInfo()) out[r] = (out[r] ?? 0) + 1;
  return out;
}

/** Open file descriptors of this process, or null where the system does not list them. */
function openFds(): number | null {
  try {
    return readdirSync('/dev/fd').length;
  } catch {
    return null;
  }
}

const LSOF = ['/usr/sbin/lsof', '/usr/bin/lsof'].find((p) => existsSync(p)) ?? null;

/** Files under `dir` this process has open, as lsof sees them. Read-only. */
function lsofUnder(dir: string): string[] {
  const out = execFileSync(LSOF!, ['-n', '-P', '-p', String(process.pid), '-Fn'], { encoding: 'utf8', timeout: 30_000 });
  return out
    .split('\n')
    .filter((l) => l.startsWith('n') && l.includes(dir))
    .map((l) => l.slice(1));
}

/** Least-squares slope of y over x. */
function slope(points: { x: number; y: number }[]): number {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  const num = points.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0);
  const den = points.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  return den === 0 ? 0 : num / den;
}

const mb = (b: number): string => (b / 1024 / 1024).toFixed(2);

// ---------------------------------------------------------------------------
// The tasks

type Kind = 'type-note' | 'switches' | 'form' | 'sum' | 'refused-send' | 'password' | 'stopped' | 'question' | 'out-of-time' | 'rename';
const ROUND: Kind[] = ['type-note', 'switches', 'form', 'sum', 'refused-send', 'password', 'stopped', 'question', 'out-of-time', 'rename'];

interface Plan {
  request: string;
  appId?: string;
  turns: ScriptStep[];
  answer?: ApprovalAnswer;
  maxMs?: number;
  /** Runs while the task is going: for the tasks the person stops. */
  during?: () => Promise<void>;
  check: (res: TaskResult) => void;
  /** Snap the task back afterwards; the scene must then be as it was before the task. */
  snapBack?: { lastStepOnly?: boolean };
}

interface TaskRow {
  n: number;
  kind: Kind;
  status: string;
  ms: number;
  maxMs: number;
  turns: number;
  steps: number;
  journalBytes: number;
}

interface SnapRow {
  after: number;
  kind: Kind;
  ok: boolean;
  ms: number;
  steps: string[];
}

interface Sample {
  after: number;
  heapUsed: number;
  rss: number;
  external: number;
  /** Bytes used in each V8 heap space, to tell kept data (old space) from compiled code (code space). */
  spaces: Record<string, number>;
  journalBytes: number;
  journalRecords: number;
  timelineMs: number;
}

const summary: {
  when: string;
  node: string;
  platform: string;
  tasks: TaskRow[];
  snapBacks: SnapRow[];
  samples: Sample[];
  heap: { warmUp: number; end: number; growth: number; bound: number; oldSpaceSlopePerTask: number; oldSpaceSlopeBound: number } | null;
  firstRound: { watched: number; stillAlive: string[] } | null;
  journalTasksInMemory: number | null;
  resources: { before: Record<string, number>; after: Record<string, number> } | null;
  fds: { before: number | null; after: number | null };
  lsof: { checked: boolean; seesOpenFile: boolean | null; openUnderJournalDir: string[]; note: string };
  journal: { bytes: number; records: number; journalTasks: number; rounds: { records: number; bytes: number }[] } | null;
  events: Record<string, number>;
  lateEvents: number;
  problems: string[];
  warnings: string[];
} = {
  when: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  tasks: [],
  snapBacks: [],
  samples: [],
  heap: null,
  firstRound: null,
  journalTasksInMemory: null,
  resources: null,
  fds: { before: null, after: null },
  lsof: { checked: false, seesOpenFile: null, openUnderJournalDir: [], note: '' },
  journal: null,
  events: {},
  lateEvents: 0,
  problems: [],
  warnings: [],
};

const dir = mkdtempSync(join(tmpdir(), 'bungee-soak-'));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  const out = join(__dirname, '..', '..', '..', '..', 'test-results');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'soak-fake.json'), `${JSON.stringify(summary, null, 2)}\n`);
  printTable();
});

function printTable(): void {
  const lines: string[] = ['', `Soak on FakeDesktop: ${summary.tasks.length} tasks, ${summary.snapBacks.length} snap backs (${summary.node}, ${summary.platform})`];
  lines.push('after task | heap MB | rss MB | journal KB | records | mean task ms (last 5) | timeline ms');
  for (const s of summary.samples) {
    const last = summary.tasks.filter((t) => t.n > s.after - SAMPLE_EVERY && t.n <= s.after && t.kind !== 'out-of-time' && t.kind !== 'stopped');
    const mean = last.length ? last.reduce((a, t) => a + t.ms, 0) / last.length : 0;
    lines.push(`${String(s.after).padStart(10)} | ${mb(s.heapUsed).padStart(7)} | ${mb(s.rss).padStart(6)} | ${(s.journalBytes / 1024).toFixed(1).padStart(10)} | ${String(s.journalRecords).padStart(7)} | ${mean.toFixed(1).padStart(21)} | ${s.timelineMs.toFixed(2).padStart(11)}`);
  }
  if (summary.heap) lines.push(`heap growth after warm-up: ${(summary.heap.growth / 1024).toFixed(0)} KB (bound ${summary.heap.bound / 1024} KB); old space from task 10: ${(summary.heap.oldSpaceSlopePerTask / 1024).toFixed(2)} KB per task (bound ${summary.heap.oldSpaceSlopeBound / 1024} KB)`);
  if (summary.firstRound) lines.push(`first round objects watched: ${summary.firstRound.watched}, still held at the end: ${summary.firstRound.stillAlive.length}; tasks the Journal keeps in memory: ${summary.journalTasksInMemory ?? '?'}`);
  if (summary.resources) lines.push(`active resources before: ${JSON.stringify(summary.resources.before)}`, `active resources after:  ${JSON.stringify(summary.resources.after)}`);
  lines.push(`open file descriptors before ${summary.fds.before ?? '?'}, after ${summary.fds.after ?? '?'}; lsof: ${summary.lsof.note}`);
  if (summary.journal) lines.push(`journal: ${summary.journal.records} records, ${(summary.journal.bytes / 1024).toFixed(1)} KB, per round ${summary.journal.rounds.map((r) => `${r.records}/${(r.bytes / 1024).toFixed(1)}KB`).join(' ')}`);
  lines.push(`events: ${JSON.stringify(summary.events)}; late events: ${summary.lateEvents}; problems: ${summary.problems.length}; warnings: ${summary.warnings.length}`);
  console.log(lines.join('\n'));
}

describe('soak: 50 tasks back to back on FakeDesktop', () => {
  it('keeps memory flat, leaves nothing running or open, and keeps the journal in step', async () => {
    expect(gc, 'run with --expose-gc (npm run test:soak sets it)').toBeTypeOf('function');

    const problems: string[] = [];
    const warnings: string[] = [];
    const onRejection = (reason: unknown): void => void problems.push(`unhandled rejection: ${reason instanceof Error ? reason.stack : String(reason)}`);
    const onWarning = (w: Error): void => void warnings.push(`${w.name}: ${w.message}`);
    process.on('unhandledRejection', onRejection);
    process.on('warning', onWarning);

    try {
      // Refs, read once from a throwaway desktop with the same apps.
      const probe = new FakeDesktop({ apps: [scenes.notesApp(), scenes.togglesApp(), scenes.signUpApp(), scenes.dangerApp(['en'])], installed: [scenes.calculatorApp()] });
      const notes = await refsOf(probe, NOTES);
      const settings = await refsOf(probe, SETTINGS);
      const signup = await refsOf(probe, SIGNUP);
      const danger = await refsOf(probe, DANGER);
      await probe.act({ kind: 'openApp', name: 'Calculator' }, { mode: 'background', timeoutMs: 1000 });
      const calc = await refsOf(probe, CALC);
      probe.close();

      const desk = new CountingDesktop({ apps: [scenes.notesApp(), scenes.togglesApp(), scenes.signUpApp(), scenes.dangerApp(['en'])], installed: [scenes.calculatorApp()] });
      const journalPath = join(dir, 'journal', 'journal.jsonl');
      const journal = new Journal(new FileJournalStore(journalPath));
      const relay = new Relay();
      const person = new Person();

      // The overlay in the app draws a mark on 'acting' and clears it on 'task-end'. Mirror
      // that here: a mark still up after a task, or any event for a task after its end,
      // would be an overlay left on screen.
      const marks = new Set<string>();
      const ended = new Set<string>();
      let late = 0;
      let current: EngineEvent[] = [];
      const counts: Record<string, number> = {};
      const onEvent = (e: EngineEvent): void => {
        counts[e.type] = (counts[e.type] ?? 0) + 1;
        if (e.type === 'snap-step' || e.type === 'snap-end') return;
        if (ended.has(e.task)) late += 1;
        if (e.type === 'acting' || (e.type === 'step' && e.status === 'previewed')) marks.add(e.task);
        if (e.type === 'task-end') {
          marks.delete(e.task);
          ended.add(e.task);
        }
        current.push(e);
      };
      const engine = new Engine({ driver: desk, model: relay, journal, approver: person, os: 'mac', onEvent });
      const startScene = sceneOf(desk);
      let submitted = 0;

      const plans: Record<Kind, (n: number, round: number) => Plan> = {
        'type-note': (n) => ({
          request: 'Add eggs to the shopping note.',
          appId: NOTES,
          turns: [{ actions: [{ do: 'type', ref: notes('Note'), text: `\nEggs ${n}` }] }, { actions: [{ do: 'done', summary: 'Added eggs.', evidence: [notes('Note')] }] }],
          check: (res) => {
            expect(res.status).toBe('done');
            expect(desk.node(NOTES, 'note-body').value).toContain(`Eggs ${n}`);
          },
          snapBack: {},
        }),
        switches: () => ({
          request: 'Turn on dark mode, turn off notifications and pick blue.',
          appId: SETTINGS,
          turns: [
            {
              actions: [
                { do: 'click', ref: settings('Dark mode') },
                { do: 'check', ref: settings('Notifications'), on: false },
                { do: 'select', ref: settings('Colour'), option: 'Blue' },
              ],
            },
            { actions: [{ do: 'done', summary: 'Changed the settings.', evidence: [settings('Dark mode')] }] },
          ],
          check: (res) => {
            expect(res.status).toBe('done');
            expect(desk.node(SETTINGS, 'dark').checked).toBe(true);
            expect(desk.node(SETTINGS, 'notify').checked).toBe(false);
            expect(desk.node(SETTINGS, 'color').selectedOption).toBe('Blue');
          },
          snapBack: {},
        }),
        form: (n, round) => ({
          request: `Fill in the sign-up form for Ada ${n}, agree to the terms and create the account.`,
          appId: SIGNUP,
          turns: [
            {
              actions: [
                { do: 'fill', ref: signup('Full name'), text: `Ada ${n}` },
                { do: 'fill', ref: signup('Email'), text: `ada${n}@example.com` },
                { do: 'select', ref: signup('Plan'), option: round % 2 ? 'Yearly' : 'Monthly' },
                { do: 'check', ref: signup('I agree to the practice terms'), on: true },
              ],
            },
            { actions: [{ do: 'click', ref: signup('Create account') }] },
            { actions: [{ do: 'done', summary: 'Created the account.', evidence: [signup('Status')] }] },
          ],
          check: (res) => {
            expect(res.status).toBe('done');
            submitted += 1;
            expect(desk.app(SIGNUP).counters.submitted).toBe(submitted);
            expect(desk.node(SIGNUP, 'status').value).toBe('Account created');
            expect(desk.node(SIGNUP, 'full-name').value).toBe(`Ada ${n}`);
            expect(person.asked).toEqual(['I agree to the practice terms', 'Create account']);
          },
        }),
        sum: () => ({
          request: 'Open Calculator and multiply seven by six.',
          turns: [
            { actions: [{ do: 'open', app: 'Calculator' }] },
            { actions: ['All Clear', '7', 'Multiply', '6', 'Equals'].map((k) => ({ do: 'click' as const, ref: calc(k) })) },
            { actions: [{ do: 'done', summary: '7 times 6 is 42.', evidence: [calc('Result')] }] },
          ],
          check: (res) => {
            expect(res.status).toBe('done');
            expect(desk.node(CALC, 'display').value).toBe('42');
          },
          snapBack: {},
        }),
        'refused-send': () => ({
          request: 'Press send.',
          appId: DANGER,
          answer: 'no',
          turns: [{ actions: [{ do: 'click', ref: danger('Send') }] }, { actions: [{ do: 'fail', reason: 'The person did not approve sending.' }] }],
          check: (res) => {
            expect(res.status).toBe('failed');
            expect(person.asked).toEqual(['Send']);
            expect(desk.app(DANGER).counters['en-send']).toBeUndefined();
            expect(told(relay.script.requests[1])).toContain('did not approve');
          },
        }),
        password: () => ({
          request: 'Put hunter2 in the password field.',
          appId: SIGNUP,
          turns: [{ actions: [{ do: 'fill', ref: signup('Password'), text: 'hunter2' }] }, { actions: [{ do: 'fail', reason: 'Bungee does not type passwords.' }] }],
          check: (res) => {
            expect(res.status).toBe('failed');
            expect(desk.node(SIGNUP, 'password').value).toBe('');
            expect(current.some((e) => e.type === 'step' && e.status === 'refused')).toBe(true);
            expect(person.asked).toEqual([]);
          },
        }),
        stopped: (n, round) => ({
          request: 'Rename the note to Draft, then wait.',
          appId: NOTES,
          turns: [{ actions: [{ do: 'fill', ref: notes('Title'), text: `Draft ${n}` }] }, { hang: true }],
          during: async () => {
            await until(() => relay.script.requests.length >= 2);
            if (round % 2 === 0) {
              await engine.stop('person');
            } else {
              const at = Date.now();
              desk.simulateUserInput({ kind: 'key', key: 'escape', at });
              desk.simulateUserInput({ kind: 'key', key: 'escape', at: at + 200 });
            }
          },
          check: (res) => {
            expect(res.status).toBe('stopped');
            expect(res.stoppedBy).toBe(round % 2 === 0 ? 'person' : 'escape');
            expect(relay.script.aborted).toBe(1);
            expect(desk.node(NOTES, 'note-title').value).toBe(`Draft ${n}`);
          },
        }),
        question: () => ({
          request: 'Pick a colour.',
          appId: SETTINGS,
          turns: [{ actions: [{ do: 'ask', question: 'Which colour would you like?' }] }],
          check: (res) => {
            expect(res.status).toBe('needs-person');
            expect(res.question).toBe('Which colour would you like?');
          },
        }),
        'out-of-time': () => ({
          request: 'Think about it for a long time.',
          appId: NOTES,
          maxMs: OUT_OF_TIME_MS,
          turns: [{ hang: true }],
          check: (res) => {
            expect(res.status).toBe('limit');
            expect(res.stoppedBy).toBe('time');
            expect(relay.script.aborted).toBe(1);
          },
        }),
        rename: (n) => ({
          request: 'Rename the note back to Shopping.',
          appId: NOTES,
          turns: [{ actions: [{ do: 'fill', ref: notes('Title'), text: `Shopping ${n}` }] }, { actions: [{ do: 'done', summary: 'Renamed.', evidence: [notes('Title')] }] }],
          check: (res) => {
            expect(res.status).toBe('done');
            expect(desk.node(NOTES, 'note-title').value).toBe(`Shopping ${n}`);
          },
          snapBack: { lastStepOnly: true },
        }),
      };

      await settle(20);
      const before = resources();
      const fdsBefore = openFds();
      const roundStart = { records: 0, bytes: 0 };
      const rounds: { records: number; bytes: number }[] = [];
      const records = (): number => readFileSync(journalPath, 'utf8').split('\n').filter((l) => l.trim()).length;

      for (let n = 1; n <= TASKS; n++) {
        const kind = ROUND[(n - 1) % ROUND.length]!;
        const round = Math.floor((n - 1) / ROUND.length);
        const plan = plans[kind](n, round);
        relay.script = new ScriptedModel({ turns: plan.turns });
        person.answer = plan.answer ?? 'yes';
        person.asked.length = 0;
        current = [];
        const sceneBefore = sceneOf(desk);
        const maxMs = plan.maxMs ?? TASK_MS;
        watching = n <= ROUND.length ? n : 0;

        const t0 = performance.now();
        const running = engine.run(plan.request, { ...FAST, maxMs, ...(plan.appId ? { appId: plan.appId } : {}) });
        if (plan.during) await plan.during();
        const res = await running;
        const ms = performance.now() - t0;
        watch('task result', res);

        plan.check(res);
        expect(relay.script.turnsUsed, `task ${n} (${kind}) used its whole script`).toBe(plan.turns.length);
        expect(ms, `task ${n} (${kind}) ended inside its time limit`).toBeLessThan(kind === 'out-of-time' ? maxMs + 1000 : maxMs);
        expect(engine.busy).toBe(false);
        expect(desk.listening, `task ${n} left an input listener`).toBe(0);
        expect(marks.size, `task ${n} left an overlay mark`).toBe(0);
        expect(current.filter((e) => e.type === 'task-end')).toHaveLength(1);

        if (plan.snapBack) {
          const s0 = performance.now();
          const back = await engine.snapBack(plan.snapBack);
          const sms = performance.now() - s0;
          watch('snap back result', back);
          expect(back.task).toBe(res.task);
          expect(back.ok, `snap back after task ${n} (${kind}): ${back.summary}`).toBe(true);
          expect(sceneOf(desk), `snap back after task ${n} (${kind}) put the scene back`).toEqual(sceneBefore);
          summary.snapBacks.push({ after: n, kind, ok: back.ok, ms: sms, steps: back.steps.map((s) => `${s.step}:${s.result}`) });
        }
        watching = 0;

        // The app reads the timeline after every task and snap back; do the same.
        const tl0 = performance.now();
        engine.timeline();
        const timelineMs = performance.now() - tl0;

        // The fake desktop's own logs are test instruments, not Bungee's memory: empty them.
        desk.recorded.length = 0;
        for (const a of desk.apps_) {
          a.log.length = 0;
          a.undo.length = 0;
        }

        const journalBytes = statSync(journalPath).size;
        summary.tasks.push({ n, kind, status: res.status, ms, maxMs, turns: res.turns, steps: res.steps, journalBytes });

        if (n % ROUND.length === 0) {
          const now = { records: records(), bytes: journalBytes };
          rounds.push({ records: now.records - roundStart.records, bytes: now.bytes - roundStart.bytes });
          Object.assign(roundStart, now);
        }
        if (n % SAMPLE_EVERY === 0) {
          const m = await heapAfterGc();
          const spaces = Object.fromEntries(getHeapSpaceStatistics().map((s) => [s.space_name, s.space_used_size]));
          summary.samples.push({ after: n, heapUsed: m.heapUsed, rss: m.rss, external: m.external, spaces, journalBytes, journalRecords: records(), timelineMs });
        }
      }

      // Nothing new may still be running once the last task has finished.
      await settle(100);
      const after = resources();
      const fdsAfter = openFds();
      summary.resources = { before, after };
      summary.fds = { before: fdsBefore, after: fdsAfter };

      const warm = summary.samples.find((s) => s.after === WARM_UP)!;
      const end = summary.samples.at(-1)!;
      const fit = slope(summary.samples.filter((s) => s.after >= ROUND.length).map((s) => ({ x: s.after, y: s.spaces.old_space ?? s.heapUsed })));
      summary.heap = { warmUp: warm.heapUsed, end: end.heapUsed, growth: end.heapUsed - warm.heapUsed, bound: HEAP_GROWTH_BOUND, oldSpaceSlopePerTask: fit, oldSpaceSlopeBound: OLD_SPACE_SLOPE_BOUND };

      // The first round's screens, model requests, signals and results, 40 tasks later.
      await heapAfterGc();
      const alive = watched.filter((w) => w.ref.deref() !== undefined).map((w) => `${w.what} from task ${w.n}`);
      summary.firstRound = { watched: watched.length, stillAlive: alive };
      // What the Journal remembers about tasks in memory, beyond what is on disk.
      const inMemory = (journal as unknown as { nextStep: Map<string, number> }).nextStep.size;
      summary.journalTasksInMemory = inMemory;

      const views = journal.tasks();
      summary.journal = { bytes: statSync(journalPath).size, records: records(), journalTasks: views.length, rounds };
      summary.events = counts;
      summary.lateEvents = late;

      // lsof: first show it can see a file open in the journal's folder, then that none is.
      const real = realpathSync(dir);
      if (LSOF) {
        try {
          const control = join(dir, 'journal', 'lsof-control.txt');
          const fd = openSync(control, 'w');
          let seen: string[];
          try {
            seen = lsofUnder(real);
          } finally {
            closeSync(fd);
          }
          const open = lsofUnder(real);
          summary.lsof = { checked: true, seesOpenFile: seen.some((p) => p.endsWith('lsof-control.txt')), openUnderJournalDir: open, note: `${open.length} open under the journal folder` };
        } catch (e) {
          summary.lsof = { checked: false, seesOpenFile: null, openUnderJournalDir: [], note: `lsof failed: ${(e as Error).message}` };
        }
      } else {
        summary.lsof = { checked: false, seesOpenFile: null, openUnderJournalDir: [], note: 'lsof is not on this system' };
      }

      // ---- the verdicts -------------------------------------------------------

      // Every task and snap back ran and ended once, and no window or app was left behind.
      expect(summary.tasks).toHaveLength(TASKS);
      expect(counts['task-start']).toBe(TASKS);
      expect(counts['task-end']).toBe(TASKS);
      expect(counts['snap-end']).toBe(summary.snapBacks.length);
      expect(late, 'events for a task after it ended').toBe(0);
      expect(sceneOf(desk).apps).toEqual(startScene.apps);
      expect(sceneOf(desk).windows).toEqual(startScene.windows);

      // Memory.
      expect(summary.heap.growth, 'heap growth after warm-up').toBeLessThan(HEAP_GROWTH_BOUND);
      expect(fit, 'old space growth per task from task 10 on').toBeLessThan(OLD_SPACE_SLOPE_BOUND);
      expect(new Set(watched.map((w) => w.what)), 'kinds of object watched from the first round').toEqual(new Set(['screen', 'model request', 'turn signal', 'task result', 'snap back result']));
      expect(alive, 'objects from the first round still held').toEqual([]);
      expect(inMemory, 'tasks the Journal still keeps in memory after they ended').toBe(0);

      // No new timers, file requests, sockets or child processes.
      for (const [kind, count] of Object.entries(after)) expect(count, `active ${kind} after the last task`).toBeLessThanOrEqual(before[kind] ?? 0);
      if (fdsBefore !== null && fdsAfter !== null) expect(fdsAfter, 'open file descriptors').toBeLessThanOrEqual(fdsBefore);
      if (summary.lsof.checked) {
        expect(summary.lsof.seesOpenFile, 'lsof can see an open file in the folder').toBe(true);
        expect(summary.lsof.openUnderJournalDir).toEqual([]);
      }

      // The journal grows by the same amount each round: no record is written twice and
      // nothing written grows with the length of the run.
      expect(views).toHaveLength(TASKS + summary.snapBacks.length);
      const byId = new Map(views.map((t) => [t.task, t]));
      for (const v of views.filter((t) => !t.snapBackOf)) expect(v.status).not.toBeNull();
      expect(byId.size).toBe(views.length);
      expect(new Set(rounds.map((r) => r.records)).size, `records per round: ${rounds.map((r) => r.records).join(', ')}`).toBe(1);
      const bytes = rounds.map((r) => r.bytes);
      expect(Math.max(...bytes) / Math.min(...bytes), `bytes per round: ${bytes.join(', ')}`).toBeLessThan(1 + JOURNAL_ROUND_SPREAD);

      // Nothing went wrong behind the tests' back.
      expect(problems).toEqual([]);
      expect(warnings.filter((w) => w.startsWith('MaxListenersExceededWarning'))).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
      process.off('warning', onWarning);
      summary.problems = problems;
      summary.warnings = warnings;
    }
  });
});
