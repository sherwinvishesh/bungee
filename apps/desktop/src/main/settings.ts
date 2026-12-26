// The person's settings, in a small JSON file in Bungee's own data folder:
// the shortcut, mode, approval level and model choice. Keys are not here; they
// are encrypted separately (keys.ts).

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { ApprovalLevel } from '@bungee/core';
import type { ModeName } from '../shared/ipc';
import { DEFAULT_CHOICE, parseChoice, type ModelChoice, type ScreenshotSetting } from '../shared/models';

export const SETTINGS_VERSION = 1;

export interface Settings {
  version: number;
  shortcut: string;
  mode: ModeName;
  level: ApprovalLevel;
  screenshots: ScreenshotSetting;
  model: ModelChoice;
  /** Folders the person approved for Bungee's file tools. Empty by default: the tools are off. */
  fileFolders: string[];
  /** How long, and how much, snap back keeps of files Bungee replaced. */
  vaultDays: number;
  vaultGb: number;
  /** Apps the person added to the built-in list: nothing from them is ever sent to a model. */
  excludedApps: string[];
  /** A task stops when its cost reaches this many US dollars. */
  maxCostUsd: number;
  /** Set when the person finishes the set-up guide. */
  onboarded: boolean;
  /** The step of the guide the person had got to. */
  guideAt: number;
  /** Push-to-talk in the bar. It works once the speech model is downloaded. */
  talk: boolean;
  /** What spoken words do: run like pressing Enter, or wait in the bar to be checked. */
  afterSpeaking: AfterSpeaking;
  /** Read Bungee's answers aloud with the computer's own voices. */
  spokenReplies: boolean;
  /** Keep Bungee's small pill at the bottom of the screen when it has nothing to show. */
  showPill: boolean;
  /**
   * Encrypt saved keys with the system's secret store (the Keychain on macOS). Off by
   * default: keys are saved in Bungee's folder, readable only by this user, so nothing
   * asks for a password. The owner chose this on 21 Dec 2026.
   */
  lockKeys: boolean;
}

export type AfterSpeaking = 'run' | 'fill';

/**
 * Command (or Control) + Shift + Space. Command+Space is Spotlight, Control+Space
 * and Control+Option+Space switch input sources, and Option+Space is used by
 * other assistant apps.
 */
export const DEFAULT_SHORTCUT = 'CommandOrControl+Shift+Space';

export const DEFAULTS: Settings = { version: SETTINGS_VERSION, shortcut: DEFAULT_SHORTCUT, mode: 'background', level: 'smart', screenshots: 'when-needed', model: DEFAULT_CHOICE, fileFolders: [], vaultDays: 7, vaultGb: 2, excludedApps: [], maxCostUsd: 1, onboarded: false, guideAt: 0, talk: true, afterSpeaking: 'run', spokenReplies: false, lockKeys: false, showPill: true };

export const MAX_FILE_FOLDERS = 20;

/**
 * Why a folder can't be approved for the file tools, or null if it can. Never the
 * whole disk or the whole home folder: the person picks the folders Bungee may touch.
 */
export function folderProblem(p: unknown, home = homedir()): string | null {
  if (typeof p !== 'string' || !p || p.length > 1024 || p.includes('\0') || !isAbsolute(p)) return 'That is not a folder path.';
  const r = resolve(p);
  if (r === resolve('/') || /^[A-Za-z]:\\?$/.test(r)) return 'Pick a folder, not the whole disk.';
  if (r === resolve(home)) return 'Pick a folder inside your home folder, not all of it.';
  return null;
}

/** Why Bungee can't use its data folder, and what to do, in plain words. */
export function dataFolderProblem(dir: string, err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === 'EACCES' || code === 'EPERM') {
    return `Bungee keeps its settings in “${dir}”, but that folder belongs to another user or is locked, so Bungee can’t make it private to you. Move the folder aside (Bungee makes a fresh one), or give it back to your user account, then open Bungee again. “bungee doctor” checks it.`;
  }
  if (code === 'ENOTDIR' || code === 'EEXIST') return `“${dir}” is a file, not a folder. Move it aside, then open Bungee again.`;
  return `Bungee couldn’t prepare its data folder “${dir}”: ${err instanceof Error ? err.message : String(err)}`;
}

