// Bungee's windows: the bar, the overlay (one per display), the approval
// prompt and Settings. Every window is sandboxed, isolated, loads only Bungee's own pages
// (bungee://app/), and can't navigate or open new windows.

import { app, BrowserWindow, screen, session, type Display, type WebContents } from 'electron';
import { APPROVE, BAR, LIMITS, OVERLAY, SETTINGS, type ApprovalKey, type ApprovalPicture, type ApprovalView, type BarLayout, type BarView, type OverlayMark, type TalkAction } from '../shared/ipc';
import { anchorIn, barBounds, type Anchor } from './bar-place';
import type { SettingsView } from '../shared/models';
import { CSP, ORIGIN, pageUrl, PRACTICE_CSP } from './page-path';
import { servePages } from './pages';
import { preload } from './paths';

let hardened = false;

/**
 * Whether a page may use the microphone right now. Main answers yes only for the
 * bar's own page, and only between the person starting to hold the talk key and
 * letting go.
 */
export type MicrophoneGate = (wc: WebContents | null, url: string) => boolean;

/**
 * Applies to every window and to the default session, once. Call registerScheme() before the app is ready.
 * `practice` is the one page outside Bungee's own that may load, and only the Playground's process passes it.
 */
export function hardenSessions(mayListen: MicrophoneGate = () => false, practice: string | null = null): void {
  if (hardened) return;
  hardened = true;
  const s = session.defaultSession;
  servePages(s);
  // Every permission is refused, except audio (never video) for the page main is letting listen.
  s.setPermissionRequestHandler((wc, perm, cb, details) => {
    const types = 'mediaTypes' in details ? details.mediaTypes : undefined;
    const audioOnly = perm === 'media' && Array.isArray(types) && types.length > 0 && types.every((t) => t === 'audio');
    cb(audioOnly && mayListen(wc, details.requestingUrl ?? ''));
  });
  s.setPermissionCheckHandler((wc, perm, origin, details) => perm === 'media' && details.mediaType === 'audio' && mayListen(wc, details.requestingUrl ?? origin));
  s.webRequest.onHeadersReceived((d, cb) => cb({ responseHeaders: { ...d.responseHeaders, 'Content-Security-Policy': [practice && d.url.startsWith(practice) ? PRACTICE_CSP : CSP] } }));
  // Only Bungee's own pages may load: no file://, no network.
  s.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !(d.url.startsWith(`${ORIGIN}/`) || d.url.startsWith('devtools://') || (practice !== null && d.url.startsWith(practice))) }));
}

