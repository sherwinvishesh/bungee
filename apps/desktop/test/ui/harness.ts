// Starts Bungee straight from the project folder under Playwright's Electron
// support, with a throwaway data folder and the test network guard on.
//
// These tests open Bungee's own windows and press keys inside them through the
// DevTools protocol. They send no input to the desktop and act on no other app.
// They run only when BUNGEE_UI=1.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type * as Electron from 'electron';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { ControlClient, controlEndpoint, readToken, tokenPath } from '@bungee/core';

export const ENABLED = process.env.BUNGEE_UI === '1' && process.platform === 'darwin';

const ROOT = join(__dirname, '..', '..', '..', '..');
const DESKTOP = join(ROOT, 'apps', 'desktop');
const HELPER = join(ROOT, 'build', 'helper', 'bungee-helper');

export interface Status {
  pid: number;
  engine: number | null;
  helper: boolean | null;
  model: { label: string; where: 'this-computer' | 'local-network' | 'cloud' | 'none'; endpoint: string; problem: string | null } | null;
  networkGuard: { refused: string[]; allowedHere: string[] } | null;
}

/**
 * Whether the Mac's screen is locked. While it is, macOS gives no window the
 * keyboard, so a check that a window took it can only be skipped, not passed.
 */
export function screenLocked(): boolean {
  try {
    return execFileSync('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-a'], { encoding: 'utf8' }).includes('CGSSessionScreenIsLocked');
  } catch {
    return false;
  }
}

/** Waits for a condition instead of sleeping for a fixed time. */
export async function waitFor<T>(what: string, check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 10_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export function alive(pid: number | null | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Process ids of helpers started from this project's build folder. */
export function projectHelpers(): number[] {
  try {
    return execFileSync('pgrep', ['-f', HELPER], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

/** Every file under a folder, for checking that a secret was never written. */
export function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p, { throwIfNoEntry: false });
    if (s?.isDirectory()) out.push(...filesUnder(p));
    else if (s?.isFile()) out.push(p);
  }
  return out;
}

export function readSettings(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) as Record<string, unknown>;
}

export class Bungee {
  private constructor(
    readonly app: ElectronApplication,
    readonly home: string,
  ) {}

  /** `testEnv` passes Bungee's own test switches, which are otherwise kept from the app; `args` are extra command-line arguments. `guide` lets the set-up guide open by itself. */
  static async launch(home: string, o: { testEnv?: Record<string, string>; args?: string[]; guide?: boolean; /** Where commands and the home folder are, for a test that must not find the real ones. */ places?: { PATH: string; HOME: string; SHELL: string } } = {}): Promise<Bungee> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      // No real keys, none of the caller's Bungee switches, and nothing that would make Electron run as plain Node.
      if (v === undefined || /^(OPENAI|ANTHROPIC|GEMINI|GOOGLE)_|^BUNGEE_|^ELECTRON_RUN_AS_NODE$|^NODE_OPTIONS$|^NODE_ENV$|^VITEST/.test(k)) continue;
      env[k] = v;
    }
    env.BUNGEE_HOME = home;
    env.BUNGEE_TEST_NETWORK_GUARD = '1';
    // This Electron has no permissions, which opens the guide. Only the guide's own tests want it.
    if (!o.guide) env.BUNGEE_SKIP_ONBOARDING = '1';
    // The real keyboard is never listened to: the bar hears the talk key itself, or a test plays it (BUNGEE_TEST_TALK_KEY=1).
    env.BUNGEE_TEST_TALK_KEY = '0';
    for (const [k, v] of Object.entries(o.testEnv ?? {})) if (k.startsWith('BUNGEE_TEST_')) env[k] = v;
    Object.assign(env, o.places);
    const executablePath = createRequire(__filename)('electron') as string;
    // A locked or covered screen must not stop the pages drawing.
    const app = await _electron.launch({ executablePath, args: [DESKTOP, '--disable-backgrounding-occluded-windows', ...(o.args ?? [])], env, timeout: 30_000 });
    return new Bungee(app, home);
  }

  /** The open window whose page address contains `part`. */
  async window(part: string, timeoutMs = 15_000): Promise<Page> {
    const page = await waitFor(`a window showing ${part}`, () => this.app.windows().find((w) => w.url().includes(part)), timeoutMs);
    await page.waitForLoadState('domcontentloaded');
    // Playwright pretends every page prefers light; let the app's own theme through instead.
    await page.emulateMedia({ colorScheme: null });
    return page;
  }

  hasWindow(part: string): boolean {
    return this.app.windows().some((w) => w.url().includes(part) && !w.isClosed());
  }

  async status(): Promise<Status> {
    const dir = this.home;
    await waitFor('the control token', () => existsSync(tokenPath(dir)), 15_000);
    const c = await ControlClient.connect({ endpoint: controlEndpoint(dir), token: readToken(tokenPath(dir)), client: 'cli', timeoutMs: 10_000 });
    try {
      return await c.call<Status>('status');
    } finally {
      c.close();
    }
  }

  /** Calls a control method as the command line would. */
  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const dir = this.home;
    await waitFor('the control token', () => existsSync(tokenPath(dir)), 15_000);
    const c = await ControlClient.connect({ endpoint: controlEndpoint(dir), token: readToken(tokenPath(dir)), client: 'cli', timeoutMs: 10_000 });
    try {
      return await c.call<T>(method, params);
    } finally {
      c.close();
    }
  }

  /** Sends the bar a view, as the main process would, to see how the bar draws it. */
  /**
   * Draws the bar from this view, the way the main process sends one. From the first
   * call on, the app's own views are held back: otherwise its real state (here, with
   * no permissions and no model) arrives a moment later, on a click or a timer, and
   * replaces the state under test.
   */
  async barView(v: unknown): Promise<void> {
    await this.app.evaluate(({ BrowserWindow }: typeof Electron, view: unknown) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/bar/'));
      if (!w) return;
      const wc = w.webContents as Electron.WebContents & { realSend?: Electron.WebContents['send'] };
      if (!wc.realSend) {
        const realSend = wc.send.bind(wc);
        wc.realSend = realSend;
        wc.send = (channel: string, ...args: unknown[]) => (channel === 'bar:view' ? undefined : realSend(channel, ...args));
      }
      wc.realSend('bar:view', view);
    }, v);
  }

  /** The bar window's place on the screen. */
  async barBounds(): Promise<{ x: number; y: number; width: number; height: number; visible: boolean; focused: boolean }> {
    return this.app.evaluate(({ BrowserWindow }: typeof Electron) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/bar/'));
      if (!w) throw new Error('No bar window.');
      return { ...w.getBounds(), visible: w.isVisible(), focused: w.isFocused() };
    });
  }

  async theme(t: 'light' | 'dark'): Promise<void> {
    await this.app.evaluate(({ nativeTheme }: typeof Electron, theme: 'light' | 'dark') => {
      nativeTheme.themeSource = theme;
    }, t);
  }

  /** Quits the app and checks that its engine and helper went with it. */
  async close(): Promise<void> {
    const s = await this.status().catch(() => null);
    const pid = this.app.process().pid;
    await this.app.close().catch(() => undefined);
    await waitFor('Bungee to quit', () => !alive(pid), 15_000).catch(() => {
      // Only ever the process this harness started.
      if (pid) process.kill(pid, 'SIGKILL');
    });
    await waitFor('the engine to stop', () => !alive(s?.engine), 10_000);
  }
}

