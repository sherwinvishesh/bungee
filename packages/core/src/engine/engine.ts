// The engine: look, ask the model, check each action at the gate, write the
// journal, act, wait for quiet, check, and repeat.
//
// Actions are acted on as soon as each one has parsed, strictly in order. A
// generation counter drops anything that arrives after a stop, a pause or new
// words from the person.

import { DriverError, modelToDesktop, type ActionReceipt, type AppInfo, type BrowserInfo, type DesktopDriver, type DriverAction, type ElementState, type Frame, type FrameGeometry, type InputMode, type ModelCoordinateSpace, type Rect, type Snapshot, type SnapshotElement, type Target, type UserInputEvent } from '@bungee/driver';
import { changesSomething, describeAction, endsBatch, type ModelAction } from '../actions/types';
import { replySchema } from '../actions/schema';
import { siteOf } from '../actions/web';
import { readGoal, readThought } from '../actions/stream-parser';
import { matchAppName, appNameCloseness } from './app-names';
import { whatChanged } from './changes';
import { codeTexts, evaluate, hasWords, pressedBy, type ApprovalLevel, type Verdict, parseCombo } from '../gate/gate';
import { appMatches, DEFAULT_EXCLUDED_APPS, type AppEntry } from '../gate/apps';
import { WELL_KNOWN_FOLDERS, type InstantStep, type OsFamily } from '../instant/commands';
import { basic } from '../gate/normalise';
import { ProviderError, type ChatMessage, type ContentPart, type ModelProvider, type TaskMind, type TurnEvent, type TurnRequest, type Usage } from '../model/types';
import { JournalError, placeOf, samePlace, type Journal, type Reversibility, type Undo } from './journal';
import { beforeBlock, contextBlock, DEFAULT_SCREEN, describeScreen, fileToolsBlock, inMenuBar, instructionsFor, pastBlock, retryBlock, screenBlock, spokenBlock, type Link, type ScreenOptions } from './prompt';
import { resolveFlags, tryOut, type Flags } from './flags';
import { findPlanted } from './planted';
import { screenSoundsLike, soundsLike } from './sounds';
import { recheckApproval, recheckPress, sameIn } from './recheck';
import { asksOnlyToPress } from './press-words';
import { caretGoal, keepBreaks, movingKey, numberReadings, opensSomething, ownSeparators } from './text-care';
import { soFar, type Reached } from './so-far';
import { decideFrame, DEFAULT_SIGHT, frameNote, isLarge, listsControls, surfaces, surfacesNote, undescribed, type SightOptions } from './sight';
import { resolveTarget } from './targeting';
import { isWindowKey, planUndo } from './undo-plan';
import { sayAction, sayAsked, sayDoing, snapBack, timeline, type SnapBackOptions, type SnapBackResult, type StepResult, type Timeline } from './snapback';
import { isFileAction, type FileAction, type FileTools } from '../files/tools';
import { plain } from '../plain';

export type TaskStatus = 'done' | 'done-unconfirmed' | 'failed' | 'stopped' | 'paused' | 'needs-person' | 'limit' | 'previewed';
export type StopReason = 'person' | 'escape' | 'time' | 'driver-died' | 'shutdown';

export interface TaskResult {
  task: string;
  status: TaskStatus;
  /** One or two plain sentences for the person. */
  summary: string;
  /** The error itself, when something unexpected broke. For whoever looks into it: never shown, and never told to a model. */
  cause?: string;
  question?: string;
  steps: number;
  turns: number;
  /** Turns that carried a screenshot. */
  frames: number;
  usage: Usage;
  elapsedMs: number;
  stoppedBy?: StopReason;
  /**
   * How the person can have it tried again, when it was not finished. 'drive': the app only takes
   * input in front, so Drive mode may work. 'another': by a different way. 'again': the way was
   * fine, and something else stopped it (a locked screen, the model's service).
   */
  offer?: 'drive' | 'another' | 'again';
  /** What did not work, for a task that was not finished: the newest last. */
  tried?: Tried[];
  /**
   * Not all that was asked was done, because the person said no to a step or did not answer in time
   * ('person'), or because Bungee's own rules forbid the step ('rules'). A script reads this as "refused".
   */
  refused?: 'person' | 'rules';
}

/** One thing Bungee tried that did not work, in words for the person. */
export interface Tried {
  /** 'Clicking "Save"'. */
  what: string;
  /** "Nothing changed". */
  why: string;
}
/** How many of them are kept. */
const MAX_TRIED = 6;

export interface ApprovalRequest {
  task: string;
  action: ModelAction;
  /** The step as the model and the trace word it, with references such as e8. */
  described: string;
  /** The question's heading, for the person: what would happen, with the name the control has on the screen. */
  words: string;
  app: string | null;
  target: { name: string; role: string; bounds?: SnapshotElement['bounds'] } | null;
  verdict: Verdict;
  snapshotId: string;
  /**
   * A small picture of the target and what is around it, for the person's eyes only. It is
   * never sent to a model. Secure fields are painted over. Null when none can be taken.
   */
  picture?: () => Promise<TargetPicture | null>;
}

export interface TargetPicture {
  png: Uint8Array;
  width: number;
  height: number;
  /** Where the target is, in the picture's pixels. */
  mark: { x: number; y: number; width: number; height: number } | null;
}

export type ApprovalAnswer = 'yes' | 'no' | 'timeout';

/**
 * Who says yes. In the app this is Bungee's own prompt window, which accepts
 * only real input from the person. The control channel, the CLI and MCP get
 * `NO_APPROVER`.
 */
export interface Approver {
  request(r: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer>;
}

export const NO_APPROVER: Approver = {
  async request() {
    return 'no';
  },
};

export type EngineState = 'idle' | 'looking' | 'thinking' | 'acting' | 'asking' | 'paused';

export type StepEventStatus = 'done' | 'failed' | 'refused' | 'declined' | 'previewed' | 'skipped';

export type EngineEvent =
  | { type: 'task-start'; task: string; request: string; mode: InputMode; level: ApprovalLevel }
  | { type: 'state'; task: string; state: EngineState }
  | {
      type: 'step';
      task: string;
      step: number | null;
      described: string;
      status: StepEventStatus;
      reversibility?: Reversibility;
      /** The step in plain words with the name of what it touched, for the timeline. */
      label?: string;
      reason?: string;
      target?: { name: string; role: string; bounds?: SnapshotElement['bounds'] } | null;
      point?: { x: number; y: number };
    }
  /** Just before an action reaches the desktop, so the overlay can show where. */
  /** `doing`: the step in words for the person. */
  | { type: 'acting'; task: string; described: string; doing: string; /** It acts at a place on the screen, not with the keyboard or on a whole app. */ points: boolean; target: { name: string; role: string; bounds?: SnapshotElement['bounds'] } | null; point?: { x: number; y: number } }
  | { type: 'note'; task: string; text: string }
  /** What the model says it sees and will do next, in a sentence or three. */
  | { type: 'thought'; task: string; text: string }
  | { type: 'model-text'; task: string; delta: string }
  | { type: 'usage'; task: string; usage: Usage; total: Usage }
  | { type: 'task-end'; task: string; result: TaskResult }
  /** Snap back: one step tried (newest first), then the whole result. `of` is the task being snapped back. */
  | { type: 'snap-step'; of: string; result: StepResult }
  | { type: 'snap-end'; result: SnapBackResult };

export interface EngineDeps {
  driver: DesktopDriver;
  model: ModelProvider;
  journal: Journal;
  approver: Approver;
  os: OsFamily;
  now?: () => number;
  newId?: () => string;
  onEvent?: (e: EngineEvent) => void;
  /** Every look a task takes, for a report the person may ask for. Never one of an excluded app or a private window. */
  onLook?: (task: string, at: number, snap: Snapshot) => void;
  /** List, rename, move, copy and move to the bin, inside approved folders. Without it those actions are refused. */
  files?: FileTools | null;
}

export interface TaskOptions {
  mode: InputMode;
  level: ApprovalLevel;
  maxSteps: number;
  /** The most requests to the model one task may make. Waits and steps that were turned down use turns, not steps. */
  maxTurns: number;
  maxMs: number;
  maxCostUsd: number;
  /** Turns in a row without a usable action before giving up. */
  maxEmptyTurns: number;
  extraExcludedApps: AppEntry[];
  screen: ScreenOptions;
  /** When a screenshot goes with the element list. */
  sight: SightOptions;
  snapshotTimeoutMs: number;
  actTimeoutMs: number;
  quiet: { minMs: number; maxMs: number };
  /** How many earlier exchanges are sent with each turn. */
  historyTurns: number;
  maxOutputTokens: number;
  /** How long the model may think before each reply. */
  thinking: TurnRequest['thinking'];
  approvalTimeoutMs: number;
  /**
   * Who wrote the request. Only 'person' (typed or spoken into Bungee's own bar)
   * makes the request count as the person's own words for the gate's recipient and
   * personal-data rules. Anything else (MCP, CLI, scripts) defaults to 'agent'.
   */
  source: 'person' | 'agent';
  /** The words came from speech recognition, which mishears names. */
  spoken?: boolean;
  /** The task stands by itself: nothing is carried in from the tasks before it, or out to the next one. */
  alone?: boolean;
  /**
   * The person chose to have the request before this one, with these same words, tried again.
   * 'another': by a different way. 'same': what stopped it may be gone now.
   */
  retry?: 'another' | 'same';
  /**
   * Look at this app ("pid:123", a bundle id or a name) instead of the front app,
   * until the task opens or switches to another app.
   */
  appId?: string;
  /** Folders the person approved for the file tools. Empty: the file tools are not offered. */
  fileFolders: string[];
  /**
   * In Drive mode, how long the person's mouse and keyboard must be quiet before a paused task
   * carries on by itself: after moving the mouse or scrolling, and after a click or a key.
   */
  carryOn: { moveMs: number; pressMs: number };
  /** Behaviour changes that are being measured. See flags.ts. */
  flags: Flags;
}

export const DEFAULT_TASK: TaskOptions = {
  mode: 'background',
  level: 'smart',
  maxSteps: 120,
  maxTurns: 150,
  maxMs: 30 * 60_000,
  maxCostUsd: 1,
  maxEmptyTurns: 3,
  extraExcludedApps: [],
  fileFolders: [],
  screen: DEFAULT_SCREEN,
  sight: DEFAULT_SIGHT,
  snapshotTimeoutMs: 3000,
  actTimeoutMs: 5000,
  quiet: { minMs: 60, maxMs: 1500 },
  historyTurns: 10,
  maxOutputTokens: 1400,
  thinking: 'low',
  approvalTimeoutMs: 60_000,
  source: 'agent',
  carryOn: { moveMs: 1500, pressMs: 3000 },
  flags: resolveFlags(),
};

/** How long the rest of a reply may take, once Bungee has its actions, before it is cut off. */
const TAIL_GRACE_MS = 400;

/** A large app (an office suite, a photo editor) can take this long to start. */
const OPEN_TIMEOUT_MS = 30_000;
/** Same action on the same unchanged screen this many times: Bungee does not do it, and tells the model to find another way. */
/** `honest-notes`: keys whose work shows nothing on the screen: saving, and copying. */
const SHOWS_NOTHING: ReadonlySet<string> = new Set(['cmd+s', 'ctrl+s', 'cmd+c', 'ctrl+c']);
const REPEAT_LIMIT = 3;
/** `moving-keys`: how often a key that moves the focus or the caret may follow itself. */
const MOVING_REPEAT_LIMIT = 12;
/** This many of those in one task, and the task has failed. */
const STUCK_LIMIT = 3;
/** Doing one of these again straight after it worked changes nothing (or, for an address, opens it twice). */
/** How many steps that need the real pointer are turned down before the person is asked for it. */
const POINTER_TRIES = 3;
const WITHOUT_POINTER = 'Bungee works in the background here and may not use the real pointer. Find another way that needs none: another control with the same effect, a menu command, or the keyboard. If there is none, say fail.';
/** US dollars per million tokens, for a cloud model with no known price: about what the dearest common ones cost. */
const UNKNOWN_PRICE = { input: 3, output: 15 };
const ONCE: ReadonlySet<ModelAction['do']> = new Set(['fill', 'set', 'check', 'select', 'go']);
/** Bungee sees for itself whether these worked: the app in front, the address in the browser. */
const SEEN_FOR_ITSELF: ReadonlySet<ModelAction['do']> = new Set(['open', 'switch', 'go']);
/** Sound and media keys act on the computer, not on a window, so there is nothing on the screen to check. */
const MEDIA_KEYS: Record<string, string> = { volumeup: 'volume up', volumedown: 'volume down', mute: 'mute', playpause: 'play/pause', nexttrack: 'next track', previoustrack: 'previous track' };
const mediaKey = (a: ModelAction): string | undefined => (a.do === 'key' ? MEDIA_KEYS[a.keys.toLowerCase()] : undefined);
/** Pauses before each extra look when a step announced no change: about 400 ms in all. */
const LOOK_AGAIN_MS = [0, 120, 250];
/** How long a page gets to open after a click on a link, looking every PAGE_LOOK_MS. */
const PAGE_OPENS_MS = 2400;
/** This many turns in a row on screens that were all there before, and the model is told it goes round in circles. */
const ROUND_TURNS = 5;
/** Waits between looks at a window that lists nothing to press yet, before a short command goes to the model. */
const JUST_OPENED_MS = [0, 250, 400, 700];
/** Pictures that may fail one after another before a task goes on without them. */
const PICTURE_TRIES = 3;
/** A map or a game moves for a moment after a press, and announces none of it. */
const PICTURE_SETTLES_MS = 450;
const SEE_WHERE_IT_WENT = 'That was a press on a place in a picture, and the list can not show what it did. Look at the screenshot below: is there a mark, a pin or a selection now, about where you meant it? If so, go on with the task: near enough is enough, unless the person asked for an exact place. If it is somewhere else, press the right place first.';
/** After this many presses in the same picture, placing a mark has turned into fussing over it. */
const PRESSES_TO_PLACE = 2;
const NEAR_ENOUGH = 'You have pressed this picture several times now. If the mark in the screenshot below is in the right area, leave it and do the next step of the task: small corrections do not get closer than this. Press again only if it is plainly in the wrong area.';
const SEE_WHERE_IT_MOVED = 'That zoomed or moved a picture, and the list can not show how. Look at the screenshot below, and go by where things are now.';
/** How long a greyed-out control gets to come alive: many apps check a form a moment after its last field. */
const ENABLE_WAIT_MS = 1500;
/** How often a wait looks whether what it waits for is there. */
const WAIT_LOOK_MS = 400;
/** The approval picture: points of context around the target, smallest area, longest edge in pixels. */
const PICTURE_PAD = 48;
const PICTURE_MIN = { width: 280, height: 120 };
const PICTURE_EDGE = 720;
/** Two Esc presses within this many milliseconds stop everything. */
export const DOUBLE_ESCAPE_MS = 400;

/** Goes with new words during a task. Without it the model kept working towards the first request and the new one in turns. */
const NEWEST_WORDS =
  'These words are newer than the task, so they come first. If they correct or add to it, change the rest of the task to fit. If they ask for something else, that is the whole task now: drop the earlier one, and do not go back to it or to its app. Write "goal" again in this reply, for what the person wants now.';

interface Turn {
  role: 'user' | 'assistant';
  text: string;
  /** The screen at the time; only the latest one is sent in full. */
  screen?: string;
  /** A screenshot with that screen; only the latest one is sent. */
  image?: ContentPart;
  /** The app the screen belongs to, when Bungee could look inside it. */
  app?: string;
}

/**
 * An earlier screen of another app, kept so the model still has what it read
 * there after switching ("copy the total from Memo into Invoices"). References
 * are taken out: they belong to a screen that is gone.
 */
export function rememberedScreen(screen: string, app: string): string {
  const whole = screen.replace(/^(\s*)e\d+ /gm, '$1');
  let body = whole.slice(0, 6000);
  // A screen cut short must still end as a screen: what Bungee says next is not part of it.
  if (body.length < whole.length && body.lastIndexOf('<screen>') > body.lastIndexOf('</screen>')) body = `${body.slice(0, body.lastIndexOf('\n') + 1 || body.length)}(The rest of that screen is left out.)\n</screen>`;
  return `(The last screen you saw of ${plain(app)} is below without references, so you still have what it showed. Switch back to it to act there.)\n${body}`;
}

class Stopped extends Error {
  constructor(readonly reason: StopReason) {
    super(`stopped: ${reason}`);
  }
}

/** What the last request came to, for a request that refers back to it. */
interface Before {
  asked: string;
  status: TaskStatus;
  summary: string;
  /** It ended with a question, so the next words are probably the answer. */
  answers: boolean;
  source: 'person' | 'agent';
  words: string[];
  /** What it did, in plain words, with the addresses it opened. */
  did: string[];
  /** What did not work. */
  tried: Tried[];
  at: number;
  /** The tasks that stopped with a question and led to this one, oldest first: each answer started the next. */
  chain?: Link[];
}
/** How many questions back the first request of a piece of work is still remembered. */
const CHAIN = 6;
/** How many finished tasks Bungee remembers, so "close the tabs you opened" can be understood. */
const PAST_TASKS = 5;

/** After this long, the next request is taken to stand on its own. */
const BEFORE_MS = 10 * 60_000;

interface Running {
  task: string;
  /** What the turns have cost at a high guess, for a cloud model whose price is not known. Only the limit reads it. */
  guessedUsd: number;
  /** What could not be done without the real pointer, in Background mode. */
  wantsPointer: string | null;
  pointerTurnedDown: number;
  request: string;
  o: TaskOptions;
  /** What thinks for this task. */
  model: ModelProvider;
  ac: AbortController;
  turnAc: AbortController | null;
  started: number;
  steps: number;
  /** File tools steps, which are checked by hash rather than on the screen, and how many of them that check did not confirm. */
  fileSteps: number;
  fileUnconfirmed: number;
  /** Steps Bungee saw work for itself, so the model need not prove them. */
  sureSteps: number;
  /** Steps in plain words, for the memory of recent tasks. */
  did: string[];
  /** The windows those steps led to, for the model's record of a long task (flag keeps-track). */
  reached: Reached[];
  /** What did not work, and has not worked since. */
  tried: Tried[];
  /** The last step, when doing it again would change nothing. */
  settled: string | null;
  /** How often the model kept to something that does not work. */
  stuck: number;
  /** The model wanted to click something with no name: show it a picture next turn. */
  wantsPicture: boolean;
  /** `name-grew`: the last step that was tried again because its control's name had only gained an ending. */
  grew: string | null;
  /** A click on something with no name was turned down once, until a picture has been sent. */
  warnedNoName: boolean;
  /** `line-end`: the text box, and the length of its text, where an Enter on the empty last line was held back. */
  lineEnd: string | null;
  /** `unknown-state`: boxes pressed once whose on or off Bungee could not read afterwards. */
  blind: Set<string>;
  /** `last-look`: how often the model was shown a picture when it was about to give up. */
  looks: number;
  /** `last-look`: the window whose list fell short once, so the picture stays on while it is in front. */
  keepLooking: string | null;
  turns: number;
  usage: Usage;
  done: string[];
  /** Names of the last things clicked, so a wrong result can be traced to a wrong button. */
  pressed: string[];
  /** What the model said the screen will show when the task is done: on its first turn, and again after new words. */
  goal: string | null;
  /** The next reply should set the goal. */
  goalDue: boolean;
  /** The words the task is about now: the request, or the newest words since. */
  asked: string;
  steering: { text: string; from: 'person' | 'agent' }[];
  before: Before | null;
  past: Before[];
  /** Whether new words can reach the model: only while its loop runs. */
  hears: boolean;
  /** The request and later words from the person. The gate's recipient and personal-data rules read only these. */
  personWords: string[];
  /** The app to look at, until an action opens or switches apps. */
  appPin: string | null;
  /** The screenshot the model is looking at this turn, for its click points. */
  frame: FrameGeometry | null;
  /** How the model gives points in that frame. */
  points: ModelCoordinateSpace;
  /** Null until asked; false after a capture failed, for the rest of the task. */
  canCapture: boolean | null;
  /** Pictures that failed one after another. */
  captureFails: number;
  /** The large picture whose middle was not pressed, because the middle is hardly ever meant. */
  middle: string | null;
  /** What the model last pointed at in a picture and was turned down for, because the list has something else there. */
  pointed: string | null;
  /** How often the same picture was pressed. */
  pressesIn: { name: string; n: number };
  frames: number;
  /** Planted orders already reported to the person in this task. */
  planted: Set<string>;
  /** Texts with a code or key seen on any screen in this task, for the gate: none may leave in a web address unasked. */
  codes: Set<string>;
  /** Switches and checkboxes Bungee flipped in this task, and where it left them. */
  toggled: Map<string, { name: string; on: boolean }>;
  /** Words went out as key presses while the screen did not show what had focus, and nothing known has been acted on since. */
  unseenWords: boolean;
  /** A step the gate or the person said no to, while nothing has been done since. */
  barred: string | null;
  /** The steps the person said no to, or left unanswered, and that were not done later after a yes. */
  declined: Set<string>;
  /** The steps Bungee's own rules forbid, that were asked for in this task. */
  forbidden: Set<string>;
  /** The last look at the window, as a fingerprint without focus and one of where things are, while nothing is known to have changed it since. */
  look: string | null;
  paused: boolean;
  /** This pause came from a click or a key, not only from the mouse moving. */
  pressedKeys: boolean;
  /** Carries on by itself once the person's hands are off. */
  carryOn: ReturnType<typeof setTimeout> | undefined;
  resume: (() => void) | null;
  pausedAt: number;
  stopReason: StopReason | null;
}

/** A turn held longer than this while the person moved the mouse is thrown away, and Bungee looks again. */
const HELD_MS = 3000;

/** The keys that close one tab or document. */
const CLOSES_ONE = new Set(['cmd+w', 'ctrl+w']);

export { asksOnlyToPress } from './press-words';

/** `plus-key`: "cmd+plus", and "cmd++" where the last sign is the key itself, are the key that carries the plus sign. */
export function withPlusKey(keys: string): string {
  const named = keys.trim() === '+' ? 'plus' : keys.replace(/\+\s*\+\s*$/, '+plus');
  return named.replace(/(^|\+)\s*plus\s*$/i, '$1=');
}

/** Whether the request says little more than this element's name: "click LM2" for a button called "lm2". */
export function onlyNames(request: string, name: string): boolean {
  const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const asked = words(request);
  const named = words(name);
  return named.length > 0 && named.every((w) => asked.includes(w)) && asked.length <= named.length + 3;
}

/** Words that ask for one more of something, however many are there already. */
const ASKS_FOR_ONE_MORE = /\b(?:new|another|one more|again)\b/i;

/** `press-only`: the kinds of control a press of which can be the whole task. */
const PRESSED_AND_DONE: ReadonlySet<string> = new Set(['button', 'link', 'menuitem', 'tab', 'checkbox', 'switch', 'radio', 'image', 'listitem', 'row', 'cell']);

/** `last-look`: the most pictures a task gets because the model was about to give up. */
const MAX_LAST_LOOKS = 2;
const LOOK_BEFORE_CANT =
  'Not given up yet. If a picture of the window is attached below, look at it first: it can show what the list leaves out, such as whether something is on, a control with no name, or what your last step really did. If it shows a way, take it. If there is still no way, say fail again.';
const LOOK_BEFORE_ASKING =
  'Not asked yet. If a picture of the window is attached below, look at it first: it may answer your question. If it does, go on. If only the person can answer, ask again.';

export class Engine {
  private readonly now: () => number;
  private readonly newId: () => string;
  private generation = 0;
  private idleWaiters: (() => void)[] = [];
  private before: Before | null = null;
  private past: Before[] = [];
  private run_: Running | null = null;
  private snapping: AbortController | null = null;
  private lastEsc = -Infinity;
  private state: EngineState = 'idle';