export function lockDown(wc: WebContents): void {
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('will-redirect', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-attach-webview', (e) => e.preventDefault());
}

export function secure(name: string) {
  return {
    preload: preload(name),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: false,
    devTools: process.env.BUNGEE_DEVTOOLS === '1',
    backgroundThrottling: false,
  } as const;
}

// ---------------------------------------------------------------------------
// The bar: a small pill at the bottom centre of the screen that opens into a panel.

export class Bar {
  readonly win: BrowserWindow;
  /** Settles when the bar's page has loaded and it can be shown. */
  readonly loaded: Promise<void>;
  private view: BarView | null = null;
  /** What the page last said about itself. */
  private layout: BarLayout = { width: LIMITS.widthMin, height: LIMITS.heightMin, panel: false, resting: true };
  private anchor: Anchor | null = null;
  shownAt = 0;
  /** When the person last pressed a key or a mouse button in the bar. */
  usedAt = 0;
  /** The person's choice: keep the pill on screen when it has nothing to show. */
  keepPill = true;

  constructor() {
    this.win = new BrowserWindow({
      width: LIMITS.widthMin,
      height: LIMITS.heightMin,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // The pill draws its own border and shadow. A system shadow or rounded frame here would
      // outline the whole transparent window and show as a second border around it.
      hasShadow: false,
      roundedCorners: false,
      alwaysOnTop: true,
      // A non-activating panel on macOS: typing here does not make Bungee the active app.
      type: process.platform === 'darwin' ? 'panel' : 'toolbar',
      title: 'Bungee',
      backgroundColor: '#00000000',
      // A click on the pill while another app has the keyboard does what it says (Stop, or open to type), not only focus it.
      acceptFirstMouse: true,
      // Holding the talk key in another app starts the microphone with no click in this page.
      webPreferences: { ...secure('bar'), autoplayPolicy: 'no-user-gesture-required' },
    });
    this.win.setAlwaysOnTop(true, 'floating');
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.win.setContentProtection(true);
    lockDown(this.win.webContents);
    // Only when it happened is kept, never which key: while the person is typing here the keyboard stays theirs.
    this.win.webContents.on('input-event', (_e, input) => {
      if (input.type === 'keyDown' || input.type === 'rawKeyDown' || input.type === 'char' || input.type === 'mouseDown') this.usedAt = Date.now();
    });
    this.loaded = this.win.loadURL(pageUrl('bar'));
    // A display that changed or went away takes the pill's place with it.
    const moved = () => {
      const a = this.anchor;
      if (!a) return;
      const d = screen.getAllDisplays().find((x) => x.id === a.display);
      this.anchor = d ? anchorIn(d.id, d.workArea) : null;
      this.place();
    };
    screen.on('display-metrics-changed', moved);
    screen.on('display-removed', moved);
  }

  get visible(): boolean {
    return this.win.isVisible();
  }

  /** Showing the panel rather than the pill. */
  get panel(): boolean {
    return this.layout.panel;
  }

  /** Shows the bar. Only `focus` takes the keyboard, for typing; otherwise the app the person is in keeps it. */
  async show(focus: boolean): Promise<void> {
    await this.loaded;
    if (!this.win.isVisible()) {
      this.anchorAtPointer();
      this.place();
    }
    if (focus) {
      this.win.show();
      this.win.focus();
      this.win.webContents.send(BAR.focus);
    } else if (!this.win.isVisible()) {
      this.win.showInactive();
    }
    this.shownAt = Date.now();
  }

  hide(): void {
    if (this.win.isVisible()) this.win.hide();
  }

  /** Gives the keyboard back to the app the person was in, and keeps the pill on screen when it should stay. */
  letGo(): void {
    const stays = this.keepPill || !this.layout.resting || Boolean(this.view?.busy);
    if (!this.win.isVisible()) return;
    if (!this.win.isFocused()) {
      if (!stays) this.win.hide();
      return;
    }
    this.win.hide();
    if (stays) this.win.showInactive();
  }

  /** The bar's window has the keyboard. */
  get focused(): boolean {
    return this.win.isVisible() && this.win.isFocused();
  }

  /**
   * Gives the keyboard back to the app the person was in and leaves the bar on screen, for when Bungee is about to
   * work in that app. A window that is put away hands the keyboard to the app behind it; it comes back without it.
   */
  release(): void {
    if (!this.focused) return;
    this.win.hide();
    this.win.showInactive();
  }

  update(v: BarView): void {
    this.view = v;
    void this.loaded.then(() => this.win.webContents.send(BAR.view, v));
  }

  /** The talk key, held in any app: start, send or drop. */
  talk(action: TalkAction): void {
    void this.loaded.then(() => this.win.webContents.send(BAR.talk, action));
  }

  /** The page measured itself. The window follows it exactly, standing on the anchor. */
  setLayout(l: BarLayout): void {
    const woke = this.layout.resting && !l.resting;
    this.layout = l;
    // Something to show after resting: it appears on the display the person is using.
    if (woke && this.win.isVisible()) this.anchorAtPointer();
    this.place();
    if (l.resting && !this.keepPill && !this.view?.busy && this.win.isVisible() && !this.win.isFocused()) this.win.hide();
  }

  private anchorAtPointer(): void {
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    this.anchor = anchorIn(d.id, d.workArea);
  }

  private place(): void {
    if (!this.anchor) this.anchorAtPointer();
    const a = this.anchor!;
    const d = screen.getAllDisplays().find((x) => x.id === a.display) ?? screen.getPrimaryDisplay();
    const r = barBounds(a, this.layout, d.workArea);
    const b = this.win.getBounds();
    if (b.x !== r.x || b.y !== r.y || b.width !== r.width || b.height !== r.height) this.win.setBounds(r);
  }
}

// ---------------------------------------------------------------------------
// The overlay: transparent, click-through, one window per display. It shows one thing,
// Bungee's own pointer, and only while Bungee is clicking or typing somewhere.

/** How long the pointer stays where it last acted, how long a preview's words do, and the page's own fade. */
const POINTER_STAYS_MS = 1200;
const NOTE_STAYS_MS = 4000;
const FADE_MS = 240;

export class Overlays {
  private readonly wins = new Map<number, { win: BrowserWindow; display: Display; loaded: Promise<void> }>();
  private hideTimer: NodeJS.Timeout | null = null;

  constructor() {
    for (const d of screen.getAllDisplays()) this.add(d);
    screen.on('display-added', (_e, d) => this.add(d));
    screen.on('display-removed', (_e, d) => this.remove(d.id));
    screen.on('display-metrics-changed', (_e, d) => {
      const w = this.wins.get(d.id);
      if (w) {
        w.display = d;
        w.win.setBounds(d.bounds);
      }
    });
  }

  private add(d: Display): void {
    if (this.wins.has(d.id)) return;
    const win = new BrowserWindow({
      ...d.bounds,
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      // Nothing of the system's own frame: no shadow and no rounded outline around the screen.
      hasShadow: false,
      roundedCorners: false,
      enableLargerThanScreen: true,
      type: process.platform === 'darwin' ? 'panel' : 'toolbar',
      backgroundColor: '#00000000',
      webPreferences: secure('overlay'),
    });
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setContentProtection(true);
    lockDown(win.webContents);
    this.wins.set(d.id, { win, display: d, loaded: win.loadURL(pageUrl('overlay')) });
  }

  private remove(id: number): void {
    const w = this.wins.get(id);
    if (!w) return;
    this.wins.delete(id);
    if (!w.win.isDestroyed()) w.win.destroy();
  }

  /** Moves Bungee's pointer to a spot given in global screen points. It fades by itself soon after. */
  point(m: { rect: { x: number; y: number; width: number; height: number } | null; point: { x: number; y: number } | null; note: string | null }): void {
    const at = m.point ?? (m.rect ? { x: m.rect.x + m.rect.width / 2, y: m.rect.y + m.rect.height / 2 } : null);
    if (!at) return;
    const target = screen.getDisplayNearestPoint({ x: Math.round(at.x), y: Math.round(at.y) });
    for (const [id, w] of this.wins) {
      if (id !== target.id) {
        if (w.win.isVisible()) w.win.webContents.send(OVERLAY.clear);
        continue;
      }
      const o = w.display.bounds;
      const local: OverlayMark = { x: at.x - o.x, y: at.y - o.y, note: m.note };
      void w.loaded.then(() => {
        if (w.win.isDestroyed()) return;
        if (!w.win.isVisible()) w.win.showInactive();
        w.win.webContents.send(OVERLAY.mark, local);
      });
    }
    this.clear(m.note ? NOTE_STAYS_MS : POINTER_STAYS_MS);
  }

  /** Fades the pointer out, now or after a moment, then takes the windows away. */
  clear(afterMs = 0): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    const each = (f: (w: BrowserWindow) => void) => {
      for (const w of this.wins.values()) if (!w.win.isDestroyed()) f(w.win);
    };
    this.hideTimer = setTimeout(() => {
      each((w) => w.webContents.send(OVERLAY.clear));
      this.hideTimer = setTimeout(() => {
        this.hideTimer = null;
        each((w) => w.hide());
      }, FADE_MS);
    }, afterMs);
  }

  windowIds(): number[] {
    return [...this.wins.values()].map((w) => w.win.webContents.id);
  }

  destroy(): void {
    for (const id of [...this.wins.keys()]) this.remove(id);
  }
}

