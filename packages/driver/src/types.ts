// The contract between Bungee's engine and an operating system.
//
// Everything the engine knows about the screen arrives through this file's
// types, and every effect it has on the desktop leaves through `act` or
// `setState`. Coordinates are always logical points in the global desktop
// space (top-left origin, may be negative on multi-display setups) unless a
// name says otherwise.

export type PlatformName = 'darwin' | 'win32' | 'linux' | 'fake';

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayInfo {
  id: string;
  /** Bounds in logical points in the global desktop space. */
  bounds: Rect;
  /** Physical pixels per logical point (2 on Retina, 1.25/1.5 on scaled Windows). */
  scale: number;
  primary: boolean;
}

export type InputMode = 'preview' | 'background' | 'drive';

export interface DriverCapabilities {
  platform: PlatformName;
  /** Can act inside an app without taking focus or moving the pointer. */
  backgroundInput: boolean;
  screenshots: boolean;
  /** Bungee's own windows are left out of captures by the capture path itself. */
  excludesOwnWindowsFromCapture: boolean;
  /** Synthetic events carry a mark the driver can recognise. */
  tagsSyntheticInput: boolean;
  /** The driver reports the person's real keyboard and mouse input. */
  reportsUserInput: boolean;
  displays: DisplayInfo[];
  /** Plain-language notes for the person and for `doctor`. */
  notes: string[];
}

export type PermissionState = 'granted' | 'denied' | 'not-determined' | 'not-needed' | 'unknown';

export interface PermissionStatus {
  accessibility: PermissionState;
  screenRecording: PermissionState;
  microphone: PermissionState;
  inputMonitoring: PermissionState;
}

export type WindowId = string;

export interface AppInfo {
  name: string;
  /** macOS bundle identifier, Windows AppUserModelID or executable, Linux desktop id. */
  appId: string;
  /** Every other name the system has for the app, in lower case. The safety lists look at all of them. */
  aliases?: string[];
  pid: number;
  frontmost: boolean;
  /** Bungee's own process (bar, overlay, approval prompt). Never acted on. */
  isOwn: boolean;
}

/** An app that opens web addresses. */
export interface BrowserInfo {
  appId: string;
  name: string;
  running: boolean;
  isDefault: boolean;
}

export interface WindowInfo {
  id: WindowId;
  app: AppInfo;
  title: string;
  bounds: Rect;
  focused: boolean;
  minimized: boolean;
  /** Full screen, where the OS reports it. */
  fullScreen?: boolean;
  /** A bubble or drop-down that goes away by itself, not a window the person opened. */
  popup?: boolean;
  /** Private or incognito browser window, where the OS lets us tell. */
  isPrivate?: boolean;
  /** The window is a system permission, security or elevation prompt. */
  isSystemPrompt?: boolean;
  /** The window holds unsaved changes, where the OS reports it. Unknown is treated as "maybe". */
  documentEdited?: boolean;
}

/** Normalised roles. Backends map their native roles onto these. */
export type Role =
  | 'button'
  | 'link'
  | 'textfield'
  | 'textarea'
  | 'securefield'
  | 'searchfield'
  | 'checkbox'
  | 'switch'
  | 'radio'
  | 'combobox'
  | 'popup'
  | 'menu'
  | 'menuitem'
  | 'menubar'
  | 'tab'
  | 'tablist'
  | 'list'
  | 'listitem'
  | 'table'
  | 'row'
  | 'cell'
  | 'slider'
  | 'stepper'
  | 'image'
  | 'canvas'
  | 'text'
  | 'heading'
  | 'group'
  | 'form'
  | 'dialog'
  | 'toolbar'
  | 'scrollarea'
  | 'webarea'
  | 'window'
  | 'terminal'
  | 'other';

export interface TextSelection {
  start: number;
  end: number;
}

export interface ElementState {
  value?: string;
  checked?: boolean | 'mixed';
  selected?: boolean;
  /** For lists, pop-ups and menus: the name of the chosen option. */
  selectedOption?: string;
  expanded?: boolean;
  selection?: TextSelection;
  enabled?: boolean;
  focused?: boolean;
}

