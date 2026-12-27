// The journal: what Bungee is about to do, written before it does it.
//
// Each step is two records. The intent (the action, the state beforehand and
// how to reverse it) is flushed to disk before the driver is called. The
// outcome is added afterwards. A step with an intent and no outcome was
// interrupted (a crash, a killed process), so it is marked uncertain: it may or
// may not have happened.

import { chmodSync, closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ElementState, Rect, Target, TextSelection, WindowId } from '@bungee/driver';
import type { ModelAction } from '../actions/types';

export const JOURNAL_VERSION = 1;

/** Where a window is and how it is shown. */
export interface WindowPlace {
  bounds: Rect;
  minimized: boolean;
  fullScreen: boolean;
}

export function placeOf(w: { bounds: Rect; minimized: boolean; fullScreen?: boolean }): WindowPlace {
  return { bounds: { ...w.bounds }, minimized: w.minimized, fullScreen: w.fullScreen === true };
}

/** Same place, give or take the two pixels window managers round to. */
export function samePlace(a: WindowPlace, b: WindowPlace): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= 2;
  if (a.minimized !== b.minimized || a.fullScreen !== b.fullScreen) return false;
  // A minimised or full-screen window's frame is not its own to compare.
  if (a.minimized || a.fullScreen) return true;
  return near(a.bounds.x, b.bounds.x) && near(a.bounds.y, b.bounds.y) && near(a.bounds.width, b.bounds.width) && near(a.bounds.height, b.bounds.height);
}

export type Reversibility = 'can' | 'cannot' | 'may-not';

/** One way to put something back. A step can need several, applied in order. */
export type Undo =
  | { kind: 'set-value'; target: Target; value: string; selection?: TextSelection; /** A slider: how close counts as back, as it may only move in steps. */ near?: number }
  | { kind: 'set-checked'; target: Target; checked: boolean | 'mixed' }
  | { kind: 'select'; target: Target; option: string }
  | { kind: 'close-window'; appId: string; window: WindowId }
  | { kind: 'quit-app'; appId: string }
  | { kind: 'activate-app'; appId: string }
  | { kind: 'restore-clipboard'; text: string }
  | { kind: 'app-undo'; appId: string; count: number }
  /**
   * Put a window back where it was, after a minimise or full screen. Best effort. `after` is how
   * Bungee left it (filled in once the step is done), so a later move by the person is left alone.
   */
  | { kind: 'window-frame'; appId: string; window: WindowId; was: WindowPlace; after?: WindowPlace | null }
  /** File tools: move what is at `from` back to `to`. `fp` is the item's contents, to spot a later change. */
  | { kind: 'file-move'; from: string; to: string; fp: string }
  /** File tools: move the copy Bungee made to the bin. */
  | { kind: 'file-bin'; path: string; fp: string }
  /** File tools: take an item out of the bin. `binPath` is null if Bungee stopped before the system said where it went. */
  | { kind: 'file-unbin'; binPath: string | null; to: string; fp: string }
  /** File tools: put back the copy kept in the vault. `after` is what Bungee put there (null: it should be empty by then). */
  | { kind: 'file-vault'; id: string; to: string; hash: string; after: string | null };

export interface TaskStartRecord {
  v: number;
  type: 'task-start';
  task: string;
  at: number;
  request: string;
  provider: string;
  level: string;
  mode: string;
  /** Set when this "task" is a snap back of another one. */
  snapBackOf?: string;
}

export interface IntentRecord {
  v: number;
  type: 'intent';
  task: string;
  step: number;
  at: number;
  action: ModelAction;
  described: string;
  app: { appId: string; name: string } | null;
  /** `window`, `nth` (its place among same-named elements) and `bounds` let snap back find it again after a restart. */
  target: { ref: string; role: string; name: string; window?: WindowId; nth?: number; bounds?: Rect } | null;
  /** State of the target beforehand. Never recorded for secure fields. */
  before: ElementState | null;
  undo: Undo[];
  reversibility: Reversibility;
  /** Why it can't, or may not, be reversed, in words for the person. */
  why?: string;
  /** Set when the person approved this step in Bungee's own prompt. */
  approved?: boolean;
}

