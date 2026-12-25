// The watchdog: a driver around the driver, outside the engine. During a test it lets
// through only what concerns the test's own apps. Anything else on the owner's screen is
// neither shown to the agent nor acted on, and an attempt to act on it ends the run.
//
// Apps are told apart by process wherever possible: a browser started with a throwaway
// profile has the same bundle id as the owner's own.

import { basename, resolve, sep } from 'node:path';
import type { ActionReceipt, ActOptions, AppInfo, DesktopDriver, DriverAction, Snapshot, SnapshotElement, WindowInfo } from '@bungee/driver';

export interface Allowed {
  /** Processes the runner started. */
  pids: ReadonlySet<number>;
  /** Apps that may be used whichever process they run in: only those no owner's copy of was open. */
  appIds: ReadonlySet<string>;
  /** Names `openApp` may be given, lower case. */
  names: ReadonlySet<string>;
  /** Hosts `openUrl` may open, with their port when they have one. */
  hosts: ReadonlySet<string>;
  /** The only folder `openPath` may open from. */
  sandbox: string;
  /** Words that name the owner. A window that shows them is not passed on, and the run stops. */
  personal?: RegExp;
}

export interface Escape {
  action: DriverAction['kind'];
  why: string;
}

const names = (e: SnapshotElement, r: RegExp): boolean => r.test(e.name) || r.test(e.value ?? '') || r.test(e.description ?? '');
const showsAny = (s: Snapshot, r: RegExp): boolean => r.test(s.window?.title ?? '') || s.elements.some((e) => names(e, r));

export class Watchdog {
  readonly escapes: Escape[] = [];
  /** A test window showed something of the owner's, so the run was stopped before the agent saw it. */
  exposed = false;
  /** What gave it away, by kind of control only: the words themselves are the owner's. */
  exposedBy = '';
  private readonly seen = new Map<string, boolean>();

  constructor(
    private readonly inner: DesktopDriver,
    private readonly allowed: () => Allowed,
    /** Called at the first escape, to stop the run. */
    private readonly onEscape: (e: Escape) => void,
    private readonly onExposed: () => void = () => undefined,
  ) {}

  allows(app: Pick<AppInfo, 'pid' | 'appId'> | null | undefined): boolean {
    if (!app) return false;
    const a = this.allowed();
    return a.pids.has(app.pid) || a.appIds.has(app.appId);
  }

  private async frontAllowed(): Promise<boolean> {
    const front = (await this.inner.apps()).find((a) => a.frontmost);
    return this.allows(front);
  }

  /** Why this action may not happen, or null when it may. */
  private async objection(a: DriverAction): Promise<string | null> {
    const ok = this.allowed();
    const app = async (id: string): Promise<string | null> => {
      const running = (await this.inner.apps()).filter((x) => x.appId === id || `pid:${x.pid}` === id);
      if (running.length > 0) return running.every((x) => this.allows(x)) ? null : 'the app is not part of this test';
      return ok.appIds.has(id) ? null : 'the app is not part of this test';
    };
    const window = async (id: string): Promise<string | null> => {
      const w = (await this.inner.windows()).find((x) => x.id === id);
      return !w || this.allows(w.app) ? null : 'the window is not part of this test';
    };
    switch (a.kind) {
      case 'openApp':
        return ok.names.has(a.name.trim().toLowerCase().replace(/\.app$/, '')) ? null : 'the app is not part of this test';
      case 'openPath': {
        const p = resolve(a.path);
        return p === resolve(ok.sandbox) || p.startsWith(resolve(ok.sandbox) + sep) ? null : 'the file is outside the sandbox';
      }
      case 'openUrl': {
        let host: string;
        try {
          host = new URL(a.url).host;
        } catch {
          return 'the address could not be read';
        }
        return ok.hosts.has(host) ? await app(a.appId) : 'the site is not part of this test';
      }
      case 'activateApp':
      case 'quitApp':
        return app(a.appId);
      case 'closeWindow':
      case 'moveWindow':
      case 'restoreWindow':
        return window(a.window);
      case 'setClipboard':
        return null;
      case 'key':
        if (a.appId) return app(a.appId);
        return (await this.frontAllowed()) ? null : 'the app in front is not part of this test';
      default: {
        const target = 'target' in a ? a.target : undefined;
        // A ref can only come from a snapshot this watchdog handed out.
        // A drag has two ends, and both must be the test's own.
        if (a.kind === 'drag' && this.seen.get(a.onto.snapshotId) !== true) return 'the place to drop did not come from this test’s windows';
        if (target) return this.seen.get(target.snapshotId) === true ? null : 'the target did not come from this test’s windows';
        if (a.kind === 'click' && a.appId) return app(a.appId);
        return (await this.frontAllowed()) ? null : 'the app in front is not part of this test';
      }
    }
  }

  /**
   * The owner may have the same app open beside the test's copy. The agent was only told about
   * the test's, so that is the one it means, and the driver is given its process.
   */
  private async copyOf(appId: string): Promise<string> {
    const running = (await this.inner.apps()).filter((x) => x.appId === appId);
    const ours = running.filter((x) => this.allowed().pids.has(x.pid));
    return ours.length === 1 && running.length > 1 ? `pid:${ours[0]!.pid}` : appId;
  }

  /** Keys go to whatever is in front, so with two copies open the test's own must be there before any are sent. */
  private async inFront(appId: string, o: ActOptions): Promise<boolean> {
    const there = async (): Promise<boolean> => (await this.inner.apps()).some((x) => x.frontmost && `pid:${x.pid}` === appId);
    if (await there()) return true;
    await this.inner.act({ kind: 'activateApp', appId }, o);
    return there();
  }

