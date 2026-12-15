// The journal: what Bungee is about to do, written before it does it.
//
// Each step is two records. The intent (the action, the state beforehand and
// how to reverse it) is flushed to disk before the driver is called. The
// outcome is added afterwards. A step with an intent and no outcome was
// interrupted (a crash, a killed process), so it is marked uncertain: it may or
// may not have happened.

import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync, existsSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ElementState, Target, TextSelection, WindowId } from '@bungee/driver';
import type { ModelAction } from '../actions/types';

export const JOURNAL_VERSION = 1;

export type Reversibility = 'can' | 'cannot' | 'may-not';

/** One way to put something back. A step can need several, applied in order. */
export type Undo =
  | { kind: 'set-value'; target: Target; value: string; selection?: TextSelection }
  | { kind: 'set-checked'; target: Target; checked: boolean | 'mixed' }
  | { kind: 'select'; target: Target; option: string }
  | { kind: 'close-window'; appId: string; window: WindowId }
  | { kind: 'quit-app'; appId: string }
  | { kind: 'activate-app'; appId: string }
  | { kind: 'restore-clipboard'; text: string }
  | { kind: 'app-undo'; appId: string; count: number };

export interface TaskStartRecord {
  v: number;
  type: 'task-start';
  task: string;
  at: number;
  request: string;
  provider: string;
  level: string;
  mode: string;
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
  target: { ref: string; role: string; name: string } | null;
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
}

export interface TaskEndRecord {
  v: number;
  type: 'task-end';
  task: string;
  at: number;
  status: string;
  summary: string;
}

export type JournalRecord = TaskStartRecord | IntentRecord | OutcomeRecord | TaskEndRecord;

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

/**
 * JSON lines in a file only the user can read. Each record is written and
 * fsynced before `append` returns. A torn last line (a crash mid-write) is
 * skipped on reading.
 */
export class FileJournalStore implements JournalStore {
  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (!existsSync(path)) closeSync(openSync(path, 'a', 0o600));
    chmodSync(path, 0o600);
  }

  append(r: JournalRecord): void {
    const fd = openSync(this.path, 'a', 0o600);
    try {
      writeSync(fd, `${JSON.stringify(r)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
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
}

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
}

export interface TaskView {
  task: string;
  at: number;
  request: string;
  provider: string;
  status: string | null;
  summary: string | null;
  steps: StepView[];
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

  endTask(task: string, status: string, summary: string): void {
    this.store.append({ v: JOURNAL_VERSION, type: 'task-end', task, at: this.now(), status, summary });
  }

  tasks(): TaskView[] {
    const tasks = new Map<string, TaskView>();
    const intents = new Map<string, IntentRecord>();
    const outcomes = new Map<string, OutcomeRecord>();
    for (const r of this.store.read()) {
      if (r.v !== JOURNAL_VERSION) continue;
      if (r.type === 'task-start') tasks.set(r.task, { task: r.task, at: r.at, request: r.request, provider: r.provider, status: null, summary: null, steps: [] });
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
        status: o ? (o.ok ? 'done' : 'failed') : 'uncertain',
        ...(o?.reason !== undefined ? { reason: o.reason } : {}),
        confirmed: o?.confirmed ?? false,
        approved: i.approved ?? false,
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