export interface SnapshotElement {
  /** Short reference, unique within the snapshot ("e12"). */
  ref: string;
  role: Role;
  /** The backend's own role name, for diagnostics. */
  nativeRole?: string;
  name: string;
  value?: string;
  description?: string;
  /** A table or outline that has more rows than it shows: how many in all, and which are listed (counted from 1). */
  rows?: { total: number; from: number; to: number };
  /** Part of what is in this box is scrolled out of it. */
  more?: boolean;
  /** Logical points, global desktop space. */
  bounds?: Rect;
  enabled: boolean;
  focused: boolean;
  checked?: boolean | 'mixed';
  selected?: boolean;
  expanded?: boolean;
  /** A password or other secure entry. Its value is never read. */
  secure: boolean;
  /** For sliders and steppers: the lowest and highest value, in the value's own units. */
  min?: number;
  max?: number;
  /** For sliders and steppers: the value as the app words it ("0:38 of 6:45"). */
  valueText?: string;
  /** Native actions the element supports ("press", "increment", ...). */
  actions: string[];
  /** Ref of the nearest ancestor included in the snapshot. */
  parent?: string;
  depth: number;
  /** The default button of a dialog or form (Return activates it). */
  isDefault?: boolean;
  /** Inside a modal dialog or sheet. */
  inDialog?: boolean;
  /** Ref of the enclosing form, when the backend can tell. */
  form?: string;
  /** Options of a list, pop-up or combo box, when cheap to read. */
  options?: string[];
  /** Has no usable accessible name (unnamed icon, canvas region). */
  unnamed?: boolean;
}

export interface Snapshot {
  id: string;
  takenAt: number;
  app: AppInfo | null;
  window: WindowInfo | null;
  elements: SnapshotElement[];
  /** The list was cut short, by `maxElements` or by time: anything may be missing from it. */
  truncated: boolean;
  /** Something in the window is scrolled out of view. Everything in view is still listed. */
  offscreen?: boolean;
  /**
   * A drop-down's list or a right-click menu is open in front of the window. Its rows come first in
   * `elements`, found by their place on the screen or by the focus; or it is 'unlisted', when nothing leads to them.
   */
  openList?: 'place' | 'focus' | 'unlisted';
  /** A secure field has keyboard focus. Frames must be held back. */
  secureFocus: boolean;
  /** The session is locked, or another user has the console. Nothing may be done. */
  screenLocked?: boolean;
  /** Wall time the backend spent, for budgets. */
  elapsedMs: number;
}

export interface SnapshotOptions {
  window?: WindowId;
  /** Snapshot this app's focused window instead of the frontmost app's. */
  appId?: string;
  maxElements: number;
  timeoutMs: number;
  /** Behaviours being measured, by flag name. A driver passes over names it does not know. Left out in everyday use. */
  tryOut?: readonly string[];
}

export interface Frame {
  /** PNG bytes. Never written to disk unless the person turns on recordings. */
  png: Uint8Array;
  width: number;
  height: number;
  /** The area captured, in logical points. */
  region: Rect;
  /** Pixels per logical point in this frame (after any shrinking). */
  pixelsPerPoint: number;
  /** Regions painted over before anything else saw the frame. */
  masked: Rect[];
}

export interface ScreenshotOptions {
  window?: WindowId;
  region?: Rect;
  /** Longest edge in pixels after shrinking. */
  maxEdge: number;
  /** Extra regions (logical points) to paint over before the frame leaves the driver. */
  masks?: Rect[];
}

/** What an action aims at: a ref from a specific snapshot plus what we expect it to be. */
export interface Target {
  snapshotId: string;
  ref: string;
  /** Re-resolution check: the element must still have this role and name. */
  expect?: { role: Role; name: string };
}

export type DriverAction =
  | { kind: 'press'; target: Target }
  /** A click at a point names the app it is for: the driver refuses it if another app's window is on top there. */
  | { kind: 'click'; target?: Target; point?: Point; appId?: string; button?: 'left' | 'right'; count?: 1 | 2 }
  | { kind: 'setValue'; target: Target; value: string }
  | { kind: 'type'; target?: Target; text: string }
  | { kind: 'key'; combo: string; appId?: string }
  | { kind: 'scroll'; target?: Target; direction: 'up' | 'down' | 'left' | 'right'; amount: number }
  | { kind: 'focus'; target: Target }
  | { kind: 'setChecked'; target: Target; checked: boolean }
  | { kind: 'select'; target: Target; option: string }
  /** Carry one element onto another with the real pointer. `edge` drops at that edge of it, for a place between two rows. */
  | { kind: 'drag'; target: Target; onto: Target; edge?: 'top' | 'bottom' | 'left' | 'right' }
  | { kind: 'openApp'; name: string }
  /** Shows a folder. A driver refuses anything else at that path: a file, a script, a program's bundle, or a link to one. */
  | { kind: 'openPath'; path: string }
  /** Opens an http or https address in this browser, as a link in another app would. */
  | { kind: 'openUrl'; url: string; appId: string }
  | { kind: 'activateApp'; appId: string }
  | { kind: 'closeWindow'; window: WindowId }
  | { kind: 'quitApp'; appId: string }
  | { kind: 'moveWindow'; window: WindowId; bounds: Rect }
  /** Snap back only: leave full screen or minimised as asked, then put the window at these bounds. */
  | { kind: 'restoreWindow'; window: WindowId; bounds: Rect; minimized: boolean; fullScreen: boolean }
  | { kind: 'setClipboard'; text: string };

