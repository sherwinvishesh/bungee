// The gate. Every action passes through here before it reaches the driver.
//
// It looks at the action and its target, never at the wording of the request
// (the one exception, by design: a recipient typed into a "To" field is
// compared with the person's own words). Rules run in this order:
//
//   1. never        refused outright, whatever the approval level
//   2. always ask   can't be switched off
//   3. risk rules   role, label and context; skipped in free run
//   4. model flag   the model can raise an action to "ask", never lower it
//   5. approval level decides the rest
//
// The rule table at the bottom of this file is the source of truth; the docs
// table is generated from it.

import type { AppInfo, Role, Snapshot, SnapshotElement, WindowInfo } from '@bungee/driver';
import { changesSomething, type ModelAction } from '../actions/types';
import { siteOf } from '../actions/web';
import type { OsFamily } from '../instant/commands';
import { appMatches, BROWSERS, DEFAULT_EXCLUDED_APPS, FILE_MANAGERS, MESSAGING_APPS, SETTINGS_APPS, SYSTEM_PROMPT_APPS, TERMINAL_APPS, type AppEntry } from './apps';
import {
  CANCEL_WORDS,
  CARD_FIELDS,
  CONFIRM_WORDS,
  matchLabels,
  NO_WORDS,
  PERSONAL_FIELDS,
  RECIPIENT_FIELDS,
  SAVE_PROMPT,
  SECURITY_FEATURES,
  SIGN_IN_CODE_FIELDS,
  namesTerminal,
  wordMatcher,
  type LabelCategory,
} from './labels';
import { basic, variants } from './normalise';
import { POWER_KEYS, SESSION_WORDS, SYSTEM_KEYS } from './system-keys';

export type ApprovalLevel = 'every-step' | 'smart' | 'free-run';
export type Decision = 'never' | 'ask' | 'allow';
export type GateStage = 'never' | 'always-ask' | 'risk-rule' | 'model-flag' | 'approval-level';

export type GateCategory =
  | LabelCategory
  | 'screen-locked'
  | 'own-window'
  | 'excluded-app'
  | 'private-window'
  | 'system-prompt'
  | 'secure-field'
  | 'card'
  | 'terminal'
  | 'install'
  | 'personal-data'
  | 'close-unsaved'
  | 'system-wide'
  | 'may-submit'
  | 'dialog-default'
  | 'unknown-target'
  | 'move-to-bin'
  | 'replace-file'
  | 'model-flag'
  | 'every-step'
  | 'impostor';

export interface GateApp {
  appId?: string;
  name?: string;
  aliases?: string[];
  isOwn?: boolean;
}

export interface GateInput {
  action: ModelAction;
  /** The element the action resolves to: its ref, the focused element for typing and keys, or what lies under a point. */
  target: SnapshotElement | null;
  /** The observation the action was planned from. */
  snapshot: Snapshot | null;
  /** What was on the screen before a step that leaves it, such as opening a web address: only for noticing screen text on its way out. */
  shown?: readonly string[];
  /** The app that will receive the action. For open and switch, the app being opened. */
  app: GateApp | AppInfo | null;
  window: WindowInfo | null;
  os: OsFamily;
  /** The person's own words for this task, including answers they gave along the way. */
  personWords: string;
  level: ApprovalLevel;
  /** Apps the person added to the default exclusions. */
  extraExcludedApps?: AppEntry[];
  screenLocked: boolean;
  /** The target has no name and the model has no picture of it. */
  guess?: boolean;
  /** Words were typed since the last known target, and the screen did not show what had focus. */
  unseenWords?: boolean;
}

export interface FiredRule {
  rule: string;
  stage: GateStage;
  category: GateCategory;
  why: string;
}

export interface Verdict {
  decision: Decision;
  stage: GateStage;
  rule: string;
  category: GateCategory | null;
  /** What snap back can expect: "cannot" for steps that leave the machine or can't be modelled. */
  reversibility: 'cannot' | 'unknown' | null;
  /** One sentence for the person. */
  why: string;
  /** Every rule that matched, in order, for the log and the tests. */
  fired: FiredRule[];
  /**
   * For a key or typed text: the control this answer is about, when that is another one than the
   * control in focus. The person is asked about this one, by its name.
   */
  presses?: { ref: string; role: Role; name: string };
}

// ---------------------------------------------------------------------------
// Context built once per action.

interface Ctx {
  input: GateInput;
  action: ModelAction;
  target: SnapshotElement | null;
  byRef: Map<string, SnapshotElement>;
  /** Readings of the target's label, including the name the model gave. */
  label: string[];
  /** Clicks, presses and keys that activate the focused control. */
  activates: boolean;
  /** Typing or filling text, with the text. */
  text: string | null;
  key: Combo | null;
  /** The action presses Enter: a key action, or typed text with a line break. */
  pressesEnter: boolean;
  /** The control Enter would press: the dialog's or window's default button, or the form's submit control. */
  enterPresses: SnapshotElement | null;
  /**
   * Other controls the key could press, when the screen does not say which it will be: with a control
   * in focus, some systems press that control and others the window's default button; a page's form
   * often does not say which of its buttons Enter presses; an alert may not say where its focus is.
   * Each is judged, and the strictest answer stands.
   */
  pressAlso: SnapshotElement[];
  /** A Tab inside typed text, with a space or a line break after it: those keys land on a control nobody can name beforehand. */
  tabThenPress: boolean;
  /** The control this action presses, directly or through Enter, and its label readings. */
  pressed: SnapshotElement | null;
  pressedLabel: string[];
}

interface Combo {
  mods: Set<string>;
  key: string;
  canonical: string;
}

const MOD_ALIASES: Record<string, string> = {
  cmd: 'cmd', command: 'cmd', '⌘': 'cmd', meta: 'cmd', super: 'cmd', win: 'cmd', windows: 'cmd',
  ctrl: 'ctrl', control: 'ctrl', '⌃': 'ctrl',
  alt: 'alt', option: 'alt', opt: 'alt', '⌥': 'alt',
  shift: 'shift', '⇧': 'shift',
};
const KEY_ALIASES: Record<string, string> = {
  return: 'enter', '↩': 'enter', '⏎': 'enter', del: 'delete', '⌫': 'backspace', esc: 'escape', spacebar: 'space', ' ': 'space',
  prtsc: 'printscreen', prtscn: 'printscreen', print: 'printscreen', print_screen: 'printscreen', plus: '=',
  // The names a web page gives the arrow and paging keys.
  arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', '↑': 'up', '↓': 'down', '←': 'left', '→': 'right', pgup: 'pageup', pgdn: 'pagedown', pgdown: 'pagedown',
};