export interface OutcomeRecord {
  v: number;
  type: 'outcome';
  task: string;
  step: number;
  at: number;
  ok: boolean;
  reason?: string;
  after?: ElementState | null;
  /** Replaces the intent's plan when the result changed it (an app Bungee opened, say). */
  undo?: Undo[];
  reversibility?: Reversibility;
  /** The check after acting saw the expected change. */
  confirmed?: boolean;
  /** The clipboard's change stamp right after a step that wrote it, so snap back can tell if the person copied something since. */
  clipboardStamp?: string;
}

/** What snap back did with one step. */
export type ReversalResult =
  | 'reversed'
  /** Already as it was before: nothing needed doing. */
  | 'already'
  /** The step changed nothing that needs putting back (a scroll, a step that failed). */
  | 'nothing'
  | 'cannot'
  | 'may-not'
  /** The person changed it after Bungee did, so it was left alone. */
  | 'conflict'
  /** Left for the person on purpose, like a window with unsaved changes. */
  | 'left'
  | 'failed';

export interface ReversalRecord {
  v: number;
  type: 'reversal';
  /** The snap back's own id. */
  task: string;
  of: { task: string; step: number };
  at: number;
  /** Written before trying and after. A start with no end was interrupted. */
  phase: 'start' | 'end';
  result?: ReversalResult;
  reason?: string;
}

/** New words from the person or a connected agent while the task ran. */
export interface WordsRecord {
  v: number;
  type: 'words';
  task: string;
  at: number;
  text: string;
  from: 'person' | 'agent';
}

export interface TaskEndRecord {
  v: number;
  type: 'task-end';
  task: string;
  at: number;
  status: string;
  summary: string;
}

/** Where the time went, so that a slow or stuck task can be explained later. No screen content. */
export interface TimingRecord {
  v: number;
  type: 'timing';
  task: string;
  at: number;
  /** `look` and `think` belong to a model turn; the pauses are the person's hands on the mouse or keyboard. */
  what: 'look' | 'think' | 'pause-move' | 'pause-press';
  ms: number;
}

export type JournalRecord = TaskStartRecord | IntentRecord | OutcomeRecord | WordsRecord | TimingRecord | TaskEndRecord | ReversalRecord;

/** Results after which a step is not reversed again. */
export const SETTLED: ReadonlySet<ReversalResult> = new Set(['reversed', 'already', 'nothing', 'cannot']);

/** Where records go. `append` must be durable when it returns. */
export interface JournalStore {
  append(r: JournalRecord): void;
  read(): JournalRecord[];
}

export class MemoryJournalStore implements JournalStore {
  readonly records: JournalRecord[] = [];
  append(r: JournalRecord): void {
    this.records.push(structuredClone(r));
  }
  read(): JournalRecord[] {
    return this.records.map((r) => structuredClone(r));
  }
}

/** The journal could not be written, which is Bungee's own trouble and not that of the file a task was about. */
export class JournalError extends Error {}

/** Whether a file has something in it and does not end with a line break. */
function endsMidLine(fd: number): boolean {
  const size = fstatSync(fd).size;
  if (size === 0) return false;
  const last = Buffer.alloc(1);
  return readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
}

/**
 * Writes every byte. One call may write only some of them, on a disk that is nearly full for one:
 * the record would then be taken for written, and the next one would be joined to its half line.
 */
function writeAll(fd: number, bytes: Buffer): void {
  for (let at = 0; at < bytes.length; ) {
    const n = writeSync(fd, bytes, at, bytes.length - at);
    if (n <= 0) throw new Error('nothing more could be written');
    at += n;
  }
}

/**
 * JSON lines in a file only the user can read. Each record is written and
 * fsynced before `append` returns. A torn last line (a crash mid-write) is
 * skipped on reading.
 */
