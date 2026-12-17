// The shortcut that opens the bar: turning a key press into an Electron
// accelerator, and refusing ones that would break the system or every app.
// Used by Settings (to answer at once) and by the main process (which decides).

export type Platform = 'darwin' | 'win32' | 'linux' | string;

type Mod = 'Command' | 'Control' | 'Alt' | 'Shift' | 'Super';

/** Modifier order in a stored accelerator. */
const ORDER: Mod[] = ['Command', 'Control', 'Alt', 'Shift', 'Super'];

const MOD_WORDS: Record<string, Mod | 'CommandOrControl'> = {
  command: 'Command',
  cmd: 'Command',
  control: 'Control',
  ctrl: 'Control',
  alt: 'Alt',
  option: 'Alt',
  altgr: 'Alt',
  shift: 'Shift',
  super: 'Super',
  meta: 'Super',
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CommandOrControl',
};

/** Physical keys (KeyboardEvent.code) that can end a shortcut, as Electron names them. */
const CODE_KEYS: Record<string, string> = {
  Space: 'Space',
  Enter: 'Return',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Escape',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};

const NAMED_KEYS = new Set([...Object.values(CODE_KEYS), 'Enter', 'Esc', 'Plus']);

function keyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (/^Numpad[0-9]$/.test(code)) return `num${code.slice(6)}`;
  return CODE_KEYS[code] ?? null;
}

function keyName(k: string): string | null {
  if (/^[A-Za-z]$/.test(k)) return k.toUpperCase();
  if (/^[0-9]$/.test(k)) return k;
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(k)) return k.toUpperCase();
  if (/^num[0-9]$/.test(k)) return k;
  if (k.toLowerCase() === 'enter') return 'Return';
  if (k.toLowerCase() === 'esc') return 'Escape';
  for (const n of NAMED_KEYS) if (n.toLowerCase() === k.toLowerCase()) return n;
  return null;
}

export interface Parsed {
  mods: Set<Mod>;
  key: string;
}

/** Reads an accelerator; `CommandOrControl` becomes ⌘ on a Mac and Ctrl elsewhere. Null when it isn't one. */
export function parseShortcut(acc: string, platform: Platform): Parsed | null {
  if (typeof acc !== 'string' || acc.length === 0 || acc.length > 80) return null;
  // "Plus" is the + key; a literal "+" can't be told from the separator.
  const parts = acc.split('+');
  if (parts.some((p) => p.length === 0)) return null;
  const mods = new Set<Mod>();
  let key: string | null = null;
  for (const [i, raw] of parts.entries()) {
    const word = MOD_WORDS[raw.toLowerCase()];
    if (word && i < parts.length - 1) {
      const m: Mod = word === 'CommandOrControl' ? (platform === 'darwin' ? 'Command' : 'Control') : word;
      if (m === 'Command' && platform !== 'darwin') return null;
      if (mods.has(m)) return null;
      mods.add(m);
      continue;
    }
    if (i !== parts.length - 1) return null;
    key = keyName(raw);
  }
  return key ? { mods, key } : null;
}

/** The stored form: modifiers in a fixed order, then the key. */
export function formatShortcut(p: Parsed): string {
  return [...ORDER.filter((m) => p.mods.has(m)), p.key].join('+');
}

/** Two accelerators that mean the same keys on this system, written the same way. */
export function canonicalShortcut(acc: string, platform: Platform): string | null {
  const p = parseShortcut(acc, platform);
  return p ? formatShortcut(p) : null;
}

