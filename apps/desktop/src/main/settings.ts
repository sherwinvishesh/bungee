// The person's settings, in a small JSON file in Bungee's own data folder.
// Settings and onboarding screens come later (milestone M7); this keeps the
// shortcut, mode and approval level so they survive a restart.

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ApprovalLevel } from '@bungee/core';
import type { ModeName } from '../shared/ipc';

export const SETTINGS_VERSION = 1;

export interface Settings {
  version: number;
  shortcut: string;
  mode: ModeName;
  level: ApprovalLevel;
}

/**
 * Command (or Control) + Shift + Space. Command+Space is Spotlight, Control+Space
 * and Control+Option+Space switch input sources, and Option+Space is used by
 * other assistant apps.
 */
export const DEFAULT_SHORTCUT = 'CommandOrControl+Shift+Space';

export const DEFAULTS: Settings = { version: SETTINGS_VERSION, shortcut: DEFAULT_SHORTCUT, mode: 'background', level: 'smart' };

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
  };
}

export class SettingsStore {
  private value: Settings;
  private readonly path: string;

  constructor(dir: string) {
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
    writeFileSync(tmp, `${JSON.stringify(this.value, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.path);
    return this.value;
  }
}

/** An accelerator as people read it: ⌘⇧Space on a Mac, Ctrl+Shift+Space elsewhere. */
export function prettyShortcut(acc: string, platform = process.platform): string {
  const mac = platform === 'darwin';
  const words: Record<string, string> = mac
    ? { commandorcontrol: '⌘', cmdorctrl: '⌘', command: '⌘', cmd: '⌘', control: '⌃', ctrl: '⌃', shift: '⇧', alt: '⌥', option: '⌥' }
    : { commandorcontrol: 'Ctrl+', cmdorctrl: 'Ctrl+', control: 'Ctrl+', ctrl: 'Ctrl+', shift: 'Shift+', alt: 'Alt+', super: 'Super+' };
  return acc
    .split('+')
    .map((p) => words[p.toLowerCase()] ?? p)
    .join('');
}