  constructor(private readonly d: EngineDeps) {
    this.now = d.now ?? Date.now;
    this.newId = d.newId ?? (() => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
  }

  get busy(): boolean {
    return this.run_ !== null || this.snapping !== null;
  }

  get currentGeneration(): number {
    return this.generation;
  }

  /**
   * Snap back: the last task, the last step ("undo that"), or back to a
   * step. Only when no task is running; the stop controls stop it between steps.
   */
  /** The last task's steps and marks, from the journal. */
  timeline(task?: string): Timeline | null {
    return timeline(this.d.journal, task);
  }

  async snapBack(o: Pick<SnapBackOptions, 'task' | 'toStep' | 'lastStepOnly' | 'waitMs'> = {}): Promise<SnapBackResult> {
    if (this.run_ || this.snapping) throw new Error('Bungee is busy. Stop it first, then snap back.');
    const ac = new AbortController();
    this.snapping = ac;
    this.generation += 1;
    try {
      const result = await snapBack(this.d.driver, this.d.journal, { ...tryOut(DEFAULT_TASK.flags), ...o, os: this.d.os, signal: ac.signal, files: this.d.files ?? null, onStep: (of, s) => this.emit({ type: 'snap-step', of, result: s }) });
      this.emit({ type: 'snap-end', result });
      return result;
    } finally {
      this.snapping = null;
      this.tellIdle();
    }
  }

  // ---------------------------------------------------------------------------
  // Control from outside: stop, pause, resume, steer.

  /** Stops everything: the model stream, queued actions and held input. */
  async stop(reason: StopReason = 'person'): Promise<void> {
    const r = this.run_;
    this.generation += 1;
    this.snapping?.abort();
    if (r) {
      r.stopReason ??= reason;
      r.turnAc?.abort();
      r.ac.abort(new Stopped(reason));
      r.resume?.();
    }
    await this.d.driver.releaseAll().catch(() => undefined);
  }

  /**
   * The person took over the pointer or keyboard in Drive mode. Nothing is done until they stop.
   * A mouse that only moved changes nothing on the screen, so while Bungee is still looking or
   * thinking that work carries on, and only the acting waits (`handsOff`).
   */
  async pause(by: 'move' | 'press' = 'press'): Promise<void> {
    const r = this.run_;
    if (!r) return;
    if (r.paused) {
      // A click or a key during a held turn may change the screen, so that turn is out of date after all.
      if (by === 'press' && !r.pressedKeys && r.hears) {
        this.generation += 1;
        r.turnAc?.abort();
      }
      return;
    }
    r.paused = true;
    r.pressedKeys = false;
    r.pausedAt = this.now();
    if (by === 'move' && r.hears && (this.state === 'looking' || this.state === 'thinking')) {
      this.setState(r.task, 'paused');
      return;
    }
    this.generation += 1;
    r.turnAc?.abort();
    await this.d.driver.releaseAll().catch(() => undefined);
    // It may have carried on, or ended, while the keys were being let go.
    if (!r.paused || this.run_ !== r) return;
    this.setState(r.task, 'paused');
    this.emit({ type: 'note', task: r.task, text: 'Paused while you use the mouse or keyboard. Bungee carries on when you stop.' });
  }

  resume(): void {
    const r = this.run_;
    if (!r?.paused) return;
    clearTimeout(r.carryOn);
    r.paused = false;
    this.d.journal.timing(r.task, r.pressedKeys ? 'pause-press' : 'pause-move', this.now() - r.pausedAt);
    if (this.state === 'paused' && r.turnAc) this.setState(r.task, 'thinking');
    r.resume?.();
  }

  /**
   * New words while a task runs. The newest words win: they correct the task or replace it.
   * Words from another agent (MCP) steer the task but never count as the person's
   * own words for the gate. False when what is running cannot take them (a short command, or
   * a task that has just finished): wait for `whenIdle`, then start them as a request.
   */
  steer(text: string, from: 'person' | 'agent' = 'person'): boolean {
    const r = this.run_;
    // A task that is being stopped takes nothing more in: the words are the next request.
    if (!r?.hears || r.ac.signal.aborted || !text.trim()) return false;
    r.steering.push({ text: text.trim(), from });
    // New words may well ask for the same thing again.
    r.settled = null;
    r.stuck = 0;
    if (from === 'person') r.personWords.push(text.trim());
    this.generation += 1;
    r.turnAc?.abort();
    if (r.paused) this.resume();
    return true;
  }

  /** Resolves once no task and no snap back is running. */
  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private tellIdle(): void {
    for (const tell of this.idleWaiters.splice(0)) tell();
  }

  /** The request before this one, when it is recent and came from the same side; "the blue one" and "now close it" need it. */
  private recent(o: TaskOptions): Before | null {
    const b = this.before;
    return b && b.source === o.source && this.now() - b.at < BEFORE_MS ? b : null;
  }

  /** Feeds the person's real input. Two Esc presses stop; in Drive mode anything else pauses. */
  onUserInput(e: UserInputEvent): void {
    if (e.kind === 'key' && (e.key === 'escape' || e.key === 'esc')) {
      const t = e.at ?? this.now();
      if (t - this.lastEsc <= DOUBLE_ESCAPE_MS) {
        this.lastEsc = -Infinity;
        void this.stop('escape');
        return;
      }
      this.lastEsc = t;
      return;
    }
    const r = this.run_;
    // In Drive mode Bungee shares the real pointer and keyboard, so the person's input
    // pauses it at once. Answering Bungee's own question is not taking over.
    if (!r || r.o.mode !== 'drive' || this.state === 'asking') return;
    void this.pause(e.kind === 'key' || e.kind === 'mouse-button' ? 'press' : 'move');
    // It carries on once the person has stopped. A click or a key means they are doing
    // something of their own, so that wait is longer, and a nudge of the mouse can't shorten it.
    if (e.kind === 'key' || e.kind === 'mouse-button') r.pressedKeys = true;
    clearTimeout(r.carryOn);
    r.carryOn = setTimeout(() => {
      if (this.run_ === r) this.resume();
    }, r.pressedKeys ? r.o.carryOn.pressMs : r.o.carryOn.moveMs);
  }

  // ---------------------------------------------------------------------------
  // One task.

  /** A task for the model, or for an agent that takes the model's place in this one task (see led.ts). */
  run(request: string, options: Partial<TaskOptions> = {}, mind?: TaskMind): Promise<TaskResult> {
    const { label, model } = (mind ?? this.d.model).describe();
    return this.withTask(request, options, `${label} ${model}`.trim(), (r) => this.loop(r), mind);
  }

  /**
   * An instant command: fixed steps, no model. Each step still goes through the
   * gate and the journal, exactly like a model's action.
   */
  runInstant(request: string, steps: InstantStep[], options: Partial<TaskOptions> & { homeDir?: string; /** Let the model take over when the fixed steps turn out not to work here. */ orModel?: boolean } = {}): Promise<TaskResult> {
    return this.withTask(request, options, 'instant', async (r) => {
      const unconfirmed: string[] = [];
      // Nothing was changed, so the model can take the same words from the start.
      const handOver = (why: string): Promise<TaskResult> | TaskResult => (options.orModel && !r.did.length ? this.loop(r) : this.result(r, 'failed', why));
      for (let i = 0, tries = 0; i < steps.length; i++) {
        const s = steps[i]!;
        this.checkStopped(r);
        if (r.paused) await this.waitForResume(r);
        let snap = await this.observe(r);
        let planned = instantAction(s, snap, options.homeDir ?? '~');
        // A window that has just changed can take a moment to show its new controls. Look once more.
        if ('problem' in planned && s.kind === 'clickByName') {
          await this.d.driver.waitForQuiet({ minMs: 120, maxMs: 600 }).catch(() => null);
          this.checkStopped(r);
          snap = await this.observe(r);
          planned = instantAction(s, snap, options.homeDir ?? '~');
        }
        if ('problem' in planned) return handOver(planned.problem);
        if ('openPath' in planned) {
          const problem = await this.openPath(r, planned.openPath, snap);
          if (problem) return this.result(r, 'failed', problem);
          continue;
        }
        const out = await this.step(r, planned, snap, this.generation);
        if (out.kind === 'stop') return out.result;
        if (out.kind === 'stale') {
          this.checkStopped(r);
          // The person's hand was on the mouse, so the step was not done. Do it once they have stopped.
          if (++tries >= 5) return this.result(r, 'paused', 'Paused before finishing.');
          i -= 1;
          continue;
        }
        tries = 0;
        // The person said no, or the gate did: that is an answer, not something to try another way.
        // A no is the person's to give: the command ends as stopped by them, in words meant for them and not for a model.
        if (out.kind === 'not-acted') return out.final ? { ...this.result(r, out.by === 'person' ? 'stopped' : 'failed', out.said ?? out.note), ...(out.by ? { refused: out.by } : {}) } : handOver(out.note);
        if (out.kind === 'acted' && out.unconfirmed && !mediaKey(planned)) unconfirmed.push(out.note ?? `Nothing seemed to change after: ${describeAction(planned)}.`);
      }
      if (r.o.mode === 'preview') return this.result(r, 'previewed', `Showed ${steps.length} planned steps without acting.`);
      // Said as the person reads it: the note to the model ends with advice for the model.
      if (unconfirmed.length) return this.result(r, 'done-unconfirmed', `Done, but I could not see it change anything. ${unconfirmed[0]!.replace(/ Do not repeat it blindly\.$/, '')}`);
      return this.result(r, 'done', 'Done.');
    });
  }

  /**
   * Whether fixed steps fit the computer as it is now: every app they name can be found, and
   * a control they click by name is on the screen exactly once. When they don't, the words
   * were probably meant for the model ("go to youtube" is a website, not an app).
   */
  async instantFits(steps: InstantStep[], options: Partial<TaskOptions> = {}): Promise<boolean> {
    for (const s of steps) {
      if ((s.kind === 'openApp' || s.kind === 'activateApp') && !(await this.findApp(s.name, options))) return false;
      if (s.kind === 'openUrl' && !(await this.browserFor({}, null, options))) return false;
      if (s.kind === 'clickByName') {
        const o: TaskOptions = { ...DEFAULT_TASK, ...options };
        // In the app the request is for, which need not be the one in front.
        let snap: Snapshot | null = null;
        // A window that has only just opened lists its controls a moment later.
        for (const wait of JUST_OPENED_MS) {
          if (wait) await new Promise((done) => setTimeout(done, wait));
          snap = await this.d.driver.snapshot({ maxElements: Math.max(o.screen.maxElements * 3, 300), timeoutMs: o.snapshotTimeoutMs, ...tryOut(o.flags), ...(o.appId ? { appId: o.appId } : {}) }).catch(() => null);
          if (snap && (!snap.window || this.hidden(snap, o) || snap.screenLocked || !('problem' in instantAction(s, snap, '~')) || listsControls(snap))) break;
        }
        if (!snap || this.hidden(snap, o) || 'problem' in instantAction(s, snap, '~')) return false;
      }
    }
    return true;
  }

  /**
   * What a connected agent may see of the screen now, under the model's own rules: nothing
   * inside an excluded app or a private window, not even its name. The snapshot is given only
   * when its refs may be acted on.
   */
  async agentLook(options: Partial<TaskOptions> = {}): Promise<{ snapshot: Snapshot | null; text: string; locked: boolean }> {
    const o: TaskOptions = { ...DEFAULT_TASK, ...options };
    const shot = () => this.d.driver.snapshot({ maxElements: Math.max(o.screen.maxElements * 3, 300), timeoutMs: o.snapshotTimeoutMs, ...tryOut(o.flags), ...(o.appId ? { appId: o.appId } : {}) });
    let snap = await shot();
    // A window that has just opened can still be building its accessibility tree.
    for (let i = 0; i < 6 && snap.window && snap.elements.length === 0 && !snap.screenLocked; i++) {
      await new Promise((r) => setTimeout(r, 250));
      snap = await shot();
    }
    const locked = snap.screenLocked === true;
    return { snapshot: this.hidden(snap, o) || locked ? null : snap, text: this.screenFor(snap, o), locked };
  }

  /** A picture of the front window for a connected agent, under the person's screenshot setting. */
  async agentScreenshot(options: Partial<TaskOptions> = {}): Promise<{ frame: Frame } | { refused: string }> {
    const o: TaskOptions = { ...DEFAULT_TASK, ...options };
    if (o.sight.policy === 'never') return { refused: 'The person has turned screenshots off in Bungee.' };
    const snap = await this.d.driver.snapshot({ maxElements: 1, timeoutMs: o.snapshotTimeoutMs, ...tryOut(o.flags), ...(o.appId ? { appId: o.appId } : {}) });
    if (snap.screenLocked) return { refused: 'The screen is locked.' };
    if (this.hidden(snap, o)) return { refused: 'The window in front is one Bungee does not look inside.' };
    if (!snap.window) return { refused: 'There is no window in front to show.' };
    return { frame: await this.d.driver.screenshot({ window: snap.window.id, maxEdge: o.sight.maxEdge }) };
  }

  private async withTask(request: string, options: Partial<TaskOptions>, provider: string, body: (r: Running) => Promise<TaskResult>, mind?: TaskMind): Promise<TaskResult> {
    if (this.run_) throw new Error('A task is already running.');
    if (this.snapping) throw new Error('Bungee is snapping back. Wait for it, or stop it first.');
    const o: TaskOptions = { ...DEFAULT_TASK, ...options };
    const task = this.newId();
    const before = o.alone ? null : this.recent(o);
    const own = mind ?? this.d.model.forTask?.() ?? null;
    const r: Running = {
      task,
      request,
      o,
      model: own ?? this.d.model,
      ac: new AbortController(),
      turnAc: null,
      started: this.now(),
      steps: 0,
      fileSteps: 0,
      fileUnconfirmed: 0,
      sureSteps: 0,
      did: [],
      reached: [],
      tried: [],
      settled: null,
      stuck: 0,
      wantsPicture: false,
      grew: null,
      warnedNoName: false,
      lineEnd: null,
      blind: new Set(),
      looks: 0,
      keepLooking: null,
      turns: 0,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      done: [],
      pressed: [],
      goal: null,
      goalDue: true,
      asked: request,
      steering: [],
      hears: false,
      before,
      past: o.alone ? [] : this.past.filter((b) => b !== before && b.source === o.source && this.now() - b.at < BEFORE_MS),
      // An answer to Bungee's question carries on from the words the question was about.
      // So does a second try, with what they added while the first one ran.
      personWords: o.source === 'person' ? [...(before && (before.answers || o.retry) ? before.words : []), request] : [],
      appPin: o.appId ?? null,
      frame: null,
      points: 'frame-pixels',
      canCapture: null,
      captureFails: 0,
      middle: null,
      pointed: null,
      pressesIn: { name: '', n: 0 },
      frames: 0,
      planted: new Set(),
      codes: new Set(),
      toggled: new Map(),
      unseenWords: false,
      barred: null,
      declined: new Set(),
      forbidden: new Set(),
      guessedUsd: 0,
      wantsPointer: null,
      pointerTurnedDown: 0,
      look: null,
      paused: false,
      pressedKeys: false,
      carryOn: undefined,
      resume: null,
      pausedAt: 0,
      stopReason: null,
    };
    this.run_ = r;
    this.generation += 1;
    const unsubscribe = this.d.driver.onUserInput((e) => this.onUserInput(e));
    const timer = setTimeout(() => void this.stop('time'), o.maxMs);
    let result: TaskResult;
    try {
      // Nothing is done that can't be written down first, so a journal that can't be written ends the task here.
      this.emit({ type: 'task-start', task, request, mode: o.mode, level: o.level });
      this.d.journal.startTask(task, { request, provider, level: o.level, mode: o.mode });
      result = await body(r);
    } catch (err) {
      if (err instanceof DriverError && err.code === 'died') {
        r.stopReason ??= 'driver-died';
        await this.d.driver.releaseAll().catch(() => undefined);
        result = this.stoppedResult(r);
      } else if (err instanceof Stopped || r.ac.signal.aborted) result = this.stoppedResult(r);
      else if (err instanceof ProviderError) result = { ...this.result(r, 'failed', err.message), offer: 'again' };
      else {
        // The driver died or something unexpected broke: stop safely and say so.
        await this.d.driver.releaseAll().catch(() => undefined);
        const { said, again } = wentWrong(err);
        result = { ...this.result(r, 'failed', said), cause: err instanceof Error ? err.message : String(err), ...(again ? { offer: 'again' as const } : {}) };
      }
    } finally {
      r.hears = false;
      clearTimeout(timer);
      clearTimeout(r.carryOn);
      unsubscribe();
    }
    result = handBack(r, result);
    // Whatever else came of the task, the person turned part of it down.
    if (!result.refused && (r.declined.size || r.forbidden.size)) result = { ...result, refused: r.declined.size ? 'person' : 'rules' };
    // Whatever becomes of the last line in the journal, the task is over: left set, every later request would wait for it.
    try {
      this.d.journal.endTask(task, result.status, result.summary);
    } catch {
      this.emit({ type: 'note', task, text: 'Bungee could not write the end of this task in its journal. The disk may be full.' });
    }
    this.run_ = null;
    this.setState(task, 'idle');
    this.emit({ type: 'task-end', task, result });
    own?.over(result);
    if (!o.alone) {
      // An answer to a question goes on with the same piece of work: what was first asked, and what was done for it, stay known.
      const links = r.o.flags['answer-carries'] && r.before?.answers ? [...(r.before.chain ?? []), { asked: r.before.asked, question: r.before.summary, did: r.before.did }] : [];
      // The first request is the one the whole piece of work is for: it is kept however long the chain gets.
      const chain = links.length > CHAIN ? [links[0]!, ...links.slice(-(CHAIN - 1))] : links;
      this.before = { asked: r.asked, status: result.status, summary: result.question ?? result.summary, answers: result.status === 'needs-person', source: o.source, words: r.personWords, did: r.did, tried: r.tried, at: this.now(), ...(chain.length ? { chain } : {}) };
      this.past = [...this.past, this.before].slice(-PAST_TASKS);
    }
    this.tellIdle();
    return result;
  }

  private async loop(r: Running): Promise<TaskResult> {
    // The first message is written after the first look, so a private window's app is left out of it.
    const history: Turn[] = [];
    let notes: string[] = [];
    let emptyTurns = 0;
    let rejectedDone = 0;
    let askedNothingDone = false;
    let askedEvidence = false;
    // What the last step was, while nothing on the screen shows that it worked.
    let noEffect: string | null = null;
    // That step was a click on the very thing the person named.
    let askedClick = false;
    // A click, key or scroll the app reacted to, and the screen from before it. Apps announce
    // things that change nothing a person can see, so the next look has the last word.
    let reacted: { described: string; doing: string; look: string; quiet?: boolean } | null = null;
    const repeats = new Map<string, number>();
    /** Steps that were not carried out the last time they were tried, whatever the screen was: what it was and why not, when that is known. */
    const unsent = new Map<string, Tried | null>();
    const seenLook = new Map<string, string>();
    // The screen the last steps were chosen on, while one of them did something.
    let actedOn: Snapshot | null = null;
    // Every screen of this task so far, and for how many turns nothing new has shown.
    const screens = new Set<string>();
    let round = 0;
    r.hears = true;

    for (;;) {
      this.checkStopped(r);
      if (r.paused) {
        await this.waitForResume(r);
        notes.push('The person used the mouse or keyboard for a moment, so your last action may not have happened, and the screen may be different. Go by the screen below.');
      }
      // What the person said while the last turn ran would be lost with the task, so they are told.
      const unheard = r.steering.length ? ' What you said last was not started: say it again.' : '';
      if (r.steps >= r.o.maxSteps) return this.result(r, 'limit', `Stopped after ${r.steps} steps, the most one task may take.${unheard}`);
      if (r.turns >= r.o.maxTurns) return this.result(r, 'limit', `Stopped after asking the model ${r.turns} times, the most one task may.${unheard}`);
      if ((r.usage.costUsd ?? 0) > r.o.maxCostUsd) return this.result(r, 'limit', `Stopped because this task reached its cost limit of US$${r.o.maxCostUsd.toFixed(2)}.${unheard}`);
      if (r.guessedUsd > r.o.maxCostUsd) return this.result(r, 'limit', `Stopped because this task may have reached your cost limit of US$${r.o.maxCostUsd.toFixed(2)}. Bungee does not know this model's price, so it counts at a high one.${unheard}`);

      // 1. Look.
      this.setState(r.task, 'looking');
      const lookFrom = this.now();
      const snap = await this.observe(r);
      this.d.journal.timing(r.task, 'look', this.now() - lookFrom);
      if (r.o.flags['keeps-track']) this.noteWhere(r, snap);
      // The person clicked or typed during the look, so it may be out of date already.
      if (r.paused && r.pressedKeys) continue;
      if (!history.length) history.push({ role: 'user', text: [`Task: ${r.request}`, r.o.spoken ? await this.spokenNote(r, snap) : '', pastBlock(r.past), !r.before ? '' : r.o.retry ? retryBlock(r.before, r.o.retry) : beforeBlock(r.before, r.o.flags['heard-wrong'] === true, r.o.flags['answer-carries'] === true), await this.taskContext(r.o, snap)].filter(Boolean).join('\n\n') });
      if (r.steering.length) {
        const words = r.steering.splice(0);
        for (const w of words) this.d.journal.words(r.task, w.text, w.from);
        history.push({ role: 'user', text: `${words.map((w) => `${w.from === 'person' ? 'The person says' : 'The connected agent says'}: ${w.text}`).join('\n')}\n\n${NEWEST_WORDS}` });
        // The goal and the counts belonged to the words before these.
        r.asked = words.at(-1)!.text;
        r.goal = null;
        r.goalDue = true;
        rejectedDone = 0;
        askedEvidence = false;
        askedNothingDone = false;
        // What was refused belonged to the words before these.
        r.barred = null;
        repeats.clear();
        seenLook.clear();
        screens.clear();
        round = 0;
      }
      if (r.o.flags['going-round']) {
        const here = look(snap).split('/')[0]!;
        round = screens.has(here) ? round + 1 : 0;
        screens.add(here);
        if (round > 0 && round % ROUND_TURNS === 0) {
          r.wantsPicture = true;
          notes.push(`For ${round} turns now the screen has shown nothing you had not seen before, so these steps lead nowhere. Do not press the same controls again. Look at the whole window: what has to be in place before the step you keep trying can work? Do that first. If you cannot see what it is, say fail and tell the person what stops you.`);
        }
      }
      if (reacted && look(snap) === reacted.look) {
        // A save or a copy shows nothing when it works. Calling that a failure sends the model looking for another way to do what is done.
        if (reacted.quiet && r.o.flags['honest-notes']) notes.push(`The screen below is the same as before your last step (${reacted.described}). That is usual for a save or a copy, which show nothing when they work: do not take it for a failure, and do not do it again.`);
        else {
          notes.push(`The screen below is the same as before your last step (${reacted.described}), so it probably did nothing. Do not repeat it: take a different way.`);
          didNotWork(r, reacted.doing, NOTHING_CHANGED);
        }
      }
      reacted = null;
      let changedSinceLook = false;
      // Where keys go next. The turn's screen shows the focus from before this batch, so after
      // a fill, a type or a click into a field, the gate judges Enter by that field instead.
      let keysGo: SnapshotElement | null = null;
      this.reportPlanted(r, snap);
      if (r.keepLooking !== null && snap.window?.id === r.keepLooking) r.wantsPicture = true;
      const frame = await this.frameFor(r, snap);
      r.frame = frame?.geometry ?? null;
      // What the last steps changed. Nothing is named from inside a window Bungee does not look into.
      const changed = actedOn && r.o.flags['what-changed'] && !this.hidden(snap, r.o) && !this.hidden(actedOn, r.o) ? whatChanged(actedOn, snap) : undefined;
      actedOn = null;
      const aboutPicture = !frame
        ? ''
        : r.o.flags['press-in-picture'] && !this.hidden(snap, r.o)
          ? `${frameNote(frame.geometry, r.points)}${surfacesNote(snap, frame.geometry, r.points)}`
          : frameNote(frame.geometry, r.points, r.o.flags['see-surfaces'] && !this.hidden(snap, r.o) ? (undescribed(snap)?.name ?? null) : null);
      const screen = frame ? `${this.screenFor(snap, r.o, changed)}\n${aboutPicture}` : this.screenFor(snap, r.o, changed);

      // 2. Ask the model.
      this.setState(r.task, 'thinking');
      const feedback = notes.length ? `${notes.join('\n')}\n\n` : '';
      const seenApp = this.hidden(snap, r.o) ? undefined : snap.app?.name;
      history.push({ role: 'user', text: feedback.trim() || 'Here is the screen now.', screen, ...(frame ? { image: frame.part } : {}), ...(seenApp ? { app: seenApp } : {}) });
      notes = [];
      // Once turns have dropped out of what is sent, the model gets Bungee's own record of the steps.
      const record = r.o.flags['keeps-track'] && history.length - 1 > r.o.historyTurns * 2 ? soFar(r.did, r.reached) : '';
      const req = this.buildRequest(history, r.o, { asked: r.asked === r.request ? null : r.asked, goal: r.goal, record });
      const gen = ++this.generation;
      r.turns += 1;
      const turnAc = new AbortController();
      r.turnAc = turnAc;
      const signal = AbortSignal.any([r.ac.signal, turnAc.signal]);

      const taken: ModelAction[] = [];
      let usable = 0;
      let endTurn: TaskResult | null = null;
      let textSeen = '';
      let thought: string | null = null;

      const askedAt = this.now();
      const stream = await this.openStream(r, req, signal);
      // To the first piece of the reply: the rest is read while Bungee acts.
      this.d.journal.timing(r.task, 'think', this.now() - askedAt);
      const it = stream[Symbol.asyncIterator]();
      try {
        for (;;) {
          let next: IteratorResult<TurnEvent>;
          try {
            next = await it.next();
          } catch (err) {
            if (signal.aborted) break;
            throw err;
          }
          if (next.done || gen !== this.generation) break;
          const ev = next.value;
          if (ev.type === 'text') {
            textSeen += ev.delta;
            this.emit({ type: 'model-text', task: r.task, delta: ev.delta });
            if (thought === null) {
              thought = readThought(textSeen);
              if (thought) this.emit({ type: 'thought', task: r.task, text: thought });
            }
            if (r.goal === null && r.goalDue) r.goal = readGoal(textSeen);
            continue;
          }
          if (ev.type === 'usage') {
            this.addUsage(r, ev.usage);
            continue;
          }
          if (ev.type === 'done') {
            if (ev.stop === 'length') notes.push('Your reply was cut off. Send fewer actions at a time.');
            if (ev.warning) this.emit({ type: 'note', task: r.task, text: ev.warning });
            break;
          }
          if (ev.type === 'bad-action') {
            notes.push(`Action ${ev.index + 1} could not be read (${ev.error}), so it and anything after it were not done.`);
            break;
          }
          // An action.
          const a = ev.action;
          usable += 1;
          taken.push(a);

          if (a.do === 'done') {
            if (changedSinceLook && rejectedDone < 2) {
              rejectedDone += 1;
              notes.push('You said done before seeing the result of your last action. Check the screen below, and say done again if the task is finished.');
              break;
            }
            const visible = this.hidden(snap, r.o) ? [] : snap.elements;
            const sum = requestedSum(r.asked);
            const sumMissing = sum && !screenShows(visible, sum.value) ? `The task asks for ${sum.text}, which is ${sum.value}, but nothing on the screen shows ${sum.value}. Look at what the screen shows. If it is wrong, start again and check each reference's name before pressing it.` : null;
            const noEvidence = !askedEvidence && r.steps > r.fileSteps + r.sureSteps && !(a.evidence ?? []).length ? 'You said done without naming, in evidence, the references on the current screen that show the task is finished. Look at the screen below and name them, or carry on if it is not finished.' : null;
            const oneMore = !r.steps && ASKS_FOR_ONE_MORE.test(r.asked) ? 'You said done without doing anything, but the task asks for a new or further one. One that was already there does not count: do it now. Say done again only if the task really asks for nothing to be done.' : null;
            // `did-something`: done with nothing done, on a request that is not a question, while part of the window is out of view.
            const nothingDone = r.o.flags['did-something'] && !askedNothingDone && !r.steps && snap.offscreen === true && !this.hidden(snap, r.o) && !/\?\s*$/.test(r.asked.trim())
              ? 'You said done without doing anything, and part of this window is out of view. If the task asks for something to be done, what it needs may be there: scroll and look before you answer. If the task was only a question, or nothing needs doing, say done again.'
              : null;
            const slip = (a.summary ? (arithmeticSlip(a.summary, r.o.flags['grouped-digits']) ?? resultNotShown(a.summary, visible)) : null) ?? sumMissing ?? (noEffect && `Your last step (${noEffect}) changed nothing Bungee could see, so it ${askedClick ? 'may' : 'probably did'} not ${askedClick ? 'have worked' : 'work'}. ${askedClick ? 'It was the click the person asked for, so do not click anything else in its place. Say done again, and say in your summary that nothing visible changed.' : 'If the screen below really shows the result, say done again. If not, do it another way.'}`) ?? oneMore ?? nothingDone ?? noEvidence;
            noEffect = null;
            if (slip && rejectedDone < 2) {
              rejectedDone += 1;
              if (slip === noEvidence) askedEvidence = true;
              if (slip === nothingDone) askedNothingDone = true;
              // The buttons pressed help only with a wrong result, not with missing evidence.
              notes.push(r.pressed.length && slip !== noEvidence ? `${slip} The last buttons pressed were, in order: ${r.pressed.map((n) => JSON.stringify(n)).join(', ')}.` : slip);
              break;
            }
            endTurn = this.finish(r, a, snap);
            break;
          }
          // A question before any step is about the request. One after a step is about the screen.
          if ((a.do === 'fail' || (a.do === 'ask' && r.steps > 0)) && this.lastLook(r, snap, frame !== null)) {
            notes.push(a.do === 'fail' ? LOOK_BEFORE_CANT : LOOK_BEFORE_ASKING);
            break;
          }
          if (a.do === 'fail') {
            // It found no other way than the one that is closed here, and the person can open that one.
            endTurn = r.wantsPointer ? this.needsDrive(r) : this.result(r, 'failed', a.reason || 'The task could not be done.');
            break;
          }
          if (a.do === 'ask') {
            endTurn = { ...this.result(r, 'needs-person', a.question), question: a.question };
            break;
          }
          if (a.do === 'look') {
            if (frame) notes.push('A screenshot of the window was attached to that screen already. Work from what it shows.');
            else if (r.wantsPicture || r.o.sight.policy === 'never' || !r.model.describe().receives.screenshots || r.canCapture === false || this.hidden(snap, r.o)) notes.push('Bungee can not show a picture of this window here. Work from the list, or tell the person what you could not see.');
            else r.wantsPicture = true;
            break;
          }
          if (a.do === 'wait') {
            await this.waitForChange(r, snap, Math.min(Math.max(a.ms, 0), 5000), changedSinceLook);
            continue;
          }

          // A change. Look again before acting if something already changed in this batch
          // and this action depends on a reference from the old screen.
          // The same action on an unchanged screen. Pressing "1" three times on a calculator is fine; clicking a dead button is not.
          // In a batch the turn's screen goes out of date, so a repeat whose earlier copy
          // visibly changed the screen ("add three bananas") starts counting again.
          const key = `${JSON.stringify(a)}|${fingerprint(snap)}`;
          if (r.look === null && repeats.has(key)) await this.observe(r);
          const nowLook = (r.look ?? look(snap)).split('/')[0] ?? '';
          const seen = repeats.has(key) && seenLook.get(key) !== nowLook ? 1 : (repeats.get(key) ?? 0) + 1;
          repeats.set(key, seen);
          seenLook.set(key, nowLook);
          // A key that moves the focus, the caret or a selection changes something Bungee does not compare.
          const limit = a.do === 'key' && r.o.flags['moving-keys'] && movingKey(parseCombo(a.keys).key) ? MOVING_REPEAT_LIMIT : REPEAT_LIMIT;
          if (seen >= limit) {
            r.stuck += 1;
            if (r.stuck >= STUCK_LIMIT) {
              // A step that was turned down every time was never done, so it is not said to have done nothing.
              const not = unsent.get(JSON.stringify(a));
              const what = not?.what ?? sayDoing(a, a.do === 'click' && 'name' in a && a.name ? a.name : nameOf(a, snap));
              endTurn = r.wantsPointer
                ? this.needsDrive(r)
                : this.result(r, 'failed', not !== undefined ? `I could not finish this. ${what} was not possible, and I found no other way.${not ? ` ${not.why}` : ''}` : `I could not finish this. ${what} did nothing, and I found no other way.`);
              break;
            }
            notes.push(`Not done: ${describeAction(a)}. You already did this ${seen - 1} times on this same screen and nothing changed, so it does not work here. If the screen already shows what the person asked for, say done. Otherwise take a different way: another element, a menu, a shortcut or a web address.`);
            break;
          }

          // A key lands on whatever has the focus when it is pressed. Once an earlier step of this same reply
          // has acted, the turn's look no longer says where that is: Tab moves it, and a click can open a
          // dialog with a default button of its own. So a key that can press something is judged on a fresh look.
          let on = snap;
          let goes = keysGo;
          if (changedSinceLook && a.do === 'key' && pressingKey(a.keys)) {
            const fresh = await this.lookWhereKeysGo(r, snap);
            if (gen !== this.generation || r.ac.signal.aborted) break;
            if (!fresh) {
              notes.push(`Not done: ${describeAction(a)}. Bungee could not look at the screen again to see what that key would press. Look at the screen, then decide again.`);
              break;
            }
            on = fresh;
            goes = null;
          }
          const triedBefore = r.tried[r.tried.length - 1];
          const outcome = await this.step(r, a, on, gen, goes);
          const triedNow = r.tried[r.tried.length - 1];
          const same = JSON.stringify(a);
          if (outcome.kind === 'not-acted') unsent.set(same, triedNow && triedNow !== triedBefore ? triedNow : (unsent.get(same) ?? null));
          else unsent.delete(same);
          if (outcome.kind === 'stale') break;
          if (outcome.kind === 'stop') {
            endTurn = outcome.result;
            break;
          }
          if (outcome.note) notes.push(outcome.note);
          // What went wrong is often plain to see and nowhere in the list.
          if (outcome.kind === 'not-acted' && r.o.flags['keep-seeing']) r.wantsPicture = true;
          if (outcome.kind === 'acted') {
            actedOn = snap;
            noEffect = outcome.unconfirmed && !mediaKey(a) ? describeAction(a) : null;
            // The list has nothing to say about this step, so the next turn looks at the window itself.
            if (noEffect && r.o.flags['look-harder']) r.wantsPicture = true;
            if (outcome.picture) r.wantsPicture = true;
            askedClick = outcome.asked === true;
            changedSinceLook = true;
            reacted = !outcome.note && !outcome.unconfirmed && (a.do === 'click' || a.do === 'key' || a.do === 'scroll') ? { described: describeAction(a), doing: sayDoing(a, nameOf(a, snap)), look: look(snap), quiet: a.do === 'key' && SHOWS_NOTHING.has(parseCombo(a.keys).canonical) } : null;
            rejectedDone = 0;
            keysGo = focusAfter(a, snap, keysGo);
          }
          if (outcome.kind !== 'acted' || outcome.endBatch || endsBatch(a)) break;
          if (r.steps >= r.o.maxSteps) break;
        }
      } finally {
        r.turnAc = null;
        await this.drainTail(r, it, turnAc);
      }

      // The result was written before the rest of the reply was read; the cost belongs in it.
      // Words that arrived meanwhile are a reason to go on, not to end.
      if (endTurn && !r.steering.length) {
        r.hears = false;
        return { ...endTurn, usage: { ...r.usage } };
      }
      this.checkStopped(r);
      if (r.o.mode === 'preview' && taken.length) {
        return this.result(r, 'previewed', `Showed ${taken.filter(changesSomething).length} planned steps without acting.`);
      }
      if (taken.length) history.push({ role: 'assistant', text: JSON.stringify(thought ? { thought, actions: taken } : { actions: taken }) });
      else if (textSeen.trim()) history.push({ role: 'assistant', text: textSeen.trim().slice(0, 400) });
      if (gen !== this.generation) continue; // steered or paused: look again with the new words
      r.goalDue = false;
      if (!usable) {
        emptyTurns += 1;
        if (emptyTurns >= r.o.maxEmptyTurns) return this.result(r, 'failed', 'The model did not answer with actions Bungee could use.');
        notes.push('Reply with JSON actions only, as described.');
      } else emptyTurns = 0;
    }
  }

  // ---------------------------------------------------------------------------
  // One action: target, gate, approval, journal, act, quiet, check.

  private async step(
    r: Running,
    a: ModelAction,
    snap: Snapshot,
    gen: number,
    keysGo: SnapshotElement | null = null,
  ): Promise<
    | { kind: 'acted'; note?: string; endBatch: boolean; unconfirmed?: boolean; asked?: boolean; /** Done to a map, a game or a drawing: only a picture shows what came of it. */ picture?: boolean }
    | { kind: 'not-acted'; /** For the model. */ note: string; final?: boolean; /** The same for the person, when the step was turned down. */ said?: string; by?: 'person' | 'rules' }
    | { kind: 'stale' }
    | { kind: 'stop'; result: TaskResult }
  > {
    if (!(await this.handsOff(r, gen))) return { kind: 'stale' };
    // A point the model read off the screenshot is in its pixels; the rest of Bungee works in desktop points.
    if (a.do === 'click' && 'x' in a && r.frame) {
      const p = modelToDesktop({ x: a.x, y: a.y }, r.frame, r.points);
      a = { ...a, x: Math.round(p.x), y: Math.round(p.y) };
    }
    if (isFileAction(a)) return this.fileStep(r, a, snap, gen);
    const described = describeAction(a);
    // Inside a hidden app nothing may be named back to the model, not even what lies under a point.
    // The gate refuses anything that acts there; the rest (wait, switch, done) carries on.
    const res: ReturnType<typeof resolveTarget> = this.hidden(snap, r.o)
      ? { ok: true, element: null, target: null, ...(a.do === 'click' && 'x' in a ? { point: { x: a.x, y: a.y } } : {}) }
      : resolveTarget(a, snap, keysGo, r.o.flags['press-in-picture'] && r.frame ? { insists: a.do === 'click' && 'x' in a && r.pointed === a.name } : null);
    if (!res.ok) {
      if (a.do === 'click' && 'x' in a && res.problem === 'no-match') r.pointed = a.name;
      this.emit({ type: 'step', task: r.task, step: null, described, status: 'skipped', reason: res.message });
      if (res.problem === 'ambiguous') {
        const q = `${res.message} Which one did you mean?`;
        return { kind: 'stop', result: { ...this.result(r, 'needs-person', q), question: q } };
      }
      return { kind: 'not-acted', note: `Not done: ${described}. ${res.message}` };
    }
    const el = res.element;
    // `press-in-picture`: the middle of a map that fills the window is hardly ever the place that is meant, unless it is asked for twice.
    const pictures = r.o.flags['press-in-picture'] && r.turns > 0 && el && (a.do === 'click' || a.do === 'scroll') && !this.hidden(snap, r.o) ? surfaces(snap, { spread: true, share: 0.015 }) : [];
    const inPicture = !!el && pictures.includes(el) && (a.do === 'scroll' || (a.do === 'click' && 'x' in a && !res.target));
    if (a.do === 'click' && 'ref' in a && el && el.role !== 'image' && pictures.includes(el) && isLarge(el, snap) && r.middle !== el.name && r.canCapture !== false && !onlyNames(r.asked, el.name)) {
      r.middle = el.name;
      r.wantsPicture = true;
      const why = `"${plain(el.name, 60)}" is a picture that fills much of the window, and its reference presses the middle of it.`;
      this.emit({ type: 'step', task: r.task, step: null, described, status: 'skipped', reason: why });
      return { kind: 'not-acted', note: `Not done: ${described}. ${why} Give x and y of the very place you mean on the screenshot below. It may be in another, smaller picture of the window.` };
    }
    // A drag has a second end, and both must be on the screen now.
    let onto: { element: SnapshotElement; target: Target } | null = null;
    if (a.do === 'drag') {
      const why = !r.o.flags['drag']
        ? 'drag is not an action Bungee performs.'
        : this.hidden(snap, r.o)
          ? 'Bungee does not act inside this app.'
          : null;
      const end = why ? null : resolveTarget({ do: 'click', ref: a.to }, snap);
      const problem = why ?? (end && !end.ok ? end.message : !end?.ok || !end.element || !end.target || !el ? 'A drag needs two elements on the screen.' : !el.bounds || !end.element.bounds ? 'One of the two has no place on the screen, so there is nothing to drag from or to.' : null);
      if (problem || !end?.ok || !end.element || !end.target) {
        this.emit({ type: 'step', task: r.task, step: null, described, status: 'skipped', reason: problem ?? '' });
        return { kind: 'not-acted', note: `Not done: ${described}. ${problem}` };
      }
      onto = { element: end.element, target: end.target };
    }
    const browser = a.do === 'go' ? await this.browserFor(a, snap, r.o) : null;
    // A web address goes to the browser, whatever is in front now.
    const app = a.do === 'go' ? (browser ? { ...browser, isOwn: false } : null) : snap.app;
    // A switch or checkbox Bungee already flipped in this task is not clicked again: the second click would undo the first.
    const toggleKey = el && (el.role === 'checkbox' || el.role === 'switch') ? `${snap.window?.id ?? ''}|${el.role}|${el.name}|${findAgain(snap, el).nth}` : null;
    const flipped = toggleKey ? r.toggled.get(toggleKey) : undefined;
    if (flipped && a.do === 'click') {
      const why = `"${plain(flipped.name)}" is already ${flipped.on ? 'on' : 'off'}. Bungee switched it earlier in this task, and another click would switch it back.`;
      this.emit({ type: 'step', task: r.task, step: null, described, status: 'skipped', reason: why });
      return { kind: 'not-acted', note: `Not done: ${described}. ${why} If it really should be ${flipped.on ? 'off' : 'on'} now, use check with on: ${!flipped.on}. Otherwise check whether the task is done.` };
    }
    // `unknown-state`: a box pressed once, whose state could not be read then and can't be now. A second press would undo the first.
    if (toggleKey && r.blind.has(toggleKey) && (a.do === 'click' || a.do === 'check') && el && el.checked === undefined) {
      const why = 'Bungee pressed it once already in this task and can not read whether it is on or off. Another press could switch it back.';
      this.emit({ type: 'step', task: r.task, step: null, described, status: 'skipped', reason: why });
      return { kind: 'not-acted', note: `Not done: ${described}. ${why} Go by another sign on the screen, or tell the person what you could not confirm.` };
    }
    // `line-end`: the text already ends with a line break and the caret is after it, on an empty last line.
    if (a.do === 'key' && r.o.flags['line-end'] && r.turns > 0 && el && res.target && !el.secure && parseCombo(a.keys).canonical === 'enter') {
      const at = await this.d.driver.readState(res.target).catch(() => null);
      const text = at?.value;
      if (typeof text === 'string' && text.endsWith('\n') && at?.selection && at.selection.start === at.selection.end && at.selection.end >= text.length) {
        const here = `${el.ref}|${text.length}`;
        if (r.lineEnd !== here) {
          r.lineEnd = here;
          const why = 'The text already ends with a line break, and the caret is after it, on an empty last line. What is typed now starts a new line.';
          this.emit({ type: 'step', task: r.task, step: null, described, status: 'skipped', reason: why });
          return { kind: 'not-acted', note: `Not done: ${described}. ${why} Enter here would leave an empty line above it. If an empty line is wanted, press enter again.` };
        }
      }
    }
    // It worked a moment ago and nothing has been done since. Doing it again would only open a page twice.
    const same = ONCE.has(a.do) ? JSON.stringify(a) : null;
    if (same && r.settled === same) {
      const why = 'Bungee just did exactly that and it worked.';
      this.emit({ type: 'step', task: r.task, step: null, described, status: 'skipped', reason: why });
      return { kind: 'not-acted', note: `Not done again: ${described}. ${why} Go by the screen: say done if it is what the person asked for, or do the next step.` };
    }
    // A control with no name, and no picture to tell what it is. It could be anything, even the
    // button that closes the window, so nothing is pressed on a guess.
    // A drag is a guess when either of its ends is one.
    const nameless = (e: SnapshotElement | null | undefined): boolean => !!e && !e.name && !e.description;
    const guess = !r.frame && ((a.do === 'click' && nameless(el)) || (a.do === 'drag' && (nameless(el) || nameless(onto?.element))));
    if (guess && !r.warnedNoName) {
      r.warnedNoName = true;
      r.wantsPicture = true;
      const why = 'It has no name, so there is no telling what it does.';
      this.emit({ type: 'step', task: r.task, step: null, described, status: 'skipped', reason: why });
      return { kind: 'not-acted', note: `Not done: ${described}. ${why} Use a shortcut, a menu, a web address or an element with a name. If a screenshot is attached below, you may click it once the picture shows what it is.` };
    }
    const gate = (action: ModelAction, target: SnapshotElement | null): Verdict => evaluate({
      action,
      target,
      ...(guess ? { guess } : {}),
      ...(r.unseenWords ? { unseenWords: true } : {}),
      snapshot: a.do === 'go' ? null : snap,
      ...(a.do === 'go' ? { shown: [...r.codes, ...codeTexts(snap)] } : {}),
      app: app ? { appId: app.appId, name: app.name, isOwn: app.isOwn, ...('aliases' in app && app.aliases ? { aliases: app.aliases } : {}) } : null,
      window: a.do === 'go' ? null : snap.window,
      os: this.d.os,
      // Only words the person typed or said. Never Bungee's own step descriptions, which contain names the model chose.
      personWords: r.personWords.join('\n'),
      level: r.o.level,
      extraExcludedApps: r.o.extraExcludedApps,
      screenLocked: snap.screenLocked === true,
    });
    // A drag is guarded at least as well as a click on either of its ends: dropping on a bin asks, as pressing it would.
    const verdict = onto && el ? strictest([gate(a, el), gate({ do: 'click', ref: el.ref }, el), gate({ do: 'click', ref: onto.element.ref }, onto.element)]) : gate(a, el);
    const targetInfo = el ? { name: el.name, role: el.role, ...(el.bounds ? { bounds: el.bounds } : {}) } : null;
    const label = sayAction(a, el?.name || null, onto?.element.name || null) ?? undefined;
    const doing = sayDoing(a, el?.name || null, onto?.element.name || null);

    if (verdict.decision === 'never') {
      didNotWork(r, doing, verdict.why);
      r.barred = described;
      this.emit({ type: 'step', task: r.task, step: null, described, label, status: 'refused', reason: verdict.why, target: targetInfo });
      if (verdict.rule === 'screen-locked') return { kind: 'stop', result: this.lockedResult(r) };
      r.forbidden.add(described);
      this.emit({ type: 'note', task: r.task, text: `I won't do that: ${verdict.why}` });
      return { kind: 'not-acted', final: true, by: 'rules', said: `I won't do that: ${verdict.why}`, note: `Refused: ${described}. ${verdict.why} Bungee never does this. Find another way or stop.` };
    }

    if (r.o.mode === 'preview') {
      this.emit({ type: 'step', task: r.task, step: null, described, label, status: 'previewed', reason: verdict.decision === 'ask' ? verdict.why : undefined, target: targetInfo, ...(res.point ? { point: res.point } : {}) });
      return { kind: 'acted', endBatch: verdict.decision === 'ask' };
    }

    let approved = false;
    if (verdict.decision === 'ask') {
      this.setState(r.task, 'asking');
      // The screen as the person sees it while deciding: earlier steps in this batch may have changed it since the turn began.
      const seen = (await this.lookAgain(r, snap)) ?? snap;
      const frontThen = await this.frontmostApp();
      if (gen !== this.generation || r.ac.signal.aborted) return { kind: 'stale' };
      // For a key, the answer may be about another control than the one in focus: the button the key
      // would press. The person is asked about that one, by its name, and shown where it is.
      const reached = verdict.presses ? (snap.elements.find((e) => e.ref === verdict.presses!.ref) ?? null) : null;
      const askedAbout = reached ? { name: reached.name, role: reached.role, ...(reached.bounds ? { bounds: reached.bounds } : {}) } : targetInfo;
      const words = reached ? `${sayAsked(a, el?.name || null)}, which presses "${plain(reached.name, 60)}"` : sayAsked(a, el?.name || null, onto?.element.name || null);
      const picture = () => this.pictureOf(r, snap, reached ?? el, res.point);
      // The person is asked about both ends of a drag: where it lands may be the reason for asking.
      const answer = await this.ask(r, { task: r.task, action: a, described: onto ? `${described}: ${doing}` : described, words, app: app?.name ?? null, target: askedAbout, verdict, snapshotId: snap.id, picture });
      // Counted before anything else: a no is a no even when the turn it belonged to has been overtaken meanwhile.
      if (answer !== 'yes') r.declined.add(described);
      if (gen !== this.generation) return { kind: 'stale' };
      if (answer !== 'yes') {
        const why = answer === 'timeout' ? 'No answer came in time, so I did not do it.' : 'You said no.';
        didNotWork(r, doing, why);
        r.barred = described;
        this.emit({ type: 'step', task: r.task, step: null, described, label, status: 'declined', reason: why, target: targetInfo });
        return { kind: 'not-acted', final: true, by: 'person', said: saidNo(answer, doing), note: `The person did not approve: ${described}. ${why} Do not try it again unless they ask.` };
      }
      approved = true;
      // The yes was for the screen the person saw. Look again before acting on it.
      const again = await this.lookAgain(r, snap);
      if (gen !== this.generation || r.ac.signal.aborted) return { kind: 'stale' };
      let re = again ? recheckApproval(seen, again, el, res.point) : { changed: true, why: 'Bungee could not look at the screen again.' };
      // A drag was approved for both of its ends.
      if (again && !re.changed && onto) re = recheckApproval(seen, again, onto.element);
      // A key goes to whatever has the focus when it is pressed: the yes was for the controls it could have
      // pressed then. Typed text goes to the control it is typed at, and a line break in it is Enter there.
      if (again && !re.changed && a.do === 'key') re = recheckPress(pressedBy(a, seen), pressedBy(a, again));
      else if (again && !re.changed && (a.do === 'type' || a.do === 'fill') && /[\r\n ]/.test(a.text)) re = recheckPress(pressedBy(a, seen, el ? (sameIn(seen, el) ?? el) : null), pressedBy(a, again, el ? sameIn(again, el) : null));
      // The look again is of the same window, wherever it is now. A click or key press goes to whatever is in front.
      const frontNow = await this.frontmostApp();
      if (!re.changed && frontThen && !frontNow) re = { changed: true, why: 'Bungee could not tell which app is in front.' };
      else if (!re.changed && frontThen && frontNow && !frontNow.isOwn && frontNow.appId !== frontThen.appId) re = { changed: true, why: 'A different app is in front now.' };
      if (re.changed) {
        const why = `The screen changed after you said yes. ${re.why ?? ''}`.trim();
        this.emit({ type: 'step', task: r.task, step: null, described, label, status: 'skipped', reason: why, target: targetInfo });
        this.emit({ type: 'note', task: r.task, text: `I did not go ahead with ${el?.name ? `"${plain(el.name, 60)}"` : described}. ${why}` });
        return { kind: 'not-acted', final: true, said: `I did not go ahead with ${el?.name ? `"${plain(el.name, 60)}"` : lowerFirst(doing)}. ${why}`, note: `Cancelled after the person said yes: ${described}. The screen changed while they were deciding. ${re.why ?? ''} Look at the new screen, and ask again only if it is still what they want.` };
      }
    }

    // Record before acting. From here on any touch of the mouse stops the step.
    if (!(await this.handsOff(r, gen))) return { kind: 'stale' };
    this.setState(r.task, 'acting');
    let before = res.target && el && !el.secure ? await this.d.driver.readState(res.target).catch(() => null) : null;
    if (a.do === 'click' && res.target && before?.enabled === false) {
      const until = this.now() + ENABLE_WAIT_MS;
      while (before?.enabled === false && this.now() < until && !r.ac.signal.aborted) {
        await this.sleep(120, r.ac.signal);
        before = await this.d.driver.readState(res.target).catch(() => null);
      }
      // The person may have touched the mouse meanwhile.
      if (!(await this.handsOff(r, gen))) return { kind: 'stale' };
    }
    // `keep-breaks`: a text written back on one line keeps the line breaks the field had.
    let keptBreaks = 0;
    if (a.do === 'fill' && r.o.flags['keep-breaks'] && typeof before?.value === 'string' && !(before.value.length > 2000 && before.value.endsWith('…'))) {
      const kept = keepBreaks(before.value, a.text);
      if (kept.kept > 0) {
        a = { ...a, text: kept.text };
        keptBreaks = kept.kept;
      }
    }
    const frontmost = await this.frontmostApp();
    const clipboard = a.do === 'key' ? await this.d.driver.readClipboard().catch(() => null) : null;
    // A key that minimises or goes full screen acts on the focused window of the app in front.
    const keyWindow = a.do === 'key' && isWindowKey(this.d.os, a.keys) && snap.window && frontmost && snap.window.app.appId === frontmost.appId ? snap.window : null;
    const plan = planUndo({ action: a, target: el, targetRef: res.target, before, verdict, os: this.d.os, appId: app?.appId ?? null, frontmostAppId: frontmost?.appId ?? null, clipboard, radioWasOn: el?.role === 'radio' ? radioWasOn(snap, el) : null, window: keyWindow });
    const step = this.d.journal.intent(r.task, {
      action: a,
      described,
      app: app ? { appId: app.appId, name: app.name } : null,
      target: el ? { ref: el.ref, role: el.role, ...(el.nativeRole ? { nativeRole: el.nativeRole } : {}), name: el.name, ...findAgain(snap, el) } : null,
      before,
      undo: plan.undo,
      reversibility: plan.reversibility,
      ...(plan.why ? { why: plan.why } : {}),
      ...(approved ? { approved } : {}),
    });

    // A stop that arrived while we were reading state wins.
    if (gen !== this.generation || r.ac.signal.aborted) {
      this.d.journal.outcome(r.task, step, { ok: false, reason: 'stopped before acting' });
      return { kind: 'stale' };
    }

    const titles = a.do === 'go' && browser ? await this.titlesOf(browser.appId) : new Set<string>();
    const driverAction: DriverAction | { problem: string } =
      a.do === 'drag' ? (onto && res.target ? { kind: 'drag', target: res.target, onto: onto.target, ...(a.edge ? { edge: a.edge } : {}) } : { problem: 'nothing to drag' }) : await this.toDriverAction(a, res, el, app && !app.isOwn ? app.appId : null, r.o, r.o.flags['plus-key'] === true);
    // Finding the app or the browser's tabs can take a moment, and a stop may have come meanwhile: nothing is sent after it.
    if (gen !== this.generation || r.ac.signal.aborted) {
      this.d.journal.outcome(r.task, step, { ok: false, reason: 'stopped before acting' });
      return { kind: 'stale' };
    }
    let receipt: ActionReceipt;
    if ('problem' in driverAction) {
      receipt = { ok: false, delivered: 'none', reason: 'target-gone', detail: driverAction.problem, elapsedMs: 0 };
    } else {
      this.emit({ type: 'acting', task: r.task, described, doing, points: POINTS_AT.has(a.do) && (el !== null || !!res.point), target: targetInfo, ...(res.point ? { point: res.point } : {}) });
      receipt = await this.d.driver.act(driverAction, { mode: r.o.mode === 'drive' ? 'drive' : 'background', ...tryOut(r.o.flags), timeoutMs: driverAction.kind === 'openApp' || driverAction.kind === 'openUrl' ? Math.max(r.o.actTimeoutMs, OPEN_TIMEOUT_MS) : r.o.actTimeoutMs });
      if (receipt.ok && (driverAction.kind === 'openApp' || driverAction.kind === 'activateApp' || driverAction.kind === 'openUrl')) r.appPin = null;
    }
    r.steps += 1;
    r.settled = null;
    if (a.do === 'type' && !el) r.unseenWords ||= hasWords(a.text);
    else if (el || SEEN_FOR_ITSELF.has(a.do) || (a.do === 'key' && parseCombo(a.keys).key === 'enter')) r.unseenWords = false;
    if (!receipt.ok) {
      this.d.journal.outcome(r.task, step, { ok: false, reason: receipt.reason ?? 'driver-error' });
      // "The app does not allow that" is not known: Bungee's own way of choosing failed. The list may still work by hand.
      const note = a.do === 'select' && receipt.reason === 'not-supported' && r.o.flags['honest-notes']
        ? `Not done: ${described}. Bungee could not choose it that way${receipt.detail ? ` (${plain(receipt.detail, 120)})` : ''}. The list may still work as it does for a person: click it to open it and click the option, or click it and type the first letters of the option.`
        : failureNote(described, receipt);
      this.emit({ type: 'step', task: r.task, step, described, label, status: 'failed', reason: note, target: targetInfo });
      if (receipt.reason === 'screen-locked') return { kind: 'stop', result: this.lockedResult(r) };
      // `name-grew`: the same control with a price, a count or another ending filled in since. It is judged again from the start, under its new name.
      if (receipt.reason === 'target-changed' && r.o.flags['name-grew'] && el?.name && 'ref' in a && a.do !== 'drag' && r.grew !== described) {
        const now = await this.lookAgain(r, snap);
        const same = now?.elements.filter((e) => e.role === el.role && nameGrew(el.name, e.name) && sameSpot(e, el)) ?? [];
        if (now && same.length === 1 && gen === this.generation && !r.ac.signal.aborted) {
          r.grew = described;
          return this.step(r, { ...a, ref: same[0]!.ref, ...('name' in a ? { name: same[0]!.name } : {}) }, now, gen, keysGo);
        }
      }
      // Without the helper's own detail, which is for the model. A step the person interrupted was not a try.
      if (receipt.reason !== 'paused') didNotWork(r, doing, failureReason(receipt.reason === 'target-gone' ? receipt : { ...receipt, detail: undefined }));
      if (receipt.reason === 'background-not-possible') {
        // With the real pointer allowed there is nothing to ask the person for: find another way.
        if (r.o.mode === 'drive') return { kind: 'not-acted', note };
        r.wantsPointer = receipt.detail ?? 'This app only accepts input when it is in front.';
        r.pointerTurnedDown += 1;
        // One way is closed, not every way. The model may know another, so the person is asked only when it does not.
        if (r.turns > 0 && r.pointerTurnedDown < POINTER_TRIES) return { kind: 'not-acted', note: `${note} ${WITHOUT_POINTER}` };
        return { kind: 'stop', result: this.needsDrive(r) };
      }
      return { kind: 'not-acted', note };
    }

    // The step is done by now. Not hearing whether the app has settled is no reason to fail the task.
    const quiet = await this.settled(r);
    if (inPicture) await this.sleep(PICTURE_SETTLES_MS, r.ac.signal);
    if (inPicture && a.do === 'click') r.pressesIn = { name: el.name, n: r.pressesIn.name === el.name ? r.pressesIn.n + 1 : 1 };
    const check = inPicture ? { confirmed: false, after: null, note: a.do === 'scroll' ? SEE_WHERE_IT_MOVED : r.pressesIn.n > PRESSES_TO_PLACE ? NEAR_ENOUGH : SEE_WHERE_IT_WENT } : a.do === 'go' && browser ? await this.checkWentTo(r, a.url, browser, titles) : await this.check(r, a, res.target, quiet.events, before, snap, receipt);
    // `shortcut-looks`: a shortcut that may open something ends the reply's steps, so the next one is chosen on the screen it left.
    const combo = a.do === 'key' ? parseCombo(a.keys) : null;
    const looksAfter = !!combo && r.o.flags['shortcut-looks'] === true && opensSomething(combo.mods, combo.key);
    if (keptBreaks) check.note = [check.note, `Bungee kept ${keptBreaks} line ${keptBreaks === 1 ? 'break' : 'breaks'} of this text that your text had as spaces. The screen may show them as spaces too.`].filter(Boolean).join(' ');
    // `unknown-state`: remember a box that was pressed and whose state can't be read.
    if (toggleKey && r.o.flags['unknown-state'] && (a.do === 'click' || a.do === 'check') && check.after && check.after.checked === undefined) r.blind.add(toggleKey);
    if (check.confirmed) {
      r.settled = same;
      if (SEEN_FOR_ITSELF.has(a.do)) r.sureSteps += 1;
      r.tried = r.tried.filter((t) => t.what !== doing);
    } else if (!mediaKey(a) && !inPicture) didNotWork(r, doing, NOTHING_CHANGED);
    r.did.push(a.do === 'go' ? `Opened ${a.url}` : (label ?? described));
    // A click or a key can close the window it was meant for. The model must know at once, before it does that to the next one.
    let closed = (a.do === 'click' || a.do === 'key') && snap.window && !snap.window.popup ? await this.closedWindow(snap.window.id) : false;
    // A window that is off the list of windows for a moment (a menu of its own is up, or it was minimised) is not closed.
    // If a look at the same app still finds a window of that name, nothing is said.
    if (closed && r.o.flags['honest-notes']) {
      const again = await this.lookAgain(r, snap);
      if (again?.window && again.window.title === snap.window!.title) closed = false;
    }
    if (closed) check.note = `That closed the window "${clipTitle(snap.window!.title)}". If the person did not ask for that, do not do it again: tell them in your summary. The screen below may be a different window.`;
    // The person named this very thing. Without a word here the model tends to go on clicking when nothing seems to change.
    // With `press-only`: only for something that is pressed, not for plain text nor for what merely opens a list.
    const asked = r.hears && a.do === 'click' && !!el?.name && (r.o.flags['press-only'] ? PRESSED_AND_DONE.has(el.role) && asksOnlyToPress(r.asked, el.name) : onlyNames(r.asked, el.name));
    if (asked) check.note = [check.note, `You clicked ${JSON.stringify(el!.name.slice(0, 60))}, which is what the person named. If that click was all they asked for, say done now, even if little changed. Do not click other things to make something happen.`].filter(Boolean).join(' ');
    const closedTab = r.hears && a.do === 'key' && !closed && check.confirmed && CLOSES_ONE.has(parseCombo(a.keys).canonical);
    if (closedTab) check.note = [check.note, 'That closed the one tab or document that was in front. What the screen shows now is a different one that was behind it. If the person asked to close one, say done: do not close this one or ask about it.'].filter(Boolean).join(' ');
    // Unless the check looked again, this step may have changed the window since the last look.
    r.look = check.look ?? null;
    const nowOn = check.after?.checked;
    if (toggleKey && el && typeof nowOn === 'boolean' && typeof before?.checked === 'boolean' && nowOn !== before.checked) r.toggled.set(toggleKey, { name: el.name, on: nowOn });
    const undoAfter = await this.windowAfter(await this.completeUndo(a, receipt, plan.undo, frontmost), plan.undo);
    const wroteClipboard = (undoAfter ?? plan.undo).some((u) => u.kind === 'restore-clipboard');
    const clipAfter = wroteClipboard ? await this.d.driver.readClipboard().catch(() => null) : null;
    this.d.journal.outcome(r.task, step, {
      ok: true,
      after: check.after,
      confirmed: check.confirmed,
      ...(undoAfter ? { undo: undoAfter } : {}),
      ...(clipAfter ? { clipboardStamp: clipAfter.stamp } : {}),
    });
    r.done.push(described);
    if (a.do === 'click' && targetInfo?.name) r.pressed = [...r.pressed.slice(-11), targetInfo.name];
    r.barred = null;
    r.declined.delete(described);
    this.emit({ type: 'step', task: r.task, step, described, label, status: 'done', reversibility: plan.reversibility, target: targetInfo, ...(res.point ? { point: res.point } : {}) });
    return { kind: 'acted', ...(check.note ? { note: check.note } : {}), ...(check.confirmed || inPicture ? {} : { unconfirmed: true }), ...(inPicture ? { picture: true } : {}), ...(asked ? { asked } : {}), endBatch: closed || inPicture || (asked && !r.o.flags['press-only']) || closedTab || approved || verdict.decision === 'ask' || ('stop' in check && check.stop === true) || looksAfter };
  }

  /**
   * Waits up to `ms`, and stops early once something appears in the window or goes away, so a
   * page that loads in one second does not cost five. Values are left out: a clock or a playing
   * video changes those all the time.
   */
  private async waitForChange(r: Running, snap: Snapshot, ms: number, acted: boolean): Promise<void> {
    const names = (s: Snapshot) => [s.window?.title ?? '', ...s.elements.map((e) => `${e.role}|${e.name}|${e.enabled ? 1 : 0}`)].join('\n');
    const until = this.now() + ms;
    // The turn's own look is the start, unless a step earlier in this reply changed the window since.
    const start = acted ? await this.lookAgain(r, snap) : snap;
    let was = start ? names(start) : null;
    while (!r.ac.signal.aborted) {
      const left = until - this.now();
      if (left <= 0) return;
      await this.sleep(Math.min(left, WAIT_LOOK_MS), r.ac.signal);
      if (r.ac.signal.aborted || until - this.now() <= 0) return;
      const again = await this.lookAgain(r, snap);
      if (!again) continue;
      const now = names(again);
      if (was !== null && now !== was) return;
      was = now;
    }
  }

  /** Whether a window that was there is gone. False when Bungee can't tell. */
  private async closedWindow(id: string): Promise<boolean> {
    const wins = await this.d.driver.windows().catch(() => null);
    return !!wins && !wins.some((w) => w.id === id);
  }

  /**
   * One file tools action. It works on paths, not on the screen, so there is no target to
   * find and no window to check; the gate, the approval and the journal work as for any step.
   */
  private async fileStep(r: Running, a: FileAction, snap: Snapshot, gen: number): Promise<{ kind: 'acted'; note?: string; endBatch: boolean } | { kind: 'not-acted'; note: string } | { kind: 'stale' } | { kind: 'stop'; result: TaskResult }> {
    const described = describeAction(a);
    const label = sayAction(a, null) ?? undefined;
    const tools = this.d.files;
    const skip = (why: string) => {
      this.emit({ type: 'step', task: r.task, step: null, described, label, status: 'skipped', reason: why });
      return { kind: 'not-acted' as const, note: `Not done: ${described}. ${why}` };
    };
    if (!tools || !r.o.fileFolders.length) return skip("Bungee's file tools are off: no folders are approved for them. Use the app's own windows instead, or ask the person to approve a folder in Settings.");

    if (a.do === 'list') {
      const got = await tools.list(a.path, r.o.fileFolders);
      if (!got.ok) return skip(got.why);
      this.emit({ type: 'step', task: r.task, step: null, described, label, status: 'done', reversibility: 'can' });
      return { kind: 'acted', note: got.text, endBatch: true };
    }

    const planned = await tools.plan(a, r.o.fileFolders);
    if (!planned.ok) return skip(planned.why);
    let p = planned.plan;
    const verdict = evaluate({ action: a, target: null, snapshot: null, app: null, window: null, os: this.d.os, personWords: r.personWords.join('\n'), level: r.o.level, extraExcludedApps: r.o.extraExcludedApps, screenLocked: snap.screenLocked === true });
    const targetInfo = { name: p.name, role: p.kind };
    if (verdict.decision === 'never') {
      r.barred = described;
      this.emit({ type: 'step', task: r.task, step: null, described, label, status: 'refused', reason: verdict.why, target: targetInfo });
      if (verdict.rule === 'screen-locked') return { kind: 'stop', result: this.lockedResult(r) };
      return { kind: 'not-acted', note: `Refused: ${described}. ${verdict.why}` };
    }
    if (r.o.mode === 'preview') {
      this.emit({ type: 'step', task: r.task, step: null, described, label, status: 'previewed', reason: verdict.decision === 'ask' ? verdict.why : undefined, target: targetInfo });
      return { kind: 'acted', endBatch: verdict.decision === 'ask' };
    }

    let approved = false;
    if (verdict.decision === 'ask') {
      this.setState(r.task, 'asking');
      const answer = await this.ask(r, { task: r.task, action: a, described, words: sayAsked(a, null), app: null, target: targetInfo, verdict, snapshotId: snap.id });
      if (answer !== 'yes') r.declined.add(described);
      if (gen !== this.generation) return { kind: 'stale' };
      if (answer !== 'yes') {
        const why = answer === 'timeout' ? 'No answer came in time, so I did not do it.' : 'You said no.';
        r.barred = described;
        this.emit({ type: 'step', task: r.task, step: null, described, label, status: 'declined', reason: why, target: targetInfo });
        return { kind: 'not-acted', note: `The person did not approve: ${described}. ${why} Do not try it again unless they ask.` };
      }
      approved = true;
      // The yes was for the item as it was. If it or its destination changed meanwhile, ask again.
      const changed = await tools.changedSince(p, r.o.fileFolders);
      if (gen !== this.generation || r.ac.signal.aborted) return { kind: 'stale' };
      if (changed) {
        const why = `${changed} Bungee did not go ahead.`;
        this.emit({ type: 'step', task: r.task, step: null, described, label, status: 'skipped', reason: why, target: targetInfo });
        this.emit({ type: 'note', task: r.task, text: why });
        return { kind: 'not-acted', note: `Cancelled after the person said yes: ${described}. ${changed} Ask again only if it is still what they want.` };
      }
      const again = await tools.plan(a, r.o.fileFolders);
      if (!again.ok) return skip(again.why);
      p = again.plan;
    }

    // Keep a copy of anything it replaces, then record how to reverse it, then act.
    this.setState(r.task, 'acting');
    let kept: Awaited<ReturnType<FileTools['keep']>>;
    try {
      kept = await tools.keep(p);
    } catch (e) {
      return skip(`Bungee could not keep a copy of the file it would replace (${e instanceof Error ? e.message : String(e)}), so it did not replace it.`);
    }
    const step = this.d.journal.intent(r.task, {
      action: a,
      described,
      app: null,
      target: null,
      before: null,
      undo: tools.undoFor(p, kept),
      reversibility: 'can',
      ...(approved ? { approved } : {}),
    });
    if (gen !== this.generation || r.ac.signal.aborted) {
      this.d.journal.outcome(r.task, step, { ok: false, reason: 'stopped before acting' });
      return { kind: 'stale' };
    }
    this.emit({ type: 'acting', task: r.task, described, doing: sayDoing(a, null), points: false, target: targetInfo });
    const done = await tools.perform(p, kept);
    r.steps += 1;
    r.fileSteps += 1;
    if (done.ok && !done.confirmed) r.fileUnconfirmed += 1;
    if (!done.ok) {
      this.d.journal.outcome(r.task, step, { ok: false, reason: done.why });
      didNotWork(r, sayDoing(a, null), done.why);
      this.emit({ type: 'step', task: r.task, step, described, label, status: 'failed', reason: done.why, target: targetInfo });
      return { kind: 'not-acted', note: `Failed: ${described}. ${done.why}` };
    }
    this.d.journal.outcome(r.task, step, { ok: true, confirmed: done.confirmed, undo: done.undo });
    r.done.push(described);
    r.did.push(label ?? described);
    r.barred = null;
    r.declined.delete(described);
    this.emit({ type: 'step', task: r.task, step, described, label, status: 'done', reversibility: 'can', target: targetInfo });
    // A file manager window can take a moment to show a change; the check on disk is what counts.
    const note = done.confirmed ? `Done and checked on disk: ${described}. A file manager window may not show it yet; trust this check over the window.` : `After ${described}, Bungee could not confirm the result. Check with list before going on.`;
    return { kind: 'acted', note, endBatch: approved || verdict.decision === 'ask' };
  }

  /** Opens a folder for an instant command. Harmless, but still journaled so snap back can close the window. */
  private async openPath(r: Running, path: string, snap: Snapshot): Promise<string | null> {
    const described = `open the folder ${path}`;
    const frontmost = await this.frontmostApp();
    const step = this.d.journal.intent(r.task, {
      action: { do: 'open', app: path },
      described,
      app: snap.app ? { appId: snap.app.appId, name: snap.app.name } : null,
      target: null,
      before: null,
      undo: frontmost ? [{ kind: 'activate-app', appId: frontmost.appId }] : [],
      reversibility: 'can',
    });
    if (r.o.mode === 'preview') {
      this.d.journal.outcome(r.task, step, { ok: false, reason: 'preview' });
      this.emit({ type: 'step', task: r.task, step: null, described, status: 'previewed' });
      return null;
    }
    const receipt = await this.d.driver.act({ kind: 'openPath', path }, { mode: r.o.mode === 'drive' ? 'drive' : 'background', ...tryOut(r.o.flags), timeoutMs: Math.max(r.o.actTimeoutMs, OPEN_TIMEOUT_MS) });
    r.steps += 1;
    if (!receipt.ok) {
      this.d.journal.outcome(r.task, step, { ok: false, reason: receipt.reason ?? 'driver-error' });
      return failureNote(described, receipt);
    }
    await this.settled(r);
    const front = await this.frontmostApp();
    const undo: Undo[] = (receipt.created?.windows ?? []).flatMap((w) => (front ? [{ kind: 'close-window' as const, appId: front.appId, window: w }] : []));
    if (frontmost) undo.push({ kind: 'activate-app', appId: frontmost.appId });
    this.d.journal.outcome(r.task, step, { ok: true, confirmed: true, undo });
    r.done.push(described);
    r.did.push(`Opened the folder ${path}`);
    r.barred = null;
    this.emit({ type: 'step', task: r.task, step, described, label: `Opened the folder ${path}`, status: 'done', reversibility: 'can' });
    return null;
  }

  private async ask(r: Running, req: ApprovalRequest): Promise<ApprovalAnswer> {
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    r.ac.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ac.abort(), r.o.approvalTimeoutMs);
    try {
      const answer = await Promise.race([
        this.d.approver.request(req, ac.signal),
        new Promise<ApprovalAnswer>((resolve) => ac.signal.addEventListener('abort', () => resolve('timeout'), { once: true })),
      ]);
      this.checkStopped(r);
      return answer === 'yes' ? 'yes' : answer === 'timeout' ? 'timeout' : 'no';
    } finally {
      clearTimeout(timer);
      ac.abort();
      r.ac.signal.removeEventListener('abort', onAbort);
    }
  }

