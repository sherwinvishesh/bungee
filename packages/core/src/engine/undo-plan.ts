// Decides, before a step runs, how it could be reversed (brief section 14.2).
// The plan is written to the journal with the intent, so it exists even if the
// step crashes half-way.

import type { ClipboardContents, ElementState, SnapshotElement, Target, WindowInfo } from '@bungee/driver';
import type { ModelAction } from '../actions/types';
import type { OsFamily } from '../instant/commands';
import { parseCombo } from '../gate/gate';
import type { Verdict } from '../gate/gate';
import { placeOf, type Reversibility, type Undo } from './journal';

export interface UndoContext {
  action: ModelAction;
  target: SnapshotElement | null;
  /** How the driver should find the target again. */
  targetRef: Target | null;
  before: ElementState | null;
  verdict: Verdict;
  os: OsFamily;
  appId: string | null;
  frontmostAppId: string | null;
  clipboard: ClipboardContents | null;
  /** For a radio button: the one in its group that was on before. Turning that back on is the undo. */
  radioWasOn?: Target | null;
  /** The window a key press goes to, for keys that minimise or go full screen. */
  window?: WindowInfo | null;
}

/** Keys that only minimise a window or take it full screen, per system. `meta` and `super` read as `cmd`. */
const WINDOW_KEYS: Record<OsFamily, ReadonlySet<string>> = {
  mac: new Set(['cmd+m', 'cmd+ctrl+f']),
  win: new Set(['cmd+down', 'cmd+up', 'f11']),
  linux: new Set(['cmd+h', 'cmd+up', 'cmd+down', 'f11']),
};

export function isWindowKey(os: OsFamily, keys: string): boolean {
  return WINDOW_KEYS[os].has(parseCombo(keys).canonical);
}

export interface UndoPlan {
  undo: Undo[];
  reversibility: Reversibility;
  why?: string;
}

const TOGGLES = new Set(['checkbox', 'switch', 'radio']);
const TEXT_ROLES = new Set(['textfield', 'textarea', 'searchfield', 'combobox']);
const FOCUS_ONLY = new Set(['tab', 'menu', 'menubar', 'popup', 'combobox', 'row', 'cell', 'list', 'listitem', 'textfield', 'textarea', 'searchfield', 'webarea', 'group', 'text', 'heading', 'image', 'scrollarea', 'window']);
/** Keys that only move focus, the caret or the view. */
const MOVE_KEYS = new Set(['tab', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'escape']);
/** Keys that edit the focused text. */
const EDIT_KEYS = new Set(['backspace', 'delete', 'enter', 'space']);

/** Most text a step may save. Bigger values are not saved and the step is marked "may not snap back". */
export const MAX_SAVED_TEXT = 1_000_000;

