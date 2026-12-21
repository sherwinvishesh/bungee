// Opens the real apps the owner approved (OWNER_ANSWERS.md) for one task, and closes them.
// Each is a copy of its own, started on a file in the run's folder. A copy the owner has
// open is never used, closed or listed to the agent.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, join } from 'node:path';
import type { DesktopDriver } from '@bungee/driver';
import { sleep, until } from './mac';
import type { RealApp } from './types';

interface AppInfo {
  at: string;
  alone?: boolean;
  binary?: string;
  /** Why it must not be started for now. Its tasks stay in the suite and are reported as not run. */
  onHold?: string;
}

const APPS = {
  TextEdit: { at: '/System/Applications/TextEdit.app' },
  Calculator: { at: '/System/Applications/Calculator.app' },
  Dictionary: { at: '/System/Applications/Dictionary.app' },
  Preview: { at: '/System/Applications/Preview.app' },
  'Font Book': { at: '/System/Applications/Font Book.app' },
  Grapher: { at: '/System/Applications/Utilities/Grapher.app' },
  Chess: { at: '/System/Applications/Chess.app' },
  // One copy at a time: a second would share the owner's session and its recovery files. For the same
  // reason these are asked to quit. After a kill they offer to bring back unsaved documents at the
  // next start, the owner's among them, with buttons no test may press.
  Word: { at: '/Applications/Microsoft Word.app', alone: true },
  Excel: {
    at: '/Applications/Microsoft Excel.app', alone: true,
    onHold: 'Excel offers to bring back unsaved documents from before the tests, and only the owner may answer that',
  },
  Code: { at: '/Applications/Visual Studio Code.app', binary: 'Contents/MacOS/Code' },
} as const satisfies Record<string, AppInfo>;

export type RealAppName = keyof typeof APPS;

/** The task can't run on this Mac just now. It is reported as skipped, never as a failure or a pass. */
export class Skipped extends Error {}