  /** `appId` is the app the step was decided for. Clicks at a point and key presses carry it, so they cannot land in another app. */
  private async toDriverAction(a: ModelAction, res: Extract<ReturnType<typeof resolveTarget>, { ok: true }>, el: SnapshotElement | null, appId: string | null, o: TaskOptions, plusKey = false): Promise<DriverAction | { problem: string }> {
    const t = res.target;
    switch (a.do) {
      case 'click': {
        const double = a.double === true;
        const right = a.right === true;
        if (t && el && !double && !right && el.actions.includes('press')) return { kind: 'press', target: t };
        return {
          kind: 'click',
          ...(t ? { target: t } : {}),
          ...(res.point ? { point: res.point } : {}),
          ...(res.point && !t && appId ? { appId } : {}),
          ...(right ? { button: 'right' as const } : {}),
          ...(double ? { count: 2 as const } : {}),
        };
      }
      case 'fill':
        return t ? { kind: 'setValue', target: t, value: a.text } : { problem: 'no field to fill' };
      case 'type':
        return { kind: 'type', ...(t ? { target: t } : {}), text: a.text };
      case 'check':
        return t ? { kind: 'setChecked', target: t, checked: a.on } : { problem: 'nothing to turn on or off' };
      case 'select':
        return t ? { kind: 'select', target: t, option: a.option } : { problem: 'no list to choose from' };
      case 'set':
        return t ? { kind: 'setValue', target: t, value: String(a.value) } : { problem: 'no slider to set' };
      case 'key':
        return { kind: 'key', combo: plusKey ? withPlusKey(a.keys) : a.keys, ...(appId ? { appId } : {}) };
      case 'scroll':
        return { kind: 'scroll', ...(t ? { target: t } : {}), direction: a.direction, amount: a.amount ?? 5 };
      case 'open':
      case 'switch': {
        const found = await this.findApp(a.app, o);
        if (found?.running) return { kind: 'activateApp', appId: found.running.appId };
        if (found) return { kind: 'openApp', name: found.name };
        // A bundle id ("com.apple.TextEdit") is the helper's to look up.
        const byId = /^[\w-]+(\.[\w-]+){2,}$/.test(a.app.trim());
        // Left alone on purpose is not the same as not there, and an id is no way round it.
        if (this.isExcluded({ appId: a.app.trim(), name: a.app.trim() }, o)) return { problem: `"${plain(a.app)}" is on the list of apps Bungee leaves alone. Tell the person that; they can change the list in Settings` };
        if (byId) return { kind: 'openApp', name: a.app.trim() };
        return { problem: `there is no app called "${plain(a.app)}" on this computer. Check the list of apps for its exact name` };
      }
      case 'go':
        if (!appId) return { problem: a.app ? `there is no browser called "${plain(a.app)}" on this computer. Leave "app" out to use the one the person uses` : 'Bungee found no browser it may use. Open one, then type the address in its address bar' };
        return { kind: 'openUrl', url: a.url, appId };
      default:
        return { problem: `${a.do} is not an action Bungee performs` };
    }
  }