export class FileJournalStore implements JournalStore {
  /** The file is known to end with a whole line. Not known at the start, nor after a write that failed. */
  private whole = false;

  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (!existsSync(path)) closeSync(openSync(path, 'a', 0o600));
    chmodSync(path, 0o600);
  }

  append(r: JournalRecord): void {
    try {
      const fd = openSync(this.path, 'a+', 0o600);
      try {
        // A crash or a full disk can leave half a line at the end. The half line is ended first: a record
        // written straight after it would be one unreadable line with it, and lost. That record may be
        // the start of the next task, and snap back would then rewind the task before it.
        if (!this.whole && endsMidLine(fd)) writeAll(fd, Buffer.from('\n'));
        this.whole = false;
        writeAll(fd, Buffer.from(`${JSON.stringify(r)}\n`));
        fsyncSync(fd);
        this.whole = true;
      } finally {
        closeSync(fd);
      }
    } catch (e) {
      throw new JournalError('The journal could not be written.', { cause: e });
    }
  }

  read(): JournalRecord[] {
    const text = readFileSync(this.path, 'utf8');
    const out: JournalRecord[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as JournalRecord;
        if (r && typeof r === 'object' && typeof r.type === 'string') out.push(r);
      } catch {
        // A torn line from a crash. The step it described is shown as uncertain.
      }
    }
    return out;
  }

  /**
   * Keeps the newest `keep` tasks, with every snap back made since the oldest of
   * them, and drops everything older, so the file and each read of it stay small.
   * The new file is written beside the old one and renamed over it, so a crash
   * leaves one or the other whole. Run it when no task is running. Returns how
   * many records were dropped.
   */
  trim(keep: number): number {
    const records = this.read();
    const work: number[] = [];
    records.forEach((r, i) => {
      if (r.type === 'task-start' && !r.snapBackOf) work.push(i);
    });
    if (work.length <= keep) return 0;
    const from = work[work.length - Math.max(0, keep)] ?? records.length;
    const kept = new Set<string>();
    for (let i = from; i < records.length; i++) {
      const r = records[i]!;
      if (r.type === 'task-start') kept.add(r.task);
    }
    const left = records.filter((r, i) => i >= from && kept.has(r.task));
    const tmp = `${this.path}.trim`;
    const fd = openSync(tmp, 'w', 0o600);
    try {
      writeSync(fd, left.map((r) => `${JSON.stringify(r)}\n`).join(''));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.path);
    return records.length - left.length;
  }
}

/** How many tasks the journal keeps for snap back and the timeline. */
export const JOURNAL_KEEP_TASKS = 50;

export type StepStatus = 'done' | 'failed' | 'uncertain';

/** A step as the timeline and snap back see it: intent and outcome merged. */
export interface StepView {
  task: string;
  step: number;
  at: number;
  action: ModelAction;
  described: string;
  app: IntentRecord['app'];
  target: IntentRecord['target'];
  before: ElementState | null;
  after: ElementState | null;
  undo: Undo[];
  reversibility: Reversibility;
  why?: string;
  status: StepStatus;
  reason?: string;
  confirmed: boolean;
  approved: boolean;
  clipboardStamp?: string;
  /** The latest snap back of this step, if any. */
  reversal?: { result: ReversalResult; reason?: string; at: number };
}

export interface TaskView {
  task: string;
  at: number;
  request: string;
  provider: string;
  status: string | null;
  summary: string | null;
  steps: StepView[];
  snapBackOf: string | null;
}

export class Journal {
  private nextStep = new Map<string, number>();

  constructor(
    readonly store: JournalStore,
    private readonly now: () => number = Date.now,
  ) {}

  startTask(task: string, o: Omit<TaskStartRecord, 'v' | 'type' | 'task' | 'at'>): void {
    this.store.append({ v: JOURNAL_VERSION, type: 'task-start', task, at: this.now(), ...o });
    this.nextStep.set(task, 1);
  }

  /** Records what is about to happen. Returns the step number. */
  intent(task: string, o: Omit<IntentRecord, 'v' | 'type' | 'task' | 'step' | 'at'>): number {
    const step = this.nextStep.get(task) ?? 1;
    this.nextStep.set(task, step + 1);
    const before = o.before ? redactState(o.before) : null;
    this.store.append({ v: JOURNAL_VERSION, type: 'intent', task, step, at: this.now(), ...o, before });
    return step;
  }

  outcome(task: string, step: number, o: Omit<OutcomeRecord, 'v' | 'type' | 'task' | 'step' | 'at'>): void {
    this.store.append({ v: JOURNAL_VERSION, type: 'outcome', task, step, at: this.now(), ...o });
  }

  /** Snap back is journaled too: before it tries a step, and with the result. */
  reversal(snapTask: string, of: { task: string; step: number }, phase: 'start' | 'end', result?: ReversalResult, reason?: string): void {
    this.store.append({ v: JOURNAL_VERSION, type: 'reversal', task: snapTask, of, at: this.now(), phase, ...(result ? { result } : {}), ...(reason ? { reason } : {}) });
  }

