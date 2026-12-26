// A DesktopDriver backed by a native helper process that speaks JSON lines
// (see apps/desktop/native/macos/Sources/Wire.swift for the wire format). The
// Windows and Linux helper (apps/desktop/native/helper) speaks the same lines.
//
// The helper owns every OS call. This side keeps request bookkeeping,
// timeouts, and the rules that must hold whatever the helper does: a dead
// helper fails every call with DriverError('died'), and frames have secure
// fields from the latest look painted over before anyone sees them.

import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  DriverError,
  type ActOptions,
  type ActionReceipt,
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
  type PlatformName,
  type Point,
  type QuietResult,
  type Rect,
  type ScreenshotOptions,
  type Snapshot,
  type SnapshotOptions,
  type TalkKeyEvent,
  type Target,
  type UserInputEvent,
  type WindowInfo,
} from '../types';
import { looksPrivate, privateTitle } from './private-window';

export type SpawnFn = (command: string, args: string[]) => ChildProcessWithoutNullStreams;

export interface HelperDriverOptions {
  command: string;
  args?: string[];
  platform: PlatformName;
  /** Default time limit for calls that have no limit of their own. */
  requestTimeoutMs?: number;
  /** How long to wait for the helper's "ready" line. */
  startTimeoutMs?: number;
  /** Extra time the helper gets beyond a call's own limit before this side gives up (default 2000 ms). */
  graceMs?: number;
  spawn?: SpawnFn;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  method: string;
}

interface HelperCaps {
  displays: DisplayInfo[];
  listening: boolean;
  accessibility: boolean;
  screenRecording: boolean;
  /** What this desktop keeps from Bungee, in the helper's own words. The Mac helper leaves it out. */
  notes?: string[];
}

export interface HelperHello {
  version: number;
  pid: number;
  os: string;
  permissions: PermissionStatus;
  listening: boolean;
}

/** Wire form of a screenshot: the PNG travels as base64. */
interface WireFrame extends Omit<Frame, 'png'> {
  png: string;
}

const STDERR_KEEP = 4096;
/** Longest an app may take to build its whole tree when asked (5 s), and one more look after it. */
const WAKE_MS = 8000;

/** Where macOS keeps apps. The helper looks in the same places when it opens one by name. */
export const MAC_APP_FOLDERS = (): string[] => ['/Applications', '/Applications/Utilities', '/System/Applications', '/System/Applications/Utilities', join(homedir(), 'Applications')];

/**
 * App names in these folders, and one folder down, where some apps keep a folder of their
 * own ("Adobe Photoshop 2025/Adobe Photoshop 2025.app"). A folder that can't be read is skipped.
 */
export async function listMacApps(folders: string[]): Promise<string[]> {
  const out = new Set<string>();
  const read = (dir: string) => readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const dir of folders) {
    for (const e of await read(dir)) {
      if (e.name.startsWith('.')) continue;
      if (e.name.endsWith('.app')) out.add(e.name.slice(0, -4));
      else if (e.isDirectory() && dir === folders[0]) {
        for (const inner of await read(join(dir, e.name))) if (inner.name.endsWith('.app')) out.add(inner.name.slice(0, -4));
      }
    }
  }
  return [...out];
}

/** A talk-key event from the helper, or null if it is malformed. */
export function parseTalkKey(msg: Record<string, unknown>): TalkKeyEvent | null {
  const state = msg.state;
  if (state !== 'down' && state !== 'up' && state !== 'cancel') return null;
  if (typeof msg.at !== 'number' || !Number.isFinite(msg.at)) return null;
  return { state, at: msg.at };
}

export class HelperDriver implements DesktopDriver {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private buf = '';
  private stderrTail = '';
  private dead: string | null = null;
  private readonly inputListeners = new Set<(e: UserInputEvent) => void>();
  private readonly talkListeners = new Set<(e: TalkKeyEvent) => void>();
  private talkWatching = false;
  private talkArming: Promise<boolean> | null = null;
  private readonly exitListeners = new Set<(why: string) => void>();
  private listening = false;
  private secureRects: Rect[] = [];
  private ready: Promise<HelperHello> | null = null;
  private installedCache: { at: number; names: string[] } | null = null;

  constructor(private readonly o: HelperDriverOptions) {}

  private get grace(): number {
    return this.o.graceMs ?? 2000;
  }