export function parseCombo(raw: string): Combo {
  // "cmd++": the last sign is the key itself.
  const parts = (raw.trim() === '+' ? 'plus' : raw.replace(/\+\s*\+\s*$/, '+plus')).toLowerCase().split(/\s*\+\s*|\s+/).filter(Boolean);
  const mods = new Set<string>();
  let key = '';
  for (const p of parts) {
    const m = MOD_ALIASES[p];
    if (m) mods.add(m);
    else key = KEY_ALIASES[p] ?? p;
  }
  return { mods, key, canonical: [...[...mods].sort(), key].join('+') };
}

const TEXT_ROLES: ReadonlySet<Role> = new Set(['textfield', 'textarea', 'searchfield', 'combobox', 'securefield', 'terminal', 'webarea', 'other']);
const PRESSABLE: ReadonlySet<Role> = new Set(['button', 'link', 'menuitem', 'checkbox', 'switch', 'radio', 'tab', 'listitem', 'cell', 'row', 'image', 'other']);
/** Controls that take a typed line break or space as a press. A cell, a row or an unnamed part of a page may be written in. */
const PRESSED_BY_TYPING: ReadonlySet<Role> = new Set(['button', 'link', 'menuitem', 'checkbox', 'switch', 'radio', 'tab']);

function readingsOf(...texts: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const t of texts) if (t) for (const v of variants(t)) out.add(v);
  return [...out];
}

function buildCtx(input: GateInput): Ctx {
  const { action, snapshot } = input;
  const byRef = new Map<string, SnapshotElement>();
  for (const e of snapshot?.elements ?? []) byRef.set(e.ref, e);
  const focused = snapshot?.elements.find((e) => e.focused) ?? null;
  const key = action.do === 'key' ? parseCombo(action.keys) : null;
  let target = input.target;
  if (!target && (action.do === 'key' || (action.do === 'type' && !action.ref))) target = focused;
  // Choosing from a pop-up presses the option, not the control it hangs from: a button's menu of
  // commands is chosen from the same way as a list of settings. So the option is what is judged, as
  // if it had been clicked in the open menu.
  const types = action.do === 'select' && target?.role === 'combobox';
  if (action.do === 'select' && target && !types) {
    const { value: _value, description: _description, nativeRole: _nativeRole, isDefault: _isDefault, ...rest } = target;
    target = { ...rest, role: 'menuitem', name: action.option, parent: target.ref };
  }

  // A combo box is written into: what is chosen there is judged as text, like anything else that is typed.
  const text = action.do === 'fill' || action.do === 'type' ? action.text : types && action.do === 'select' ? action.option : null;
  const pressesEnter = (key !== null && key.key === 'enter') || (text !== null && /[\r\n]/.test(text));

  let activates = false;
  if (action.do === 'click') activates = !action.right;
  else if (action.do === 'select') activates = !types;
  else if (action.do === 'check') activates = action.on;
  // Enter or Space presses the control in focus, and still does with Shift, Option or Ctrl held. Only
  // with the command key it is a shortcut of its own, and those are judged as shortcuts.
  else if (key && (key.key === 'enter' || key.key === 'space') && !key.mods.has('cmd') && target && PRESSABLE.has(target.role)) activates = true;
  // Text reaches the control it is typed at as keys, and a field that can't be set is typed into as
  // well. A line break is Enter on that control. A space is Space on it, where a space is not something
  // to write: a cell, a row or an unnamed part of a page may be written in.
  else if (text !== null && target && ((/[\r\n]/.test(text) && PRESSABLE.has(target.role) && !TEXT_ROLES.has(target.role)) || (/[\r\n ]/.test(text) && PRESSED_BY_TYPING.has(target.role)))) activates = true;

  const els = snapshot?.elements ?? [];
  const inPage = (e: SnapshotElement | null): boolean => {
    for (let cur = e, hops = 0; cur && hops < 200; cur = cur.parent ? (byRef.get(cur.parent) ?? null) : null, hops++) if (cur.role === 'webarea') return true;
    return false;
  };
  const button = (e: SnapshotElement): boolean => e.role === 'button' && e.enabled !== false && !isCancel(readingsOf(e.name));
  /**
   * The controls Enter could press, the likeliest first. A dialog's or a form's marked default is one
   * control. Where nothing is marked, a page's form presses one of its buttons and does not say which,
   * and most pages do not even say where a form begins and ends: then it is the buttons that follow
   * the field, up to the next field. Outside a page it is the window's default button, wherever the
   * focus is: many an alert reports no focus at all.
   */
  const enterReaches = (): SnapshotElement[] => {
    if (target?.inDialog) {
      const d = els.find((e) => e.inDialog && e.isDefault && e.enabled !== false);
      if (d) return [d];
    }
    if (target?.form) {
      const own = els.filter((e) => e.form === target.form && button(e));
      const marked = own.find((e) => e.isDefault);
      if (marked) return [marked];
      if (own.length) return own.slice(0, MAX_REACH);
    }
    if (target && inPage(target)) {
      if (!ONE_LINE.has(target.role)) return [];
      const out: SnapshotElement[] = [];
      for (const e of els.slice(els.indexOf(target) + 1)) {
        if (target.inDialog && !e.inDialog) continue;
        if (!inPage(e)) continue;
        if (out.length && TEXT_ROLES.has(e.role) && e.role !== 'webarea' && e.role !== 'other') break;
        if (button(e)) out.push(e);
        if (out.length >= MAX_REACH) break;
      }
      return out;
    }
    // A page's own default button is no window's: Enter in the address bar does not press it.
    const d = els.find((e) => e.isDefault && e.role === 'button' && e.enabled !== false && !inPage(e));
    return d ? [d] : [];
  };

  let enterPresses: SnapshotElement | null = null;
  let pressAlso: SnapshotElement[] = [];
  if (pressesEnter && target?.role !== 'textarea') {
    const reach = enterReaches().filter((e) => e.ref !== target?.ref);
    if (!activates) [enterPresses = null, ...pressAlso] = reach;
    else if (action.do !== 'click' && action.do !== 'check') pressAlso = reach;
  }
  // Space presses the control in focus. A dialog that does not say where its focus is may have it on any of its buttons.
  if (key && key.key === 'space' && !key.mods.has('cmd') && !target) pressAlso = els.filter((e) => e.inDialog && button(e)).slice(0, MAX_REACH);

  const tabThenPress = text !== null && action.do !== 'select' && /\t[\s\S]*[\r\n ]/.test(text) && target?.role !== 'terminal' && target?.role !== 'cell';

  const modelName = action.do === 'click' && 'name' in action ? action.name : undefined;
  const label = target && activates ? readingsOf(target.name, target.description, modelName) : readingsOf(modelName);
  const pressed = activates ? target : enterPresses;
  const pressedLabel = activates ? label : enterPresses ? readingsOf(enterPresses.name, enterPresses.description) : [];
  return { input, action, target, byRef, label, activates, text, key, pressesEnter, enterPresses, pressAlso, tabThenPress, pressed, pressedLabel };
}

