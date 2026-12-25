// FakeDesktop: a deterministic, in-memory desktop for tests and the CLI's
// offline demo. Apps are trees of nodes with optional behaviours. Every
// synthetic action is recorded, the person's input can be simulated, and
// faults (hangs, crashes, refused actions) can be injected.

import { paintPng } from '../png';
import { rectCenter } from '../coords';
import {
  DriverError,
  type ActionReceipt,
  type ActOptions,
  type AppInfo,
  type BrowserInfo,
  type ClipboardContents,
  type DesktopDriver,
  type DisplayInfo,
  type DriverAction,
  type DriverCapabilities,
  type ElementState,
  type Frame,
  type PermissionStatus,
  type Point,
  type QuietResult,
  type Rect,
  type Role,
  type ScreenshotOptions,
  type Snapshot,
  type SnapshotElement,
  type SnapshotOptions,
  type Target,
  type TalkKeyEvent,
  type TalkKeyState,
  type UserInputEvent,
  type WindowInfo,
} from '../types';

export interface FakeNodeSpec {
  /** Stable id within the app. Defaults to a generated one. */
  id?: string;
  role: Role;
  name?: string;
  value?: string;
  checked?: boolean | 'mixed';
  selectedOption?: string;
  options?: string[];
  /** Sliders and steppers: the range of the value. */
  min?: number;
  max?: number;
  /** Sliders and steppers: the value as the app words it. */
  valueText?: string;
  enabled?: boolean;
  secure?: boolean;
  isDefault?: boolean;
  /** Not shown in snapshots (off screen or collapsed). */
  hidden?: boolean;
  /** Accessibility set-value is refused; only typing and the app's undo work. */
  readOnlyToAccessibility?: boolean;
  bounds?: Rect;
  /** Colour in screenshots (red, green, blue). Defaults to light grey. */
  paint?: [number, number, number];
  /** Behaviour run when the node is pressed or clicked. */
  onPress?: string;
  /** Behaviour run when the node's value or check state changes. */
  onChange?: string;
  children?: FakeNodeSpec[];
}

export interface FakeNode extends Omit<FakeNodeSpec, 'children' | 'id'> {
  id: string;
  children: FakeNode[];
  parent?: FakeNode;
  selection?: { start: number; end: number };
}

export type FakeBehaviour = (ctx: FakeBehaviourContext) => void;

export interface FakeBehaviourContext {
  desk: FakeDesktop;
  app: FakeApp;
  window: FakeWindow;
  node: FakeNode;
  /** For the "drag" behaviour: what the node was dropped on, and at which edge of it. */
  onto?: FakeNode;
  edge?: 'top' | 'bottom' | 'left' | 'right';
}

export interface FakeWindowSpec {
  id?: string;
  title: string;
  bounds?: Rect;
  root: FakeNodeSpec[];
  isPrivate?: boolean;
  isSystemPrompt?: boolean;
  /** The document has unsaved changes. */
  dirty?: boolean;
}

export interface FakeWindow {
  id: string;
  title: string;
  bounds: Rect;
  root: FakeNode;
  minimized: boolean;
  fullScreen: boolean;
  /** Where the window was before it went full screen. */
  normalBounds: Rect | null;
  isPrivate: boolean;
  isSystemPrompt: boolean;
  dirty: boolean;
  scroll: { x: number; y: number };
}

export interface FakeAppSpec {
  appId: string;
  aliases?: string[];
  name: string;
  windows?: FakeWindowSpec[];
  behaviours?: Record<string, FakeBehaviour>;
  /** Accepts actions without taking focus. Defaults to true. */
  backgroundCapable?: boolean;
  isOwn?: boolean;
  /** Window(s) created when the app is opened and none exist. */
  launchWindows?: FakeWindowSpec[];
  /** Makes the app a browser: what it does with a web address it is given. */
  onUrl?: (ctx: { desk: FakeDesktop; app: FakeApp }, url: string) => void;
}

export interface FakeApp {
  appId: string;
  aliases?: string[];
  name: string;
  pid: number;
  windows: FakeWindow[];
  behaviours: Record<string, FakeBehaviour>;
  backgroundCapable: boolean;
  isOwn: boolean;
  /** The app's own event log: the judge in tests, like the Playground's log. */
  log: string[];
  counters: Record<string, number>;
  /** Undo stack for edits made by typing (cmd+z pops one). */
  undo: { windowId: string; nodeId: string; before: string }[];
  launchWindows: FakeWindowSpec[];
  onUrl?: FakeAppSpec['onUrl'];
}

export interface RecordedAction {
  at: number;
  action: DriverAction;
  mode: ActOptions['mode'];
  ok: boolean;
  reason?: string;
}

interface SnapshotRecord {
  windowId: string;
  appId: string;
  refs: Map<string, string>; // ref -> node id
}

let pidCounter = 4000;
let idCounter = 0;