  /** Starts the helper and waits until it answers. Safe to call more than once. */
  start(): Promise<HelperHello> {
    if (this.ready) return this.ready;
    this.ready = new Promise<HelperHello>((resolve, reject) => {
      const spawnFn = this.o.spawn ?? ((c: string, a: string[]) => nodeSpawn(c, a, { stdio: 'pipe', windowsHide: true }));
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawnFn(this.o.command, this.o.args ?? []);
      } catch (e) {
        this.markDead(`could not start: ${(e as Error).message}`);
        reject(new DriverError('died', `The desktop helper could not start: ${(e as Error).message}`));
        return;
      }
      this.child = child;
      const startTimer = setTimeout(() => {
        reject(new DriverError('timeout', 'The desktop helper did not report ready in time.'));
        this.kill();
      }, this.o.startTimeoutMs ?? 5000);
      let readySeen = false;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        this.buf += chunk;
        let nl: number;
        while ((nl = this.buf.indexOf('\n')) >= 0) {
          const line = this.buf.slice(0, nl);
          this.buf = this.buf.slice(nl + 1);
          if (!line.trim()) continue;
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (msg.ev === 'ready' && !readySeen) {
            readySeen = true;
            clearTimeout(startTimer);
            this.call<HelperHello>('hello', {}, 5000).then(resolve, reject);
            continue;
          }
          this.onMessage(msg);
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_KEEP);
      });
      child.on('error', (e) => {
        clearTimeout(startTimer);
        this.markDead(e.message);
        reject(new DriverError('died', `The desktop helper failed: ${e.message}`));
      });
      child.on('exit', (code, signal) => {
        clearTimeout(startTimer);
        this.markDead(signal ? `stopped by ${signal}` : `exited with code ${code}`);
        if (!readySeen) reject(new DriverError('died', `The desktop helper exited before it was ready (${signal ?? code}).`));
      });
      child.stdin.on('error', () => {
        /* reported through 'exit' */
      });
    });
    return this.ready;
  }

  /** Called once if the helper stops for any reason. */
  onExit(cb: (why: string) => void): () => void {
    this.exitListeners.add(cb);
    return () => this.exitListeners.delete(cb);
  }

  /** The last few kilobytes the helper wrote to stderr, for `doctor`. Never contains screen text. */
  diagnostics(): string {
    return this.stderrTail;
  }

  get alive(): boolean {
    return this.child !== null && this.dead === null;
  }

  private markDead(why: string): void {
    if (this.dead !== null) return;
    this.dead = why;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new DriverError('died', `The desktop helper stopped (${why}) during ${p.method}.`));
    }
    this.pending.clear();
    for (const cb of this.exitListeners) cb(why);
  }

  private onMessage(msg: Record<string, unknown>): void {
    if (msg.ev === 'input') {
      const e: UserInputEvent = { kind: msg.kind as UserInputEvent['kind'], at: Number(msg.at) };
      if (typeof msg.key === 'string') e.key = msg.key;
      for (const cb of this.inputListeners) cb(e);
      return;
    }
    if (msg.ev === 'talk') {
      const e = parseTalkKey(msg);
      if (e) for (const cb of this.talkListeners) cb(e);
      return;
    }
    if (typeof msg.id !== 'number') return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok === true) p.resolve(msg.r);
    else {
      const err = (msg.e ?? {}) as { code?: string; msg?: string };
      const code = (['timeout', 'protocol', 'permission', 'unsupported', 'internal'] as const).find((c) => c === err.code) ?? 'internal';
      p.reject(new DriverError(code, err.msg ?? `${p.method} failed`));
    }
  }

  /** One request. Rejects with DriverError('died') if the helper is gone, ('timeout') if it is slow. */
  call<T>(method: string, params: Record<string, unknown>, timeoutMs = this.o.requestTimeoutMs ?? 5000): Promise<T> {
    if (this.dead !== null || !this.child) return Promise.reject(new DriverError('died', `The desktop helper is not running (${this.dead ?? 'not started'}).`));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new DriverError('timeout', `${method} did not finish within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer, method });
      this.child!.stdin.write(`${JSON.stringify({ id, m: method, p: params })}\n`);
    });
  }

  async capabilities(): Promise<DriverCapabilities> {
    const c = await this.call<HelperCaps>('capabilities', {});
    const notes: string[] = [...(c.notes ?? [])];
    if (!c.accessibility) notes.push('Accessibility is off for Bungee, so it cannot read or use apps yet.');
    if (!c.screenRecording && !c.notes) notes.push('Screen Recording is off for Bungee, so it works from the accessibility tree only.');
    if (!c.listening && !this.listening) notes.push('Bungee is not listening for your keys yet, so double Esc works only from its own window.');
    return {
      platform: this.o.platform,
      backgroundInput: true,
      screenshots: c.screenRecording,
      excludesOwnWindowsFromCapture: true,
      tagsSyntheticInput: true,
      reportsUserInput: c.listening || this.listening,
      displays: c.displays,
      notes,
    };
  }

  /** What this desktop keeps from Bungee, in one sentence each for the person. Always empty on a Mac. */
  async limits(): Promise<string[]> {
    return (await this.call<HelperCaps>('capabilities', {})).notes ?? [];
  }

  permissions(): Promise<PermissionStatus> {
    return this.call<PermissionStatus>('permissions', {});
  }

  apps(): Promise<AppInfo[]> {
    return this.call<AppInfo[]>('apps', {});
  }

  /**
   * Mutes the sound going out while the person talks, or puts it back. Returns what was
   * changed, for a new helper to put back if this one stops in between; null when nothing was.
   */
  quietSound(on: boolean, was: Record<string, unknown> | null = null): Promise<Record<string, unknown> | null> {
    return this.call('quiet', { on, ...(was ? { was } : {}) }, 2000);
  }

  browsers(): Promise<BrowserInfo[]> {
    return this.call<BrowserInfo[]>('browsers', {});
  }

  /**
   * Names of the apps that can be opened. On a Mac they are read here, from the usual folders, and
   * kept for a minute. On Windows and Linux the helper reads the system's own list and keeps it.
   */
  async installedApps(): Promise<string[]> {
    if (this.o.platform === 'win32' || this.o.platform === 'linux') return this.call<string[]>('installed', {}, 10_000);
    if (this.o.platform !== 'darwin') return [];
    const now = Date.now();
    if (this.installedCache && now - this.installedCache.at < 60_000) return this.installedCache.names;
    const names = await listMacApps(MAC_APP_FOLDERS());
    this.installedCache = { at: now, names };
    return names;
  }

  async windows(): Promise<WindowInfo[]> {
    const list = await this.call<WindowInfo[]>('windows', {});
    return list.map((w) => (w.isPrivate || !privateTitle(w.title) ? w : { ...w, isPrivate: true }));
  }

  async snapshot(o: SnapshotOptions): Promise<Snapshot> {
    const s = await this.call<Snapshot>('snapshot', { ...o }, o.timeoutMs + this.grace + (o.tryOut?.includes('full-tree') ? WAKE_MS : 0));
    // The system has no flag for a private browser window; the browser's own marks are read here.
    if (s.window && !s.window.isPrivate && looksPrivate(s.window, s.elements)) s.window = { ...s.window, isPrivate: true };
    this.secureRects = s.elements.filter((e) => e.secure && e.bounds).map((e) => e.bounds!);
    return s;
  }

  async screenshot(o: ScreenshotOptions): Promise<Frame> {
    const masks = [...(o.masks ?? []), ...this.secureRects];
    const f = await this.call<WireFrame>('screenshot', { ...o, masks }, 10_000);
    return { ...f, png: new Uint8Array(Buffer.from(f.png, 'base64')) };
  }

  async act(a: DriverAction, o: ActOptions): Promise<ActionReceipt> {
    const started = Date.now();
    try {
      return await this.call<ActionReceipt>('act', { action: a, mode: o.mode, timeoutMs: o.timeoutMs, ...(o.tryOut?.length ? { tryOut: o.tryOut } : {}) }, o.timeoutMs + this.grace);
    } catch (e) {
      if (e instanceof DriverError && e.code === 'timeout') {
        return { ok: false, delivered: 'none', reason: 'timeout', detail: 'The app did not answer in time. The action may still have happened.', elapsedMs: Date.now() - started };
      }
      throw e;
    }
  }

  readState(target: Target): Promise<ElementState | null> {
    return this.call<ElementState | null>('readState', { target });
  }

  async setState(target: Target, s: ElementState): Promise<ActionReceipt> {
    const o: ActOptions = { mode: 'background', timeoutMs: 5000 };
    const steps: DriverAction[] = [];
    if (s.value !== undefined) steps.push({ kind: 'setValue', target, value: s.value });
    if (typeof s.checked === 'boolean') steps.push({ kind: 'setChecked', target, checked: s.checked });
    if (s.selectedOption !== undefined) steps.push({ kind: 'select', target, option: s.selectedOption });
    if (steps.length === 0) return { ok: false, delivered: 'none', reason: 'not-supported', detail: 'Nothing to restore.', elapsedMs: 0 };
    let last: ActionReceipt | null = null;
    for (const step of steps) {
      last = await this.act(step, o);
      if (!last.ok) return last;
    }
    return last!;
  }

  readClipboard(): Promise<ClipboardContents> {
    return this.call<ClipboardContents>('clipboard', {});
  }

  waitForQuiet(o: { minMs: number; maxMs: number }): Promise<QuietResult> {
    return this.call<QuietResult>('waitForQuiet', o, o.maxMs + this.grace);
  }

  onUserInput(cb: (e: UserInputEvent) => void): () => void {
    this.inputListeners.add(cb);
    if (!this.listening) {
      this.listening = true;
      this.call<boolean>('listen', { on: true }, 3000).then(
        (ok) => {
          if (!ok) this.listening = false;
        },
        () => {
          this.listening = false;
        },
      );
    }
    return () => {
      this.inputListeners.delete(cb);
      if (this.inputListeners.size === 0 && this.listening) {
        this.listening = false;
        this.call('listen', { on: false }, 3000).catch(() => undefined);
      }
    };
  }

  /**
   * The push-to-talk key from any app. The helper watches it from the first
   * listener to the last. Whether it could is in talkKeyWorks().
   */
  onTalkKey(cb: (e: TalkKeyEvent) => void): () => void {
    this.talkListeners.add(cb);
    void this.talkKeyWorks();
    return () => {
      this.talkListeners.delete(cb);
      if (this.talkListeners.size === 0 && this.talkWatching) {
        this.talkWatching = false;
        this.call('talk', { on: false }, 3000).catch(() => undefined);
      }
    };
  }

  /**
   * Whether the talk key is being watched. If it was not allowed before, asks
   * the helper again: the person may have granted the permission since.
   */
  talkKeyWorks(): Promise<boolean> {
    if (this.talkListeners.size === 0) return Promise.resolve(false);
    if (this.talkWatching) return Promise.resolve(true);
    this.talkArming ??= this.call<boolean>('talk', { on: true }, 3000)
      .then(
        (ok) => ok === true,
        () => false,
      )
      .then((ok) => {
        this.talkArming = null;
        this.talkWatching = ok && this.talkListeners.size > 0;
        if (ok && !this.talkWatching) this.call('talk', { on: false }, 3000).catch(() => undefined);
        return this.talkWatching;
      });
    return this.talkArming;
  }

  /** Moves an item to the system bin (macOS; the other helper refuses) and says where it went. Only Bungee's file tools call this. */
  async trash(path: string): Promise<{ binPath: string | null }> {
    const r = await this.call<{ binPath: string | null }>('trash', { path }, 30_000);
    return { binPath: typeof r?.binPath === 'string' ? r.binPath : null };
  }

  /** Takes an item out of the bin, never over something already there. */
  async untrash(from: string, to: string): Promise<void> {
    await this.call('untrash', { from, to }, 30_000);
  }

  async releaseAll(): Promise<void> {
    if (!this.alive) return;
    await this.call('releaseAll', {}, 1500).catch(() => undefined);
  }

  pointer(): Promise<Point> {
    return this.call<Point>('pointer', {});
  }

  /**
   * Lets the helper know which processes are Bungee's own, so their windows are
   * never acted on, and which are the Playground, which is reported as its own app.
   */
  setOwnPids(pids: number[], playground: number[] = []): Promise<boolean> {
    return this.call<boolean>('setOwnPids', { pids, playground });
  }

  /** Closes stdin (the helper then exits by itself), and makes sure it is gone. */
  async close(): Promise<void> {
    const child = this.child;
    if (!child || this.dead !== null) return;
    const exited = new Promise<void>((r) => child.once('exit', () => r()));
    child.stdin.end();
    const t1 = setTimeout(() => child.kill('SIGTERM'), 4000);
    const t2 = setTimeout(() => child.kill('SIGKILL'), 6000);
    await exited;
    clearTimeout(t1);
    clearTimeout(t2);
  }

  private kill(): void {
    this.child?.kill('SIGKILL');
  }
}
