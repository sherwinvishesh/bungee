// The table of instant commands: phrases that run at once, with no model call.
//
// Phrase syntax (one locale per key, so translations are a new column):
//   word         must appear
//   [word]       optional
//   (a|b c)      one of the alternatives (each may be several words)
//   {app} {name} {folder} {text}  a slot that captures free text
//   {n}          a slot that captures a count (digits or number words)
//
// A sentence matches only if the whole sentence matches one phrase. Quoted
// text in the sentence can fill a slot but never stands in for a fixed word,
// so "search for 'undo'" can never run "undo".

import { saidAddress } from '../actions/web';

export type KeyCombo = string;

export type InstantStep =
  | { kind: 'key'; combo: KeyCombo }
  | { kind: 'scroll'; direction: 'up' | 'down' | 'left' | 'right'; amount: number }
  | { kind: 'openApp'; name: string }
  | { kind: 'activateApp'; name: string }
  | { kind: 'openFolder'; folder: string }
  | { kind: 'openUrl'; url: string }
  | { kind: 'clickByName'; name: string }
  | { kind: 'typeText'; text: string }
  | { kind: 'control'; what: 'stop' | 'continue' | 'snap-back' | 'undo-step' | 'help' }
  /** Snap back the last task to just after this step. */
  | { kind: 'control'; what: 'snap-back-to'; step: number };

export type PlatformKeys = { mac: KeyCombo; other: KeyCombo } | { mac: KeyCombo; win: KeyCombo; linux: KeyCombo };

export interface InstantCommandDef {
  id: string;
  /** What it does, in a few plain words, for help and the timeline. */
  summary: string;
  phrases: { en: string[] } & Partial<Record<string, string[]>>;
  /** Builds the steps from captured slots. */
  steps: (slots: Record<string, string>, os: OsFamily) => InstantStep[];
  /** True if the command changes something snap back must know about. */
  changes: boolean;
}

export type OsFamily = 'mac' | 'win' | 'linux';

const k = (keys: PlatformKeys) => (os: OsFamily): InstantStep[] => {
  if ('other' in keys) return [{ kind: 'key', combo: os === 'mac' ? keys.mac : keys.other }];
  return [{ kind: 'key', combo: keys[os] }];
};

const mod = (os: OsFamily) => (os === 'mac' ? 'cmd' : 'ctrl');

/** Number of wheel notches for vague amounts. */
export function amountFrom(slot: string | undefined, fallback: number): number {
  if (!slot) return fallback;
  const n = parseCount(slot);
  return n === null ? fallback : Math.min(Math.max(n, 1), 50);
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, once: 1, two: 2, twice: 2, three: 3, thrice: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, 'a bit': 2, 'a little': 2, 'a little bit': 2, 'a lot': 15, more: 5,
};

export function parseCount(s: string): number | null {
  const t = s.trim().toLowerCase().replace(/\s+(times?|lines?|notches?)$/, '');
  if (/^\d{1,3}$/.test(t)) return Number(t);
  return NUMBER_WORDS[t] ?? null;
}

export const WELL_KNOWN_FOLDERS: Record<string, string> = {
  home: '~',
  'home folder': '~',
  desktop: '~/Desktop',
  documents: '~/Documents',
  downloads: '~/Downloads',
  pictures: '~/Pictures',
  photos: '~/Pictures',
  music: '~/Music',
  movies: '~/Movies',
  videos: '~/Videos',
  applications: '/Applications',
};

/** Well-known folder names are looked up without regard to case; anything else is kept as typed. */
export function folderKey(name: string): string {
  const lower = name.toLowerCase();
  return lower in WELL_KNOWN_FOLDERS ? lower : name;
}