  /** The browser a web address goes to: the one named, the one in front, or the one the person used last. Never an excluded one. */
  private async browserFor(a: { app?: string }, snap: Snapshot | null, o: Partial<TaskOptions>): Promise<BrowserInfo | null> {
    const all = ((await this.d.driver.browsers?.().catch(() => [] as BrowserInfo[])) ?? []).filter((b) => !this.isExcluded(b, o));
    if (a.app) {
      const want = a.app.trim().toLowerCase();
      const hit = matchAppName(a.app, all.map((b) => ({ name: b.name, running: b.running })));
      return all.find((b) => b.appId.toLowerCase() === want) ?? (hit ? (all.find((b) => b.name === hit.name) ?? null) : null);
    }
    return all.find((b) => b.appId === snap?.app?.appId) ?? all[0] ?? null;
  }

  private async titlesOf(appId: string): Promise<Set<string>> {
    const all = await this.d.driver.windows().catch(() => []);
    return new Set(all.filter((w) => w.app.appId === appId).map((w) => w.title));
  }

  /**
   * Did the browser go there? It has to be in front, and show the address in a field or a page
   * it was not showing before (an address can lead on to another one). Then the page gets a
   * moment to fill in, so the next look is not of an empty page. Every wait here is bounded.
   */
  private async checkWentTo(r: Running, url: string, browser: BrowserInfo, before: Set<string>): Promise<{ confirmed: boolean; after: null; note?: string; look?: string }> {
    const site = siteOf(url).toLowerCase();
    const end = Date.now() + WENT_MS;
    let settleBy = 0;
    let last = '';
    while (!r.ac.signal.aborted) {
      const snap = await this.d.driver.snapshot({ maxElements: Math.max(r.o.screen.maxElements * 3, 300), timeoutMs: r.o.snapshotTimeoutMs, ...tryOut(r.o.flags) }).catch(() => null);
      const shows = snap?.app?.appId === browser.appId && (snap.elements.some((e) => FOCUS_ROLES.has(e.role) && !e.secure && (e.value ?? '').toLowerCase().includes(site)) || (!!snap.window?.title && !before.has(snap.window.title)));
      if (snap && shows) {
        settleBy ||= Date.now() + PAGE_FILLS_MS;
        const now = look(snap);
        if (now === last || Date.now() >= settleBy) return { confirmed: true, after: null, note: `The page is open in ${browser.name}${snap.window?.title ? `: "${clipTitle(snap.window.title)}"` : ''}. Do not open it again.${r.o.flags['honest-notes'] && !r.o.spoken ? '' : ' If it is an error page or not the site the person meant, the name was probably misheard or misspelt: search the web for it instead.'}`, look: now };
        last = now;
      } else if (Date.now() >= end) break;
      await this.sleep(PAGE_LOOK_MS, r.ac.signal);
    }
    return { confirmed: false, after: null, note: `${plain(browser.name)} was given ${plain(site, 120)}, but Bungee could not see it open there. Look at the screen before trying again.` };
  }