// ---------------------------------------------------------------------------
// The approval prompt

export const APPROVAL_SIZE = { width: 400, height: 388 } as const;

export class ApprovalWindow {
  readonly win: BrowserWindow;
  /** When the person could first see it. Until then no yes counts. */
  shownAt = Number.POSITIVE_INFINITY;

  constructor(
    readonly view: ApprovalView,
    near: { x: number; y: number; width: number; height: number } | null,
  ) {
    const { x, y } = placeNear(near, APPROVAL_SIZE);
    this.win = new BrowserWindow({
      x,
      y,
      ...APPROVAL_SIZE,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // The panel draws its own border and shadow. A system shadow or rounded frame here would
      // outline the whole transparent window and show as a second border around the panel.
      hasShadow: false,
      roundedCorners: false,
      title: 'Bungee needs your answer',
      backgroundColor: '#00000000',
      webPreferences: secure('approve'),
    });
    this.win.setAlwaysOnTop(true, 'pop-up-menu');
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.win.setContentProtection(true);
    lockDown(this.win.webContents);
    this.ready = this.win.loadURL(pageUrl('approve')).then(() => {
      if (this.win.isDestroyed()) return;
      this.win.webContents.send(APPROVE.show, view);
      this.win.show();
      this.win.focus();
      this.shownAt = Date.now();
      // The prompt is answered from the keyboard, so it has to have it. macOS may leave it with the app in front.
      if (process.platform === 'darwin') {
        setTimeout(() => {
          if (this.win.isDestroyed() || this.win.isFocused()) return;
          app.focus({ steal: true });
          this.win.focus();
        }, 120);
      }
    });
  }

