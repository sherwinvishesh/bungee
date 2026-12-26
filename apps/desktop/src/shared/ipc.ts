// The only messages that pass between Bungee's windows and its main process.
// Each window's preload exposes just its own channels, and the main process
// checks every incoming message against these shapes before acting on it.

export type ModeName = 'preview' | 'background' | 'drive';

export interface PermissionView {
  accessibility: 'granted' | 'denied' | 'unknown';
  screenRecording: 'granted' | 'denied' | 'unknown';
}

/** What the bar shows. Plain words only; the main process turns engine events into these. */
/** Can be put back, can't be undone, or may not snap back. */
export type StepMark = 'can' | 'cannot' | 'may-not';
export type BackResult = 'reversed' | 'already' | 'nothing' | 'cannot' | 'may-not' | 'conflict' | 'left' | 'failed' | 'not-reached';

export interface TimelineRow {
  step: number;
  label: string;
  mark: StepMark;
  why: string | null;
  back: { result: BackResult; reason: string | null } | null;
}

/** The last task, step by step, with a Snap back button. */
export interface TimelineView {
  task: string;
  request: string;
  rows: TimelineRow[];
  canSnapBack: boolean;
  snapping: boolean;
  /** The last snap back's outcome, shown above the rows. */
  snapped: { ok: boolean; summary: string } | null;
}

export interface BarView {
  busy: boolean;
  /** A few words: "Looking at the screen", "Waiting for your answer". */
  status: string;
  /** The task is waiting for the person to stop using the mouse or keyboard. */
  paused: boolean;
  /** The current or last step, in plain words. */
  step: string;
  /** The result or a problem, shown when the task ends. */
  message: string;
  tone: 'neutral' | 'good' | 'warn' | 'bad';
  mode: ModeName;
  /** Where the request came from when it was not typed here. */
  from: 'bar' | 'command line' | 'connected agent' | null;
  permissions: PermissionView | null;
  shortcut: string;
  shortcutProblem: string | null;
  /** The model in use, in a few words, and whether it stays on this computer. */
  model: { label: string; local: boolean; problem: string | null };
  timeline: TimelineView | null;
  voice: VoiceView;
  /** A task that was not finished, handed back: a one-click way to try it again, never taken without a click, and what did not work. */
  offer: { label: string; request: string; tried: { what: string; why: string }[] } | null;
  /** The last task ended with a question for the person: the panel opens for the answer. */
  asking: boolean;
  /** Said once when a task runs longer than the chosen model usually manages. Empty most of the time. */
  hint: string;
}

/** Push-to-talk, as the bar needs it. */
export interface VoiceView {
  /** Turned on in Settings. */
  on: boolean;
  /** The speech model is on this computer, so holding the key can work. */
  ready: boolean;
  /** Read the result of a task aloud with the system's own voices. */
  speakReplies: boolean;
  /** Bungee hears the talk key in any app and tells the bar (BAR.talk); the bar does not listen for it itself. */
  globalKey: boolean;
}

/** The bar page's own size, as it measured it, and what it shows. Main places the window, anchored at the bottom centre. */
export interface BarLayout {
  width: number;
  height: number;
  /** The open panel, rather than the pill. */
  panel: boolean;
  /** The pill with nothing to show: hidden when the person turned the pill off. */
  resting: boolean;
}

/**
 * Main to the bar: the talk key, held in any app. "start", then "release" (send) or "cancel"
 * (drop), or, for a hold that could not become talk, only why, once the key is let go.
 */
export type TalkAction = 'start' | 'release' | 'cancel' | { refused: string };

/** What the bar hears back when it asks to start listening. */
export type VoiceStart = { ok: true } | { ok: false; message: string };

/** What became of a recording. The audio itself is gone by the time this arrives. */
export interface VoiceResult {
  /** nothing: no speech in it; ran: the words were started as a task or command; fill: put in the bar to check first; error: see message. */
  kind: 'nothing' | 'ran' | 'fill' | 'error';
  /** What the recogniser heard. */
  heard: string;
  /** What Bungee takes it to mean: the same words, or the instant command they were closest to. */
  text: string;
  corrected: boolean;
  message: string;
}