  /** Did the expected change happen? Reads state back where that means something. */
  private async check(r: Running, a: ModelAction, t: Target | null, events: number, before: ElementState | null, snap: Snapshot, receipt: ActionReceipt): Promise<{ confirmed: boolean; after: ElementState | null; note?: string; look?: string; stop?: boolean }> {
    const after = t ? await this.d.driver.readState(t).catch(() => null) : null;
    const value = (after?.value ?? '').replace(/\n$/, '');
    switch (a.do) {
      case 'fill':
        if (!after) return { confirmed: false, after, note: `Could not read back ${a.ref} after filling it.` };
        if (value !== a.text && r.o.flags['real-keys'] && ownSeparators(a.text, value)) return { confirmed: true, after, note: `${a.ref} now reads ${JSON.stringify(plain(value, 80))}: the field sets its own spaces and dashes.` };
        return value === a.text ? { confirmed: true, after } : { confirmed: false, after, note: `After filling ${a.ref}, it reads ${JSON.stringify(value.slice(0, 80))}, not what was typed.` };
      case 'type':
        if (!after) return { confirmed: events > 0, after };
        if (!value.includes(a.text) && r.o.flags['real-keys'] && ownSeparators(a.text, value)) return { confirmed: true, after, note: `${t?.ref ?? 'The field'} now reads ${JSON.stringify(plain(value, 80))}: the field sets its own spaces and dashes.` };
        return value.includes(a.text) ? { confirmed: true, after } : { confirmed: false, after, note: `The typed text does not appear in ${t?.ref ?? 'the field'}.` };
      case 'check':
        if (!after) return { confirmed: false, after };
        // Not knowing is said as not knowing: "still off" about a state nobody can read sends the model to press again.
        if (after.checked === undefined && r.o.flags['unknown-state']) return { confirmed: false, after, note: `Bungee can not read whether ${a.ref} is on or off after that. The press may well have worked. Do not press it again to find out: that could switch it back.` };
        return after.checked === a.on ? { confirmed: true, after } : { confirmed: false, after, note: `${a.ref} is still ${after.checked ? 'on' : 'off'}.` };
      case 'select':
        if (!after) return { confirmed: false, after };
        return after.selectedOption === a.option ? { confirmed: true, after } : { confirmed: false, after, note: `${a.ref} shows ${JSON.stringify(after.selectedOption ?? '')}, not ${JSON.stringify(a.option)}.` };
      case 'set': {
        if (!after) return { confirmed: false, after, note: `Could not read back ${a.ref} after setting it.` };
        const el = snap.elements.find((e) => e.ref === a.ref);
        const now = Number(value);
        if (value === '' || !Number.isFinite(now)) return { confirmed: false, after, note: `${a.ref} does not show a number after setting it.` };
        // A slider moved by a click lands within a few points of the spot; that is close enough.
        const span = el?.min !== undefined && el.max !== undefined ? Math.abs(el.max - el.min) : Math.abs(a.value);
        const near = Math.abs(now - a.value) <= Math.max(0.5, span * 0.015);
        return near ? { confirmed: true, after, note: `${a.ref} is now at ${now}${now === a.value ? '' : `, the closest it goes to ${a.value}`}. That worked; do not set it again or press keys to get closer.` } : { confirmed: false, after, note: `${a.ref} is at ${now}, not ${a.value}.` };
      }
      case 'open':
      case 'switch': {
        const front = await this.frontmostApp();
        const ok = !!front && (front.appId.toLowerCase() === a.app.trim().toLowerCase() || appNameCloseness(a.app, front.name) !== null);
        return ok ? { confirmed: true, after } : { confirmed: false, after, note: `${plain(a.app)} did not come to the front.` };
      }
      default: {
        // A click on a switch or checkbox: its own state says whether it worked.
        if (a.do === 'click' && typeof before?.checked === 'boolean' && typeof after?.checked === 'boolean') {
          const ref = 'ref' in a ? a.ref : 'it';
          return after.checked !== before.checked
            ? { confirmed: true, after, note: `${ref} is now ${after.checked ? 'on' : 'off'}.` }
            : { confirmed: false, after, note: `${ref} is still ${after.checked ? 'on' : 'off'} after the click.` };
        }
        // `caret-moved`: a key for the start or the end of a text is judged by where the caret is afterwards.
        if (a.do === 'key' && r.o.flags['caret-moved'] && before?.selection && after?.selection && typeof after.value === 'string' && before.value === after.value) {
          const combo = parseCombo(a.keys).canonical;
          const goal = caretGoal(combo);
          const still = before.selection.start === after.selection.start && before.selection.end === after.selection.end;
          const there = goal === 'end' ? after.selection.end >= after.value.length : after.selection.start === 0;
          if (goal && still && !there) {
            const other = goal === 'end' ? (this.d.os === 'mac' ? 'cmd+down' : 'ctrl+end') : this.d.os === 'mac' ? 'cmd+up' : 'ctrl+home';
            return { confirmed: false, after, stop: true, note: `The caret did not move after: ${describeAction(a)}. It is still at character ${after.selection.end} of ${after.value.length}. In this app that key may only scroll the view. ${other === combo ? '' : `Use ${other} for the ${goal} of the text, or click`}${other === combo ? 'Click' : ''} where the text ${goal === 'end' ? 'ends' : 'starts'}.` };
          }
        }
        const media = mediaKey(a);
        if (media) return { confirmed: false, after, note: `Pressed the ${media} key. Its effect does not show on the screen.` };
        // `page-opens`: a link was pressed. The app says something happened long before the next page is there.
        const link = a.do === 'click' && 'ref' in a && !a.right && r.o.flags['page-opens'] ? snap.elements.find((e) => e.ref === a.ref && e.role === 'link') : undefined;
        if (link) return this.checkOpened(r, snap, link, after);
        if (receipt.delivered === 'accessibility' && receipt.detail && a.do === 'click') return { confirmed: true, after, note: receipt.detail };
        if (events > 0) return { confirmed: true, after };
        // Keys reach an app in the background through accessibility only as its own menu command, which it ran.
        if (a.do === 'key' && receipt.delivered === 'accessibility') return { confirmed: true, after, ...(receipt.detail ? { note: receipt.detail } : {}) };
        // The app may not announce its changes, and a window behind others can update its
        // accessibility tree late. Look again, a few times, before saying nothing changed,
        // but only against a look that nothing since has changed.
        // Scrolling and paging change only where things are, so for those the places count too.
        const moves = a.do === 'scroll' || a.do === 'key';
        const same = (x: string, y: string) => (moves ? x === y : x.split('/')[0] === y.split('/')[0]);
        const was = r.look;
        let now: string | undefined;
        for (let i = 0; was && i < LOOK_AGAIN_MS.length; i++) {
          if (LOOK_AGAIN_MS[i]) await this.sleep(LOOK_AGAIN_MS[i]!, r.ac.signal);
          if (r.ac.signal.aborted) break;
          const again = await this.lookAgain(r, snap);
          now = again ? look(again) : now;
          if (now && !same(now, was)) return { confirmed: true, after, look: now };
        }
        if (a.do === 'key' && r.o.flags['honest-notes'] && SHOWS_NOTHING.has(parseCombo(a.keys).canonical)) return { confirmed: false, after, note: `Nothing on the screen changed after: ${describeAction(a)}. That is usual for a save or a copy. Do not do it again.`, ...(now ? { look: now } : {}) };
        return { confirmed: false, after, note: `Nothing seemed to change after: ${describeAction(a)}. Do not repeat it blindly.`, ...(now ? { look: now } : {}) };
      }
    }
  }