export const INSTANT_COMMANDS: InstantCommandDef[] = [
  // ---- scrolling --------------------------------------------------------
  {
    id: 'scroll-down',
    summary: 'Scroll down',
    phrases: { en: ['scroll [down]', 'scroll down [the|this] (page|window)', 'scroll [the|this] (page|window) down', 'scroll down {n}', 'scroll down by {n}', 'scroll [it] down', 'go down', 'move down', 'down'] },
    steps: (s) => [{ kind: 'scroll', direction: 'down', amount: amountFrom(s.n, 5) }],
    changes: true,
  },
  {
    id: 'scroll-up',
    summary: 'Scroll up',
    phrases: { en: ['scroll up', 'scroll up [the|this] (page|window)', 'scroll [the|this] (page|window) up', 'scroll up {n}', 'scroll up by {n}', 'scroll [it] up', 'go up', 'move up', 'up'] },
    steps: (s) => [{ kind: 'scroll', direction: 'up', amount: amountFrom(s.n, 5) }],
    changes: true,
  },
  {
    id: 'scroll-left',
    summary: 'Scroll left',
    phrases: { en: ['scroll left', 'scroll left {n}'] },
    steps: (s) => [{ kind: 'scroll', direction: 'left', amount: amountFrom(s.n, 5) }],
    changes: true,
  },
  {
    id: 'scroll-right',
    summary: 'Scroll right',
    phrases: { en: ['scroll right', 'scroll right {n}'] },
    steps: (s) => [{ kind: 'scroll', direction: 'right', amount: amountFrom(s.n, 5) }],
    changes: true,
  },
  { id: 'page-down', summary: 'Page down', phrases: { en: ['page down', 'next page'] }, steps: () => [{ kind: 'key', combo: 'pagedown' }], changes: true },
  { id: 'page-up', summary: 'Page up', phrases: { en: ['page up', 'previous page'] }, steps: () => [{ kind: 'key', combo: 'pageup' }], changes: true },
  {
    id: 'top',
    summary: 'Go to the top',
    phrases: { en: ['(go|scroll|jump) to [the] top', 'top of [the] page'] },
    steps: (_s, os) => k({ mac: 'cmd+up', other: 'ctrl+home' })(os),
    changes: true,
  },
  {
    id: 'bottom',
    summary: 'Go to the bottom',
    phrases: { en: ['(go|scroll|jump) to [the] bottom', '(bottom|end) of [the] page'] },
    steps: (_s, os) => k({ mac: 'cmd+down', other: 'ctrl+end' })(os),
    changes: true,
  },
  // ---- tabs and navigation ------------------------------------------------
  { id: 'next-tab', summary: 'Next tab', phrases: { en: ['next tab', '(go|switch) to [the] next tab', 'tab right'] }, steps: () => [{ kind: 'key', combo: 'ctrl+tab' }], changes: true },
  {
    id: 'previous-tab',
    summary: 'Previous tab',
    phrases: { en: ['(previous|last|prior) tab', '(go|switch) to [the] (previous|last) tab', 'tab left'] },
    steps: () => [{ kind: 'key', combo: 'ctrl+shift+tab' }],
    changes: true,
  },
  { id: 'new-tab', summary: 'New tab', phrases: { en: ['[open] [a] new tab'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+t` }], changes: true },
  { id: 'close-tab', summary: 'Close tab', phrases: { en: ['close [this|the] tab'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+w` }], changes: true },
  {
    id: 'reopen-tab',
    summary: 'Reopen the last closed tab',
    phrases: { en: ['reopen [the] [last] [closed] tab', 'bring back [the] [last] [closed] tab'] },
    steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+shift+t` }],
    changes: true,
  },
  { id: 'back', summary: 'Go back', phrases: { en: ['[go] back', 'previous screen'] }, steps: (_s, os) => k({ mac: 'cmd+[', other: 'alt+left' })(os), changes: true },
  { id: 'forward', summary: 'Go forward', phrases: { en: ['[go] forward'] }, steps: (_s, os) => k({ mac: 'cmd+]', other: 'alt+right' })(os), changes: true },
  { id: 'reload', summary: 'Reload', phrases: { en: ['(reload|refresh) [the|this] [page]'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+r` }], changes: true },
  // ---- zoom --------------------------------------------------------------
  { id: 'zoom-in', summary: 'Zoom in', phrases: { en: ['zoom in', '(make it|make text) bigger'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+=` }], changes: true },
  { id: 'zoom-out', summary: 'Zoom out', phrases: { en: ['zoom out', '(make it|make text) smaller'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+-` }], changes: true },
  { id: 'zoom-reset', summary: 'Reset zoom', phrases: { en: ['(reset|normal) zoom', 'actual size'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+0` }], changes: true },
  // ---- apps, folders, windows --------------------------------------------
  {
    id: 'open-folder',
    summary: 'Open a folder',
    phrases: { en: ['open [my|the] {folder} folder', 'show [me] [my|the] {folder} folder', 'open folder {folder}', 'go to [my|the] {folder} folder'] },
    steps: (s) => [{ kind: 'openFolder', folder: folderKey(s.folder ?? '') }],
    changes: true,
  },
  {
    id: 'go-to-site',
    summary: 'Open a web address',
    // Only a real address, typed or said ("youtube dot com"). A site's name alone goes to the model.
    phrases: { en: ['(go to|open|visit|enter|load|take me to) [the] [website|site|page] {site} [in a new tab]'] },
    steps: (s) => [{ kind: 'openUrl', url: saidAddress(s.site ?? '') ?? '' }],
    changes: true,
  },
  {
    id: 'open-app',
    summary: 'Open an app',
    // The longer form comes first so "open the Calculator app" does not capture "app".
    phrases: { en: ['(open|launch|start) [the] {app} app', '(open|launch|start) [the] [app] {app}'] },
    // "open downloads" means the folder, not an app called Downloads.
    steps: (s) => (s.app && s.app.toLowerCase() in WELL_KNOWN_FOLDERS ? [{ kind: 'openFolder', folder: folderKey(s.app) }] : [{ kind: 'openApp', name: s.app ?? '' }]),
    changes: true,
  },
  {
    id: 'switch-app',
    summary: 'Switch to an app',
    phrases: { en: ['(switch|go|change) to [the] [app] {app}', 'bring up {app}', 'show {app}'] },
    steps: (s) => [{ kind: 'activateApp', name: s.app ?? '' }],
    changes: true,
  },
  { id: 'new-window', summary: 'New window', phrases: { en: ['[open] [a] new window'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+n` }], changes: true },
  {
    id: 'minimise',
    summary: 'Minimise the window',
    phrases: { en: ['(minimise|minimize|hide) [this|the] window'] },
    steps: (_s, os) => k({ mac: 'cmd+m', win: 'meta+down', linux: 'super+h' })(os),
    changes: true,
  },
  {
    id: 'fullscreen',
    summary: 'Full screen',
    phrases: { en: ['[go|make it] full screen', '[toggle] full screen [mode]'] },
    steps: (_s, os) => k({ mac: 'ctrl+cmd+f', other: 'f11' })(os),
    changes: true,
  },
  {
    id: 'show-desktop',
    summary: 'Show the desktop',
    phrases: { en: ['show [the] desktop', '(hide|minimise|minimize) (everything|all windows)'] },
    steps: (_s, os) => k({ mac: 'f11', win: 'meta+d', linux: 'super+d' })(os),
    changes: true,
  },
  // ---- editing -----------------------------------------------------------
  { id: 'copy', summary: 'Copy', phrases: { en: ['copy [that|this|it]'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+c` }], changes: true },
  { id: 'paste', summary: 'Paste', phrases: { en: ['paste [that|this|it]'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+v` }], changes: true },
  { id: 'cut', summary: 'Cut', phrases: { en: ['cut [that|this|it]'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+x` }], changes: true },
  { id: 'select-all', summary: 'Select all', phrases: { en: ['select (all|everything)'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+a` }], changes: true },
  // "undo" is the app's own undo. "undo that" rewinds Bungee's last step.
  { id: 'app-undo', summary: 'Undo in the app', phrases: { en: ['undo'] }, steps: (_s, os) => [{ kind: 'key', combo: `${mod(os)}+z` }], changes: true },
  {
    id: 'app-redo',
    summary: 'Redo in the app',
    phrases: { en: ['redo'] },
    steps: (_s, os) => k({ mac: 'cmd+shift+z', other: 'ctrl+y' })(os),
    changes: true,
  },
  {
    id: 'type',
    summary: 'Type quoted text where the cursor is',
    phrases: { en: ['(type|enter|write) {literal}', '(type|enter|write) [out] {literal} here'] },
    steps: (s) => [{ kind: 'typeText', text: s.literal ?? '' }],
    changes: true,
  },
  {
    id: 'find',
    summary: 'Find on the page',
    // Only quoted words, or words said to be on this page: "search for cats" is a web search, the model's to do.
    phrases: { en: ['find', 'find (on|in) [this|the] page', '(find|search for) {literal}', '(find|search for) {literal} (on|in) [this|the] page', 'find {text} (on|in) [this|the] page'] },
    steps: (s, os) => {
      const out: InstantStep[] = [{ kind: 'key', combo: `${mod(os)}+f` }];
      const text = s.literal ?? s.text;
      if (text) out.push({ kind: 'typeText', text });
      return out;
    },
    changes: true,
  },
  // ---- sound and media ---------------------------------------------------
  { id: 'volume-up', summary: 'Volume up', phrases: { en: ['volume up', '(turn it|turn the volume) up', 'louder'] }, steps: () => [{ kind: 'key', combo: 'volumeup' }], changes: true },
  { id: 'volume-down', summary: 'Volume down', phrases: { en: ['volume down', '(turn it|turn the volume) down', 'quieter', 'softer'] }, steps: () => [{ kind: 'key', combo: 'volumedown' }], changes: true },
  { id: 'mute', summary: 'Mute or unmute', phrases: { en: ['(mute|unmute)', '(mute|unmute) [the] (sound|volume|audio)'] }, steps: () => [{ kind: 'key', combo: 'mute' }], changes: true },
  { id: 'play-pause', summary: 'Play or pause', phrases: { en: ['(play|pause|resume) [the] [music|video|song|media]'] }, steps: () => [{ kind: 'key', combo: 'playpause' }], changes: true },
  { id: 'next-track', summary: 'Next track', phrases: { en: ['(next|skip) (track|song)', 'skip [this] [song|track]'] }, steps: () => [{ kind: 'key', combo: 'nexttrack' }], changes: true },
  { id: 'previous-track', summary: 'Previous track', phrases: { en: ['(previous|last) (track|song)'] }, steps: () => [{ kind: 'key', combo: 'previoustrack' }], changes: true },
  // ---- single keys --------------------------------------------------------
  // Before "click", so "hit enter" presses the key rather than looking for a button called Enter.
  { id: 'key-enter', summary: 'Press Enter', phrases: { en: ['(press|hit|tap) [the] (enter|return) [key|button]', 'submit [it|that|this]'] }, steps: () => [{ kind: 'key', combo: 'enter' }], changes: true },
  { id: 'key-escape', summary: 'Press Escape', phrases: { en: ['(press|hit|tap) [the] (escape|esc) [key|button]'] }, steps: () => [{ kind: 'key', combo: 'escape' }], changes: true },
  { id: 'key-tab', summary: 'Press Tab', phrases: { en: ['(press|hit|tap) [the] tab key'] }, steps: () => [{ kind: 'key', combo: 'tab' }], changes: true },
  { id: 'key-space', summary: 'Press Space', phrases: { en: ['(press|hit|tap) [the] (space|spacebar|space bar) [key]'] }, steps: () => [{ kind: 'key', combo: 'space' }], changes: true },
  // The key marked delete on a Mac deletes backwards, as backspace does elsewhere.
  { id: 'key-backspace', summary: 'Press Delete', phrases: { en: ['(press|hit|tap) [the] (delete|backspace) [key|button]'] }, steps: () => [{ kind: 'key', combo: 'backspace' }], changes: true },
  // ---- clicking by name --------------------------------------------------
  {
    id: 'click',
    summary: 'Click a control by its name',
    phrases: { en: ['(click|press|tap|hit) [on] [the] {name} [button|link|tab|checkbox|switch]'] },
    steps: (s) => [{ kind: 'clickByName', name: s.name ?? '' }],
    changes: true,
  },
  // ---- Bungee itself -----------------------------------------------------
  {
    id: 'stop',
    summary: 'Stop everything',
    phrases: { en: ['stop', 'stop it', 'stop (that|now|everything)', 'cancel', 'halt', 'abort', 'never mind', 'nevermind'] },
    steps: () => [{ kind: 'control', what: 'stop' }],
    changes: false,
  },
  {
    id: 'continue',
    summary: 'Carry on after a pause',
    phrases: { en: ['continue', 'carry on', 'keep going', 'go on', 'go ahead'] },
    steps: () => [{ kind: 'control', what: 'continue' }],
    changes: false,
  },
  {
    id: 'snap-back',
    summary: 'Snap back the last task',
    phrases: { en: ['snap back', 'snap [it] back', 'snapback', 'snap back [the] [last] task', 'rewind [the] [last] task', 'put [it|everything] back [the way it was]'] },
    steps: () => [{ kind: 'control', what: 'snap-back' }],
    changes: false,
  },
  {
    id: 'snap-back-to',
    summary: 'Snap back to a step of the last task',
    phrases: { en: ['(snap back|snapback) to step {n}', 'rewind to step {n}', 'go back to step {n}', '(snap back|snapback) to after step {n}'] },
    steps: (s) => {
      const n = s.n ? parseCount(s.n) : null;
      return n === null ? [] : [{ kind: 'control', what: 'snap-back-to', step: Math.max(0, Math.floor(n)) }];
    },
    changes: false,
  },
  {
    id: 'undo-step',
    summary: "Rewind Bungee's last step",
    phrases: { en: ['undo that', 'undo [the] last step', 'undo what you (just did|did)', 'take that back'] },
    steps: () => [{ kind: 'control', what: 'undo-step' }],
    changes: false,
  },
  {
    id: 'help',
    summary: 'List instant commands',
    phrases: { en: ['what can i say', 'help', 'show [me] [the] commands', 'list [the] commands'] },
    steps: () => [{ kind: 'control', what: 'help' }],
    changes: false,
  },
];