export interface KeyPress {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * A key press in the Settings window as an accelerator. The physical key is used,
 * so ⌥K stays K and doesn't become the character it would type. Null while only
 * modifiers are held.
 */
export function shortcutFromKeys(e: KeyPress, platform: Platform): string | null {
  const key = keyFromCode(e.code);
  if (!key) return null;
  const mods = new Set<Mod>();
  if (e.metaKey) mods.add(platform === 'darwin' ? 'Command' : 'Super');
  if (e.ctrlKey) mods.add('Control');
  if (e.altKey) mods.add('Alt');
  if (e.shiftKey) mods.add('Shift');
  return formatShortcut({ mods, key });
}

/** Shortcuts the system keeps for itself, so another app's copy never fires or breaks something everyone needs. */
const SYSTEM: Record<'darwin' | 'other', string[]> = {
  darwin: [
    'Command+Space', // Spotlight
    'Command+Alt+Space', // Finder search
    'Control+Space', // next input source
    'Control+Alt+Space',
    'Command+Control+Space', // emoji and symbols
    'Command+Tab',
    'Command+Shift+Tab',
    'Command+`',
    'Command+Shift+3',
    'Command+Shift+4',
    'Command+Shift+5',
    'Command+Shift+6',
    'Command+Alt+Escape', // Force Quit
    'Command+Control+Q', // lock the screen
    'Command+Shift+Q', // log out
    'Command+Alt+Shift+Q',
    'Command+Alt+D', // Dock
    'Command+Control+F', // full screen
    'Control+Up', // Mission Control
    'Control+Down',
    'Control+Left',
    'Control+Right',
    'Command+Shift+/', // Help menu
  ],
  other: [
    'Alt+Tab',
    'Alt+Shift+Tab',
    'Alt+F4',
    'Control+Alt+Delete',
    'Control+Shift+Escape',
    'Control+Escape',
    'Control+Alt+T', // terminal on many Linux desktops
    'Control+Alt+L',
    'Super+L',
    'Super+D',
    'Super+E',
    'Super+R',
    'Super+Tab',
    'Super+Space',
    'Alt+Space', // window menu
    'Super+Shift+S',
    'Control+Alt+Left',
    'Control+Alt+Right',
    'Control+Alt+Up',
    'Control+Alt+Down',
  ],
};

/** Keys that are not letters or digits but still type something, or move the cursor, in every app. */
const TYPING_KEYS = new Set(['Space', 'Return', 'Tab', 'Backspace', 'Delete', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown']);

/**
 * Why a shortcut can't open the bar, in words for the person, or null when it can.
 * Being free is a separate question: only registering it can tell.
 */
export function shortcutProblem(acc: string, platform: Platform, pretty: (a: string) => string): string | null {
  const p = parseShortcut(acc, platform);
  if (!p) return 'That isn’t a key Bungee can use. Try a letter or a function key with ⌘, ⌃ or ⌥.';
  const shown = pretty(formatShortcut(p));
  if (p.key === 'Escape') return 'Esc is how you stop Bungee, so it can’t also open the bar.';
  const fn = /^F([1-9]|1[0-9]|2[0-4])$/.test(p.key);
  const strong = [...p.mods].filter((m) => m !== 'Shift');
  if (strong.length === 0 && !fn) return `${shown} types in every app. Add ${platform === 'darwin' ? '⌘, ⌃ or ⌥' : 'Ctrl or Alt'}.`;
  const canonical = formatShortcut(p);
  if (SYSTEM[platform === 'darwin' ? 'darwin' : 'other'].includes(canonical)) return `${shown} belongs to the system. Pick another.`;
  const one = p.mods.size === 1 ? [...p.mods][0] : null;
  const plain = /^[A-Z0-9]$/.test(p.key) || /^[-=[\]\\;',./`]$/.test(p.key) || TYPING_KEYS.has(p.key);
  if (plain && platform === 'darwin' && strong.length === 1 && strong[0] === 'Alt') return `${shown} types a character on a Mac. Add ⌘ or ⌃.`;
  if (plain && one) {
    if (one === 'Command' || one === 'Control') return `${shown} is used by many apps (copy, undo and the like). Add ⇧ or ${platform === 'darwin' ? '⌥' : 'Alt'}.`;
  }
  if (plain && p.mods.size === 2 && p.mods.has('Shift') && (p.mods.has('Command') || p.mods.has('Control')) && /^[ZSNTP]$/.test(p.key))
    return `${shown} is a common app command (like Redo or Save As). Pick another.`;
  return null;
}

/** An accelerator as people read it: ⌘⇧Space on a Mac, Ctrl+Shift+Space elsewhere. */
export function prettyShortcut(acc: string, platform: Platform = typeof process !== 'undefined' ? process.platform : 'darwin'): string {
  const mac = platform === 'darwin';
  const words: Record<string, string> = mac
    ? { commandorcontrol: '⌘', cmdorctrl: '⌘', command: '⌘', cmd: '⌘', control: '⌃', ctrl: '⌃', shift: '⇧', alt: '⌥', option: '⌥' }
    : { commandorcontrol: 'Ctrl+', cmdorctrl: 'Ctrl+', control: 'Ctrl+', ctrl: 'Ctrl+', shift: 'Shift+', alt: 'Alt+', super: 'Super+' };
  return acc
    .split('+')
    .map((p) => words[p.toLowerCase()] ?? p)
    .join('');
}