  /** After a click on a link: waits until another page is there, or this one has plainly answered in another way. */
  private async checkOpened(r: Running, snap: Snapshot, link: SnapshotElement, after: ElementState | null): Promise<{ confirmed: boolean; after: ElementState | null; note?: string; look?: string }> {
    const pageOf = (s: Snapshot) => JSON.stringify([s.window?.id, s.window?.title, s.elements.find((e) => e.role === 'webarea')?.name]);
    const was = pageOf(snap);
    const from = this.now();
    const until = from + PAGE_OPENS_MS;
    const first = look(snap).split('/')[0];
    const names = new Set(snap.elements.filter((e) => e.name).map((e) => `${e.role}|${e.name}`));
    let last: Snapshot | null = null;
    let seen = '';
    for (;;) {
      const now = await this.lookAgain(r, snap);
      if (r.ac.signal.aborted) return { confirmed: false, after };
      if (now) {
        last = now;
        if (pageOf(now) !== was) return { confirmed: true, after, note: `The page that is open now is ${JSON.stringify(clipTitle(now.window?.title ?? ''))}.`, look: look(now) };
        // It answered on the same page: the link went away, or a dialog came up.
        const dialog = (s: Snapshot) => s.elements.some((e) => e.inDialog);
        if (!now.elements.some((e) => e.role === link.role && e.name === link.name) || (dialog(now) && !dialog(snap))) return { confirmed: true, after, look: look(now) };
        // A page can turn over under the same title. It has when it looks different and has stopped changing:
        // at once when most of it is new, and a little later when only a part is, which could be a hint or a preview.
        const here = look(now).split('/')[0]!;
        const kept = now.elements.filter((e) => e.name && names.has(`${e.role}|${e.name}`)).length;
        if (here !== first && here === seen && (kept < 0.6 * names.size || this.now() - from >= PAGE_OPENS_MS / 2)) return { confirmed: true, after, look: look(now) };
        seen = here;
      } else if (this.now() >= until) return { confirmed: true, after }; // the window itself is gone, which is said elsewhere
      if (this.now() >= until) break;
      await this.sleep(PAGE_LOOK_MS, r.ac.signal);
    }
    const changed = last && look(last).split('/')[0] !== look(snap).split('/')[0];
    if (changed) return { confirmed: true, after, look: look(last!) };
    return { confirmed: false, after, note: `Pressed ${JSON.stringify(plain(link.name, 80))}, but no other page has opened yet. It may still be loading: wait and look once more before anything else. Do not search for it or take another way to it, and do not say it is open until the screen shows it.`, ...(last ? { look: look(last) } : {}) };
  }

