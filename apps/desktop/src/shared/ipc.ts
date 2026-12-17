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
}

export interface OverlayMark {
  /** In the overlay window's own coordinates (CSS pixels). */
  rect: { x: number; y: number; width: number; height: number } | null;
  point: { x: number; y: number } | null;
  label: string;
  kind: 'about-to-act' | 'done' | 'refused' | 'preview';
  /** Background mode draws Bungee's own pointer so the person's stays where it is. */
  ghostPointer: boolean;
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
}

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
  hide: 'bar:hide',
  resize: 'bar:resize',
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
} as const;

export const OVERLAY = {
  mark: 'overlay:mark',
  clear: 'overlay:clear',
} as const;

export const APPROVE = {
  show: 'approve:show',
  picture: 'approve:picture',
  answer: 'approve:answer',
} as const;

/** The first-run guide. It also uses the Settings channels for the model, keys and permissions. */
export const ONBOARD = {
  /** The local model server, as found on this computer. */
  local: 'onboard:local',
  /** Asks the local server to download a model; progress arrives on `progress`. */
  pull: 'onboard:pull',
  cancelPull: 'onboard:cancel-pull',
  progress: 'onboard:progress',
  /** Reads the permissions again, for live status while the person flips the switches. */
  permissions: 'onboard:permissions',
  /** Done or skipped: the guide is not shown again on start. */
  finish: 'onboard:finish',
} as const;

export const SETTINGS = {
  get: 'settings:get',
  setModel: 'settings:set-model',
  setKey: 'settings:set-key',
  clearKey: 'settings:clear-key',
  test: 'settings:test',
  localModels: 'settings:local-models',
  setBehaviour: 'settings:set-behaviour',
  openPermission: 'settings:open-permission',
  openPlayground: 'settings:open-playground',
  /** Opens the system folder picker; only a folder the person picks there is approved. */
  addFolder: 'settings:add-folder',
  removeFolder: 'settings:remove-folder',
  setStorage: 'settings:set-storage',
  /** Adds an app to, or removes one from, the person's excluded list. */
  setExcluded: 'settings:set-excluded',
  setCostCap: 'settings:set-cost-cap',
  /** Runs the same checks as `bungee doctor`. */
  diagnostics: 'settings:diagnostics',
  /** Main to window: the settings changed somewhere else. */
  changed: 'settings:changed',
} as const;

export const LIMITS = {
  textMax: 4000,
  heightMin: 56,
  heightMax: 420,
} as const;