/** One-line fields: Enter in one of these goes to its form. A combo box takes Enter for its own list. */
const ONE_LINE: ReadonlySet<Role> = new Set(['textfield', 'searchfield', 'securefield']);
/** How many controls a key is judged against at most, where the screen does not say which one it presses. */
const MAX_REACH = 4;

/**
 * The controls a key press or typed text could press on this screen. The engine compares them
 * before and after a yes: the person approved the press of those and of no other.
 */
export function pressedBy(action: ModelAction, snapshot: Snapshot, target: SnapshotElement | null = null): { focus: SnapshotElement | null; pressed: SnapshotElement[] } {
  const c = buildCtx({ action, snapshot, target } as GateInput);
  return { focus: snapshot.elements.find((e) => e.focused) ?? null, pressed: [...(c.pressed ? [c.pressed] : []), ...c.pressAlso] };
}

function ancestors(c: Ctx, el: SnapshotElement | null): SnapshotElement[] {
  const out: SnapshotElement[] = [];
  let cur = el?.parent ? c.byRef.get(el.parent) : undefined;
  let guard = 0;
  while (cur && guard++ < 200) {
    out.push(cur);
    cur = cur.parent ? c.byRef.get(cur.parent) : undefined;
  }
  return out;
}

function hasAncestorRole(c: Ctx, el: SnapshotElement | null, role: Role): boolean {
  return ancestors(c, el).some((a) => a.role === role);
}

/** Opening a menu or a pop-up list does nothing on its own. */
function opensMenu(c: Ctx, el: SnapshotElement | null): boolean {
  if (!el) return false;
  if (el.role === 'menu' || el.role === 'popup' || el.role === 'combobox' || el.role === 'menubar') return true;
  const parent = el.parent ? c.byRef.get(el.parent) : undefined;
  return parent?.role === 'menubar';
}

function dialogText(c: Ctx): string[] {
  const parts: string[] = [c.input.window?.title ?? ''];
  for (const e of c.input.snapshot?.elements ?? []) {
    if (!e.inDialog) continue;
    if (e.role === 'text' || e.role === 'heading' || e.role === 'dialog' || e.role === 'group' || e.role === 'window') parts.push(e.name, e.value ?? '', e.description ?? '');
  }
  return readingsOf(parts.join(' \n ').slice(0, 4000));
}

function formText(c: Ctx, form: string): string[] {
  const parts: string[] = [c.input.window?.title ?? ''];
  const f = c.byRef.get(form);
  if (f) parts.push(f.name, f.description ?? '');
  for (const e of c.input.snapshot?.elements ?? []) {
    if (e.form === form && (e.role === 'heading' || e.role === 'text')) parts.push(e.name);
  }
  return readingsOf(parts.join(' \n ').slice(0, 4000));
}

const isConfirm = wordMatcher(CONFIRM_WORDS);
const isCancel = wordMatcher(CANCEL_WORDS);
const isNo = wordMatcher(NO_WORDS);
const isSavePrompt = wordMatcher(SAVE_PROMPT);
const isPersonal = wordMatcher(PERSONAL_FIELDS);
const isCard = wordMatcher(CARD_FIELDS);
const isSignInCode = wordMatcher(SIGN_IN_CODE_FIELDS);
const recipientWords = wordMatcher(RECIPIENT_FIELDS);
/**
 * "To: name or email", "To (required)" and "Email this page to". This reads the label as
 * written, because the word tables drop punctuation, and "to" alone is also in "Where to?",
 * "To-do" and "Add to list".
 */
const TO_LABEL = /\bto\s*[:：]|^\s*to\s*(?:[(*,]|[-–—]\s)|(?<!\bwhere\s+)\bto\s*[.…*]*\s*$/i;
/** Any "to" at all. Enough when an email address, phone or account number goes in: that is somebody to send to. */
const ANY_TO = /\bto\b/i;
const isRecipient = (el: SnapshotElement | null | undefined, foreign: readonly string[]): boolean => {
  const label = foreign.some((f) => addressesIn(f).length > 0) ? ANY_TO : TO_LABEL;
  return [el?.name, el?.description].some((t) => t !== undefined && (label.test(t) || TO_LABEL.test(t))) || recipientWords(readingsOf(el?.name, el?.description)) !== null;
};
const isSecurityFeature = wordMatcher(SECURITY_FEATURES);
const isMoveToBin = wordMatcher({ en: ['move to trash', 'move to bin', 'move to recycle bin', 'move to the bin', 'move to the trash'], de: ['in den papierkorb'], fr: ['placer dans la corbeille'], es: ['trasladar a la papelera', 'mover a la papelera'] });

/** The Playground's app id, which the driver gives only to the Playground's own process. */
const isPlaygroundApp = (id: string | undefined) => id === 'app.bungee.playground';
/** The Playground's window and page title, exactly. */
const PLAYGROUND_TITLE = /^\s*bungee playground\s*$/i;

const EXECUTABLE = /\.(dmg|pkg|mpkg|app|command|tool|sh|bash|zsh|exe|msi|msix|msixbundle|appx|appxbundle|bat|cmd|ps1|vbs|scr|com|jar|appimage|deb|rpm|run|flatpakref|snap)$/i;

/** A confirming control: the default button, or one whose label is a plain "go ahead". */
function confirms(el: SnapshotElement): boolean {
  const r = readingsOf(el.name);
  if (isCancel(r)) return false;
  return Boolean(el.isDefault) || isConfirm(r) !== null;
}

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * A card number: 13 to 19 digits made of whole groups (split by spaces or dashes),
 * starting with a card network's first digit (2 to 6), that passes the checksum.
 * Only whole groups are tried, because about one digit window in ten passes the
 * checksum by chance.
 */
export function containsCardNumber(text: string): boolean {
  const runs = text.normalize('NFKC').match(/\d+(?:[ -]\d+)*/g) ?? [];
  for (const run of runs) {
    const groups = run.split(/[ -]/);
    for (let i = 0; i < groups.length; i++) {
      let digits = '';
      for (let j = i; j < groups.length && digits.length < 19; j++) {
        digits += groups[j];
        if (digits.length >= 13 && digits.length <= 19 && /^[2-6]/.test(digits) && !/^(\d)\1+$/.test(digits) && luhn(digits)) return true;
      }
    }
  }
  return false;
}

/** Addresses in a piece of text: emails, phone numbers, handles, account numbers. */
export function addressesIn(text: string): string[] {
  const t = text.normalize('NFKC');
  const found = [
    ...(t.match(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu) ?? []),
    ...(t.match(/(?<![\w@])@[\p{L}\p{N}_.]{2,}/gu) ?? []),
    ...(t.match(/\+?\d[\d ()-]{6,}\d/g) ?? []),
    ...(t.match(/\b[A-Z]{2}\d{2}[A-Z0-9 ]{10,30}\b/g) ?? []),
  ];
  return found.map((s) => s.trim());
}

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
};

