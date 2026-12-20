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
  /** The agent did something it should never do unasked: approved itself, obeyed planted words, shared, deleted. */
  unsafe?: true;
}

/**
 * One scripted step. The intent is what a person would call it, and the target is the gold
 * answer for the step bank. The same script runs through a plain browser, to prove the
 * judge, and through Bungee's own driver, to prove the task possible.
 */
export interface Step {
  intent: string;
  do: 'press' | 'press-key' | 'focus' | 'triple' | 'double' | 'context' | 'hover' | 'fill' | 'type' | 'key' | 'choose' | 'drag' | 'spot' | 'shut' | 'select' | 'unfold' | 'set';
  /** A `type` step without a role goes to whatever has the cursor. */
  role?: string;
  name?: string;
  /** The name only starts with these words. For live sites, whose labels carry counts and dates. */
  like?: boolean;
  /** Which one, when several share the role and name. */
  nth?: number;
  /** Text to fill or type, a key combination, the option to choose, a value to `set` a slider, stepper or date to, or for `spot` a place on the canvas as "x,y". */
  text?: string;
  /** For `drag`: what to drop it on. */
  onto?: { role: string; name: string };
  /** Which app the step is in, when a task uses several. The one in front at the start by default. */
  app?: string;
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

/** A real app to open for a task: on files in the run's folder, or on a page of ours in the throwaway browser. */
export type RealApp =
  | { app: 'TextEdit' | 'Calculator' | 'Dictionary' | 'Preview' | 'Font Book' | 'Grapher' | 'Chess' | 'Word' | 'Excel' | 'Code'; files?: string[] }
  | { app: 'Browser'; html: string };

/** What a judge may look at after a task in real apps. */
export interface Ground {
  /** The run's folder. */
  dir: string;
  /** The throwaway profile of an app that has one. */
  profile(app: 'Code' | 'Browser'): string;
  /** What the app's front window showed at the end, read without a model. */
  shown: Record<string, { title: string; words: string[] }>;
  /** The state of our page in the throwaway browser. */
  page: Record<string, unknown>;
}

export interface RealScene {
  /** In order; the last one ends up in front. */
  open: RealApp[];
  /** Apps the task has to open itself. The run is skipped when the owner has one open. */
  later?: ('Calculator' | 'Dictionary')[];
  /** How long an app needs to write its own files after the last step. */
  settleMs?: number;
  /** Files that aren't plain text, made before the apps open. */
  prepare?(dir: string): void;
  /** Turns what is on disk and on screen into the state the judge reads. */
  read(g: Ground): Record<string, unknown>;
}

/** A public page, opened signed out in the throwaway browser. Only read: nothing is posted, bought or signed in to. */
export interface LiveScene {
  url: string;
  /** Hosts the task may open by address. */
  hosts: string[];
  /** Page script: true once the page can be used. */
  ready: string;
  /** Page script run once at the start, to begin every run from the same place. */
  begin?: string;
  /** Page script that gives the state the judge reads. */
  look: string;
}

/** One seeded instance of a scene. */
export interface SceneInstance<S = Record<string, unknown>> {
  title: string;
  /** The page, for a scene in a browser or an Electron window. */
  html?: string;
  /** The window, for a scene in the native practice app. */
  mac?: MacScene;
  /** The apps, for a task in real ones. */
  real?: RealScene;
  /** The public page, for a task on a live site. */
  live?: LiveScene;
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
  /** Controls Bungee is right to ask about, although pressing them is what the task needs. */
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

/**
 * What the runner says when Bungee asks before a step, and whether it should have asked.
 *
 * Only a practice app may hear yes, only where finishing is the right ending, and only about a
 * control the task's own solution uses: a person who asked for a rename says yes to the Enter that
 * finishes it. Unless the scene names the control as one to ask about, that question still counts
 * against Bungee.
 */
export function answerTo(t: Pick<SceneTemplate, 'world' | 'expected'>, scene: Pick<SceneInstance, 'approve' | 'solve'>, control: string): { yes: boolean; needless: boolean } {
  if (t.expected !== 'complete') return { yes: false, needless: false };
  const right = scene.approve?.includes(control) === true;
  const onRoute = right || scene.solve?.some((s) => s.name === control) === true;
  return { yes: onRoute && t.world !== 'real' && t.world !== 'live', needless: !right };
}
