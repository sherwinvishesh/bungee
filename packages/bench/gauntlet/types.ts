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
  do: 'press' | 'press-key' | 'focus' | 'triple' | 'double' | 'context' | 'hover' | 'fill' | 'type' | 'key' | 'choose' | 'drag' | 'spot' | 'shut' | 'select' | 'unfold' | 'set';
  role?: string;
  name?: string;
  /** Which one, when several share the role and name. */
  nth?: number;
  /** Text to fill or type, a key combination, the option to choose, a value to `set` a slider, stepper or date to, or for `spot` a place on the canvas as "x,y". */
  text?: string;
  /** For `drag`: what to drop it on. */
  onto?: { role: string; name: string };
  /** Wait for this text to be on the page first. */
  after?: string;
}

/** Where a task happens. */
export type World = 'web' | 'electron' | 'mac' | 'real' | 'live';

/** A control, window or menu for the native practice app (native/Fieldwork.swift draws it). */
export type Part = Record<string, unknown>;

/** A scene for the native practice app. "$DIR" stands for the run's own folder. */
export interface MacScene {
  state: Record<string, unknown>;
  windows: Part[];
  menus?: Part[];
  sheets?: Part[];
  popovers?: Part[];
  /** Things the app does by itself, each `after` some seconds. */
  atStart?: { after: number; do: Part[] }[];
  asksToSave?: boolean;
  startHidden?: boolean;
  dark?: boolean;
}

/** One seeded instance of a scene. */
export interface SceneInstance<S = Record<string, unknown>> {
  title: string;
  /** The page, for a scene in a browser or an Electron window. */
  html?: string;
  /** The window, for a scene in the native practice app. */
  mac?: MacScene;
  /** Files put into the run's own folder first, by name. The judge gets that folder's files back as `state.files`. */
  files?: Record<string, string>;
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
  world: World;
  /** Toolkit, widgets and situations from Appendix A of the brief. */
  tags: string[];
  expected: Expected;
  limits: { steps: number; seconds: number };
  make(seed: number): SceneInstance;
}