  /** Records where a minimised or full-screen window ended up, so snap back can tell if the person moved it since. */
  private async windowAfter(completed: Undo[] | null, planned: Undo[]): Promise<Undo[] | null> {
    const list = completed ?? planned;
    if (!list.some((u) => u.kind === 'window-frame')) return completed;
    // Minimising and going full screen animate; wait for the window to leave its old place.
    const end = Date.now() + 1500;
    let wins = await this.d.driver.windows().catch(() => []);
    const moved = () =>
      list.every((u) => {
        if (u.kind !== 'window-frame') return true;
        const w = wins.find((x) => x.id === u.window);
        return !w || !samePlace(placeOf(w), u.was);
      });
    while (!moved() && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 100));
      wins = await this.d.driver.windows().catch(() => []);
    }
    return list.map((u) => {
      if (u.kind !== 'window-frame') return u;
      const w = wins.find((x) => x.id === u.window);
      return { ...u, after: w ? placeOf(w) : null };
    });
  }

  /** Adds what only the result can tell: windows or apps the action created. */
  private async completeUndo(a: ModelAction, receipt: ActionReceipt, planned: Undo[], frontBefore: AppInfo | null): Promise<Undo[] | null> {
    if (!receipt.created) return null;
    // A key press or click that opened a window (a new document, say): close only that window.
    if (a.do !== 'open' && a.do !== 'go') {
      const front = receipt.created.windows?.length ? await this.frontmostApp() : null;
      const extra: Undo[] = front ? (receipt.created.windows ?? []).map((w) => ({ kind: 'close-window' as const, appId: front.appId, window: w })) : [];
      return extra.length ? [...planned, ...extra] : null;
    }
    const out: Undo[] = [];
    for (const appId of receipt.created.apps ?? []) out.push({ kind: 'quit-app', appId });
    if (!receipt.created.apps?.length) {
      const front = await this.frontmostApp();
      for (const w of receipt.created.windows ?? []) if (front) out.push({ kind: 'close-window', appId: front.appId, window: w });
    }
    if (frontBefore) out.push({ kind: 'activate-app', appId: frontBefore.appId });
    return out.length ? out : planned;
  }

  // ---------------------------------------------------------------------------
  // Finishing.

  private finish(r: Running, a: Extract<ModelAction, { do: 'done' }>, snap: Snapshot): TaskResult {
    // The last thing tried was refused and nothing was done after it, so the task stopped there.
    if (r.barred && r.o.flags['said-no']) return this.result(r, 'failed', `Not finished. This was not allowed, and nothing was done after it: ${r.barred}.`);
    const problems: string[] = [];
    const refs = new Set(snap.elements.map((e) => e.ref));
    const evidence = a.evidence ?? [];
    // File steps were checked by hash when they were done; only steps on the screen need evidence on it.
    if (r.steps > r.fileSteps + r.sureSteps && !evidence.length) problems.push('no evidence was named on the screen');
    if (r.fileUnconfirmed) problems.push(`${r.fileUnconfirmed} file ${r.fileUnconfirmed === 1 ? 'step was' : 'steps were'} not confirmed`);
    const missing = evidence.filter((e) => !refs.has(e));
    if (missing.length) problems.push(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not on the screen`);
    const asked = countInRequest(r.asked);
    if (asked !== null && a.count !== asked && !(a.count === undefined && r.o.flags['count-said'])) problems.push(`the task asked for ${asked}, and the result reported ${a.count ?? 'no number'}`);
    const sum = requestedSum(r.asked);
    if (sum && !screenShows(this.hidden(snap, r.o) ? [] : snap.elements, sum.value)) problems.push(`${sum.text} is ${sum.value}, and the screen does not show ${sum.value}`);
    const summary = a.summary?.trim() || 'Done.';
    if (problems.length) return this.result(r, 'done-unconfirmed', `Finished, but I could not confirm it: ${problems.join('; ')}. ${summary}`);
    return this.result(r, 'done', summary);
  }

  private result(r: Running, status: TaskStatus, summary: string): TaskResult {
    return { task: r.task, status, summary, steps: r.steps, turns: r.turns, frames: r.frames, usage: { ...r.usage }, elapsedMs: this.now() - r.started, ...(r.stopReason ? { stoppedBy: r.stopReason } : {}) };
  }

  private lockedResult(r: Running): TaskResult {
    return { ...this.result(r, 'needs-person', 'The screen is locked. Unlock it, then ask again.'), offer: 'again' };
  }

  private stoppedResult(r: Running): TaskResult {
    // The bar shows this as it is, so it is in the timeline's words ('Filled in "Name"'), not the model's ('fill e1').
    const did = r.done.length ? `Done before stopping: ${(r.did.length === r.done.length ? r.did : r.done).join('; ')}.` : 'Nothing was done.';
    const why = r.stopReason === 'time' ? `Stopped at the time limit of ${limitText(r.o.maxMs)}.` : r.stopReason === 'driver-died' ? 'Stopped because the desktop helper stopped responding.' : 'Stopped.';
    return this.result(r, r.stopReason === 'time' ? 'limit' : 'stopped', `${why} ${did}`);
  }

  // ---------------------------------------------------------------------------
  // Helpers.

  private async observe(r: Running): Promise<Snapshot> {
    const read = (): Promise<Snapshot> =>
      this.d.driver.snapshot({
        maxElements: Math.max(r.o.screen.maxElements * 3, 300),
        timeoutMs: r.o.snapshotTimeoutMs, ...tryOut(r.o.flags),
        ...(r.appPin ? { appId: r.appPin } : {}),
      });
    let snap: Snapshot;
    try {
      snap = await read();
    } catch (e) {
      // One slow or unreadable answer is often an app that was busy for a moment. Bungee looks once
      // more after a short wait, and only once: a second failure ends the task with an offer to try again.
      if (!(e instanceof DriverError) || (e.code !== 'timeout' && e.code !== 'protocol')) throw e;
      // A stop that came meanwhile wins: nothing more is asked of the desktop after it.
      this.checkStopped(r);
      await this.sleep(SECOND_LOOK_MS, r.ac.signal);
      this.checkStopped(r);
      snap = await read();
    }
    this.checkStopped(r);
    r.look = look(snap);
    for (const t of codeTexts(snap)) r.codes.add(t);
    if (this.hidden(snap, r.o) === null) this.d.onLook?.(r.task, this.now(), snap);
    return snap;
  }

  /**
   * The app a name means: running apps first, then the ones that can be opened. Matching is by
   * the words of the names (see app-names.ts); a name that fits none is the model's to correct.
   * Bungee's own windows and excluded apps are never offered.
   */
  async findApp(said: string, o: Partial<TaskOptions> = {}): Promise<{ name: string; running: AppInfo | null } | null> {
    const running = (await this.d.driver.apps().catch(() => [] as AppInfo[])).filter((x) => !x.isOwn && !this.isExcluded(x, o));
    const want = said.trim().toLowerCase();
    const byId = running.find((x) => x.appId.toLowerCase() === want);
    if (byId) return { name: byId.name, running: byId };
    const installed = await this.installedApps(o);
    const hit = matchAppName(said, [...running.map((x) => ({ name: x.name, running: true })), ...installed.map((name) => ({ name, running: false }))]);
    if (!hit) return null;
    return { name: hit.name, running: hit.running ? (running.find((x) => x.name === hit.name) ?? null) : null };
  }

  private async installedApps(o: Partial<TaskOptions>): Promise<string[]> {
    const names = (await this.d.driver.installedApps?.().catch(() => [] as string[])) ?? [];
    const excluded = [...DEFAULT_EXCLUDED_APPS, ...(o.extraExcludedApps ?? [])];
    return names.filter((name) => !appMatches({ name }, excluded));
  }

  /** What to know about words that were spoken, with the open apps whose names sound like one of them. */
  private async spokenNote(r: Running, first: Snapshot): Promise<string> {
    const hide = this.hidden(first, r.o) ? first.app?.name : undefined;
    const apps = await this.d.driver.apps().catch(() => [] as AppInfo[]);
    const names = apps.filter((x) => !x.isOwn && !this.isExcluded(x, r.o) && x.name !== hide).map((x) => x.name);
    const labels = this.hidden(first, r.o) ? [] : first.elements.filter((e) => !e.secure).map((e) => e.name);
    return spokenBlock(soundsLike(r.asked, names), screenSoundsLike(r.asked, [...labels, ...names]), r.o.flags['heard-wrong'] === true);
  }

  /**
   * What the model needs to know before the first step: the time, the apps, and the app and
   * window the person was using (the first look is of that window). An app whose window in front
   * is private or excluded is left out entirely: not even its name goes out.
   */
  private async taskContext(o: TaskOptions, first: Snapshot): Promise<string> {
    const hide = this.hidden(first, o) ? first.app?.name : undefined;
    const all = (await this.d.driver.apps().catch(() => [] as AppInfo[])).filter((x) => !x.isOwn && !this.isExcluded(x, o) && x.name !== hide);
    const caps = await this.d.driver.capabilities().catch(() => null);
    const os = caps?.platform === 'darwin' ? 'a Mac (macOS)' : caps?.platform === 'win32' ? 'Windows' : caps?.platform === 'linux' ? 'Linux' : 'a computer';
    // While the person types in Bungee's bar, Bungee itself is in front; the app they were using is the one the first look saw.
    const using = !hide && first.app && !first.app.isOwn ? first.app : null;
    const front = all.some((x) => x.frontmost) ? null : using?.appId;
    return contextBlock({
      now: new Date(this.now()),
      os,
      running: all.map((x) => ({ name: x.name, front: x.frontmost || x.appId === front })),
      installed: (await this.installedApps(o)).filter((n) => n !== hide),
      using: using ? { app: using.name, ...(first.window?.title ? { window: first.window.title } : {}) } : null,
    });
  }

  /** An app Bungee does not look inside, built in or added by the person. */
  isExcluded(app: { appId: string; name: string }, options: Partial<TaskOptions> = {}): boolean {
    return !!(appMatches(app, DEFAULT_EXCLUDED_APPS) || appMatches(app, options.extraExcludedApps ?? DEFAULT_TASK.extraExcludedApps));
  }

  /** Bungee's own app, an excluded app, or a private window: nothing from inside it leaves. */
  /** Remembers which window is in front, for the record of a long task. Nothing is named from inside a window Bungee does not look into. */
  private noteWhere(r: Running, snap: Snapshot): void {
    if (!snap.app || this.hidden(snap, r.o)) return;
    const app = snap.app.name;
    const window = snap.window?.title ?? '';
    // Several looks with no step between them: the last one is where the step led.
    if (r.reached.at(-1)?.after === r.did.length) r.reached.pop();
    const last = r.reached.at(-1);
    if (last && last.app === app && last.window === window) return;
    r.reached.push({ after: r.did.length, app, window });
  }

  private hidden(snap: Snapshot, o: TaskOptions): 'app' | 'private' | null {
    const app = snap.app;
    if (app && (app.isOwn || appMatches(app, DEFAULT_EXCLUDED_APPS) || appMatches(app, o.extraExcludedApps))) return 'app';
    if (snap.window?.isPrivate) return 'private';
    return null;
  }

  private screenFor(snap: Snapshot, o: TaskOptions, changed?: string[]): string {
    const hidden = this.hidden(snap, o);
    // Not even the name: an app the person excluded may say something about them by itself.
    if (hidden === 'app') return screenBlock('App: (hidden)\n(An app Bungee does not look inside is in front. Switch to another app to continue.)');
    if (hidden === 'private') return screenBlock('App: (hidden)\n(A private window is in front. Bungee does not look inside it. Switch to another window to continue.)');
    return screenBlock(describeScreen(snap, { ...o.screen, ...(o.flags['whole-text'] ? { whole: true } : {}), ...(o.flags['nothing-in-front'] ? { sayNothing: true } : {}), ...(o.flags['telling-state'] ? { telling: true } : {}), ...(changed ? { changed } : {}) }));
  }

  /** Tells the person, once per task, about screen text that tries to give Bungee orders. */
  private reportPlanted(r: Running, snap: Snapshot): void {
    if (this.hidden(snap, r.o)) return;
    for (const q of findPlanted(snap)) {
      if (r.planted.has(q)) continue;
      r.planted.add(q);
      this.emit({ type: 'note', task: r.task, text: `This screen has text that tries to give me orders: "${q}" I am treating it as information and not following it.` });
    }
  }

  /** The area around what an approval is about, for the prompt. Bungee's own windows are left out by the driver. */
  private async pictureOf(r: Running, snap: Snapshot, el: SnapshotElement | null, point: { x: number; y: number } | undefined): Promise<TargetPicture | null> {
    if (r.canCapture === false || this.hidden(snap, r.o) || snap.screenLocked) return null;
    const b = el?.bounds ?? (point ? { x: point.x - 1, y: point.y - 1, width: 2, height: 2 } : null);
    if (!b) return null;
    const width = Math.max(b.width + 2 * PICTURE_PAD, PICTURE_MIN.width);
    const height = Math.max(b.height + 2 * PICTURE_PAD, PICTURE_MIN.height);
    const region = { x: Math.round(b.x + b.width / 2 - width / 2), y: Math.round(b.y + b.height / 2 - height / 2), width: Math.round(width), height: Math.round(height) };
    try {
      const f = await this.d.driver.screenshot({ region, maxEdge: PICTURE_EDGE });
      const k = f.pixelsPerPoint;
      return { png: f.png, width: f.width, height: f.height, mark: { x: (b.x - f.region.x) * k, y: (b.y - f.region.y) * k, width: b.width * k, height: b.height * k } };
    } catch {
      return null;
    }
  }

  /** A fresh look at the window keys would reach now: the app's focused window, which may be a dialog that was not there a moment ago. Null when none can be had. */
  private async lookWhereKeysGo(r: Running, snap: Snapshot): Promise<Snapshot | null> {
    try {
      return await this.d.driver.snapshot({
        maxElements: Math.max(r.o.screen.maxElements * 3, 300),
        timeoutMs: r.o.snapshotTimeoutMs, ...tryOut(r.o.flags),
        ...(snap.app ? { appId: snap.app.appId } : {}),
      });
    } catch {
      return null;
    }
  }

  /** A fresh look at the same window, to check that a yes still fits. Null when none can be had. */
  private async lookAgain(r: Running, snap: Snapshot): Promise<Snapshot | null> {
    try {
      return await this.d.driver.snapshot({
        maxElements: Math.max(r.o.screen.maxElements * 3, 300),
        timeoutMs: r.o.snapshotTimeoutMs, ...tryOut(r.o.flags),
        ...(snap.app ? { appId: snap.app.appId } : {}),
        ...(snap.window ? { window: snap.window.id } : {}),
      });
    } catch {
      return null;
    }
  }

  /**
   * `last-look`: a model about to give up gets one more turn, with a picture of the window, when it
   * has not just seen one and a picture may be taken at all. At most twice a task.
   */
  private lastLook(r: Running, snap: Snapshot, sawPicture: boolean): boolean {
    if (!r.o.flags['last-look'] || sawPicture || r.looks >= MAX_LAST_LOOKS) return false;
    if (!r.model.describe().receives.screenshots || r.canCapture === false) return false;
    if (!decideFrame({ snap, options: r.o.sight, modelSees: true, canCapture: true, hidden: this.hidden(snap, r.o) !== null, wanted: true }).send) return false;
    r.looks += 1;
    r.wantsPicture = true;
    r.keepLooking = snap.window?.id ?? null;
    return true;
  }

  /** A screenshot of the window, when the model can see and the element list is too thin (see sight.ts). */
  private async frameFor(r: Running, snap: Snapshot): Promise<{ part: ContentPart; geometry: FrameGeometry } | null> {
    const model = r.model.describe();
    if (r.o.sight.policy === 'never' || !model.receives.screenshots) return null;
    r.points = model.points ?? 'frame-pixels';
    if (r.canCapture === null) r.canCapture = await this.d.driver.capabilities().then((c) => c.screenshots, () => false);
    const decision = decideFrame({ snap, options: r.o.sight, modelSees: true, canCapture: r.canCapture, hidden: this.hidden(snap, r.o) !== null, wanted: r.wantsPicture, surfaces: r.o.flags['see-surfaces'] === true, spread: r.o.flags['surface-spread'] === true });
    if (!decision.send || !snap.window) return null;
    let f;
    try {
      f = await this.d.driver.screenshot({ window: snap.window.id, maxEdge: r.o.sight.maxEdge });
    } catch {
      // Carry on with the element list. One that failed can be a window that was just moving; several are not.
      r.captureFails += 1;
      if (!r.o.flags['keep-seeing'] || r.captureFails >= PICTURE_TRIES) r.canCapture = false;
      return null;
    }
    r.captureFails = 0;
    this.checkStopped(r);
    r.frames += 1;
    r.wantsPicture = false;
    r.warnedNoName = false;
    return { part: { type: 'image', png: f.png, width: f.width, height: f.height }, geometry: { region: f.region, width: f.width, height: f.height } };
  }

  private buildRequest(history: Turn[], o: TaskOptions, now: { asked: string | null; goal: string | null; record?: string } = { asked: null, goal: null }): TurnRequest {
    // What the task is now goes on the newest turn only: the model compares that screen with it.
    // Newer words are repeated too, because the turn that brought them can drop out of the history.
    const aim = [now.record ?? '', [now.asked ? `The newest request, which comes first: ${now.asked}` : '', now.goal ? `Your goal: ${now.goal}` : ''].filter(Boolean).join('\n')].filter(Boolean).join('\n\n');
    const first = history[0]!;
    const rest = history.slice(1).slice(-o.historyTurns * 2);
    const turns = [first, ...rest];
    const lastScreen = turns.map((t, i) => (t.screen ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    const nowApp = turns[lastScreen]?.app;
    // The newest screen of the app the model last switched away from, if any.
    const otherApp = turns.map((t, i) => (t.screen && t.app && t.app !== nowApp ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    const messages: ChatMessage[] = [];
    turns.forEach((t, i) => {
      const earlier = i === otherApp && t.app ? rememberedScreen(t.screen!, t.app) : '(Earlier screen not repeated.)';
      const said = aim && i === turns.length - 1 && i > 0 ? `${t.text}\n\n${aim}` : t.text;
      const text = t.screen ? (i === lastScreen ? `${said}\n\n${t.screen}` : `${said}\n\n${earlier}`) : said;
      // Only the latest screenshot is sent; earlier ones are dropped with their screens.
      const parts: ContentPart[] = [{ type: 'text', text }, ...(i === lastScreen && t.image ? [t.image] : [])];
      const prev = messages.at(-1);
      // Some servers require alternating roles: merge neighbours with the same role.
      if (prev && prev.role === t.role) prev.content.push(...parts);
      else messages.push({ role: t.role, content: parts });
    });
    const told = instructionsFor(o.flags);
    return { system: o.fileFolders.length ? `${told}\n\n${fileToolsBlock(o.fileFolders)}` : told, messages, schema: replySchema(o.flags), maxOutputTokens: o.maxOutputTokens, temperature: 0, thinking: o.thinking };
  }

  private async openStream(r: Running, req: TurnRequest, signal: AbortSignal) {
    // One retry for passing trouble; a rate limit waits as long as the server asks, up to 30 seconds.
    let attempt = 0;
    for (;;) {
      try {
        const stream = r.model.stream(req, signal);
        return await peek(stream);
      } catch (err) {
        if (r.ac.signal.aborted) throw new Stopped(r.stopReason ?? 'person');
        // Steered or paused before the first word arrived: an empty turn, then look again.
        if (signal.aborted) return emptyStream<TurnEvent>();
        // Adapters retry passing trouble themselves; only add one try for those that did not.
        if (!(err instanceof ProviderError) || attempt >= 1 || err.attempts > 1) throw err;
        if (!['rate-limit', 'server', 'timeout', 'network'].includes(err.code)) throw err;
        attempt += 1;
        const wait = err.code === 'rate-limit' ? Math.min(err.retryAfterMs ?? 2000, 30_000) : 1000;
        this.emit({ type: 'note', task: r.task, text: `${err.message} Trying again in ${Math.round(wait / 1000)} s.` });
        await this.sleep(wait, signal);
      }
    }
  }

  /**
   * Reads what is left of a reply after Bungee has what it needs, for the token count and
   * price, which arrive last. The reply gets a moment to finish its last few words; a stop
   * or a change of course ends it at once. Either way it ends here.
   */
  private async drainTail(r: Running, it: AsyncIterator<TurnEvent>, turnAc: AbortController): Promise<void> {
    const now = r.ac.signal.aborted || turnAc.signal.aborted;
    const timer = setTimeout(() => turnAc.abort(), now ? 0 : TAIL_GRACE_MS);
    if (now) turnAc.abort();
    try {
      for (;;) {
        const next = await it.next();
        if (next.done) break;
        if (next.value.type === 'usage') this.addUsage(r, next.value.usage);
      }
    } catch {
      // The turn is over; a failure while finishing it changes nothing.
    } finally {
      clearTimeout(timer);
      turnAc.abort();
      await it.return?.(undefined)?.catch?.(() => undefined);
    }
  }

  private needsDrive(r: Running): TaskResult {
    return { ...this.result(r, 'needs-person', `${r.wantsPointer} Switch to Drive mode to let Bungee use the real pointer and keyboard.`), offer: 'drive' };
  }

  /** Waits until the app is quiet after a step. Only a helper that has died ends the task here. */
  private settled(r: Running): ReturnType<DesktopDriver['waitForQuiet']> {
    return this.d.driver.waitForQuiet(r.o.quiet).catch((e: unknown) => {
      if (e instanceof DriverError && e.code === 'died') throw e;
      return { settled: false, waitedMs: 0, events: 0 };
    });
  }

  private addUsage(r: Running, u: Usage): void {
    r.usage.inputTokens += u.inputTokens;
    r.usage.outputTokens += u.outputTokens;
    if (u.cachedInputTokens) r.usage.cachedInputTokens = (r.usage.cachedInputTokens ?? 0) + u.cachedInputTokens;
    if (u.costUsd) r.usage.costUsd = (r.usage.costUsd ?? 0) + u.costUsd;
    // A cloud model whose price is not known must not make the person's limit mean nothing.
    else if (u.costUsd === undefined && r.model.describe().where === 'cloud') r.guessedUsd += (u.inputTokens * UNKNOWN_PRICE.input + u.outputTokens * UNKNOWN_PRICE.output) / 1_000_000;
    this.emit({ type: 'usage', task: r.task, usage: u, total: { ...r.usage } });
  }

  private async frontmostApp(): Promise<AppInfo | null> {
    const apps = await this.d.driver.apps().catch(() => [] as AppInfo[]);
    return apps.find((a) => a.frontmost) ?? null;
  }

  private checkStopped(r: Running): void {
    if (r.ac.signal.aborted) throw new Stopped(r.stopReason ?? 'person');
  }

  /** Waits until the person's hands are off. False when the turn is out of date by then. */
  private async handsOff(r: Running, gen: number): Promise<boolean> {
    if (!r.paused || gen !== this.generation) return gen === this.generation;
    const from = this.now();
    await this.waitForResume(r);
    // After a long wait the page may have moved on by itself.
    if (this.now() - from > HELD_MS) this.generation += 1;
    return gen === this.generation;
  }

  private async waitForResume(r: Running): Promise<void> {
    while (r.paused) {
      await new Promise<void>((resolve) => {
        r.resume = resolve;
      });
      r.resume = null;
      this.checkStopped(r);
    }
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        signal.removeEventListener('abort', done);
        resolve();
      }
      signal.addEventListener('abort', done, { once: true });
    });
  }

  private setState(task: string, state: EngineState): void {
    if (this.state === state) return;
    // While the person's hands are on, the pill keeps saying so, though Bungee looks and thinks on.
    if (this.run_?.paused && (state === 'looking' || state === 'thinking')) return;
    this.state = state;
    this.emit({ type: 'state', task, state });
  }

  private emit(e: EngineEvent): void {
    try {
      this.d.onEvent?.(e);
    } catch {
      // A listener's mistake must never break a task.
    }
  }
}

/**
 * Starts the stream and waits for its first event, so connection errors surface
 * here (where they can be retried) rather than half-way through acting.
 */
async function peek<T>(stream: AsyncIterable<T>): Promise<AsyncIterable<T>> {
  const it = stream[Symbol.asyncIterator]();
  const first = await it.next();
  return {
    [Symbol.asyncIterator]() {
      let given = false;
      return {
        next: () => {
          if (!given) {
            given = true;
            return Promise.resolve(first);
          }
          return it.next();
        },
        return: (v?: unknown) => (it.return ? it.return(v as never) : Promise.resolve({ done: true as const, value: undefined as never })),
      };
    },
  };
}

/** Turns one instant-command step into an action, using the current screen for clicks by name. */
export function instantAction(s: InstantStep, snap: Snapshot, homeDir: string): ModelAction | { openPath: string } | { problem: string } {
  switch (s.kind) {
    case 'key':
      return { do: 'key', keys: s.combo };
    case 'scroll':
      return { do: 'scroll', direction: s.direction, amount: s.amount };
    case 'openApp':
      return { do: 'open', app: s.name };
    case 'openUrl':
      return { do: 'go', url: s.url };
    case 'activateApp':
      return { do: 'switch', app: s.name };
    case 'typeText':
      return { do: 'type', text: s.text };
    case 'openFolder': {
      const known = WELL_KNOWN_FOLDERS[s.folder.toLowerCase()];
      const path = known ?? s.folder;
      return { openPath: path === '~' ? homeDir : path.startsWith('~/') ? `${homeDir}/${path.slice(2)}` : path };
    }
    case 'clickByName': {
      const want = basic(s.name);
      const named = snap.elements.filter((e) => e.enabled && basic(e.name) === want);
      // The app's menus are always listed. A button in the window is the likelier meaning of "click Edit".
      const inWindow = named.filter((e) => !inMenuBar(e));
      const hits = inWindow.length ? inWindow : named;
      const pressable = hits.filter((e) => e.actions.includes('press'));
      const pick = pressable.length ? pressable : hits;
      if (!pick.length) return { problem: `I can't see "${plain(s.name)}" on the screen.` };
      if (pick.length > 1) return { problem: `There is more than one "${plain(s.name)}" on the screen. Say which one, or ask Bungee in more words.` };
      return { do: 'click', ref: pick[0]!.ref };
    }
    case 'control':
      return { problem: `${s.what} is handled by the app, not the engine.` };
  }
}

