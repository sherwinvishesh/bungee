// The only messages that pass between Bungee's windows and its main process.
// Each window's preload exposes just its own channels, and the main process
// checks every incoming message against these shapes before acting on it.

export type ModeName = 'preview' | 'background' | 'drive';

export interface PermissionView {
  accessibility: 'granted' | 'denied' | 'unknown';
  screenRecording: 'granted' | 'denied' | 'unknown';
}

/** What the bar shows. Plain words only; the main process turns engine events into these. */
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
  /** Main to window: the settings changed somewhere else. */
  changed: 'settings:changed',
} as const;

export const LIMITS = {
  textMax: 4000,
  heightMin: 56,
  heightMax: 420,
} as const;
