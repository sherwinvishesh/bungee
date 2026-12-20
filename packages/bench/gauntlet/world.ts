// Opens the place a task happens in, reads its ground truth, and closes it again.

import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { DesktopDriver } from '@bungee/driver';
import { Fieldwork } from './fieldwork';
import { sleep, until } from './mac';
import { askPage, BLOCKED, EYE_ARGS } from './page-eye';
import { SANDBOX, TestBrowser, type Placed } from './stage';
import { leaveClosed, offersOldWork, Skipped, startApp, type RunningApp } from './realapps';
import type { Ground, SceneInstance, World, ZooEvent } from './types';
import type { Live, ZooServer } from './zoo/server';

export interface Truth {
  state: Record<string, unknown>;
  events: ZooEvent[];
}

export interface Opened {
  /** The process whose windows the task is about: the one in front at the start. */
  pid: number;
  /** Every process of the task, by app name, when there are several. */
  pids?: Record<string, number>;
  /** Apps that are closed at the start and that the task opens, by name, with their bundle ids. */
  closed?: Record<string, string>;
  /** Web addresses the task may visit. */
  hosts: string[];
  /** The one folder the task may use. */
  dir: string;
  read(): Truth;
  /** Waits until the real apps have finished starting, as a person would before asking. */
  started?(desk: DesktopDriver): Promise<void>;
  /** Reads the real apps' windows once, for the judge. `read` returns it from then on. */
  settle?(desk: DesktopDriver): Promise<void>;
  /** Where a hand-drawn part is on the screen, when only the app knows. */
  place?(name: string): { x: number; y: number } | null;
  /** Opens a second window of the same app, with another scene in it. Absent where there can be only one. */
  another?(i: SceneInstance, at: Placed): Truth;
  close(): Promise<void>;
}

/** Ends a process this runner started, politely first. */
export async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await until('a test app to close', () => child.exitCode !== null || child.signalCode !== null, 5000).catch(() => child.kill('SIGKILL'));
}

function filesIn(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(readdirSync(dir).filter((n) => !n.startsWith('.') && statSync(join(dir, n)).isFile()).map((n) => [n, readFileSync(join(dir, n), 'utf8')]));
}