export type DeliveryPath = 'accessibility' | 'event-to-app' | 'event-global' | 'system' | 'none';

export interface ActionReceipt {
  ok: boolean;
  delivered: DeliveryPath;
  /** Machine-readable reason when `ok` is false. */
  reason?:
    | 'target-gone'
    | 'target-changed'
    | 'not-supported'
    | 'background-not-possible'
    | 'secure-field'
    | 'timeout'
    | 'paused'
    | 'own-window'
    | 'driver-error'
    | 'permission-missing'
    | 'screen-locked';
  detail?: string;
  elapsedMs: number;
  /** Facts the action created that snap back needs (e.g. the window it opened). */
  created?: { windows?: WindowId[]; apps?: string[] };
}

export interface ActOptions {
  mode: Exclude<InputMode, 'preview'>;
  timeoutMs: number;
  /** As in SnapshotOptions. */
  tryOut?: readonly string[];
}

export interface QuietResult {
  settled: boolean;
  waitedMs: number;
  /** Number of change notifications seen while waiting. */
  events: number;
}

export type UserInputKind = 'key' | 'mouse-move' | 'mouse-button' | 'scroll';

export interface UserInputEvent {
  kind: UserInputKind;
  /** Lower-case key name for key events ("escape", "a"). */
  key?: string;
  at: number;
}

/**
 * The push-to-talk key: Option held on its own, in any app. "down" when it goes
 * down alone, "up" when it comes back up, "cancel" (once, and then no "up") when
 * another key, modifier or mouse button joins it. Which other key is never said.
 */
export type TalkKeyState = 'down' | 'up' | 'cancel';

export interface TalkKeyEvent {
  state: TalkKeyState;
  at: number;
}

export interface ClipboardContents {
  text?: string;
  /** Other kinds present that Bungee can't restore exactly (images, files). */
  otherTypes: string[];
  /** Change counter or hash, to tell if it changed since we looked. */
  stamp: string;
}

export interface DesktopDriver {
  capabilities(): Promise<DriverCapabilities>;
  permissions(): Promise<PermissionStatus>;
  apps(): Promise<AppInfo[]>;
  /** Names of the apps that can be opened (running or not), when the platform can list them. */
  installedApps?(): Promise<string[]>;
  /** The browsers on this computer, the one the person used last first, when the platform can tell. */
  browsers?(): Promise<BrowserInfo[]>;
  windows(): Promise<WindowInfo[]>;
  snapshot(o: SnapshotOptions): Promise<Snapshot>;
  /** Never shows Bungee's own windows. */
  screenshot(o: ScreenshotOptions): Promise<Frame>;
  act(a: DriverAction, o: ActOptions): Promise<ActionReceipt>;
  /** Current state of a snapshot element, re-resolved. Null if it is gone. */
  readState(target: Target): Promise<ElementState | null>;
  setState(target: Target, s: ElementState): Promise<ActionReceipt>;
  readClipboard(): Promise<ClipboardContents>;
  waitForQuiet(o: { minMs: number; maxMs: number }): Promise<QuietResult>;
  /** The person's real input, never Bungee's own synthetic events. */
  onUserInput(cb: (e: UserInputEvent) => void): () => void;
  /**
   * The push-to-talk key, from any app. Holding it is never reported as the
   * person's input. Optional: a platform without a way to watch it leaves it out.
   */
  onTalkKey?(cb: (e: TalkKeyEvent) => void): () => void;
  /** Let go of every key and button Bungee may be holding. */
  releaseAll(): Promise<void>;
  /** Pointer position in logical points, for background-mode checks. */
  pointer(): Promise<Point>;
  close(): Promise<void>;
}

export class DriverError extends Error {
  constructor(
    readonly code: 'timeout' | 'died' | 'protocol' | 'permission' | 'unsupported' | 'internal',
    message: string,
  ) {
    super(message);
    this.name = 'DriverError';
  }
}