/** Where Bungee's own pointer goes. */
export interface OverlayMark {
  /** In the overlay window's own coordinates (CSS pixels). */
  x: number;
  y: number;
  /** Words beside the pointer in place of Bungee's name: what a preview would do here. */
  note: string | null;
}

export interface ApprovalView {
  id: string;
  /** "Click Send" */
  action: string;
  app: string | null;
  target: string | null;
  why: string;
  /** Milliseconds before the buttons accept input, so a keypress meant for another app can't answer. */
  armMs: number;
  timeoutMs: number;
  /** Say the question aloud too: spoken replies are on. */
  speak: boolean;
}

/** What the person's last key did in the prompt, so the prompt can show it. `words`: they said or typed yes instead. */
export type ApprovalKey = 'allowing' | 'not-allowing' | 'typing' | 'early' | 'words';

/** The picture of the target, sent once it is taken. Positions are percentages of the picture. */
export interface ApprovalPicture {
  id: string;
  /** A PNG data URL, or null when no picture could be taken. */
  src: string | null;
  /** Width over height. */
  ratio: number;
  mark: { left: number; top: number; width: number; height: number } | null;
}

export const BAR = {
  submit: 'bar:submit',
  stop: 'bar:stop',
  /** Carry on now with a task that is paused. */
  resume: 'bar:resume',
  /** Esc or a click away: the panel folds back into the pill and the keyboard goes back to the person's app. */
  hide: 'bar:hide',
  /** The page's measured size and what it shows (BarLayout). */
  resize: 'bar:resize',
  /** The person clicked the pill to type: the bar takes the keyboard. */
  expand: 'bar:expand',
  /** Main to the bar: the talk key, held in any app (TalkAction). */
  talk: 'bar:talk',
  setMode: 'bar:set-mode',
  openSettings: 'bar:open-settings',
  /** Bungee's own Settings window. */
  showSettings: 'bar:show-settings',
  view: 'bar:view',
  focus: 'bar:focus',
  /** The bar has drawn its first frame after being shown, for the timing budget. */
  painted: 'bar:painted',
  /** Snap back the last task, its last step, or back to just after a step. */
  snapBack: 'bar:snap-back',
  /** The person clicked the offer under a result, such as trying again in Drive mode. */
  acceptOffer: 'bar:accept-offer',
  /** The person started holding the talk key. Main checks voice can work and lets the bar open the microphone. */
  voiceBegin: 'bar:voice-begin',
  /** The recording, 16 kHz mono, when the key is let go. Main turns it into text on this computer. */
  voiceEnd: 'bar:voice-end',
  /** Let go too soon, or another key was pressed: nothing is kept. */
  voiceCancel: 'bar:voice-cancel',
  /** Opens the window that saves a write-up of the last task. */
  report: 'bar:report',
} as const;

/** The "Report a bad run" window. */
export const REPORT = {
  /** The person's note, if any, in; the report as it would be saved, out (ReportView, or null before the first task). */
  show: 'report:show',
  /** Asks for a folder and saves exactly the text last shown (ReportSaved). */
  save: 'report:save',
} as const;

/** What the report window shows. */
export interface ReportView {
  request: string;
  status: string;
  /** Exactly what would be saved. */
  text: string;
  steps: number;
  screens: number;
}

export type ReportSaved = { path: string } | { cancelled: true } | { problem: string };

export const OVERLAY = {
  mark: 'overlay:mark',
  clear: 'overlay:clear',
} as const;

export const APPROVE = {
  show: 'approve:show',
  picture: 'approve:picture',
  note: 'approve:note',
  answer: 'approve:answer',
} as const;

