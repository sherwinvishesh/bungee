/**
 * Which open apps a misheard word may stand for. A language model reads letters and is poor at
 * judging sounds, so Bungee compares them itself, with Soundex, and gives the model the matches
 * as a hint. The model still decides what the person meant.
 */
const CODES: Record<string, string> = {};
for (const [letters, code] of [['bfpv', '1'], ['cgjkqsxz', '2'], ['dt', '3'], ['l', '4'], ['mn', '5'], ['r', '6']] as const) for (const c of letters) CODES[c] = code;

/** The Soundex code of a word of plain letters, or '' when it has any other character. */
export function soundex(word: string): string {
  return codeOf(word).slice(0, 4).padEnd(/^[a-z]+$/i.test(word) ? 4 : 0, '0');
}

/** The same code at its full length. */
function codeOf(word: string): string {
  const w = word.toLowerCase();
  if (!/^[a-z]+$/.test(w)) return '';
  let out = w[0]!.toUpperCase();
  let last = CODES[w[0]!] ?? '';
  for (const c of w.slice(1)) {
    const code = CODES[c] ?? '';
    if (code && code !== last) out += code;
    // h and w do not separate two letters of one sound; vowels do.
    if (c !== 'h' && c !== 'w') last = code;
  }
  return out;
}

const wordsOf = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4);

/** Words of the request that sound like a word in an app's name without being one. */
export function soundsLike(request: string, names: readonly string[]): { word: string; name: string }[] {
  const known = new Set(names.flatMap(wordsOf).map((w) => w.toLowerCase()));
  const out: { word: string; name: string }[] = [];
  for (const word of new Set(wordsOf(request))) {
    const code = soundex(word);
    if (!code || known.has(word.toLowerCase())) continue;
    for (const name of names) if (wordsOf(name).some((w) => soundex(w) === code)) out.push({ word, name });
  }
  return out;
}

/** At most this many hints about words on the screen: they help with one odd word, not with a whole sentence. */
const MAX_SCREEN_HINTS = 4;

/**
 * Words of the request that are not on the screen, each with a word there that sounds nearly the
 * same ("listen" for "Lisbon"). Looser than the comparison with apps, so the model is told to use
 * it only when the word as written makes no sense. Gives single words of plain letters, never a
 * whole label: what a page says must not reach the model as if Bungee had said it.
 */
export function screenSoundsLike(request: string, labels: readonly string[]): { word: string; name: string }[] {
  const there = new Map<string, string>();
  for (const w of labels.flatMap(wordsOf)) if (/^[a-z]{4,20}$/i.test(w)) there.set(w.toLowerCase(), w);
  const out: { word: string; name: string }[] = [];
  for (const word of new Set(wordsOf(request))) {
    const said = word.toLowerCase();
    const code = codeOf(said);
    // "flight" for "Flights" is the same word, not a mishearing.
    if (code === '' || said.length < 5 || [...there.keys()].some((w) => w.startsWith(said) || said.startsWith(w))) continue;
    let best: { name: string; off: number } | null = null;
    for (const [w, name] of there) {
      const off = edits(said, w) / Math.max(said.length, w.length);
      if (off <= 0.4 && edits(code, codeOf(w)) <= 1 && (!best || off < best.off)) best = { name, off };
    }
    if (best) out.push({ word, name: best.name });
  }
  return out.slice(0, MAX_SCREEN_HINTS);
}

/** Letters to add, drop or change to turn one word into the other. */
function edits(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}