  private readonly ready: Promise<void>;

  /** The picture comes after the prompt is up. Its space is kept from the start, so nothing moves under the pointer. */
  showPicture(p: ApprovalPicture): void {
    void this.ready.then(() => {
      if (!this.win.isDestroyed()) this.win.webContents.send(APPROVE.picture, p);
    });
  }

  /** Shows something about how to answer, such as why a spoken yes did not count. */
  note(k: ApprovalKey): void {
    void this.ready.then(() => {
      if (!this.win.isDestroyed()) this.win.webContents.send(APPROVE.note, k);
    });
  }

  close(): void {
    if (!this.win.isDestroyed()) this.win.destroy();
  }
}

/** Beside the target if there is room, otherwise centred on the display. */
export function placeNear(
  near: { x: number; y: number; width: number; height: number } | null,
  size: { width: number; height: number },
): { x: number; y: number } {
  const d = near ? screen.getDisplayNearestPoint({ x: Math.round(near.x), y: Math.round(near.y) }) : screen.getPrimaryDisplay();
  const wa = d.workArea;
  const gap = 16;
  const clampX = (x: number) => Math.round(Math.min(wa.x + wa.width - size.width - 8, Math.max(wa.x + 8, x)));
  const clampY = (y: number) => Math.round(Math.min(wa.y + wa.height - size.height - 8, Math.max(wa.y + 8, y)));
  if (!near) return { x: clampX(wa.x + (wa.width - size.width) / 2), y: clampY(wa.y + (wa.height - size.height) / 3) };
  if (near.x + near.width + gap + size.width <= wa.x + wa.width) return { x: clampX(near.x + near.width + gap), y: clampY(near.y + near.height / 2 - size.height / 2) };
  if (near.x - gap - size.width >= wa.x) return { x: clampX(near.x - gap - size.width), y: clampY(near.y + near.height / 2 - size.height / 2) };
  if (near.y + near.height + gap + size.height <= wa.y + wa.height) return { x: clampX(near.x + near.width / 2 - size.width / 2), y: clampY(near.y + near.height + gap) };
  return { x: clampX(near.x + near.width / 2 - size.width / 2), y: clampY(near.y - gap - size.height) };
}

// ---------------------------------------------------------------------------
// Settings: an ordinary window, opened from the bar or the menu-bar icon.

/** A normal app window for one of Bungee's own pages, locked down like the rest. */
class PageWindow {
  readonly win: BrowserWindow;
  readonly loaded: Promise<void>;

  constructor(page: 'settings' | 'onboarding' | 'report', o: { title: string; width: number; height: number; minWidth: number; minHeight: number }) {
    const mac = process.platform === 'darwin';
    this.win = new BrowserWindow({
      ...o,
      show: false,
      ...(mac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } } : { autoHideMenuBar: true }),
      backgroundColor: '#07090c',
      webPreferences: secure(page),
    });
    lockDown(this.win.webContents);
    this.loaded = this.win.loadURL(pageUrl(page));
    void this.loaded.then(() => {
      if (!this.win.isDestroyed()) this.win.show();
    });
  }

  get alive(): boolean {
    return !this.win.isDestroyed();
  }

  focus(): void {
    if (!this.alive) return;
    if (this.win.isMinimized()) this.win.restore();
    this.win.show();
    this.win.focus();
  }

  send(channel: string, v: unknown): void {
    void this.loaded.then(() => {
      if (this.alive) this.win.webContents.send(channel, v);
    });
  }

  /** Only the window's own top frame counts. */
  owns(sender: WebContents, frame: unknown): boolean {
    return this.alive && sender === this.win.webContents && frame === this.win.webContents.mainFrame;
  }
}

export class SettingsWindow extends PageWindow {
  constructor() {
    super('settings', { title: 'Bungee Settings', width: 880, height: 640, minWidth: 720, minHeight: 520 });
  }

  push(v: SettingsView): void {
    this.send(SETTINGS.changed, v);
  }
}

/** "Report a bad run": everything the file would hold, then Save. Nothing is sent anywhere. */
export class ReportWindow extends PageWindow {
  constructor() {
    super('report', { title: 'Report a bad run', width: 760, height: 640, minWidth: 600, minHeight: 520 });
  }
}

/** The set-up guide: the two switches, a brain, the voice, four practice jobs, and what to remember. */
export class OnboardingWindow extends PageWindow {
  constructor() {
    super('onboarding', { title: 'Set up Bungee', width: 780, height: 680, minWidth: 640, minHeight: 560 });
  }
}