/** The set-up guide. It also uses the Settings channels for the model, keys and permissions. */
export const ONBOARD = {
  /** The local model server, as found on this computer. */
  local: 'onboard:local',
  /** Asks the local server to download a model; progress arrives on `progress`. */
  pull: 'onboard:pull',
  cancelPull: 'onboard:cancel-pull',
  progress: 'onboard:progress',
  /** Reads the permissions again, for live status while the person flips the switches. */
  permissions: 'onboard:permissions',
  /** Why the guide is open, and where the person had got to. */
  state: 'onboard:state',
  /** The step the person is on, so the guide opens there again after a restart half way through. */
  at: 'onboard:at',
  /** Shows Bungee itself in the Finder, for a privacy list that does not have it yet. */
  reveal: 'onboard:reveal',
  /** Asks the system for the microphone, or opens its page when it was refused before. */
  microphone: 'onboard:microphone',
  /** While on, what the person says goes to the guide and starts nothing. `heard` brings the words. */
  listen: 'onboard:listen',
  heard: 'onboard:heard',
  /** Does one of the practice jobs in Bungee's own practice app. */
  practice: 'onboard:practice',
  /** Main to the guide: what the task that is running is doing, and how it ended. */
  task: 'onboard:task',
  /** Everything was done: the guide is not shown again on start. */
  finish: 'onboard:finish',
} as const;

/** `setup` is the whole guide. `switches` is only the permissions, which a new build needs turned on again. */
export type GuideFor = 'setup' | 'switches';

export interface GuideState {
  for: GuideFor;
  at: number;
}

export const PRACTICE = ['press', 'job', 'back', 'ask'] as const;
export type Practice = (typeof PRACTICE)[number];

/** What a task does, as the guide needs it. */
export type GuideTask =
  | { type: 'start'; request: string }
  | { type: 'doing'; text: string }
  /** The person answered Bungee's question about a step. */
  | { type: 'answered'; yes: boolean }
  | { type: 'end'; ok: boolean; text: string }
  | { type: 'snapped'; ok: boolean; text: string };

export const SETTINGS = {
  get: 'settings:get',
  setModel: 'settings:set-model',
  setKey: 'settings:set-key',
  clearKey: 'settings:clear-key',
  /** Turns the Keychain lock on or off and moves the saved keys across. */
  setKeyLock: 'settings:set-key-lock',
  test: 'settings:test',
  /** One tiny request to the model in use, right after a key is saved. */
  check: 'settings:check',
  localModels: 'settings:local-models',
  setBehaviour: 'settings:set-behaviour',
  openPermission: 'settings:open-permission',
  /** Removes Bungee's own stale entries in the system's privacy lists, then asks again. */
  resetPermissions: 'settings:reset-permissions',
  openPlayground: 'settings:open-playground',
  /** Opens the window that saves a write-up of the last task. */
  report: 'settings:report',
  /** Opens the system folder picker; only a folder the person picks there is approved. */
  addFolder: 'settings:add-folder',
  removeFolder: 'settings:remove-folder',
  setStorage: 'settings:set-storage',
  /** Adds an app to, or removes one from, the person's excluded list. */
  setExcluded: 'settings:set-excluded',
  setCostCap: 'settings:set-cost-cap',
  /** The coding agents on this computer and whether each can use Bungee; and turning that on or off for one. */
  agents: 'settings:agents',
  connectAgent: 'settings:connect-agent',
  /** Runs the same checks as `bungee doctor`. */
  diagnostics: 'settings:diagnostics',
  /** Main to window: the settings changed somewhere else. */
  changed: 'settings:changed',
  /** Push-to-talk on or off, what happens after speaking, spoken replies. */
  setVoice: 'settings:set-voice',
  /** Downloads the speech model; progress arrives on `speechProgress`. */
  speechDownload: 'settings:speech-download',
  speechCancel: 'settings:speech-cancel',
  speechRemove: 'settings:speech-remove',
  speechProgress: 'settings:speech-progress',
  /** Opens the system's microphone privacy settings. */
  openMicrophone: 'settings:open-microphone',
  /** A new shortcut for the bar, or null for the default. Answers with a reason when it can't be used. */
  setShortcut: 'settings:set-shortcut',
  /** While the person presses a new shortcut, the current one stops working so the window hears it. */
  pauseShortcut: 'settings:pause-shortcut',
} as const;

export const LIMITS = {
  textMax: 4000,
  /** The bar's window, in CSS pixels: from the smallest pill to the open panel. */
  widthMin: 40,
  widthMax: 680,
  heightMin: 40,
  heightMax: 680,
} as const;

/** Holding the talk key this long on its own starts listening; a tap or a chord is something else. The bar and the main process share it. */
export const TALK_HOLD_MS = 180;