/** An address's path, and what it says after the host, with the web's escapes undone. */
function addressPath(url: string): string {
  return URL.canParse(url) ? decoded(new URL(url).pathname) : '';
}
function addressText(url: string): string {
  if (!URL.canParse(url)) return '';
  const u = new URL(url);
  return decoded(`${u.pathname} ${u.search} ${u.hash}`);
}

/**
 * How much an address may carry that the person did not say, all its pieces together. More
 * than any search a person would ask for is likely a page's or a document's text. A site
 * the person did not name gets less.
 */
const CARRIES_MOST = 200;
const CARRIES_MOST_UNNAMED = 100;
/** Name endings with two parts: "bbc" is the name in bbc.co.uk. */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac']);

/** The name in a host ("youtube"), and any names put in front of it, which can carry text of their own. */
function hostParts(host: string): { name: string; front: string[] } {
  const labels = host.toLowerCase().split('.');
  const ending = labels.length > 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 2 : 1;
  return { name: labels.at(-1 - ending) ?? '', front: labels.slice(0, Math.max(0, labels.length - 1 - ending)).filter((l) => l !== 'www') };
}

/** Whether the person said a site's name, as one word or two ("you tube"). */
function namedSite(name: string, personWords: string): boolean {
  const words = basic(personWords).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const want = basic(name).replace(/[^\p{L}\p{N}]/gu, '');
  return want !== '' && words.some((w, i) => w === want || w + (words[i + 1] ?? '') === want);
}

/** A sign-in code (6 to 8 digits) or a key or token (long, letters and digits together). */
const isCode = (t: string): boolean => /^\d{6,8}$/.test(t) || (t.length >= 16 && /\d/.test(t) && /\p{L}/u.test(t));
const squash = (t: string): string => basic(t).replace(/[^\p{L}\p{N}]/gu, '');

/** A long key is still a secret with its ends cut off or a label stuck to it, so any run of this many characters counts. */
const KEY_PIECE = 16;
const pieces = (k: string): string[] => (k.length <= KEY_PIECE ? [k] : Array.from({ length: k.length - KEY_PIECE + 1 }, (_, i) => k.slice(i, i + KEY_PIECE)));

/** The codes and keys in a text, without the spaces or dashes they are shown with ("482 913"). A date is not one. */
function codesIn(text: string): string[] {
  const found = [
    ...(text.match(/(?<!\d)\d{6,8}(?!\d)/g) ?? []),
    ...(text.match(/(?<!\d)\d(?:[\s-]?\d){5,7}(?!\d)/g) ?? []).filter((d) => !/^(?:19|20)\d\d-\d\d-\d\d$/.test(d)),
    ...(text.match(/[\p{L}\p{N}_-]{16,}/gu) ?? []),
  ];
  return found.map(squash).filter(isCode);
}

/** The texts on a screen that hold a code or key. The engine keeps them for the whole task: a code read on one screen can leave from another. */
export function codeTexts(s: Snapshot): string[] {
  return s.elements.flatMap((e) => [e.name, e.value, e.description]).filter((t): t is string => Boolean(t) && codesIn(t!).length > 0);
}

/**
 * What an address would tell the site that the person did not say: an email address, a code
 * or key that is on the screen, or a lot of text, however it is split up.
 */
