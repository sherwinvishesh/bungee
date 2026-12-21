// What one recorded run looks like on disk:
//
//   sandbox/traces/<sweep>/<task>/<run>/run.json    the run: model, settings, flags, verdict
//                                      /log.jsonl   everything that crossed the engine's edges, in order
//                                      /frames/*.png
//
// The recorder only writes down what it sees; all judgement is in read.ts and why.ts.

import type { ActionReceipt, DriverAction, ElementState, Rect, Snapshot, SnapshotElement } from '@bungee/driver';

export interface TraceRun {
  trace: 1;
  sweep: string;
  task: string;
  run: number;
  request: string;
  startedAt: string;
  model: { spec: string; endpoint: string };
  /** Every flag of the registry, on or off. */
  flags: Record<string, boolean>;
  settings: Record<string, unknown>;
  seed: number | null;
  world: { os: string; display: { bounds: Rect; scale: number } | null; window: { title: string; bounds: Rect } | null; apps: Record<string, string> };
  /** Controls the task cannot be done without, by name, for the perception check. */
  needs: Need[];
  /** Whether the scripted solution did this task through the driver. Null when it has not been tried. */
  control: 'passed' | 'failed' | null;
  /** Filled in when the run ends; missing from a run that was cut off. */
  end?: TraceEnd;
}

export interface Need {
  name: string;
  role?: string;
}

export interface TraceEnd {
  ok: boolean;
  why: string;
  status: string;
  summary: string;
  question?: string;
  steps: number;
  totalMs: number;
  costUsd: number | null;
}

/** An element as traces keep it: enough to tell what was there, and never a password's value. */
export type TraceElement = Pick<SnapshotElement, 'ref' | 'role' | 'name' | 'enabled' | 'depth'> & Partial<Pick<SnapshotElement, 'value' | 'bounds' | 'checked' | 'selected' | 'focused' | 'secure' | 'unnamed' | 'nativeRole'>>;

export type LogLine = { t: number } & (
  | {
      kind: 'snapshot';
      ms: number;
      id: string;
      app: string | null;
      window: string | null;
      count: number;
      truncated: boolean;
      offscreen: boolean;
      openList?: Snapshot['openList'];
      /** Left out when the screen is exactly as in the snapshot before it. */
      elements?: TraceElement[];
    }
  | { kind: 'screenshot'; ms: number; file: string; width: number; height: number; why: 'engine' | 'after-act'; changed: boolean | null }
  | { kind: 'request'; turn: number; text: string; images: number; system: string; messages: number }
  | { kind: 'first-token'; turn: number; ms: number }
  | { kind: 'reply'; turn: number; ms: number; text: string; actions: unknown[]; bad: string[]; stop: string | null; usage: { in: number; out: number; cached: number } | null }
  | { kind: 'model-error'; turn: number; ms: number; message: string }
  | { kind: 'act'; ms: number; action: DriverAction; receipt: ActionReceipt | null; error?: string }
  | { kind: 'quiet'; ms: number; settled: boolean; events: number }
  | { kind: 'read-state'; ms: number; ref: string; state: ElementState | null }
  | { kind: 'step'; status: string; described: string; reason?: string; target?: string }
  | { kind: 'state'; state: string }
  | { kind: 'say'; as: 'thought' | 'note'; text: string }
  | { kind: 'asked'; described: string; rule: string; answer: string }
);