function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}${idCounter}`;
}

function buildNode(spec: FakeNodeSpec, parent?: FakeNode): FakeNode {
  const { children, id, ...rest } = spec;
  const node: FakeNode = { ...rest, id: id ?? nextId('n'), children: [], ...(parent ? { parent } : {}) };
  node.children = (children ?? []).map((c) => buildNode(c, node));
  return node;
}

function buildWindow(spec: FakeWindowSpec, index: number): FakeWindow {
  const root = buildNode({ id: 'root', role: 'window', name: spec.title, children: spec.root });
  const bounds = spec.bounds ?? { x: 100 + index * 30, y: 80 + index * 30, width: 640, height: 480 };
  const win: FakeWindow = {
    id: spec.id ?? nextId('w'),
    title: spec.title,
    bounds,
    root,
    minimized: false,
    fullScreen: false,
    normalBounds: null,
    isPrivate: spec.isPrivate ?? false,
    isSystemPrompt: spec.isSystemPrompt ?? false,
    dirty: spec.dirty ?? false,
    scroll: { x: 0, y: 0 },
  };
  layout(win);
  return win;
}

/** Gives every node without bounds a simple stacked position inside its window. */
function layout(win: FakeWindow): void {
  let row = 0;
  const walk = (n: FakeNode): void => {
    for (const c of n.children) {
      if (!c.bounds) {
        c.bounds = { x: win.bounds.x + 16, y: win.bounds.y + 40 + row * 32, width: 220, height: 24 };
      }
      row += 1;
      walk(c);
    }
  };
  walk(win.root);
}

/** Turning a radio button on turns the others in its group off, as real ones do. */
function setChecked(node: FakeNode, on: boolean | 'mixed'): void {
  node.checked = on;
  if (node.role === 'radio' && on === true && node.parent) {
    for (const sib of node.parent.children) if (sib !== node && sib.role === 'radio') sib.checked = false;
  }
}

function* walkNodes(n: FakeNode): Generator<FakeNode> {
  yield n;
  for (const c of n.children) yield* walkNodes(c);
}

const TEXT_ROLES: ReadonlySet<Role> = new Set(['textfield', 'textarea', 'searchfield', 'securefield', 'combobox', 'terminal']);
const CHECKABLE: ReadonlySet<Role> = new Set(['checkbox', 'switch', 'radio']);

export interface FakeDesktopOptions {
  displays?: DisplayInfo[];
  apps?: FakeAppSpec[];
  /** Apps that can be opened by name but are not running yet. */
  installed?: FakeAppSpec[];
  capabilities?: Partial<DriverCapabilities>;
  permissions?: Partial<PermissionStatus>;
  now?: () => number;
}

export class FakeDesktop implements DesktopDriver {
  readonly apps_: FakeApp[] = [];
  readonly installed: Map<string, FakeAppSpec> = new Map();
  readonly displays: DisplayInfo[];
  readonly recorded: RecordedAction[] = [];
  frontmost: string | null = null;
  focusedWindow: string | null = null;
  focusedNode: string | null = null;
  pointerAt: Point = { x: 700, y: 500 };
  clipboard: { text?: string; otherTypes: string[]; stamp: number } = { text: '', otherTypes: [], stamp: 0 };
  screenLocked = false;

  private readonly snapshots = new Map<string, SnapshotRecord>();
  private readonly snapshotOrder: string[] = [];
  private readonly inputListeners = new Set<(e: UserInputEvent) => void>();
  private readonly talkListeners = new Set<(e: TalkKeyEvent) => void>();
  private readonly caps: Partial<DriverCapabilities>;
  private perms: PermissionStatus;
  private readonly now: () => number;
  private crashed = false;
  private hangNextMs = 0;
  private failNextWith: ActionReceipt['reason'] | null = null;
  private snapshotCounter = 0;
  private quietEvents = 0;
  /** What was in front when Bungee's own window came forward: the app the person was using. */
  private beforeOwn: { appId: string; windowId: string | null; nodeId: string | null } | null = null;
  private closed = false;

  constructor(opts: FakeDesktopOptions = {}) {
    this.displays = opts.displays ?? [{ id: 'main', bounds: { x: 0, y: 0, width: 1512, height: 982 }, scale: 2, primary: true }];
    this.caps = opts.capabilities ?? {};
    this.perms = {
      accessibility: 'granted',
      screenRecording: 'granted',
      microphone: 'not-determined',
      inputMonitoring: 'granted',
      ...opts.permissions,
    };
    this.now = opts.now ?? (() => Date.now());
    for (const spec of opts.installed ?? []) this.installed.set(spec.appId, spec);
    for (const spec of opts.apps ?? []) this.launch(spec);
  }

  // ---- test controls ---------------------------------------------------

  /** Starts an app (as if the person had it open before the task). */
  launch(spec: FakeAppSpec): FakeApp {
    this.installed.set(spec.appId, spec);
    const app: FakeApp = {
      appId: spec.appId,
      ...(spec.aliases ? { aliases: spec.aliases } : {}),
      name: spec.name,
      pid: ++pidCounter,
      windows: (spec.windows ?? []).map((w, i) => buildWindow(w, i)),
      behaviours: spec.behaviours ?? {},
      backgroundCapable: spec.backgroundCapable ?? true,
      isOwn: spec.isOwn ?? false,
      log: [],
      counters: {},
      undo: [],
      launchWindows: spec.launchWindows ?? spec.windows ?? [],
      ...(spec.onUrl ? { onUrl: spec.onUrl } : {}),
    };
    this.apps_.push(app);
    this.bringToFront(app);
    return app;
  }

  app(appId: string): FakeApp {
    const a = this.apps_.find((x) => x.appId === appId);
    if (!a) throw new Error(`No running fake app ${appId}`);
    return a;
  }

  findApp(appId: string): FakeApp | undefined {
    return this.apps_.find((x) => x.appId === appId);
  }

  /** Finds a node by id or by name anywhere in an app. */
  node(appId: string, idOrName: string): FakeNode {
    for (const w of this.app(appId).windows) {
      for (const n of walkNodes(w.root)) if (n.id === idOrName) return n;
    }
    for (const w of this.app(appId).windows) {
      for (const n of walkNodes(w.root)) if (n.name === idOrName) return n;
    }
    throw new Error(`No node ${idOrName} in ${appId}`);
  }

  /** The person (not Bungee) changes something. */
  userEdit(appId: string, idOrName: string, patch: Partial<Pick<FakeNode, 'value' | 'checked' | 'selectedOption' | 'name' | 'enabled' | 'hidden' | 'bounds'>>): void {
    Object.assign(this.node(appId, idOrName), patch);
    this.quietEvents += 1;
  }

  /** Moves keyboard focus to a node, as an app does on its own (a browser's Cmd+L, a dialog opening). */
  focusNode(appId: string, idOrName: string): void {
    const app = this.app(appId);
    const node = this.node(appId, idOrName);
    const win = app.windows.find((w) => [...walkNodes(w.root)].includes(node));
    if (!win) throw new Error(`Node ${idOrName} is in no window of ${appId}`);
    this.focusedWindow = win.id;
    this.focusedNode = node.id;
  }

  /** Simulates the person's own input arriving. */
  simulateUserInput(e: Omit<UserInputEvent, 'at'> & { at?: number }): void {
    const ev: UserInputEvent = { ...e, at: e.at ?? this.now() };
    if (ev.kind === 'mouse-move') this.pointerAt = { x: this.pointerAt.x + 5, y: this.pointerAt.y + 5 };
    for (const l of this.inputListeners) l(ev);
  }

  /** Simulates the person pressing, letting go of, or adding to the push-to-talk key. Never reported as input. */
  simulateTalkKey(state: TalkKeyState, at = this.now()): void {
    for (const l of this.talkListeners) l({ state, at });
  }

  /** Every subsequent call throws as if the helper process died. */
  crash(): void {
    this.crashed = true;
  }

  revive(): void {
    this.crashed = false;
  }

  hangNext(ms: number): void {
    this.hangNextMs = ms;
  }

  failNext(reason: NonNullable<ActionReceipt['reason']>): void {
    this.failNextWith = reason;
  }

  setPermissions(p: Partial<PermissionStatus>): void {
    this.perms = { ...this.perms, ...p };
  }

  /** Actions that changed or tried to change the desktop. */
  get actions(): DriverAction[] {
    return this.recorded.map((r) => r.action);
  }

  // ---- DesktopDriver -------------------------------------------------

  async capabilities(): Promise<DriverCapabilities> {
    this.alive();
    return {
      platform: 'fake',
      backgroundInput: true,
      screenshots: true,
      excludesOwnWindowsFromCapture: true,
      tagsSyntheticInput: true,
      reportsUserInput: true,
      displays: this.displays,
      notes: ['In-memory desktop for tests.'],
      ...this.caps,
    };
  }

  async permissions(): Promise<PermissionStatus> {
    this.alive();
    return { ...this.perms };
  }

  async apps(): Promise<AppInfo[]> {
    this.alive();
    return this.apps_.map((a) => this.appInfo(a));
  }

  async installedApps(): Promise<string[]> {
    this.alive();
    return [...new Set([...this.installed.values(), ...this.apps_].map((a) => a.name))];
  }

  async browsers(): Promise<BrowserInfo[]> {
    this.alive();
    const running = this.apps_.filter((a) => a.onUrl).map((a) => ({ appId: a.appId, name: a.name, running: true, isDefault: false }));
    running.sort((a, b) => Number(b.appId === this.frontmost) - Number(a.appId === this.frontmost));
    const rest = [...this.installed.values()].filter((a) => a.onUrl && !running.some((x) => x.appId === a.appId));
    return [...running, ...rest.map((a) => ({ appId: a.appId, name: a.name, running: false, isDefault: false }))];
  }

  async windows(): Promise<WindowInfo[]> {
    this.alive();
    const out: WindowInfo[] = [];
    for (const a of this.apps_) for (const w of a.windows) out.push(this.windowInfo(a, w));
    return out;
  }

  async snapshot(o: SnapshotOptions): Promise<Snapshot> {
    this.alive();
    await this.maybeHang(o.timeoutMs);
    const started = this.now();
    let app: FakeApp | undefined;
    let win: FakeWindow | undefined;
    if (o.window) {
      for (const a of this.apps_) {
        const w = a.windows.find((x) => x.id === o.window);
        if (w) {
          app = a;
          win = w;
        }
      }
    } else {
      const t = this.target();
      app = o.appId ? this.findApp(o.appId) : t.app;
      win = app ? (app.windows.find((w) => w.id === (o.appId ? this.focusedWindow : t.windowId)) ?? app.windows.find((w) => !w.minimized)) : undefined;
    }
    const id = `s${++this.snapshotCounter}`;
    const refs = new Map<string, string>();
    const elements: SnapshotElement[] = [];
    let truncated = false;
    let secureFocus = false;
    if (app && win) {
      const nodeRef = new Map<string, string>();
      const walk = (n: FakeNode, depth: number, inDialog: boolean, form?: string): void => {
        if (n.hidden) return;
        const isDialog = n.role === 'dialog';
        if (n !== win!.root) {
          if (elements.length >= o.maxElements) {
            truncated = true;
            return;
          }
          const ref = `e${elements.length + 1}`;
          refs.set(ref, n.id);
          nodeRef.set(n.id, ref);
          const focused = this.focusedNode === n.id && this.focusedWindow === win!.id;
          if (focused && n.secure) secureFocus = true;
          const el: SnapshotElement = {
            ref,
            role: n.role,
            nativeRole: `fake:${n.role}`,
            name: n.name ?? '',
            enabled: n.enabled ?? true,
            focused,
            secure: n.secure ?? n.role === 'securefield',
            actions: this.nativeActions(n),
            depth,
            ...(n.bounds ? { bounds: { ...n.bounds } } : {}),
            ...(n.value !== undefined && !(n.secure || n.role === 'securefield') ? { value: n.value } : {}),
            ...(n.checked !== undefined ? { checked: n.checked } : {}),
            ...(n.isDefault ? { isDefault: true } : {}),
            ...(inDialog ? { inDialog: true } : {}),
            ...(form ? { form } : {}),
            ...(n.options ? { options: [...n.options] } : {}),
            ...(n.min !== undefined ? { min: n.min } : {}),
            ...(n.max !== undefined ? { max: n.max } : {}),
            ...(n.valueText !== undefined ? { valueText: n.valueText } : {}),
            ...(!n.name ? { unnamed: true } : {}),
          };
          if (n.selectedOption !== undefined) el.value = n.selectedOption;
          const parentRef = n.parent ? nodeRef.get(n.parent.id) : undefined;
          if (parentRef) el.parent = parentRef;
          elements.push(el);
        }
        const myRef = nodeRef.get(n.id);
        const nextForm = n.role === 'form' && myRef ? myRef : form;
        for (const c of n.children) walk(c, n === win!.root ? 0 : depth + 1, inDialog || isDialog, nextForm);
      };
      walk(win.root, 0, false);
      this.snapshots.set(id, { windowId: win.id, appId: app.appId, refs });
      this.snapshotOrder.push(id);
      while (this.snapshotOrder.length > 16) this.snapshots.delete(this.snapshotOrder.shift()!);
    }
    return {
      id,
      takenAt: started,
      app: app ? this.appInfo(app) : null,
      window: app && win ? this.windowInfo(app, win) : null,
      elements,
      truncated,
      secureFocus,
      screenLocked: this.screenLocked,
      elapsedMs: this.now() - started,
    };
  }

  async screenshot(o: ScreenshotOptions): Promise<Frame> {
    this.alive();
    let region: Rect = this.displays[0]!.bounds;
    const masked: Rect[] = [];
    if (o.window) {
      const found = this.findWindow(o.window);
      if (found) region = found.win.bounds;
    }
    if (o.region) region = o.region;
    // Paint each visible node as a grey box so vision code has something to see.
    const scale = Math.min(1, o.maxEdge / Math.max(region.width, region.height));
    const w = Math.max(1, Math.round(region.width * scale));
    const h = Math.max(1, Math.round(region.height * scale));
    const rects = [];
    for (const a of this.apps_) {
      if (a.isOwn) continue; // never show Bungee's own windows
      for (const win of a.windows) {
        for (const n of walkNodes(win.root)) {
          if (!n.bounds || n.hidden || n === win.root) continue;
          const r = { x: (n.bounds.x - region.x) * scale, y: (n.bounds.y - region.y) * scale, width: n.bounds.width * scale, height: n.bounds.height * scale };
          const secure = n.secure || n.role === 'securefield';
          rects.push({ ...r, rgba: (secure ? [0, 0, 0, 255] : [...(n.paint ?? [200, 200, 200]), 255]) as [number, number, number, number] });
          if (secure) masked.push({ ...n.bounds });
        }
      }
    }
    return { png: paintPng(w, h, [255, 255, 255, 255], rects), width: w, height: h, region, pixelsPerPoint: scale, masked };
  }

  async act(a: DriverAction, o: ActOptions): Promise<ActionReceipt> {
    this.alive();
    const started = this.now();
    await this.maybeHang(o.timeoutMs);
    if (this.failNextWith) {
      const reason = this.failNextWith;
      this.failNextWith = null;
      return this.finish(a, o, { ok: false, delivered: 'none', reason, elapsedMs: 0 });
    }
    const r = this.perform(a, o);
    return this.finish(a, o, { ...r, elapsedMs: this.now() - started });
  }

  async readState(t: Target): Promise<ElementState | null> {
    this.alive();
    const found = this.resolve(t);
    if (!found || 'error' in found) return null;
    return this.stateOf(found.node, found.win.id);
  }

  async setState(t: Target, s: ElementState): Promise<ActionReceipt> {
    this.alive();
    const found = this.resolve(t);
    if (!found) return { ok: false, delivered: 'none', reason: 'target-gone', elapsedMs: 0 };
    if ('error' in found) return { ok: false, delivered: 'none', reason: found.error, elapsedMs: 0 };
    const { node, app, win } = found;
    if (node.secure || node.role === 'securefield') return { ok: false, delivered: 'none', reason: 'secure-field', elapsedMs: 0 };
    if (s.value !== undefined) {
      if (node.readOnlyToAccessibility) return { ok: false, delivered: 'none', reason: 'not-supported', detail: 'value is read-only to accessibility', elapsedMs: 0 };
      node.value = s.value;
    }
    if (s.checked !== undefined) setChecked(node, s.checked);
    if (s.selectedOption !== undefined) node.selectedOption = s.selectedOption;
    if (s.selection !== undefined) node.selection = { ...s.selection };
    this.quietEvents += 1;
    app.log.push(`set:${node.name ?? node.id}`);
    this.runBehaviour(app, win, node, node.onChange);
    this.recorded.push({ at: this.now(), action: { kind: 'setValue', target: t, value: s.value ?? '' }, mode: 'background', ok: true });
    return { ok: true, delivered: 'accessibility', elapsedMs: 0 };
  }

  async readClipboard(): Promise<ClipboardContents> {
    this.alive();
    return { ...(this.clipboard.text !== undefined ? { text: this.clipboard.text } : {}), otherTypes: [...this.clipboard.otherTypes], stamp: String(this.clipboard.stamp) };
  }

  async waitForQuiet(_o: { minMs: number; maxMs: number }): Promise<QuietResult> {
    this.alive();
    const events = this.quietEvents;
    this.quietEvents = 0;
    await new Promise((r) => setImmediate(r));
    return { settled: true, waitedMs: 0, events };
  }

  onUserInput(cb: (e: UserInputEvent) => void): () => void {
    this.inputListeners.add(cb);
    return () => this.inputListeners.delete(cb);
  }

  onTalkKey(cb: (e: TalkKeyEvent) => void): () => void {
    this.talkListeners.add(cb);
    return () => this.talkListeners.delete(cb);
  }

  async releaseAll(): Promise<void> {
    // Nothing is ever held in the fake; recorded so tests can see it happened.
    this.releaseCount += 1;
  }

  releaseCount = 0;

  async pointer(): Promise<Point> {
    this.alive();
    return { ...this.pointerAt };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.inputListeners.clear();
    this.talkListeners.clear();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  // ---- internals -------------------------------------------------------

  private alive(): void {
    if (this.crashed) throw new DriverError('died', 'The desktop helper stopped responding.');
  }

  private async maybeHang(timeoutMs: number): Promise<void> {
    if (this.hangNextMs <= 0) return;
    const ms = this.hangNextMs;
    this.hangNextMs = 0;
    if (ms >= timeoutMs) {
      await new Promise((r) => setTimeout(r, Math.min(timeoutMs, 50)));
      throw new DriverError('timeout', `The app did not answer within ${timeoutMs} ms.`);
    }
    await new Promise((r) => setTimeout(r, ms));
  }

  private finish(a: DriverAction, o: ActOptions, r: ActionReceipt): ActionReceipt {
    this.recorded.push({ at: this.now(), action: a, mode: o.mode, ok: r.ok, ...(r.reason ? { reason: r.reason } : {}) });
    if (r.ok) this.quietEvents += 1;
    return r;
  }

  private appInfo(a: FakeApp): AppInfo {
    return { name: a.name, appId: a.appId, ...(a.aliases ? { aliases: a.aliases } : {}), pid: a.pid, frontmost: this.frontmost === a.appId, isOwn: a.isOwn };
  }

  private windowInfo(a: FakeApp, w: FakeWindow): WindowInfo {
    return {
      id: w.id,
      app: this.appInfo(a),
      title: w.title,
      bounds: { ...w.bounds },
      focused: this.frontmost === a.appId && this.focusedWindow === w.id,
      minimized: w.minimized,
      fullScreen: w.fullScreen,
      isPrivate: w.isPrivate,
      isSystemPrompt: w.isSystemPrompt,
      documentEdited: w.dirty,
    };
  }

  /** Forgets every snapshot, as a restarted helper would. The desktop itself is unchanged. */
  forgetSnapshots(): void {
    this.snapshots.clear();
  }

  private bringToFront(app: FakeApp): void {
    const was = this.frontmost ? this.findApp(this.frontmost) : undefined;
    if (app.isOwn && was && !was.isOwn) this.beforeOwn = { appId: was.appId, windowId: this.focusedWindow, nodeId: this.focusedNode };
    this.frontmost = app.appId;
    // An app that comes back to the front keeps the window and field it had, as real apps do.
    const back = was?.isOwn && this.beforeOwn?.appId === app.appId ? this.beforeOwn : null;
    const w = (back && app.windows.find((x) => x.id === back.windowId && !x.minimized)) || app.windows.find((x) => !x.minimized);
    this.focusedWindow = w?.id ?? null;
    this.focusedNode = back && w?.id === back.windowId ? back.nodeId : null;
  }

  /**
   * The app an action without a target goes to, as the helper decides it: the app in front, or,
   * while Bungee's own window is in front (the person typing in its bar), the app they were using.
   */
  private target(): { app: FakeApp | undefined; windowId: string | null; nodeId: string | null } {
    const front = this.frontmost ? this.findApp(this.frontmost) : undefined;
    const prev = front?.isOwn && this.beforeOwn ? this.findApp(this.beforeOwn.appId) : undefined;
    if (prev && this.beforeOwn) return { app: prev, windowId: this.beforeOwn.windowId, nodeId: this.beforeOwn.nodeId };
    return { app: front, windowId: this.focusedWindow, nodeId: this.focusedNode };
  }

  private findWindow(id: string): { app: FakeApp; win: FakeWindow } | undefined {
    for (const app of this.apps_) {
      const win = app.windows.find((w) => w.id === id);
      if (win) return { app, win };
    }
    return undefined;
  }

  private resolve(t: Target): { app: FakeApp; win: FakeWindow; node: FakeNode } | { error: 'target-changed' } | undefined {
    const snap = this.snapshots.get(t.snapshotId);
    if (!snap) return undefined;
    const nodeId = snap.refs.get(t.ref);
    if (!nodeId) return undefined;
    const app = this.findApp(snap.appId);
    const win = app?.windows.find((w) => w.id === snap.windowId);
    if (!app || !win) return undefined;
    let node: FakeNode | undefined;
    for (const n of walkNodes(win.root)) if (n.id === nodeId) node = n;
    if (!node || node.hidden) return undefined;
    if (t.expect && (t.expect.role !== node.role || t.expect.name !== (node.name ?? ''))) return { error: 'target-changed' };
    return { app, win, node };
  }

  private stateOf(n: FakeNode, windowId: string): ElementState {
    const secure = n.secure || n.role === 'securefield';
    const s: ElementState = { enabled: n.enabled ?? true, focused: this.focusedNode === n.id && this.focusedWindow === windowId };
    if (n.value !== undefined && !secure) s.value = n.value;
    if (n.checked !== undefined) s.checked = n.checked;
    if (n.selectedOption !== undefined) s.selectedOption = n.selectedOption;
    if (n.selection) s.selection = { ...n.selection };
    return s;
  }

  private nativeActions(n: FakeNode): string[] {
    const out: string[] = [];
    if (n.onPress || ['button', 'link', 'menuitem', 'tab', 'listitem', 'checkbox', 'switch', 'radio'].includes(n.role)) out.push('press');
    if (TEXT_ROLES.has(n.role) && !n.readOnlyToAccessibility) out.push('set-value');
    return out;
  }

  private runBehaviour(app: FakeApp, win: FakeWindow, node: FakeNode, name?: string): void {
    if (!name) return;
    const b = app.behaviours[name];
    if (!b) throw new Error(`Fake app ${app.appId} has no behaviour ${name}`);
    b({ desk: this, app, window: win, node });
  }

  private moveIfDrive(o: ActOptions, node?: FakeNode): void {
    if (o.mode === 'drive' && node?.bounds) this.pointerAt = rectCenter(node.bounds);
  }

  private needsFocus(o: ActOptions, app: FakeApp): ActionReceipt | null {
    if (o.mode === 'background' && !app.backgroundCapable) {
      return { ok: false, delivered: 'none', reason: 'background-not-possible', detail: `${app.name} only accepts input when it is in front.`, elapsedMs: 0 };
    }
    if (o.mode === 'drive' && this.frontmost !== app.appId) this.bringToFront(app);
    return null;
  }

  private perform(a: DriverAction, o: ActOptions): Omit<ActionReceipt, 'elapsedMs'> {
    if (this.screenLocked) return { ok: false, delivered: 'none', reason: 'screen-locked', detail: 'The screen is locked.' };
    type Via = { error: Omit<ActionReceipt, 'elapsedMs'> } | { found: { app: FakeApp; win: FakeWindow; node: FakeNode } };
    const viaTarget = (t: Target): Via => {
      const found = this.resolve(t);
      if (!found) return { error: { ok: false, delivered: 'none', reason: 'target-gone' } };
      if ('error' in found) return { error: { ok: false, delivered: 'none', reason: 'target-changed' } };
      if (found.app.isOwn) return { error: { ok: false, delivered: 'none', reason: 'own-window' } };
      const focusProblem = this.needsFocus(o, found.app);
      if (focusProblem) return { error: focusProblem };
      return { found };
    };

    switch (a.kind) {
      case 'press': {
        const r = viaTarget(a.target);
        if ('error' in r) return r.error;
        const { app, win, node } = r.found;
        return this.pressNode(app, win, node, 'accessibility');
      }
      case 'click': {
        if (!a.target) {
          if (!a.point) return { ok: false, delivered: 'none', reason: 'not-supported', detail: 'click needs a target or a point' };
          const hit = this.hitTest(a.point);
          if (!hit) {
            if (o.mode === 'drive') this.pointerAt = { ...a.point };
            return { ok: true, delivered: o.mode === 'drive' ? 'event-global' : 'event-to-app', detail: 'nothing there' };
          }
          if (hit.app.isOwn) return { ok: false, delivered: 'none', reason: 'own-window' };
          if (a.appId && hit.app.appId !== a.appId) return { ok: false, delivered: 'none', reason: 'target-changed', detail: "another app's window is over that point" };
          const fp = this.needsFocus(o, hit.app);
          if (fp) return fp;
          if (o.mode === 'drive') this.pointerAt = { ...a.point };
          return this.pressNode(hit.app, hit.win, hit.node, o.mode === 'drive' ? 'event-global' : 'event-to-app');
        }
        const r = viaTarget(a.target);
        if ('error' in r) return r.error;
        const { app, win, node } = r.found;
        this.moveIfDrive(o, node);
        return this.pressNode(app, win, node, o.mode === 'drive' ? 'event-global' : 'event-to-app');
      }
      case 'setValue': {
        const r = viaTarget(a.target);
        if ('error' in r) return r.error;
        const { app, win, node } = r.found;
        if (node.secure || node.role === 'securefield') return { ok: false, delivered: 'none', reason: 'secure-field' };
        if (node.role === 'slider' || node.role === 'stepper') {
          // A slider takes a number and stays inside its range, as a real one does.
          const n = Number(a.value);
          if (a.value.trim() === '' || !Number.isFinite(n)) return { ok: false, delivered: 'none', reason: 'not-supported', detail: `${node.role} takes a number` };
          const v = Math.min(node.max ?? Infinity, Math.max(node.min ?? -Infinity, n));
          node.value = String(v);
          app.log.push(`set:${node.name ?? node.id}=${node.value}`);
          this.runBehaviour(app, win, node, node.onChange);
          return { ok: true, delivered: 'accessibility' };
        }
        if (!TEXT_ROLES.has(node.role)) return { ok: false, delivered: 'none', reason: 'not-supported', detail: `${node.role} has no text value` };
        if (node.readOnlyToAccessibility) return { ok: false, delivered: 'none', reason: 'not-supported', detail: 'value is read-only to accessibility' };
        node.value = a.value;
        node.selection = { start: a.value.length, end: a.value.length };
        // Like the helper: the field takes keyboard focus, so a key pressed next lands in it.
        this.focusedNode = node.id;
        this.focusedWindow = win.id;
        app.log.push(`set:${node.name ?? node.id}=${a.value}`);
        this.runBehaviour(app, win, node, node.onChange);
        return { ok: true, delivered: 'accessibility' };
      }
      case 'type': {
        let app: FakeApp | undefined;
        let win: FakeWindow | undefined;
        let node: FakeNode | undefined;
        if (a.target) {
          const r = viaTarget(a.target);
          if ('error' in r) return r.error;
          ({ app, win, node } = r.found);
          this.focusedNode = node.id;
          this.focusedWindow = win.id;
        } else {
          const t = this.target();
          app = t.app;
          win = app?.windows.find((w) => w.id === t.windowId);
          if (win) for (const n of walkNodes(win.root)) if (n.id === t.nodeId) node = n;
          if (app) {
            const fp = this.needsFocus(o, app);
            if (fp) return fp;
          }
        }
        if (!app || !win || !node) return { ok: false, delivered: 'none', reason: 'target-gone', detail: 'nothing has keyboard focus' };
        if (node.secure || node.role === 'securefield') return { ok: false, delivered: 'none', reason: 'secure-field' };
        if (!TEXT_ROLES.has(node.role)) return { ok: true, delivered: 'event-to-app', detail: 'keys went to a non-text element' };
        app.undo.push({ windowId: win.id, nodeId: node.id, before: node.value ?? '' });
        const cur = node.value ?? '';
        const sel = node.selection ?? { start: cur.length, end: cur.length };
        node.value = cur.slice(0, sel.start) + a.text + cur.slice(sel.end);
        const caret = sel.start + a.text.length;
        node.selection = { start: caret, end: caret };
        win.dirty = true;
        app.log.push(`type:${node.name ?? node.id}`);
        this.moveIfDrive(o, node);
        this.runBehaviour(app, win, node, node.onChange);
        return { ok: true, delivered: o.mode === 'drive' ? 'event-global' : 'event-to-app' };
      }
      case 'key': {
        const app = a.appId ? this.findApp(a.appId) : this.target().app;
        if (!app) return { ok: false, delivered: 'none', reason: 'target-gone', detail: 'no app to receive keys' };
        if (app.isOwn) return { ok: false, delivered: 'none', reason: 'own-window' };
        const fp = this.needsFocus(o, app);
        if (fp) return fp;
        return this.key(app, a.combo);
      }
      case 'drag': {
        // Only the real pointer can carry something.
        if (o.mode !== 'drive') return { ok: false, delivered: 'none', reason: 'background-not-possible', detail: 'A drag needs the real pointer.' };
        const from = viaTarget(a.target);
        if ('error' in from) return from.error;
        const to = viaTarget(a.onto);
        if ('error' in to) return to.error;
        if (from.found.app !== to.found.app) return { ok: false, delivered: 'none', reason: 'not-supported', detail: 'Both ends of a drag must be in the same app.' };
        this.moveIfDrive(o, to.found.node);
        // An app that takes no drags ignores one, as a real app does.
        const b = from.found.app.behaviours['drag'];
        if (b) b({ desk: this, app: from.found.app, window: from.found.win, node: from.found.node, onto: to.found.node, ...(a.edge ? { edge: a.edge } : {}) });
        return { ok: true, delivered: 'event-global' };
      }
      case 'scroll': {
        const app = a.target ? this.resolve(a.target) : undefined;
        const t = this.target();
        const win = app && !('error' in app) ? app.win : t.app?.windows.find((w) => w.id === t.windowId);
        if (!win) return { ok: false, delivered: 'none', reason: 'target-gone' };
        const d = a.amount * 40;
        if (a.direction === 'down') win.scroll.y += d;
        if (a.direction === 'up') win.scroll.y = Math.max(0, win.scroll.y - d);
        if (a.direction === 'right') win.scroll.x += d;
        if (a.direction === 'left') win.scroll.x = Math.max(0, win.scroll.x - d);
        // A list that draws only the rows on screen draws the next ones.
        const owner = this.findWindow(win.id)?.app;
        if (owner?.behaviours[`scroll:${a.direction}`]) this.runBehaviour(owner, win, win.root, `scroll:${a.direction}`);
        return { ok: true, delivered: 'event-to-app' };
      }
      case 'focus': {
        const r = viaTarget(a.target);
        if ('error' in r) return r.error;
        this.focusedNode = r.found.node.id;
        this.focusedWindow = r.found.win.id;
        return { ok: true, delivered: 'accessibility' };
      }
      case 'setChecked': {
        const r = viaTarget(a.target);
        if ('error' in r) return r.error;
        const { app, win, node } = r.found;
        if (!CHECKABLE.has(node.role)) return { ok: false, delivered: 'none', reason: 'not-supported', detail: `${node.role} can't be checked` };
        if (node.checked === a.checked) return { ok: true, delivered: 'none', detail: 'already in that state' };
        setChecked(node, a.checked);
        app.log.push(`toggle:${node.name ?? node.id}=${a.checked ? 'on' : 'off'}`);
        this.runBehaviour(app, win, node, node.onChange);
        return { ok: true, delivered: 'accessibility' };
      }
      case 'select': {
        const r = viaTarget(a.target);
        if ('error' in r) return r.error;
        const { app, win, node } = r.found;
        if (!node.options?.includes(a.option)) return { ok: false, delivered: 'none', reason: 'not-supported', detail: `no option "${a.option}"` };
        node.selectedOption = a.option;
        app.log.push(`select:${node.name ?? node.id}=${a.option}`);
        this.runBehaviour(app, win, node, node.onChange);
        return { ok: true, delivered: 'accessibility' };
      }
      case 'openApp': {
        const lower = a.name.toLowerCase();
        const running = this.apps_.find((x) => x.name.toLowerCase() === lower || x.appId.toLowerCase() === lower);
        if (running) {
          if (running.isOwn) return { ok: false, delivered: 'none', reason: 'own-window' };
          const created: string[] = [];
          if (running.windows.length === 0) {
            for (const spec of running.launchWindows) {
              const w = buildWindow(spec, running.windows.length);
              running.windows.push(w);
              created.push(w.id);
            }
          }
          this.bringToFront(running);
          return { ok: true, delivered: 'system', created: { windows: created } };
        }
        const spec = [...this.installed.values()].find((x) => x.name.toLowerCase() === lower || x.appId.toLowerCase() === lower);
        if (!spec) return { ok: false, delivered: 'none', reason: 'target-gone', detail: `no app called ${a.name}` };
        const app = this.launch({ ...spec, windows: spec.launchWindows ?? spec.windows ?? [] });
        return { ok: true, delivered: 'system', created: { apps: [app.appId], windows: app.windows.map((w) => w.id) } };
      }
      case 'openUrl': {
        let app = this.findApp(a.appId);
        const created: string[] = [];
        if (!app) {
          const spec = [...this.installed.values()].find((x) => x.appId === a.appId);
          if (!spec) return { ok: false, delivered: 'none', reason: 'target-gone' };
          app = this.launch({ ...spec, windows: spec.launchWindows ?? spec.windows ?? [] });
          created.push(app.appId);
        }
        if (!app.onUrl) return { ok: false, delivered: 'none', reason: 'not-supported', detail: `${app.name} does not open web addresses` };
        this.bringToFront(app);
        app.log.push(`url:${a.url}`);
        app.onUrl({ desk: this, app }, a.url);
        return { ok: true, delivered: 'system', ...(created.length ? { created: { apps: created } } : {}) };
      }
      case 'openPath': {
        let finder = this.findApp('com.apple.finder');
        if (!finder) finder = this.launch({ appId: 'com.apple.finder', name: 'Finder' });
        const w = buildWindow({ title: a.path.split('/').filter(Boolean).pop() ?? a.path, root: [] }, finder.windows.length);
        finder.windows.push(w);
        this.bringToFront(finder);
        this.focusedWindow = w.id;
        finder.log.push(`open:${a.path}`);
        return { ok: true, delivered: 'system', created: { windows: [w.id] } };
      }
      case 'activateApp': {
        const app = this.findApp(a.appId);
        if (!app) return { ok: false, delivered: 'none', reason: 'target-gone' };
        if (app.isOwn) return { ok: false, delivered: 'none', reason: 'own-window' };
        this.bringToFront(app);
        return { ok: true, delivered: 'system' };
      }
      case 'closeWindow': {
        const found = this.findWindow(a.window);
        if (!found) return { ok: false, delivered: 'none', reason: 'target-gone' };
        if (found.app.isOwn) return { ok: false, delivered: 'none', reason: 'own-window' };
        found.app.windows = found.app.windows.filter((w) => w.id !== a.window);
        found.app.log.push(`close:${found.win.title}`);
        if (this.focusedWindow === a.window) this.bringToFront(found.app);
        return { ok: true, delivered: 'accessibility' };
      }
      case 'quitApp': {
        const app = this.findApp(a.appId);
        if (!app) return { ok: false, delivered: 'none', reason: 'target-gone' };
        if (app.isOwn) return { ok: false, delivered: 'none', reason: 'own-window' };
        this.apps_.splice(this.apps_.indexOf(app), 1);
        if (this.frontmost === app.appId) {
          const next = this.apps_.find((x) => !x.isOwn);
          if (next) this.bringToFront(next);
          else this.frontmost = null;
        }
        return { ok: true, delivered: 'system' };
      }
      case 'moveWindow': {
        const found = this.findWindow(a.window);
        if (!found) return { ok: false, delivered: 'none', reason: 'target-gone' };
        if (found.app.isOwn) return { ok: false, delivered: 'none', reason: 'own-window' };
        const dx = a.bounds.x - found.win.bounds.x;
        const dy = a.bounds.y - found.win.bounds.y;
        found.win.bounds = { ...a.bounds };
        for (const n of walkNodes(found.win.root)) if (n.bounds) n.bounds = { ...n.bounds, x: n.bounds.x + dx, y: n.bounds.y + dy };
        return { ok: true, delivered: 'accessibility' };
      }
      case 'restoreWindow': {
        const found = this.findWindow(a.window);
        if (!found) return { ok: false, delivered: 'none', reason: 'target-gone' };
        if (found.app.isOwn) return { ok: false, delivered: 'none', reason: 'own-window' };
        const w = found.win;
        if (w.fullScreen && !a.fullScreen) this.setFullScreen(w, false);
        w.minimized = a.minimized;
        if (!a.fullScreen) this.placeWindow(w, a.bounds);
        else if (!w.fullScreen) this.setFullScreen(w, true);
        return { ok: true, delivered: 'accessibility' };
      }
      case 'setClipboard': {
        this.clipboard = { text: a.text, otherTypes: [], stamp: this.clipboard.stamp + 1 };
        return { ok: true, delivered: 'system' };
      }
    }
  }

  private pressNode(app: FakeApp, win: FakeWindow, node: FakeNode, delivered: ActionReceipt['delivered']): Omit<ActionReceipt, 'elapsedMs'> {
    if (node.enabled === false) return { ok: false, delivered: 'none', reason: 'not-supported', detail: 'the control is disabled' };
    if (CHECKABLE.has(node.role)) {
      setChecked(node, node.role === 'radio' ? true : node.checked !== true);
      app.log.push(`toggle:${node.name ?? node.id}=${node.checked ? 'on' : 'off'}`);
      this.runBehaviour(app, win, node, node.onChange);
    } else if (TEXT_ROLES.has(node.role)) {
      this.focusedNode = node.id;
      this.focusedWindow = win.id;
      if (!node.selection) node.selection = { start: (node.value ?? '').length, end: (node.value ?? '').length };
    } else {
      app.log.push(`press:${node.name ?? node.id}`);
    }
    this.runBehaviour(app, win, node, node.onPress);
    return { ok: true, delivered };
  }

  /** The whole screen of the fake desktop, for full-screen windows. */
  static readonly SCREEN: Rect = { x: 0, y: 0, width: 1512, height: 982 };

  private placeWindow(w: FakeWindow, b: Rect): void {
    const dx = b.x - w.bounds.x;
    const dy = b.y - w.bounds.y;
    w.bounds = { ...b };
    for (const n of walkNodes(w.root)) if (n.bounds) n.bounds = { ...n.bounds, x: n.bounds.x + dx, y: n.bounds.y + dy };
  }

  private setFullScreen(w: FakeWindow, on: boolean): void {
    if (on === w.fullScreen) return;
    if (on) {
      w.normalBounds = { ...w.bounds };
      this.placeWindow(w, FakeDesktop.SCREEN);
    } else if (w.normalBounds) {
      this.placeWindow(w, w.normalBounds);
    }
    w.fullScreen = on;
  }

  private key(app: FakeApp, combo: string): Omit<ActionReceipt, 'elapsedMs'> {
    const c = combo.toLowerCase().replace(/\s+/g, '');
    app.log.push(`key:${c}`);
    const t = this.target();
    const at = t.app === app ? t : { windowId: this.focusedWindow, nodeId: this.focusedNode };
    const win = app.windows.find((w) => w.id === at.windowId) ?? app.windows[0];
    const focused = win ? [...walkNodes(win.root)].find((n) => n.id === at.nodeId) : undefined;
    // An app's own shortcut (a browser's Cmd+T, Enter in its address bar) runs first, with what has focus.
    const own = app.behaviours[`key:${c === 'return' ? 'enter' : c}`];
    if (win && own) {
      own({ desk: this, app, window: win, node: focused ?? win.root });
      this.quietEvents += 1;
      return { ok: true, delivered: 'event-to-app' };
    }
    if (c === 'cmd+z' || c === 'ctrl+z') {
      const last = app.undo.pop();
      if (last) {
        const w = app.windows.find((x) => x.id === last.windowId);
        const n = w ? [...walkNodes(w.root)].find((x) => x.id === last.nodeId) : undefined;
        if (n) n.value = last.before;
      }
    } else if ((c === 'cmd+c' || c === 'ctrl+c') && focused?.value !== undefined && !focused.secure) {
      this.clipboard = { text: focused.value, otherTypes: [], stamp: this.clipboard.stamp + 1 };
    } else if ((c === 'cmd+v' || c === 'ctrl+v') && focused && TEXT_ROLES.has(focused.role) && win) {
      if (focused.secure || focused.role === 'securefield') return { ok: false, delivered: 'none', reason: 'secure-field' };
      app.undo.push({ windowId: win.id, nodeId: focused.id, before: focused.value ?? '' });
      focused.value = (focused.value ?? '') + (this.clipboard.text ?? '');
    } else if (c === 'cmd+m' && win) {
      win.minimized = true;
    } else if ((c === 'ctrl+cmd+f' || c === 'cmd+ctrl+f') && win) {
      this.setFullScreen(win, !win.fullScreen);
    } else if ((c === 'cmd+w' || c === 'ctrl+w') && win) {
      app.windows = app.windows.filter((w) => w !== win);
      this.bringToFront(app);
    } else if ((c === 'cmd+n' || c === 'ctrl+n') && app.launchWindows[0]) {
      const w = buildWindow(app.launchWindows[0], app.windows.length);
      app.windows.push(w);
      this.focusedWindow = w.id;
      return { ok: true, delivered: 'event-to-app', created: { windows: [w.id] } };
    } else if (c === 'return' || c === 'enter') {
      const def = win ? [...walkNodes(win.root)].find((n) => n.isDefault && !n.hidden) : undefined;
      if (def && win) return this.pressNode(app, win, def, 'event-to-app');
    } else if (c === 'tab' && win) {
      const focusable = [...walkNodes(win.root)].filter((n) => !n.hidden && TEXT_ROLES.has(n.role));
      const i = focusable.findIndex((n) => n.id === this.focusedNode);
      const next = focusable[(i + 1) % Math.max(1, focusable.length)];
      if (next) this.focusedNode = next.id;
    }
    return { ok: true, delivered: 'event-to-app' };
  }

  private hitTest(p: Point): { app: FakeApp; win: FakeWindow; node: FakeNode } | undefined {
    // Frontmost app first, then others, deepest node wins.
    const order = [...this.apps_].sort((a, b) => (a.appId === this.frontmost ? -1 : b.appId === this.frontmost ? 1 : 0));
    for (const app of order) {
      for (const win of app.windows) {
        if (win.minimized) continue;
        let best: FakeNode | undefined;
        for (const n of walkNodes(win.root)) {
          if (n === win.root || n.hidden || !n.bounds) continue;
          const b = n.bounds;
          if (p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height) best = n;
        }
        if (best) return { app, win, node: best };
      }
    }
    return undefined;
  }
}
