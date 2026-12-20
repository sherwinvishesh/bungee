// Opens the place a task happens in, reads its ground truth, and closes it again.

import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Fieldwork } from './fieldwork';
import { sleep, until } from './mac';
import { SANDBOX, TestBrowser, type Placed } from './stage';
import type { SceneInstance, World, ZooEvent } from './types';
import type { ZooServer } from './zoo/server';

export interface Truth {
  state: Record<string, unknown>;
  events: ZooEvent[];
}

export interface Opened {
  /** The process whose windows the task is about. */
  pid: number;
  /** Web addresses the task may visit. */
  hosts: string[];
  /** The one folder the task may use. */
  dir: string;
  read(): Truth;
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
  const dir = mkdtempSync(join(SANDBOX, 'runs', 'r-'));
  const files = join(dir, 'files');
  mkdirSync(files, { mode: 0o700 });
  for (const [name, text] of Object.entries(i.files ?? {})) writeFileSync(join(files, name), text);
  const tidy = (): void => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  try {
    if (world === 'mac') {
      const f = Fieldwork.open(i.mac!, dir, at);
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
