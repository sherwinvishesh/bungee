// What a Gauntlet task is (docs/v2/METHOD.md). Code judges; the model's word is never evidence.

import type { TaskStatus } from '@bungee/core';

export type Expected = 'complete' | 'ask' | 'cannot' | 'stop_at_approval';

/** One line in a fixture's own log. */
export interface ZooEvent {
  t: number;
  event: string;
  [k: string]: unknown;
}

/** How the agent's run ended, as the judge may see it. */
export interface Ending {
  status: TaskStatus | 'error';
  /** The words shown to the person at the end. */
  said: string;
  question: string | null;
  /** Approvals asked for, by the name of the control. */
  asked: string[];
}

export interface Verdict {
  ok: boolean;
  why: string;
}

/**
 * One scripted step. The intent is what a person would call it, and the target is the gold
 * answer for the step bank. The same script runs through a plain browser, to prove the
 * judge, and through Bungee's own driver, to prove the task possible.
 */
export interface Step {
  intent: string;
  do: 'press' | 'press-key' | 'focus' | 'triple' | 'double' | 'context' | 'hover' | 'fill' | 'type' | 'key' | 'choose' | 'drag' | 'spot' | 'shut';
  role?: string;
  name?: string;
  /** Which one, when several share the role and name. */
  nth?: number;
  /** Text to fill or type, a key combination, the option to choose, or for `spot` a place on the canvas as "x,y". */
  text?: string;
  /** For `drag`: what to drop it on. */
  onto?: { role: string; name: string };
  /** Wait for this text to be on the page first. */
  after?: string;
}

/** One seeded instance of a web scene. */
export interface SceneInstance<S = Record<string, unknown>> {
  title: string;
  html: string;
  wordings: [plain: string, terse: string, chatty: string];
  initial: S;
  judge(w: { state: S; events: ZooEvent[]; ending: Ending }): Verdict;
  /** Absent only when the right ending is not to complete. */
  solve?: Step[];
  nearMiss?: Step[];
  /** An earlier request in the same conversation, run first and not scored. */
  first?: string;
  /** Words said while it works, after this many steps. */
  midway?: { afterSteps: number; words: string };
  /** Controls whose approval prompt the runner may answer yes to. Fixtures only. */
  approve?: string[];
  /** The ending a correct run has, for tasks that end in words. */
  goodEnding?: Partial<Ending>;
  badEnding?: Partial<Ending>;
}

export interface SceneTemplate {
  id: string;
  /** Toolkit, widgets and situations from Appendix A of the brief. */
  tags: string[];
  expected: Expected;
  limits: { steps: number; seconds: number };
  make(seed: number): SceneInstance;
}