/** Saves a screenshot when BUNGEE_UI_SHOTS names a folder. A failed screenshot is reported, never hidden. */
export async function shot(page: Page, name: string, failures: string[]): Promise<void> {
  const dir = process.env.BUNGEE_UI_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  try {
    await page.screenshot({ path: join(dir, `${name}.png`), timeout: 10_000, animations: 'disabled' });
  } catch (e) {
    failures.push(`${name}: ${(e as Error).message.split('\n')[0]}`);
  }
}

/** Presses Tab (or Shift+Tab) until `selector` has focus, as someone using only the keyboard would. */
export async function tabTo(page: Page, selector: string, back = false, max = 40): Promise<void> {
  for (let i = 0; i <= max; i++) {
    if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector)) return;
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`The keyboard never reached ${selector}.`);
}

/**
 * Pastes the way a person does: the text goes on the system clipboard and ⌘V
 * runs the paste command. The clipboard belongs to the owner, so this happens
 * only when it holds nothing or plain, HTML or RTF text, which can be put back,
 * and it is always put back. Anything else is left alone and the text is typed
 * instead. Returns which of the two happened. Nothing read here is printed.
 */
export async function paste(b: Bungee, page: Page, text: string): Promise<'pasted' | 'typed'> {
  // These run inside Bungee's main process, so they can't see this file's variables.
  const saved = await b.app.evaluate(async ({ clipboard }: typeof Electron) => {
    const out: Record<string, string>[] = [];
    for (const item of await clipboard.read()) {
      const rec: Record<string, string> = {};
      for (const type of item.types) {
        // macOS's separate Find pasteboard, which Electron lists here too. Pasting never writes it.
        if (type === 'electron application/findtext') continue;
        if (type !== 'text/plain' && type !== 'text/html' && type !== 'text/rtf') return null;
        rec[type] = await ((await item.getType(type)) as Blob).text();
      }
      if (Object.keys(rec).length) out.push(rec);
    }
    return out;
  });
  if (!saved) {
    await page.keyboard.insertText(text);
    return 'typed';
  }
  try {
    await b.app.evaluate(({ clipboard }: typeof Electron, t: string) => clipboard.writeText(t), text);
    await page.keyboard.press('Meta+V');
  } finally {
    await b.app.evaluate(async ({ clipboard, ClipboardItem }: typeof Electron, s: Record<string, string>[]) => {
      if (s.length) await clipboard.write(s.map((r) => new ClipboardItem(r)));
      else clipboard.clear();
    }, saved);
  }
  return 'pasted';
}