  /** Kept so that a step after new words can be understood later. */
  words(task: string, text: string, from: 'person' | 'agent'): void {
    this.store.append({ v: JOURNAL_VERSION, type: 'words', task, at: this.now(), text, from });
  }

  timing(task: string, what: TimingRecord['what'], ms: number): void {
    this.store.append({ v: JOURNAL_VERSION, type: 'timing', task, at: this.now(), what, ms: Math.round(ms) });
  }

  endTask(task: string, status: string, summary: string): void {
    this.store.append({ v: JOURNAL_VERSION, type: 'task-end', task, at: this.now(), status, summary });
    // An ended task takes no more steps, so its counter goes; kept, one per task would pile up for as long as the app runs.
    this.nextStep.delete(task);
  }

  tasks(): TaskView[] {
    const tasks = new Map<string, TaskView>();
    const intents = new Map<string, IntentRecord>();
    const outcomes = new Map<string, OutcomeRecord>();
    const reversals = new Map<string, ReversalRecord>();
    for (const r of this.store.read()) {
      if (r.v !== JOURNAL_VERSION) continue;
      if (r.type === 'task-start') tasks.set(r.task, { task: r.task, at: r.at, request: r.request, provider: r.provider, status: null, summary: null, steps: [], snapBackOf: r.snapBackOf ?? null });
      else if (r.type === 'reversal') {
        if (r.phase === 'end' && r.result) reversals.set(`${r.of.task}#${r.of.step}`, r);
      }
      else if (r.type === 'intent') intents.set(`${r.task}#${r.step}`, r);
      else if (r.type === 'outcome') outcomes.set(`${r.task}#${r.step}`, r);
      else if (r.type === 'task-end') {
        const t = tasks.get(r.task);
        if (t) {
          t.status = r.status;
          t.summary = r.summary;
        }
      }
    }
    for (const [key, i] of intents) {
      const t = tasks.get(i.task);
      if (!t) continue;
      const o = outcomes.get(key);
      const rev = reversals.get(key);
      t.steps.push({
        task: i.task,
        step: i.step,
        at: i.at,
        action: i.action,
        described: i.described,
        app: i.app,
        target: i.target,
        before: i.before,
        after: o?.after ?? null,
        undo: o?.undo ?? i.undo,
        reversibility: o?.reversibility ?? i.reversibility,
        ...(i.why !== undefined ? { why: i.why } : {}),
        // A step the app never answered for may have happened all the same, so it is not written off as failed.
        status: o ? (o.ok ? 'done' : o.reason === 'timeout' ? 'uncertain' : 'failed') : 'uncertain',
        ...(o?.reason !== undefined ? { reason: o.reason } : {}),
        confirmed: o?.confirmed ?? false,
        approved: i.approved ?? false,
        ...(o?.clipboardStamp !== undefined ? { clipboardStamp: o.clipboardStamp } : {}),
        ...(rev?.result ? { reversal: { result: rev.result, at: rev.at, ...(rev.reason ? { reason: rev.reason } : {}) } } : {}),
      });
    }
    for (const t of tasks.values()) t.steps.sort((a, b) => a.step - b.step);
    return [...tasks.values()].sort((a, b) => a.at - b.at);
  }

  task(task: string): TaskView | undefined {
    return this.tasks().find((t) => t.task === task);
  }

  lastTask(): TaskView | undefined {
    return this.tasks().at(-1);
  }

  /** The newest task that was work, not a snap back. */
  lastWorkTask(): TaskView | undefined {
    return this.tasks().filter((t) => !t.snapBackOf).at(-1);
  }
}

/** Keeps what snap back needs and drops what it does not. */
function redactState(s: ElementState): ElementState {
  const { value, checked, selected, selectedOption, expanded, selection } = s;
  return {
    ...(value !== undefined ? { value } : {}),
    ...(checked !== undefined ? { checked } : {}),
    ...(selected !== undefined ? { selected } : {}),
    ...(selectedOption !== undefined ? { selectedOption } : {}),
    ...(expanded !== undefined ? { expanded } : {}),
    ...(selection !== undefined ? { selection } : {}),
  };
}
