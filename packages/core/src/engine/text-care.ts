// Small, exact rules about text and numbers, each one a pure function so it can be tested alone.
// The engine reads a field before it writes to it; these rules use what it read.

/** The most words either text may have for the line breaks to be matched up. */
const MAX_WORDS = 1500;

interface Words {
  lead: string;
  words: string[];
  /** gaps[i] is the white space between words[i] and words[i + 1]. */
  gaps: string[];
  trail: string;
}

function wordsOf(s: string): Words {
  const parts = s.match(/\S+|\s+/g) ?? [];
  const out: Words = { lead: '', words: [], gaps: [], trail: '' };
  for (const p of parts) {
    if (/\S/.test(p)) out.words.push(p);
    else if (!out.words.length) out.lead = p;
    else out.gaps[out.words.length - 1] = p;
  }
  if (out.gaps.length === out.words.length && out.words.length) out.trail = out.gaps.pop() ?? '';
  for (let i = 0; i < out.words.length - 1; i++) out.gaps[i] ??= '';
  return out;
}

/** For each new word, the old word it is, or -1: the longest run of words both texts share, in order. */
function matchUp(old: string[], now: string[]): number[] {
  const n = old.length;
  const m = now.length;
  const width = m + 1;
  const len = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i * width + j] = old[i] === now[j] ? len[(i + 1) * width + j + 1]! + 1 : Math.max(len[(i + 1) * width + j]!, len[i * width + j + 1]!);
    }
  }
  const map = new Array<number>(m).fill(-1);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (old[i] === now[j]) map[j++] = i++;
    else if (len[(i + 1) * width + j]! >= len[i * width + j + 1]!) i++;
    else j++;
  }
  return map;
}

/**
 * `text` is about to replace `old` in a field. When `text` has no line break at all, `old` had
 * some, and the two are mostly the same words, each old line break is put back between the words
 * it stood between. A model that was shown the text on one line writes it back on one line; the
 * person did not ask for their paragraphs to be joined. A text that has line breaks of its own
 * is left as it is: its writer saw them.
 */
export function keepBreaks(old: string, text: string): { text: string; kept: number } {
  const same = { text, kept: 0 };
  if (!old.includes('\n') || /[\r\n]/.test(text)) return same;
  const was = wordsOf(old.replace(/\r\n?/g, '\n'));
  const now = wordsOf(text);
  if (!was.words.length || !now.words.length || was.words.length > MAX_WORDS || now.words.length > MAX_WORDS) return same;
  const map = matchUp(was.words, now.words);
  const shared = map.filter((x) => x >= 0).length;
  // Mostly other words: this is a new text, not the old one with a change in it.
  if (shared < 0.5 * Math.min(was.words.length, now.words.length)) return same;
  const taken = new Set(map.filter((x) => x >= 0));
  const used = new Set<number>();
  let kept = 0;
  const gaps = now.gaps.slice();
  for (let i = 0; i < now.words.length - 1; i++) {
    const left = map[i]!;
    const right = map[i + 1]!;
    // After a word that is still there: the break that followed it.
    let from = left >= 0 && left < was.words.length - 1 && was.gaps[left]!.includes('\n') ? left : -1;
    // Before a word that is still there, when the word before it was changed for another.
    if (from < 0 && left < 0 && right >= 1 && !taken.has(right - 1) && was.gaps[right - 1]!.includes('\n')) from = right - 1;
    if (from < 0 || used.has(from)) continue;
    used.add(from);
    gaps[i] = was.gaps[from]!;
    kept += 1;
  }
  const lastOld = was.words.length - 1;
  const lastNew = map[now.words.length - 1]!;
  let trail = now.trail;
  if (was.trail.includes('\n') && (lastNew === lastOld || (lastNew < 0 && !taken.has(lastOld)))) {
    trail = was.trail;
    kept += 1;
  }
  if (!kept) return same;
  let out = now.lead;
  now.words.forEach((w, i) => {
    out += w + (i < now.words.length - 1 ? gaps[i] : '');
  });
  return { text: out + trail, kept };
}

/** Keys that go to the end or to the start of a text, by their canonical name (modifiers sorted, then the key). */
const TO_END: ReadonlySet<string> = new Set(['end', 'cmd+end', 'ctrl+end', 'cmd+down']);
const TO_START: ReadonlySet<string> = new Set(['home', 'cmd+home', 'ctrl+home', 'cmd+up']);

/** Where a key is meant to take the caret, if it is one of those. */
export function caretGoal(canonical: string): 'end' | 'start' | null {
  return TO_END.has(canonical) ? 'end' : TO_START.has(canonical) ? 'start' : null;
}

/** Keys that move the focus, the caret or a selection. Sent again, they are not the same step again. */
const MOVING: ReadonlySet<string> = new Set(['tab', 'left', 'right', 'up', 'down', 'pageup', 'pagedown', 'home', 'end']);
export function movingKey(key: string): boolean {
  return MOVING.has(key);
}

/** Shortcuts that edit the text where the caret is and open nothing: select all, copy, paste, cut, undo, redo, bold and the like. */
const EDITS: ReadonlySet<string> = new Set(['a', 'c', 'v', 'x', 'z', 'y', 'b', 'i', 'u']);
const PLAIN_KEYS: ReadonlySet<string> = new Set(['enter', 'tab', 'space', 'backspace', 'delete', 'escape']);

/**
 * Whether a shortcut may open something or move the focus: a find bar, a dialog, another tab. `mods`
 * and `key` are as the gate's parser gives them. After such a key, what is typed next may land
 * somewhere the model has not seen.
 */
export function opensSomething(mods: ReadonlySet<string>, key: string): boolean {
  if (!mods.has('cmd') && !mods.has('ctrl')) return false;
  return key.length > 0 && !EDITS.has(key) && !PLAIN_KEYS.has(key) && !movingKey(key);
}

/**
 * Every number a written figure may mean. "1,369" is one thousand three hundred and sixty-nine
 * where commas group digits, and a little over one where the comma is the decimal mark.
 */
export function numberReadings(t: string): number[] {
  const out = new Set<number>();
  const add = (s: string): void => {
    const n = Number(s);
    if (s !== '' && Number.isFinite(n)) out.add(n);
  };
  const s = t.replace(/[\u00a0\u202f]/g, ' ');
  if (/^-?\d+(?:[.,]\d+)?$/.test(s)) add(s.replace(',', '.'));
  if (/^-?\d{1,3}(?:[,. ]\d{3})+$/.test(s)) add(s.replace(/[,. ]/g, ''));
  if (/^-?\d{1,3}(?:[, ]\d{3})+\.\d+$/.test(s)) add(s.replace(/[, ]/g, ''));
  if (/^-?\d{1,3}(?:[. ]\d{3})+,\d+$/.test(s)) add(s.replace(/[. ]/g, '').replace(',', '.'));
  return [...out];
}

/** What a field may put between the characters of a number or a code by itself. A dot or a comma is not here: it can change a figure. */
const SEPARATORS = /[\s\-/()]/g;

/**
 * Whether the field holds all that was typed, in order, and only added separators of its own. One it
 * dropped is not the same text: "-5" is not "5", and "1/2" is not "12".
 */
export function ownSeparators(typed: string, held: string): boolean {
  if (typed === held || typed.replace(SEPARATORS, '') === '') return false;
  if (/^\s*-/.test(held) && !/^\s*-/.test(typed)) return false;
  let i = 0;
  for (const c of held) {
    if (c === typed[i]) i += 1;
    else if (c.replace(SEPARATORS, '') !== '') return false;
  }
  return i === typed.length;
}