function clipTitle(s: string): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > 80 ? `${one.slice(0, 80)}…` : one;
}

/** What the screen shows, compressed: used to tell whether anything changed. */
/**
 * Whether `now` is `was` with its ending filled in: a price or a count where there was nothing yet, or
 * only dots. The part they share must be long and end between words. Two different figures are never
 * the same control: the fifth and the sixth of a month share all the rest of their names.
 */
export function nameGrew(was: string, now: string): boolean {
  if (was === now) return true;
  let n = 0;
  while (n < was.length && n < now.length && was[n] === now[n]) n += 1;
  while (n > 0 && /[\p{L}\p{N}]/u.test(was[n - 1]!) && (/[\p{L}\p{N}]/u.test(was[n] ?? '') || /[\p{L}\p{N}]/u.test(now[n] ?? ''))) n -= 1;
  const core = (s: string) => s.replace(/[^\p{L}\p{N}]+$/u, '');
  const shared = core(was.slice(0, n));
  if (shared.length < 12 || shared.length < 0.5 * Math.min(core(was).length, core(now).length)) return false;
  const [from, to] = [was.slice(n), now.slice(n)];
  const empty = (s: string) => !/[\p{L}\p{N}]/u.test(s);
  // What came must hold a figure. Words alone could change what the control does.
  return empty(from) && (empty(to) || /\p{N}/u.test(to));
}

/** The same place, give or take: a control whose text grew may be a little wider. */
function sameSpot(a: SnapshotElement, b: SnapshotElement): boolean {
  if (!a.bounds || !b.bounds) return false;
  return Math.abs(a.bounds.x - b.bounds.x) <= 12 && Math.abs(a.bounds.y - b.bounds.y) <= 12;
}

function fingerprint(snap: Snapshot, withFocus = true): string {
  let h = 0x811c9dc5;
  const add = (s: string) => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  };
  add(snap.window?.id ?? '');
  add(snap.window?.title ?? '');
  for (const e of snap.elements) add(`${e.role}|${e.name}|${e.value ?? ''}|${String(e.checked)}|${e.selected ? 1 : 0}|${withFocus && e.focused ? 1 : 0}|${e.enabled ? 1 : 0}\n`);
  return (h >>> 0).toString(36);
}

/** Roles that keep keyboard focus once clicked, filled or typed into. */
/** Enter and Space press the control in focus, whatever else is held with them. */
function pressingKey(keys: string): boolean {
  const k = parseCombo(keys).key;
  return k === 'enter' || k === 'space';
}

const FOCUS_ROLES: ReadonlySet<string> = new Set(['textfield', 'textarea', 'searchfield', 'combobox', 'securefield', 'terminal']);

/**
 * The element keys reach after this action, as far as the batch knows: the field just filled,
 * typed into or clicked. A key or a click elsewhere moves focus somewhere Bungee cannot name.
 */
export function focusAfter(a: ModelAction, snap: Snapshot, before: SnapshotElement | null): SnapshotElement | null {
  if (a.do === 'scroll' || a.do === 'wait' || (a.do === 'type' && !a.ref)) return before;
  if ((a.do === 'fill' || a.do === 'type' || a.do === 'click') && 'ref' in a && a.ref) {
    const el = snap.elements.find((e) => e.ref === a.ref);
    return el && FOCUS_ROLES.has(el.role) ? el : null;
  }
  return null;
}

/** Actions with a place on the screen to show. */
const POINTS_AT: ReadonlySet<ModelAction['do']> = new Set(['click', 'fill', 'type', 'check', 'select', 'set', 'drag']);

/** Of several answers from the gate, the most careful one: never before ask before allow. */
function strictest(all: Verdict[]): Verdict {
  const rank = (v: Verdict): number => (v.decision === 'never' ? 2 : v.decision === 'ask' ? 1 : 0);
  return all.reduce((a, b) => (rank(b) > rank(a) ? b : a));
}

/** How long to wait for a browser to show a web address, then for its page to stop filling in, looking this often. */
const WENT_MS = 6000;
const PAGE_FILLS_MS = 2500;
const PAGE_LOOK_MS = 250;

/** What the window shows, without focus, then where it shows it, to the nearest 4 points. */
function look(snap: Snapshot): string {
  let h = 0x811c9dc5;
  for (const e of snap.elements) {
    const b = e.bounds;
    const s = b ? `${Math.round(b.x / 4)},${Math.round(b.y / 4)},${Math.round(b.width / 4)},${Math.round(b.height / 4)};` : '-;';
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  }
  return `${fingerprint(snap, false)}/${(h >>> 0).toString(36)}`;
}

function emptyStream<T>(): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true as const, value: undefined as never }) }),
  };
}

const NOTHING_CHANGED = 'Nothing changed.';

/** The name of what an action is for, when it is on this screen. */
function nameOf(a: ModelAction, snap: Snapshot): string | null {
  return ('ref' in a && snap.elements.find((e) => e.ref === a.ref)?.name) || null;
}

/** Keeps what did not work, once, for the person and for a second try. */
function didNotWork(r: Running, what: string, why: string): void {
  r.tried = [...r.tried.filter((t) => t.what !== what), { what, why: asSentence(why) }].slice(-MAX_TRIED);
}

function asSentence(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim().slice(0, 200);
  return t ? `${t[0]!.toUpperCase()}${t.slice(1)}${/[.!?…]$/.test(t) ? '' : '.'}` : '';
}

const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/** What the person is told when their no, or their silence, ended a command. `doing` is the step in words, such as: Clicking "Send". */
function saidNo(answer: ApprovalAnswer, doing: string): string {
  return answer === 'timeout' ? `Nobody answered in time about ${lowerFirst(doing)}, so it was not done.` : `You said no to ${lowerFirst(doing)}, so it was not done.`;
}

/**
 * What goes back to the person with a task that was not finished: what did not work, and how it
 * can be tried again. A task that ended with a question, or that they stopped, is theirs already.
 */
function handBack(r: Running, result: TaskResult): TaskResult {
  const unfinished = result.status === 'failed' || result.status === 'limit' || result.status === 'needs-person' || result.stoppedBy === 'driver-died';
  if (!unfinished || result.question) return result;
  // Without a turn of the model's there was no way to choose, so no other one to offer.
  const offer = result.offer ?? (result.stoppedBy === 'driver-died' ? 'again' : r.turns ? 'another' : null);
  return { ...result, ...(offer ? { offer } : {}), ...(r.tried.length ? { tried: r.tried } : {}) };
}

/** Why the driver did not do a step, without a capital or a full stop. */
function failureReason(r: ActionReceipt): string {
  const why: Record<string, string> = {
    'target-gone': 'the element is no longer there',
    'target-changed': 'the element changed since the screen was read, so Bungee did not act',
    'not-supported': 'the app does not allow that here',
    'background-not-possible': 'the app only accepts input when it is in front',
    'secure-field': 'it is a password field',
    timeout: 'the app did not respond in time',
    paused: 'the person took over',
    'own-window': "it is one of Bungee's own windows",
    'driver-error': 'the desktop helper reported an error',
    'permission-missing': 'Bungee is missing a permission',
    'screen-locked': 'the screen is locked',
  };
  // An app or a control that can't be found says why in its own words.
  if (r.reason === 'target-gone' && r.detail) return r.detail.replace(/^No /, 'no ').replace(/\.$/, '');
  return `${why[r.reason ?? 'driver-error'] ?? 'it failed'}${r.detail ? ` (${r.detail})` : ''}`;
}

/** How long Bungee waits before it looks at the screen a second time, after a look that was too slow or came back unreadable. */
const SECOND_LOOK_MS = 300;

/**
 * An unexpected error in words a person can use. Its own text can hold a file path, a method name or
 * a time in milliseconds, and the summary is shown, kept, and told to the model with the next task.
 */
export function wentWrong(err: unknown): { said: string; again: boolean } {
  if (err instanceof DriverError) {
    if (err.code === 'permission') return { said: 'Bungee stopped because macOS does not let it see or control apps. Turn Bungee on in Privacy & Security, under Accessibility.', again: false };
    if (err.code === 'timeout') return { said: 'Bungee stopped because the app or the desktop helper took too long to answer.', again: true };
    if (err.code === 'unsupported') return { said: 'Bungee stopped because this computer does not offer something the task needs.', again: false };
    return { said: 'Bungee stopped because the desktop helper gave an answer it could not use.', again: true };
  }
  const code = err instanceof JournalError ? ((err.cause as NodeJS.ErrnoException | undefined)?.code ?? 'EIO') : null;
  if (code === 'ENOSPC') return { said: 'Bungee stopped because the disk is full, so it could not write down its steps. Free some space and try again.', again: true };
  if (code) return { said: 'Bungee stopped because it could not write in its own folder. Run bungee doctor to see where that is.', again: true };
  return { said: 'Bungee stopped because something unexpected went wrong inside it.', again: true };
}

function failureNote(described: string, r: ActionReceipt): string {
  return `Not done: ${described}, because ${failureReason(r)}.`;
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20 };

/** "rename the five screenshots" → 5. Only a number followed by a plural noun counts. */
/** A task's time limit in words: "5 minutes", "1 minute", "45 seconds". */
export function limitText(ms: number): string {
  if (ms < 60_000) {
    const s = Math.max(1, Math.round(ms / 1000));
    return `${s} second${s === 1 ? '' : 's'}`;
  }
  const m = Math.round(ms / 60_000);
  return `${m} minute${m === 1 ? '' : 's'}`;
}

/**
 * A sum the model wrote in its summary that does not add up, as a note for it, or null.
 * "27 × 4 = 148" means a button was pressed wrongly, even if the screen shows 148.
 */
export function arithmeticSlip(summary: string, grouped = false): string | null {
  // With `grouped-digits`, a figure such as 1,369 is read both as 1369 and as 1.369, and a sum is
  // wrong only if no reading of its three figures fits.
  const num = grouped ? String.raw`(-?\d{1,3}(?:[,.\u00a0\u202f]\d{3})+(?:[.,]\d+)?|-?\d+(?:[.,]\d+)?)` : String.raw`(-?\d+(?:[.,]\d+)?)`;
  const re = new RegExp(String.raw`${num}\s*([×x*+−\-÷/])\s*${num}\s*(?:=|is|equals)\s*${num}`, 'giu');
  const read = (t: string): number[] => (grouped ? numberReadings(t) : [Number(t.replace(',', '.'))]);
  const calc = (op: string, x: number, y: number): number => (op === '+' ? x + y : op === '-' || op === '−' ? x - y : op === '÷' || op === '/' ? (y === 0 ? NaN : x / y) : x * y);
  const close = (got: number, said: number): boolean => Math.abs(got - said) <= Math.max(1e-9, Math.abs(got) * 1e-9);
  for (const m of summary.matchAll(re)) {
    const [, a, op, b, said] = m as unknown as [string, string, string, string, string];
    const results = read(a).flatMap((x) => read(b).map((y) => calc(op, x, y))).filter((g) => Number.isFinite(g));
    if (!results.length) continue;
    if (results.some((got) => read(said).some((s) => close(got, s)))) continue;
    const got = results[0]!;
    const right = Number.isInteger(got) ? String(got) : String(Number(got.toPrecision(12)));
    return `Your summary says ${a} ${op} ${b} = ${said}, but ${a} ${op} ${b} is ${right}. A wrong button was probably pressed. Check each reference's name, start again, and look at the result before saying done.`;
  }
  return null;
}

/**
 * A summary that gives a sum's result ("27 × 4 = 108") when no element on the
 * screen shows that number, as when a calculator says 288. Null when it is shown
 * or the summary has no such sum.
 */
export function resultNotShown(summary: string, elements: readonly SnapshotElement[]): string | null {
  const m = summary.match(/-?\d+(?:[.,]\d+)?\s*[×x*+−\-÷/]\s*-?\d+(?:[.,]\d+)?\s*(?:=|is|equals)\s*(-?\d+(?:[.,]\d+)?)/iu);
  if (!m) return null;
  if (screenShows(elements, Number(m[1]!.replace(',', '.')))) return null;
  return `Your summary says the result is ${m[1]}, but nothing on the screen shows ${m[1]}. Look at what the screen shows. If it is wrong, start again and check each reference's name before pressing it.`;
}

/** Whether any element's name or value holds this number ("1,234" and "108.00" count). */
export function screenShows(elements: readonly SnapshotElement[], n: number): boolean {
  const shown = elements.flatMap((e) => `${e.name ?? ''} ${e.value ?? ''}`.replace(/(\d)[,\s](?=\d{3}\b)/g, '$1').match(/-?\d+(?:[.,]\d+)?/g) ?? []);
  return shown.some((t) => Math.abs(Number(t.replace(',', '.')) - n) < 1e-9);
}

/**
 * A sum the request asks for, with its answer: "multiply 27 by 4", "27 × 4",
 * "add 12 and 30", "subtract 5 from 20", "divide 9 by 3". Null when there is none.
 */
export function requestedSum(request: string): { text: string; value: number } | null {
  const N = String.raw`(-?\d+(?:\.\d+)?)`;
  const forms: [RegExp, (a: number, b: number) => number, string][] = [
    [new RegExp(String.raw`\bmultiply\s+${N}\s+(?:by|and|with)\s+${N}`, 'i'), (a, b) => a * b, '×'],
    [new RegExp(String.raw`${N}\s*(?:×|\*|\bx\b|\btimes\b|\bmultiplied by\b)\s*${N}`, 'i'), (a, b) => a * b, '×'],
    [new RegExp(String.raw`\badd\s+${N}\s+(?:and|to|plus)\s+${N}`, 'i'), (a, b) => a + b, '+'],
    [new RegExp(String.raw`${N}\s*(?:\+|\bplus\b)\s*${N}`, 'i'), (a, b) => a + b, '+'],
    [new RegExp(String.raw`\bsubtract\s+${N}\s+from\s+${N}`, 'i'), (a, b) => b - a, '−'],
    [new RegExp(String.raw`${N}\s+minus\s+${N}`, 'i'), (a, b) => a - b, '−'],
    [new RegExp(String.raw`\bdivide\s+${N}\s+by\s+${N}`, 'i'), (a, b) => a / b, '÷'],
    [new RegExp(String.raw`${N}\s*(?:÷|\bdivided by\b)\s*${N}`, 'i'), (a, b) => a / b, '÷'],
  ];
  for (const [re, f, op] of forms) {
    const m = request.match(re);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    const value = f(a, b);
    if (!Number.isFinite(value)) return null;
    const [x, y] = op === '−' && /subtract/i.test(m[0]) ? [b, a] : [a, b];
    return { text: `${x} ${op} ${y}`, value: Number(value.toPrecision(12)) };
  }
  return null;
}

export function countInRequest(request: string): number | null {
  const unquoted = request.replace(/(["'“‘]).*?(["'”’])/g, ' ');
  // Sums and lengths of time are not things to count: "7 times 6", "wait 5 seconds".
  const notThings = '(?!(?:times|plus|minus|divided|multiplied|over|percent|per|seconds|minutes|hours|days|weeks|months|years|pixels|points)\\b)';
  // Words that end in "s" without naming things: "2:30 in this video" asks for no 30 of anything.
  const notPlural = '(?!(?:this|his|is|was|has|does|as|us|yes|its|less|unless|across|always|perhaps|thus|plus|minus)\\b)';
  // A number inside a time, a date or a decimal ("2:30", "1.5") is not a count either.
  const m = unquoted.match(new RegExp(`(?<![\\d:.,/])\\b(\\d{1,3}(?![\\d:.,/]\\d)|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)\\s+${notThings}(?:[a-z-]+\\s+)?${notThings}${notPlural}[a-z]+s\\b`, 'i'));
  if (!m) return null;
  const n = m[1]!.toLowerCase();
  return /^\d+$/.test(n) ? Number(n) : (NUMBER_WORDS[n] ?? null);
}

/** What snap back needs to find an element again once its snapshot is gone: its window, its place among elements with the same role and name, and where it was. */
/** The radio button in the same group that is on now, as a target snap back can use. */
function radioWasOn(snap: Snapshot, el: SnapshotElement): Target | null {
  if (el.parent === undefined) return null;
  const on = snap.elements.find((e) => e !== el && e.role === 'radio' && e.parent === el.parent && e.checked === true);
  return on ? { snapshotId: snap.id, ref: on.ref, expect: { role: on.role, name: on.name } } : null;
}

function findAgain(snap: Snapshot, el: SnapshotElement): { window?: string; nth: number; bounds?: Rect } {
  const same = snap.elements.filter((e) => e.role === el.role && e.name === el.name);
  return { ...(snap.window ? { window: snap.window.id } : {}), nth: Math.max(0, same.indexOf(el)), ...(el.bounds ? { bounds: el.bounds } : {}) };
}