export function planUndo(c: UndoContext): UndoPlan {
  if (c.verdict.reversibility === 'cannot') {
    return { undo: [], reversibility: 'cannot', why: c.verdict.why || "This can't be undone." };
  }
  const t = c.targetRef;
  const el = c.target;
  const value = c.before?.value;
  const savedText = typeof value === 'string' && value.length <= MAX_SAVED_TEXT;
  // A radio button cannot be turned off on its own; its group goes back by turning the old one on.
  const radioBack = (): UndoPlan => {
    if (c.before?.checked === true) return { undo: [], reversibility: 'can' };
    if (c.radioWasOn) return { undo: [{ kind: 'set-checked', target: c.radioWasOn, checked: true }], reversibility: 'can' };
    return { undo: [], reversibility: 'may-not', why: "Bungee couldn't tell which choice was picked before." };
  };
  const setBack = (): Undo[] => (t && savedText ? [{ kind: 'set-value', target: t, value: value as string, ...(c.before?.selection ? { selection: c.before.selection } : {}) }] : []);

  switch (c.action.do) {
    case 'fill':
    case 'type': {
      if (el?.secure) return { undo: [], reversibility: 'may-not', why: 'Bungee never saves what is in a password field.' };
      const u = setBack();
      if (u.length) return { undo: u, reversibility: 'can' };
      if (c.appId) return { undo: [{ kind: 'app-undo', appId: c.appId, count: 1 }], reversibility: 'may-not', why: "Bungee couldn't read the field first, so it will try the app's own undo." };
      return { undo: [], reversibility: 'may-not', why: "Bungee couldn't read the field first." };
    }
    case 'check': {
      if (el?.role === 'radio' && c.action.on) return radioBack();
      if (t && c.before?.checked !== undefined) return { undo: [{ kind: 'set-checked', target: t, checked: c.before.checked }], reversibility: 'can' };
      return { undo: [], reversibility: 'may-not', why: "Bungee couldn't read the setting first." };
    }
    case 'set': {
      if (t && typeof value === 'string' && value !== '') {
        const el = c.target;
        const span = el?.min !== undefined && el.max !== undefined ? Math.abs(el.max - el.min) : Math.abs(Number(value)) || 1;
        return { undo: [{ kind: 'set-value', target: t, value, near: Math.max(0.5, span * 0.015) }], reversibility: 'can' };
      }
      return { undo: [], reversibility: 'may-not', why: "Bungee couldn't read where it was first." };
    }
    case 'drag':
      return { undo: [], reversibility: 'may-not', why: 'Bungee cannot tell where a drag left things, so it cannot put them back.' };
    case 'select': {
      if (t && c.before?.selectedOption !== undefined) return { undo: [{ kind: 'select', target: t, option: c.before.selectedOption }], reversibility: 'can' };
      return { undo: [], reversibility: 'may-not', why: "Bungee couldn't read the choice first." };
    }
    case 'click': {
      if (el?.role === 'radio' && !('right' in c.action && c.action.right)) return radioBack();
      if (el && TOGGLES.has(el.role) && t && c.before?.checked !== undefined && !('right' in c.action && c.action.right)) {
        return { undo: [{ kind: 'set-checked', target: t, checked: c.before.checked }], reversibility: 'can' };
      }
      if (el?.role === 'link') return { undo: [], reversibility: 'may-not', why: 'A link can open or change a page in ways Bungee cannot reverse.' };
      // These only move focus or the view, or select something. Nothing is lost if they are left.
      if (el && FOCUS_ONLY.has(el.role) && !('right' in c.action && c.action.right)) return { undo: [], reversibility: 'can' };
      return { undo: [], reversibility: 'may-not', why: 'Bungee cannot tell what this click changed.' };
    }
    case 'key': {
      const combo = parseCombo(c.action.keys);
      const mods = [...combo.mods];
      const copyKey = c.os === 'mac' ? 'cmd' : 'ctrl';
      const isClipboardWrite = mods.length === 1 && mods[0] === copyKey && (combo.key === 'c' || combo.key === 'x');
      const isPaste = mods.length === 1 && mods[0] === copyKey && combo.key === 'v';
      const undo: Undo[] = [];
      if (isClipboardWrite && c.clipboard?.text !== undefined && c.clipboard.text.length <= MAX_SAVED_TEXT && c.clipboard.otherTypes.length === 0) {
        undo.push({ kind: 'restore-clipboard', text: c.clipboard.text });
      } else if (isClipboardWrite) {
        return { undo: [], reversibility: 'may-not', why: 'The clipboard held something Bungee cannot save, like a picture.' };
      }
      if (mods.length === 0 && MOVE_KEYS.has(combo.key)) return { undo, reversibility: 'can' };
      // Enter in a one-line field usually submits something, so it is not just an edit.
      const editKey = EDIT_KEYS.has(combo.key) && (combo.key !== 'enter' || el?.role === 'textarea');
      const editsText = el && TEXT_ROLES.has(el.role) && ((mods.length === 0 && (editKey || combo.key.length === 1)) || isPaste || (isClipboardWrite && combo.key === 'x'));
      if (editsText) {
        const u = setBack();
        if (!u.length) return { undo, reversibility: 'may-not', why: "Bungee couldn't read the field first." };
        return { undo: [...undo, ...u], reversibility: 'can' };
      }
      if (isClipboardWrite && combo.key === 'c') return { undo, reversibility: 'can' };
      if (isWindowKey(c.os, c.action.keys) && c.window && !c.window.app.isOwn) {
        return { undo: [...undo, { kind: 'window-frame', appId: c.window.app.appId, window: c.window.id, was: placeOf(c.window) }], reversibility: 'can' };
      }
      return { undo, reversibility: 'may-not', why: `Bungee cannot tell what ${c.action.keys} changed.` };
    }
    case 'scroll':
      return { undo: [], reversibility: 'can' };
    case 'open':
      // Completed after acting, when the driver says whether it started the app or opened a window.
      return { undo: c.frontmostAppId ? [{ kind: 'activate-app', appId: c.frontmostAppId }] : [], reversibility: 'can' };
    case 'go':
      // The page opens in a tab of its own. Which tab that is cannot be told for sure later, so it is left open.
      return { undo: c.frontmostAppId ? [{ kind: 'activate-app', appId: c.frontmostAppId }] : [], reversibility: 'may-not', why: 'The page Bungee opened stays open in the browser.' };
    case 'switch':
      return { undo: c.frontmostAppId ? [{ kind: 'activate-app', appId: c.frontmostAppId }] : [], reversibility: 'can' };
    case 'wait':
    case 'ask':
    case 'done':
    case 'fail':
      return { undo: [], reversibility: 'can' };
    // The file tools plan their own reversal (files/tools.ts); they never reach here.
    case 'list':
    case 'rename':
    case 'move':
    case 'copy':
    case 'bin':
      return { undo: [], reversibility: 'may-not', why: 'File steps are planned by the file tools.' };
  }
}