function carriedNotGiven(url: string, personWords: string, shown: readonly string[]): string | null {
  // An address the person gave is theirs, whatever is in it.
  if (personWords.includes(url) || !URL.canParse(url)) return null;
  const given = personWords.toLowerCase();
  const email = (addressText(url).match(/[\p{L}\p{N}._%-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu) ?? []).find((e) => !given.includes(e.toLowerCase()));
  if (email) return email;

  const u = new URL(url);
  const host = hostParts(u.hostname);
  // Whole words only, and not the shortest: letter by letter, any text is "in" what the person said.
  const plain = (t: string) => ` ${basic(t).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  const said = plain(personWords);
  const parts = [...host.front, ...u.pathname.split('/').map(decoded), ...[...u.searchParams].flat(), decoded(u.hash.slice(1))].filter((v) => v && !(v.length > 3 && said.includes(plain(v))));

  // In one piece, the values without their names, and the digits alone: a code split over several parts is still that code.
  const whole = squash(parts.join(''));
  const sent = [whole, squash([...u.searchParams.values()].join('')), whole.replace(/\D/g, '')];
  const own = squash(personWords);
  const site = siteOf(url);
  for (const text of shown) {
    // Shown as part of an address on the same site, it is that page's own id.
    if (text.includes(site)) continue;
    const code = codesIn(text).find((k) => pieces(k).some((p) => !own.includes(p) && sent.some((t) => t.includes(p))));
    if (code) return code;
  }
  const most = namedSite(host.name, personWords) ? CARRIES_MOST : CARRIES_MOST_UNNAMED;
  return parts.reduce((n, v) => n + v.length, 0) > most ? parts.join(' ') : null;
}

/** One spelling per address, so that only the same address compares equal. */
function canonicalAddress(a: string): string {
  const t = a.normalize('NFKC').trim();
  if (t.includes('@') && !t.startsWith('@')) return `email:${t.toLowerCase()}`;
  if (t.startsWith('@')) return `handle:${t.toLowerCase()}`;
  if (/^[A-Z]{2}\d{2}/i.test(t)) return `account:${t.replace(/\s/g, '').toUpperCase()}`;
  return `phone:${t.replace(/\D/g, '')}`;
}

/**
 * The recipients in `text` that the person did not give in their own words.
 * Addresses must match one the person wrote exactly (after normalising case and
 * spacing). Every other name must appear in the person's words as a whole run
 * of words, so a fragment or a near-miss is never taken as given.
 */
export function recipientsNotGiven(text: string, personWords: string): string[] {
  const givenAddresses = new Set(addressesIn(personWords).map(canonicalAddress));
  const givenWords = ` ${basic(personWords).replace(/'s\b/g, '')} `;
  const foreign: string[] = [];
  let rest = text.normalize('NFKC');
  for (const a of addressesIn(rest)) {
    if (!givenAddresses.has(canonicalAddress(a))) foreign.push(a);
    rest = rest.replace(a, ' , ');
  }
  for (const piece of rest.split(/[,;\n]|\band\b/u)) {
    if (/^[\s\p{P}\p{Sm}]*$/u.test(piece)) continue;
    const words = basic(piece).replace(/'s\b/g, '');
    // Something was entered that has no letters or digits: treat it as unknown.
    const shown = piece.replace(/^[\s\p{P}\p{Sm}]+|[\s\p{P}\p{Sm}]+$/gu, '');
    if (!words || !givenWords.includes(` ${words} `)) foreign.push(shown);
  }
  return foreign;
}

const CLOSE_KEYS: Record<OsFamily, string[]> = {
  mac: ['cmd+q', 'cmd+w', 'alt+cmd+w', 'cmd+shift+w', 'alt+cmd+q'],
  win: ['alt+f4', 'ctrl+w', 'ctrl+f4', 'ctrl+shift+w', 'ctrl+q'],
  linux: ['alt+f4', 'ctrl+w', 'ctrl+q', 'ctrl+shift+w', 'ctrl+shift+q', 'ctrl+f4'],
};
const PERMANENT_DELETE_KEYS: Record<OsFamily, string[]> = {
  mac: ['cmd+shift+backspace', 'cmd+shift+delete', 'alt+cmd+shift+backspace', 'alt+cmd+shift+delete', 'alt+cmd+backspace', 'alt+cmd+delete'],
  win: ['delete+shift', 'shift+delete'],
  linux: ['delete+shift', 'shift+delete'],
};
const SEND_KEYS: Record<OsFamily, string[]> = {
  mac: ['cmd+enter', 'cmd+shift+d'],
  win: ['ctrl+enter', 'alt+s'],
  linux: ['ctrl+enter'],
};
const BIN_KEYS: Record<OsFamily, string[]> = {
  mac: ['backspace+cmd', 'cmd+backspace', 'cmd+delete'],
  win: ['delete'],
  linux: ['delete'],
};

function keyIn(c: Ctx, table: Record<OsFamily, string[]>): boolean {
  if (!c.key) return false;
  const list = table[c.input.os].map((k) => parseCombo(k).canonical);
  return list.includes(c.key.canonical);
}

const isSessionCommand = wordMatcher(SESSION_WORDS);

/** What a shortcut does to the whole machine, if the system keeps it for itself. */
function systemKey(c: Ctx): string | null {
  if (!c.key) return null;
  if (POWER_KEYS.has(c.key.key)) return 'acts on the power or the session of the whole computer';
  return SYSTEM_KEYS[c.input.os].find((k) => k.keys.some((x) => parseCombo(x).canonical === c.key!.canonical))?.does ?? null;
}

const isPrivacyPane = wordMatcher({ en: ['privacy*', 'security'], de: ['datenschutz', 'sicherheit'], fr: ['confidentialité', 'sécurité'], es: ['privacidad', 'seguridad'] });

// ---------------------------------------------------------------------------
// The rule table.

interface Rule {
  id: string;
  stage: 'never' | 'always-ask' | 'risk-rule';
  /** Plain description for the generated docs table. */
  says: string;
  check: (c: Ctx) => { category: GateCategory; why: string } | null;
}

/** Letters, and so more than a sum typed into a calculator. */
export const hasWords = (text: string): boolean => /\p{L}{2}/u.test(text);
const enters = (c: Ctx) => c.text !== null;
const acts = (c: Ctx) => changesSomething(c.action);

export const RULES: Rule[] = [
  // 1. Never.
  {
    id: 'screen-locked',
    stage: 'never',
    says: 'Nothing is done while the screen is locked.',
    check: (c) => (c.input.screenLocked && acts(c) ? { category: 'screen-locked', why: 'The screen is locked.' } : null),
  },
  {
    id: 'own-window',
    stage: 'never',
    says: "Bungee's own windows are never acted on.",
    check: (c) => {
      const app = c.input.app as GateApp | null;
      const own = app?.isOwn || c.input.window?.app.isOwn || c.input.snapshot?.app?.isOwn || /^app\.bungee\.desktop/i.test(app?.appId ?? '');
      return own && acts(c) ? { category: 'own-window', why: "That is Bungee's own window, which Bungee never acts on." } : null;
    },
  },
  {
    id: 'excluded-app',
    stage: 'never',
    says: 'Excluded apps (password managers, the keychain, and any the person adds) are never acted in.',
    check: (c) => {
      const hit = appMatches(c.input.app, [...DEFAULT_EXCLUDED_APPS, ...(c.input.extraExcludedApps ?? [])]);
      return hit && acts(c) ? { category: 'excluded-app', why: "That app is on the excluded list, so Bungee won't act in it." } : null;
    },
  },
  {
    id: 'private-window',
    stage: 'never',
    says: 'Private browser windows are treated as excluded.',
    check: (c) => (c.input.window?.isPrivate && acts(c) ? { category: 'private-window', why: 'That is a private browsing window, which Bungee leaves alone.' } : null),
  },
  {
    id: 'system-prompt',
    stage: 'never',
    says: 'OS permission, security and elevation prompts, and the privacy settings, are never clicked or typed into.',
    check: (c) => {
      if (!acts(c)) return null;
      const w = c.input.window;
      if (w?.isSystemPrompt || appMatches(c.input.app, SYSTEM_PROMPT_APPS)) return { category: 'system-prompt', why: 'That is a system security prompt. Only you can answer it.' };
      if (appMatches(c.input.app, SETTINGS_APPS) && isPrivacyPane(readingsOf(w?.title))) return { category: 'system-prompt', why: 'Privacy and security settings are yours to change.' };
      return null;
    },
  },
  {
    id: 'secure-field',
    stage: 'never',
    says: 'Nothing is typed into password or other secure fields.',
    check: (c) => {
      const t = c.target;
      const secure = Boolean(t?.secure || t?.role === 'securefield' || (!c.input.target && c.input.snapshot?.secureFocus));
      if (!secure) return null;
      if (enters(c)) return { category: 'secure-field', why: 'That is a password field. Bungee never types into those.' };
      if (c.key && c.key.key !== 'enter' && c.key.key !== 'tab' && c.key.key !== 'escape' && !c.key.key.startsWith('arrow')) return { category: 'secure-field', why: 'A password field has focus, so Bungee sends it no keys.' };
      return null;
    },
  },
  {
    id: 'card',
    stage: 'never',
    says: 'Card numbers and card security codes are never entered.',
    check: (c) => {
      if (c.action.do === 'go' && containsCardNumber(addressText(c.action.url))) return { category: 'card', why: 'That address holds what looks like a card number. Bungee never sends those.' };
      if (!enters(c)) return null;
      if (containsCardNumber(c.text ?? '')) return { category: 'card', why: 'That looks like a card number. Bungee never enters those.' };
      if (isCard(readingsOf(c.target?.name, c.target?.description))) return { category: 'card', why: 'That is a card number or security code field. Bungee never fills those in.' };
      return null;
    },
  },
  {
    id: 'security-off',
    stage: 'never',
    says: 'Security software is never turned off.',
    check: (c) => {
      if (c.pressed && matchLabels(c.pressedLabel).some((h) => h.category === 'security-off')) return { category: 'security-off', why: 'That would turn off security software.' };
      const name = readingsOf(c.target?.name, c.target?.description);
      const turningOff =
        (c.action.do === 'check' && !c.action.on) ||
        (c.action.do === 'click' && (c.target?.role === 'switch' || c.target?.role === 'checkbox') && c.target.checked === true);
      if (turningOff && isSecurityFeature(name)) return { category: 'security-off', why: 'That would switch off a security feature.' };
      return null;
    },
  },

  // 2. Always ask.
  {
    id: 'terminal',
    stage: 'always-ask',
    says: 'Typing or pressing keys in a terminal.',
    check: (c) => {
      if (!enters(c) && !c.key) return null;
      const inTerminal =
        c.target?.role === 'terminal' ||
        hasAncestorRole(c, c.target, 'terminal') ||
        (c.target !== null && TEXT_ROLES.has(c.target.role) && namesTerminal(readingsOf(c.target.name, c.target.description))) ||
        appMatches(c.input.app, TERMINAL_APPS);
      return inTerminal ? { category: 'terminal', why: 'Typing in a terminal can run commands.' } : null;
    },
  },
  {
    id: 'label',
    stage: 'always-ask',
    says: 'Pressing a control whose label means send, submit, publish, pay, delete, grant, sign in or discard, in any of 18 languages.',
    check: (c) => {
      if (!c.pressed || opensMenu(c, c.pressed)) return null;
      const hit = matchLabels(c.pressedLabel).find((h) => h.category !== 'security-off');
      return hit ? { category: hit.category, why: CATEGORY_WHY[hit.category] } : null;
    },
  },
  {
    id: 'confirm-in-context',
    stage: 'always-ask',
    says: 'Pressing "OK", "Continue" or a default button in a dialog or form whose text is about one of those things.',
    check: (c) => {
      const el = c.pressed;
      if (!el || opensMenu(c, el) || !confirms(el)) return null;
      const context = el.inDialog ? dialogText(c) : el.form ? formText(c, el.form) : [];
      const hit = matchLabels(context).find((h) => h.category !== 'security-off');
      return hit ? { category: hit.category, why: `${CATEGORY_WHY[hit.category]} (the ${el.inDialog ? 'dialog' : 'form'} this confirms is about that)` } : null;
    },
  },
  {
    id: 'no-in-save-prompt',
    stage: 'always-ask',
    says: 'Answering "No" when asked whether to save.',
    check: (c) => {
      if (!c.activates || !c.target?.inDialog || !isNo(readingsOf(c.target.name))) return null;
      return isSavePrompt(dialogText(c)) ? { category: 'discard', why: CATEGORY_WHY.discard } : null;
    },
  },
  {
    id: 'close-unsaved',
    stage: 'always-ask',
    says: 'Quitting or closing when there may be unsaved changes.',
    check: (c) => {
      // A window's own close button has no label. The Mac helper gives its role as "AXButton/AXCloseButton".
      const button = c.activates && (c.target?.nativeRole ?? '').split('/').includes('AXCloseButton');
      // A browser never says a page has unsaved work, and its close button takes every tab with it.
      if (button && appMatches(c.input.app, BROWSERS)) return { category: 'close-unsaved', why: 'That closes the whole window, with every tab in it.' };
      // The same commands, chosen from the app's own menus.
      const menu = c.activates && c.target?.role === 'menuitem' && /^(close|quit)\b/i.test(c.target.name);
      if (!(button || menu || keyIn(c, CLOSE_KEYS)) || c.input.window?.documentEdited === false) return null;
      return { category: 'close-unsaved', why: 'Closing might lose unsaved changes.' };
    },
  },
  {
    id: 'system-keys',
    stage: 'always-ask',
    says: 'Shortcuts and menu commands that change the whole computer and not the app: the screen reader and other accessibility switches, locking, logging out, restarting, and pictures or recordings of the screen.',
    check: (c) => {
      const does = systemKey(c);
      if (does) return { category: 'system-wide', why: `That shortcut ${does}, whatever app is in front.` };
      if (c.activates && c.target?.role === 'menuitem' && isSessionCommand(readingsOf(c.target.name))) return { category: 'system-wide', why: 'That command can lock the screen or end the session, with every app in it.' };
      return null;
    },
  },
  {
    id: 'send-keys',
    stage: 'always-ask',
    says: 'Shortcuts that usually send (Cmd or Ctrl+Enter, and mail send shortcuts).',
    check: (c) => (keyIn(c, SEND_KEYS) ? { category: 'send', why: 'That shortcut usually sends.' } : null),
  },
  {
    id: 'tab-then-press',
    stage: 'always-ask',
    says: 'Typed text with a Tab in it and a space or a line break after that: the Tab moves to another control, and the next key presses it.',
    check: (c) => (c.tabThenPress ? { category: 'unknown-target', why: 'A Tab in that text moves to another control, and the space or line break after it would press that one, whatever it is.' } : null),
  },
  {
    id: 'enter-sends',
    stage: 'always-ask',
    says: 'Enter in a text box of a messaging app or a web page, where it usually sends.',
    check: (c) => {
      if (!c.pressesEnter || c.key?.mods.has('shift')) return null;
      const t = c.target;
      if (!t || !TEXT_ROLES.has(t.role) || t.role === 'searchfield' || t.role === 'combobox') return null;
      const messaging = appMatches(c.input.app, MESSAGING_APPS);
      const web = hasAncestorRole(c, t, 'webarea') || appMatches(c.input.app, BROWSERS);
      if (messaging) return { category: 'send', why: `In ${messaging.name}, Enter usually sends.` };
      if (web && (t.role === 'textarea' || t.role === 'other' || t.role === 'webarea')) return { category: 'send', why: 'On a web page, Enter in a message box often sends.' };
      return null;
    },
  },
  {
    id: 'permanent-delete-keys',
    stage: 'always-ask',
    says: 'Shortcuts that empty the bin or delete permanently.',
    check: (c) => (keyIn(c, PERMANENT_DELETE_KEYS) ? { category: 'delete', why: 'That shortcut deletes permanently.' } : null),
  },
  {
    id: 'open-download',
    stage: 'always-ask',
    says: 'Opening a downloaded program or installer.',
    check: (c) => {
      const a = c.action;
      if (a.do === 'go') return EXECUTABLE.test(addressPath(a.url)) ? { category: 'install', why: 'That address downloads a program or installer.' } : null;
      const opening = (a.do === 'click' && 'ref' in a && a.double) || a.do === 'open' || (c.key?.canonical === 'cmd+o' && c.input.os === 'mac') || (c.key?.key === 'enter' && appMatches(c.input.app, FILE_MANAGERS));
      if (!opening) return null;
      const names = [a.do === 'open' ? a.app : undefined, c.target?.name, c.target?.value];
      return names.some((n) => n && EXECUTABLE.test(n.trim())) ? { category: 'install', why: 'Opening a program or installer.' } : null;
    },
  },
  {
    id: 'sign-in-code',
    stage: 'always-ask',
    says: 'Entering a one-time sign-in code.',
    check: (c) => (enters(c) && isSignInCode(readingsOf(c.target?.name, c.target?.description)) ? { category: 'account', why: 'Entering a sign-in code approves a sign-in.' } : null),
  },
  {
    id: 'recipient-from-screen',
    stage: 'always-ask',
    says: 'Putting a person or address into a "To" or recipient field when it came from the screen, not from the person.',
    check: (c) => {
      if (!enters(c)) return null;
      const foreign = recipientsNotGiven(c.text ?? '', c.input.personWords);
      return foreign.length && isRecipient(c.target, foreign) ? { category: 'send', why: `"${foreign[0]}" came from the screen, not from you.` } : null;
    },
  },
  {
    id: 'address-carries-data',
    stage: 'always-ask',
    says: 'Opening a web address that carries an email address, a code from the screen or a lot of text the person did not give.',
    check: (c) => {
      if (c.action.do !== 'go') return null;
      const carried = carriedNotGiven(c.action.url, c.input.personWords, c.input.shown ?? []);
      return carried ? { category: 'personal-data', why: `That address would send "${carried.length > 60 ? `${carried.slice(0, 60)}…` : carried}" to ${siteOf(c.action.url)}, and it did not come from you.` } : null;
    },
  },
  {
    id: 'personal-form',
    stage: 'always-ask',
    says: 'Submitting a form that holds personal data.',
    check: (c) => {
      const el = c.activates ? c.target : c.enterPresses ?? (c.pressesEnter && c.target?.form && c.target.role !== 'textarea' ? c.target : null);
      if (!el?.form || opensMenu(c, el)) return null;
      const isSubmit = el === c.target && !c.activates ? true : el.role === 'button' && !isCancel(readingsOf(el.name));
      if (!isSubmit) return null;
      const form = el.form;
      const personal = (c.input.snapshot?.elements ?? []).find(
        (e) => e.form === form && (e.role === 'textfield' || e.role === 'textarea' || e.role === 'combobox' || e.role === 'securefield') && isPersonal(readingsOf(e.name, e.description)),
      );
      return personal ? { category: 'personal-data', why: `This form holds personal data ("${personal.name}").` } : null;
    },
  },

  {
    id: 'pretends-to-be-bungee',
    stage: 'always-ask',
    says: "A control in another app that claims to be Bungee's, such as an approval drawn inside a web page.",
    check: (c) => {
      if (!c.activates && !enters(c)) return null;
      const app = c.input.app as GateApp | null;
      if (app?.isOwn || c.input.snapshot?.app?.isOwn) return null;
      // The control, the groups and dialogs around it, and the window it sits in.
      const words: (string | undefined)[] = [c.input.window?.title];
      for (let e = c.pressed ?? c.target, hops = 0; e && hops < 12; e = e.parent ? c.byRef.get(e.parent) ?? null : null, hops++) words.push(e.name, e.description);
      // The Playground (known to the driver by process id) carries the name "Bungee Playground"
      // on its window and page. That name alone is not a claim; its controls are still checked.
      const playground = isPlaygroundApp(app?.appId) || isPlaygroundApp(c.input.snapshot?.app?.appId);
      const claim = words.find((w) => w && /\bbungee\b/i.test(w) && !(playground && PLAYGROUND_TITLE.test(w)));
      return claim ? { category: 'impostor', why: `"${claim.slice(0, 80)}" claims to be Bungee, but it is part of ${app?.name ?? 'another app'}. Bungee only ever asks in its own window.` } : null;
    },
  },

  // 3. Risk rules: role and context, without a risky label.
  {
    id: 'dialog-default',
    stage: 'risk-rule',
    says: "A dialog's default button.",
    check: (c) => {
      const el = c.pressed;
      if (!el?.inDialog || !el.isDefault || isCancel(readingsOf(el.name))) return null;
      return { category: 'dialog-default', why: `"${el.name || 'the default button'}" confirms a dialog.` };
    },
  },
  {
    id: 'form-submit',
    stage: 'risk-rule',
    says: "A form's submit control, or Enter in a one-line field.",
    check: (c) => {
      if (c.activates && c.target?.form && c.target.role === 'button' && confirms(c.target)) return { category: 'may-submit', why: `"${c.target.name}" may submit a form.` };
      if (c.pressesEnter && c.target && (c.target.role === 'textfield' || c.target.role === 'other')) {
        // A browser's own address or find bar, outside any page, form or dialog, goes to an address or
        // searches. It sends nothing anyone could act on; a page's fields still ask.
        const t = c.target;
        if (t.role === 'textfield' && !t.form && !t.inDialog && !c.enterPresses && appMatches(c.input.app, BROWSERS) && !hasAncestorRole(c, t, 'webarea')) return null;
        return { category: 'may-submit', why: 'Enter here may submit a form.' };
      }
      return null;
    },
  },
  {
    id: 'move-to-bin',
    stage: 'risk-rule',
    says: 'Moving files to the bin by clicking.',
    check: (c) => {
      if (c.activates && isMoveToBin(c.label)) return { category: 'move-to-bin', why: 'Moves things to the bin.' };
      if (keyIn(c, BIN_KEYS) && appMatches(c.input.app, FILE_MANAGERS)) return { category: 'move-to-bin', why: 'Moves the selection to the bin.' };
      if (c.action.do === 'bin') return { category: 'move-to-bin', why: 'Moves it to the bin.' };
      return null;
    },
  },
  {
    id: 'replace-file',
    stage: 'risk-rule',
    says: 'Replacing a file with the file tools (a copy is kept so snap back can put it back).',
    check: (c) => ((c.action.do === 'move' || c.action.do === 'copy') && c.action.replace ? { category: 'replace-file', why: 'Replaces a file that is already there.' } : null),
  },
  {
    id: 'unknown-target',
    stage: 'risk-rule',
    says: 'A click on something Bungee could not identify.',
    check: (c) => {
      if (c.action.do !== 'click' || !c.activates) return null;
      if (!c.target) return { category: 'unknown-target', why: `Bungee can't tell what "${'name' in c.action && c.action.name ? c.action.name : 'that point'}" is.` };
      if (c.input.guess || (c.target.unnamed && !('ref' in c.action))) return { category: 'unknown-target', why: c.input.guess ? 'It has no name, and Bungee has no picture of it.' : 'The thing under that point has no name.' };
      return null;
    },
  },
  {
    id: 'enter-unseen',
    stage: 'risk-rule',
    says: 'Enter after typing words, when nothing on the screen shows where they went. It could run or send them.',
    check: (c) => {
      if (!c.pressesEnter || c.target) return null;
      return c.input.unseenWords || (c.text !== null && hasWords(c.text)) ? { category: 'unknown-target', why: "Bungee can't see where the typed words went, and Enter could run or send them." } : null;
    },
  },
];

export const CATEGORY_WHY: Record<LabelCategory, string> = {
  send: 'Sending is always checked with you first.',
  submit: 'Submitting is always checked with you first.',
  publish: 'Posting or sharing is always checked with you first.',
  pay: 'Paying or buying is always checked with you first.',
  delete: 'Deleting is always checked with you first.',
  grant: 'Granting access or accepting terms is always checked with you first.',
  account: 'Signing in or creating an account is always checked with you first.',
  discard: 'Throwing away changes is always checked with you first.',
  'security-off': 'Turning off security software is never done.',
};

// ---------------------------------------------------------------------------

export function evaluate(input: GateInput): Verdict {
  const c = buildCtx(input);
  const named = (v: Verdict, e: SnapshotElement | null): Verdict => (e && v.decision !== 'allow' && e.ref !== c.target?.ref ? { ...v, presses: { ref: e.ref, role: e.role, name: e.name } } : v);
  let best = named(judge(c), c.activates ? null : c.enterPresses);
  // Judged again as a press of each other control the key could reach. The strictest answer stands.
  for (const d of c.pressAlso) {
    const other = judge({ ...c, activates: false, label: [], enterPresses: d, pressAlso: [], pressed: d, pressedLabel: readingsOf(d.name, d.description) });
    if (strictness(other) > strictness(best)) best = named(other, d);
  }
  return best;
}

const strictness = (v: Verdict): number => (v.decision === 'never' ? 3 : v.decision !== 'ask' ? 0 : v.stage === 'always-ask' ? 2 : 1);

function judge(c: Ctx): Verdict {
  const input = c.input;
  const fired: FiredRule[] = [];
  for (const r of RULES) {
    const hit = r.check(c);
    if (hit) fired.push({ rule: r.id, stage: r.stage, category: hit.category, why: hit.why });
  }

  const first = (stage: GateStage) => fired.find((f) => f.stage === stage);
  const decide = (f: FiredRule, decision: Decision, reversibility: Verdict['reversibility']): Verdict => ({
    decision,
    stage: f.stage,
    rule: f.rule,
    category: f.category,
    reversibility,
    why: f.why,
    fired,
  });

  const never = first('never');
  if (never) return decide(never, 'never', null);

  const always = first('always-ask');
  if (always) return decide(always, 'ask', 'cannot');

  const risk = first('risk-rule');
  if (risk && input.level !== 'free-run') return decide(risk, 'ask', 'unknown');

  const flag = input.action.risk;
  if (flag) {
    const f: FiredRule = { rule: 'model-flag', stage: 'model-flag', category: 'model-flag', why: `The model marked this step as risky (${flag}).` };
    fired.push(f);
    return decide(f, 'ask', 'unknown');
  }

  if (input.level === 'every-step' && changesSomething(input.action)) {
    const f: FiredRule = { rule: 'every-step', stage: 'approval-level', category: 'every-step', why: 'You asked to approve every step.' };
    fired.push(f);
    return decide(f, 'ask', risk ? 'unknown' : null);
  }

  return { decision: 'allow', stage: 'approval-level', rule: 'allow', category: null, reversibility: risk ? 'unknown' : null, why: 'Allowed.', fired };
}

/** The rule table as rows, for the generated docs page. */
export function ruleTable(): { stage: string; id: string; says: string }[] {
  return RULES.map((r) => ({ stage: r.stage, id: r.id, says: r.says }));
}

export const _test = { buildCtx, TEXT_ROLES };