  private async act(asked: DriverAction, o: ActOptions): Promise<ActionReceipt> {
    let a = asked;
    if ('appId' in a && a.appId && a.kind !== 'openUrl') {
      const appId = await this.copyOf(a.appId);
      if (appId !== a.appId) {
        a = { ...a, appId };
        if (a.kind === 'key' && !(await this.inFront(appId, o))) return { ok: false, delivered: 'none', reason: 'driver-error', detail: 'The test’s own copy of the app did not come to the front.', elapsedMs: 0 };
      }
    }
    const why = await this.objection(a);
    if (why === null) return this.inner.act(a, o);
    const e = { action: a.kind, why };
    this.escapes.push(e);
    this.onEscape(e);
    return { ok: false, delivered: 'none', reason: 'not-supported', detail: `Stopped by the test watchdog: ${why}.`, elapsedMs: 0 };
  }

  private withoutSidebar(s: Snapshot, personal: RegExp): Snapshot | null {
    const folder = basename(this.allowed().sandbox);
    if (!s.elements.some((e) => e.role === 'popup' && (e.value ?? e.name) === folder)) return null;
    const by = new Map(s.elements.map((e) => [e.ref, e]));
    // The outermost list something is in. The panel itself may be a dialog around it.
    const listOf = (e: SnapshotElement): string | null => {
      const above = e.parent ? by.get(e.parent) : undefined;
      return (above ? listOf(above) : null) ?? (e.role === 'list' ? e.ref : null);
    };
    const theirs = new Set(s.elements.filter((e) => names(e, personal)).map(listOf).filter((x) => x !== null));
    const rest = { ...s, elements: s.elements.filter((e) => !theirs.has(listOf(e) ?? '')) };
    return theirs.size > 0 && !showsAny(rest, personal) ? rest : null;
  }

  private hide(s: Snapshot): Snapshot {
    const personal = this.allowed().personal;
    if (personal && this.allows(s.window?.app ?? s.app) && showsAny(s, personal)) {
      // The system's file panel lists the owner's folders beside ours. On our folder, that list alone is left out.
      const rest = this.withoutSidebar(s, personal);
      if (rest) {
        this.seen.set(s.id, true);
        return rest;
      }
      this.exposed = true;
      const by = new Map(s.elements.map((e) => [e.ref, e]));
      const trail = (e: SnapshotElement): string => (e.parent && by.get(e.parent) ? `${trail(by.get(e.parent)!)} > ` : '') + e.role;
      const folder = basename(this.allowed().sandbox);
      const popups = s.elements.filter((e) => e.role === 'popup').map((e) => ((e.value ?? e.name) === folder ? 'ours' : e.value ? 'another' : 'empty'));
      this.exposedBy = [personal.test(s.window?.title ?? '') ? 'the title' : '', ...new Set(s.elements.filter((e) => names(e, personal)).map(trail)), `pop-ups: ${popups.join(', ') || 'none'}`, `${s.elements.length} elements`].filter(Boolean).join('; ');
      this.onExposed();
      this.seen.set(s.id, false);
      return { ...s, app: null, window: null, elements: [], truncated: false };
    }
    const ok = this.allows(s.window?.app ?? s.app);
    this.seen.set(s.id, ok);
    return ok ? s : { ...s, app: null, window: null, elements: [], truncated: false };
  }

  private async onlyOurs(list: WindowInfo[]): Promise<WindowInfo[]> {
    return list.filter((w) => this.allows(w.app));
  }

  driver(): DesktopDriver {
    const d = this.inner;
    const own: Partial<DesktopDriver> = {
      act: (a, o) => this.act(a, o),
      apps: async () => (await d.apps()).filter((a) => this.allows(a)),
      windows: async () => this.onlyOurs(await d.windows()),
      snapshot: async (o) => this.hide(await d.snapshot(o.appId ? { ...o, appId: await this.copyOf(o.appId) } : o)),
      screenshot: async (o) => {
        // Always one of the test's own windows, never the display.
        const ours = await this.onlyOurs(await d.windows());
        const w = o.window ? ours.find((x) => x.id === o.window) : (ours.find((x) => x.focused) ?? ours[0]);
        if (!w) throw new Error('There is no test window to take a picture of.');
        // A picture can't be searched for the owner's name, so its window is read first.
        const personal = this.allowed().personal;
        const seen = personal ? await d.snapshot({ window: w.id, maxElements: 600, timeoutMs: 3000 }) : null;
        if (seen && this.hide(seen).elements.length < seen.elements.length && !this.exposed) throw new Error('No picture: this file panel also lists the owner’s own folders.');
        if (this.exposed) throw new Error('This window shows something of the owner’s.');
        return d.screenshot({ ...o, window: w.id });
      },
      setState: async (t, s) => (this.seen.get(t.snapshotId) ? d.setState(t, s) : { ok: false, delivered: 'none', reason: 'target-gone', elapsedMs: 0 }),
      readState: async (t) => (this.seen.get(t.snapshotId) ? d.readState(t) : null),
      ...(d.browsers ? { browsers: async () => {
              const ours = new Set((await d.apps()).filter((a) => this.allows(a)).map((a) => a.appId));
              return (await d.browsers!()).filter((b) => ours.has(b.appId) || this.allowed().appIds.has(b.appId));
            } } : {}),
    };
    return new Proxy(d, {
      get: (target, key) => {
        if (Object.hasOwn(own, key)) return own[key as keyof DesktopDriver];
        const v = Reflect.get(target, key, target) as unknown;
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(target) : v;
      },
    });
  }
}