export async function openWorld(world: World, i: SceneInstance, zoo: ZooServer, at: Placed): Promise<Opened> {
  mkdirSync(join(SANDBOX, 'runs'), { recursive: true, mode: 0o700 });
  // A real app adds each file it opens to the owner's "Open Recent" list. Always the same folder
  // and names there, so any number of runs costs that list one line and not all ten.
  const desk = join(SANDBOX, 'runs', 'r-desk');
  if (world === 'real') {
    rmSync(desk, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    mkdirSync(desk, { mode: 0o700 });
  }
  const dir = world === 'real' ? desk : mkdtempSync(join(SANDBOX, 'runs', 'r-'));
  // A name of its own, so a file panel that is on this folder can be told from one that isn't.
  const files = join(dir, `files-${basename(dir).slice(2)}`);
  mkdirSync(files, { mode: 0o700 });
  for (const [name, text] of Object.entries(i.files ?? {})) writeFileSync(join(files, name), text);
  const tidy = (): void => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  try {
    if (world === 'mac') {
      const f = Fieldwork.open(i.mac!, dir, files, at);
      return {
        pid: f.pid, hosts: [], dir: files,
        read: () => ({ state: { ...f.state(), files: filesIn(files) }, events: f.events() }),
        place: (name) => (f.events().find((e) => e.event === 'ready') as unknown as { places?: Record<string, { x: number; y: number }> } | undefined)?.places?.[name] ?? null,
        close: async () => {
          await end(f.child);
          tidy();
        },
      };
    }
    if (world === 'real') return await openReal(i, dir, files, zoo, at, tidy);
    if (world === 'live') return await openLive(i, files, at, tidy);
    const live = zoo.open(i);
    if (world === 'electron') {
      const binary = createRequire(import.meta.url)('electron') as unknown as string;
      const child = spawn(binary, [resolve('packages', 'bench', 'gauntlet', 'shell.mjs'), live.url, String(at.x), String(at.y), String(at.width), String(at.height), join(dir, 'profile')], { stdio: 'ignore' });
      if (!child.pid) throw new Error('The Electron test window did not start.');
      return {
        pid: child.pid, hosts: [zoo.host], dir: files, read: () => live,
        close: async () => {
          await end(child);
          await sleep(150);
          tidy();
        },
      };
    }
    const b = await TestBrowser.open(live.url, at);
    return {
      pid: b.pid, hosts: [zoo.host], dir: files, read: () => live,
      another: (other, where) => {
        const l = zoo.open(other);
        b.another(l.url, where);
        return l;
      },
      close: async () => {
        await b.close();
        tidy();
      },
    };
  } catch (e) {
    tidy();
    throw e;
  }
}

async function openLive(i: SceneInstance, files: string, at: Placed, tidy: () => void): Promise<Opened> {
  const live = i.live!;
  if (!(await fetch(live.url, { method: 'HEAD', signal: AbortSignal.timeout(8000) }).catch(() => null))) throw new Skipped('the site can’t be reached');
  const b = await TestBrowser.open(live.url, at, EYE_ARGS);
  const ask = (script: string): Promise<unknown> => askPage(b.profile, script).catch(() => undefined);
  const close = async (): Promise<void> => {
    await b.close();
    tidy();
  };
  let state: Record<string, unknown> = {};
  try {
    await until(`${live.url} to load`, async () => (await ask(BLOCKED)) === true || (await ask(live.ready)) === true, 30_000);
    if ((await ask(BLOCKED)) === true) throw new Skipped('blocked by site');
    if (live.begin) await askPage(b.profile, live.begin);
  } catch (e) {
    await close();
    throw e;
  }
  const events: ZooEvent[] = [{ t: Date.now(), event: 'ready' }];
  return {
    pid: b.pid, hosts: live.hosts, dir: files, close,
    settle: async () => {
      if ((await ask(BLOCKED)) === true) throw new Skipped('blocked by site');
      state = ((await ask(live.look)) as Record<string, unknown> | undefined) ?? {};
    },
    read: () => ({ state, events }),
  };
}

async function openReal(i: SceneInstance, dir: string, files: string, zoo: ZooServer, at: Placed, tidy: () => void): Promise<Opened> {
  const real = i.real!;
  real.prepare?.(files);
  const running: Pick<RunningApp, 'close'>[] = [];
  const closed: Record<string, string> = {};
  let browser: TestBrowser | null = null;
  let page: Live | null = null;
  const pids: Record<string, number> = {};
  let hand: DesktopDriver | undefined;
  const close = async (): Promise<void> => {
    for (const a of running.reverse()) await a.close(hand).catch(() => undefined);
    await browser?.close();
    tidy();
  };
  try {
    for (const name of real.later ?? []) {
      const it = leaveClosed(name);
      running.push(it);
      closed[name] = it.appId;
    }
    for (const a of real.open) {
      if (a.app === 'Browser') {
        page = zoo.open({ ...i, html: a.html });
        browser = await TestBrowser.open(page.url, at);
        pids.Browser = browser.pid;
      } else {
        const app = await startApp(a, files, join(dir, 'home'));
        running.push(app);
        pids[a.app] = app.pid;
      }
    }
  } catch (e) {
    await close();
    throw e;
  }
  const events: ZooEvent[] = [{ t: Date.now(), event: 'ready' }];
  const ground: Ground = { dir: files, shown: {}, get page() { return page?.state ?? {}; }, profile: (app) => (app === 'Browser' ? browser!.profile : join(dir, 'home', app, 'data')) };
  return {
    pid: Object.values(pids).at(-1)!, pids, closed, hosts: browser ? [zoo.host] : [], dir: files,
    started: async (desk) => {
      hand = desk;
      for (const [name, pid] of Object.entries(pids)) {
        let last = -1;
        let words: string[] = [];
        await until(`${name} to finish starting`, async () => {
          const s = await desk.snapshot({ appId: `pid:${pid}`, maxElements: 400, timeoutMs: 4000 }).catch(() => null);
          const n = s?.elements.length ?? 0;
          words = s?.elements.map((e) => e.name) ?? [];
          const still = n >= 8 && n === last;
          last = n;
          if (!still) await sleep(800);
          return still;
        }, 30_000);
        // Those documents may be the owner's, and its buttons open or drop them.
        if (offersOldWork(words)) throw new Skipped(`${name} is offering documents from an earlier session, which may be the owner’s`);
      }
    },
    settle: async (desk) => {
      if (real.settleMs) await sleep(real.settleMs);
      for (const [name, appId] of [...Object.entries(pids).map(([n, pid]) => [n, `pid:${pid}`] as const), ...Object.entries(closed)]) {
        const s = await desk.snapshot({ appId, maxElements: 600, timeoutMs: 4000 }).catch(() => null);
        ground.shown[name] = { title: s?.window?.title ?? '', words: s?.elements.flatMap((e) => [e.name, e.value ?? '', e.description ?? ''].filter(Boolean)) ?? [] };
      }
    },
    read: () => ({ state: { ...real.read(ground), files: filesIn(files) }, events }),
    close,
  };
}