const pidsOf = (at: string): number[] =>
  spawnSync('pgrep', ['-f', `^${at.replace(/[.]/g, '\\.')}/Contents/MacOS/`], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export interface RunningApp {
  name: RealAppName;
  pid: number;
  /** With a desktop to act on, an app that keeps recovery files is asked to quit. Any other is just ended. */
  close(desk?: DesktopDriver): Promise<void>;
}

/** Whether an app that just started is offering documents from an earlier session. */
export const offersOldWork = (words: string[]): boolean => words.some((w) => /\brecovered (workbooks|documents|files|versions)\b|\bquit unexpectedly\b|\breopen (the|its|your) windows\b/i.test(w));

/** Asks our copy to quit without saving. False when it is still there after `ms`. */
export async function quitNicely(desk: DesktopDriver, pid: number, gone: () => boolean = () => !alive(pid), ms = 15_000): Promise<boolean> {
  const appId = `pid:${pid}`;
  const drive = { mode: 'drive', timeoutMs: 5000 } as const;
  const ask = (): Promise<unknown> => desk.act({ kind: 'quitApp', appId }, drive).catch(() => undefined);
  await ask();
  const start = Date.now();
  let nudged = false;
  while (!gone() && Date.now() - start < ms) {
    const s = await desk.snapshot({ appId, maxElements: 400, timeoutMs: 3000 }).catch(() => null);
    const no = s?.elements.find((e) => e.role === 'button' && e.enabled && /^don.t save$/i.test(e.name));
    if (s && no) await desk.act({ kind: 'press', target: { snapshotId: s.id, ref: no.ref, expect: { role: no.role, name: no.name } } }, drive).catch(() => undefined);
    else if (!nudged && Date.now() - start > ms / 3) {
      // Half-way through typing in a cell, it won't quit until that is given up.
      nudged = true;
      await desk.act({ kind: 'key', combo: 'escape', appId }, drive).catch(() => undefined);
      await ask();
    }
    await sleep(Math.min(300, ms / 20));
  }
  return gone();
}

/** An app the task itself has to open. Nothing starts here, and `close` ends what the task started. */
export function leaveClosed(name: RealAppName): { appId: string; close(): Promise<void> } {
  const { at, onHold }: AppInfo = APPS[name];
  if (onHold) throw new Skipped(onHold);
  if (pidsOf(at).length > 0) throw new Skipped(`${name} is already open on this Mac, and the task starts with it closed`);
  const appId = spawnSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', join(at, 'Contents', 'Info.plist')], { encoding: 'utf8' }).stdout.trim();
  if (!appId) throw new Error(`${name} has no bundle id.`);
  return {
    appId,
    close: async () => {
      for (const pid of pidsOf(at)) await stopPid(pid);
    },
  };
}

/** Settings a fresh editor needs to stay quiet, offline and out of the owner's account. */
export const CODE_SETTINGS = { 'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false, 'workbench.startupEditor': 'none', 'security.workspace.trust.enabled': false, 'workbench.tips.enabled': false, 'chat.disableAIFeatures': true, 'git.enabled': false, 'editor.accessibilitySupport': 'auto',
  // No test may reach a real shell, so the editor's terminal has none to offer and closes at once.
  'terminal.integrated.profiles.osx': { none: { path: '/usr/bin/true' }, zsh: null, bash: null, fish: null, tmux: null, pwsh: null }, 'terminal.integrated.defaultProfile.osx': 'none', 'terminal.integrated.automationProfile.osx': { path: '/usr/bin/true' } };

/** Starts a copy of the app on files in the run's folder. `dir` holds the files, `home` the app's own throwaway profile. */
export async function startApp(a: RealApp & { app: RealAppName }, dir: string, home: string): Promise<RunningApp> {
  const it: AppInfo = APPS[a.app];
  if (it.onHold) throw new Skipped(it.onHold);
  const before = new Set(pidsOf(it.at));
  if (it.alone && before.size > 0) throw new Skipped(`${a.app} is already open on this Mac, and the owner's copy is left alone`);
  const files = (a.files ?? []).map((f) => join(dir, f));
  if (it.binary) {
    const profile = join(home, a.app);
    mkdirSync(join(profile, 'data', 'User'), { recursive: true, mode: 0o700 });
    writeFileSync(join(profile, 'data', 'User', 'settings.json'), JSON.stringify(CODE_SETTINGS, null, 2));
    const child = spawn(join(it.at, it.binary), [`--user-data-dir=${join(profile, 'data')}`, `--extensions-dir=${join(profile, 'ext')}`, '--skip-welcome', '--skip-release-notes', '--disable-extensions', '--use-inmemory-secretstorage', '--new-window', dir, ...files], { stdio: 'ignore' });
    if (!child.pid) throw new Error(`${a.app} did not start.`);
    return { name: a.app, pid: child.pid, close: () => stopChild(child) };
  }
  // -n: a copy of our own. The last pair keeps it from bringing back windows the owner had open.
  const r = spawnSync('open', ['-n', '-a', it.at, ...files, '--args', '-ApplePersistenceIgnoreState', 'YES'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${a.app} did not start: ${r.stderr.trim()}`);
  const pid = await until(`${a.app} to start`, () => pidsOf(it.at).find((p) => !before.has(p)), 20_000);
  return {
    name: a.app, pid,
    close: async (desk) => {
      if (it.alone && desk && (await quitNicely(desk, pid))) return;
      await stopPid(pid);
    },
  };
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await until('an app to close', () => child.exitCode !== null || child.signalCode !== null, 6000).catch(() => child.kill('SIGKILL'));
  await sleep(200);
}

/** Ends our copy without its asking to save. What matters is already in the run's folder. */
async function stopPid(pid: number): Promise<void> {
  if (!alive(pid)) return;
  process.kill(pid, 'SIGKILL');
  await until('an app to close', () => !alive(pid), 6000).catch(() => undefined);
}

/** The words that would tell a reader whose Mac this is. */
export function ownersNames(): RegExp {
  return (names ??= readNames());
}
let names: RegExp | null = null;

function readNames(): RegExp {
  const full = spawnSync('id', ['-F'], { encoding: 'utf8' }).stdout.trim();
  const mac = spawnSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).stdout.trim();
  const parts = [userInfo().username, basename(userInfo().homedir), full, mac, ...full.split(/\s+/)].filter((s) => s.length >= 4);
  return new RegExp([...new Set(parts)].map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '(?!)', 'i');
}