export const MAX_EXCLUDED_APPS = 30;
export const COST_CAP_RANGE = { min: 0.05, max: 50 } as const;

/** An app name or bundle id as the person typed it, tidied, or null if it can't be one. */
export function cleanAppName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim().replace(/\s+/g, ' ');
  // eslint-disable-next-line no-control-regex
  return t.length >= 1 && t.length <= 100 && !/[\u0000-\u001f\u007f]/.test(t) ? t : null;
}

/** Tidied, without repeats (ignoring case), at most MAX_EXCLUDED_APPS. */
export function cleanAppList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of v) {
    const c = cleanAppName(x);
    if (!c || seen.has(c.toLowerCase())) continue;
    seen.add(c.toLowerCase());
    out.push(c);
  }
  return out.slice(0, MAX_EXCLUDED_APPS);
}

const num = (v: unknown, min: number, max: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback);

const MODES: readonly ModeName[] = ['preview', 'background', 'drive'];
const LEVELS: readonly ApprovalLevel[] = ['every-step', 'smart', 'free-run'];

/** Anything unreadable or out of range falls back to the default for that one value. */
export function parseSettings(raw: unknown): Settings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    version: SETTINGS_VERSION,
    shortcut: typeof o.shortcut === 'string' && o.shortcut.length > 0 && o.shortcut.length < 80 ? o.shortcut : DEFAULTS.shortcut,
    mode: MODES.includes(o.mode as ModeName) ? (o.mode as ModeName) : DEFAULTS.mode,
    level: LEVELS.includes(o.level as ApprovalLevel) ? (o.level as ApprovalLevel) : DEFAULTS.level,
    screenshots: o.screenshots === 'never' || o.screenshots === 'when-needed' ? o.screenshots : DEFAULTS.screenshots,
    model: parseChoice(o.model),
    fileFolders: Array.isArray(o.fileFolders) ? [...new Set(o.fileFolders.filter((f): f is string => folderProblem(f) === null).map((f) => resolve(f)))].slice(0, MAX_FILE_FOLDERS) : [],
    vaultDays: Math.round(num(o.vaultDays, 1, 90, DEFAULTS.vaultDays)),
    vaultGb: num(o.vaultGb, 0.1, 100, DEFAULTS.vaultGb),
    excludedApps: cleanAppList(o.excludedApps),
    maxCostUsd: Math.round(num(o.maxCostUsd, COST_CAP_RANGE.min, COST_CAP_RANGE.max, DEFAULTS.maxCostUsd) * 100) / 100,
    onboarded: o.onboarded === true,
    guideAt: Math.round(num(o.guideAt, 0, 5, 0)),
    talk: typeof o.talk === 'boolean' ? o.talk : DEFAULTS.talk,
    afterSpeaking: o.afterSpeaking === 'fill' || o.afterSpeaking === 'run' ? o.afterSpeaking : DEFAULTS.afterSpeaking,
    spokenReplies: o.spokenReplies === true,
    showPill: typeof o.showPill === 'boolean' ? o.showPill : DEFAULTS.showPill,
    lockKeys: o.lockKeys === true,
  };
}

export class SettingsStore {
  private value: Settings;
  private readonly path: string;

  /** `onUnsaved` hears when a change could not be written. The change still counts until Bungee quits. */
  constructor(dir: string, private readonly onUnsaved: (why: string) => void = () => undefined) {
    this.path = join(dir, 'settings.json');
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch {
      raw = null;
    }
    this.value = parseSettings(raw);
  }

  get(): Settings {
    return this.value;
  }

  update(patch: Partial<Settings>): Settings {
    this.value = parseSettings({ ...this.value, ...patch });
    const tmp = `${this.path}.tmp`;
    try {
      writeFileSync(tmp, `${JSON.stringify(this.value, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, this.path);
    } catch (e) {
      this.onUnsaved((e as NodeJS.ErrnoException).code === 'ENOSPC' ? 'the disk is full' : 'Bungee can’t write in its own folder');
    }
    return this.value;
  }
}

export { prettyShortcut } from '../shared/shortcut';
