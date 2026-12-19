/**
 * Which open apps a misheard word may stand for. A language model reads letters and is poor at
 * judging sounds, so Bungee compares them itself, with Soundex, and gives the model the matches
 * as a hint. The model still decides what the person meant.
 */
const CODES: Record<string, string> = {};
for (const [letters, code] of [['bfpv', '1'], ['cgjkqsxz', '2'], ['dt', '3'], ['l', '4'], ['mn', '5'], ['r', '6']] as const) for (const c of letters) CODES[c] = code;

/** The Soundex code of a word of plain letters, or '' when it has any other character. */
export function soundex(word: string): string {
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
  return out.slice(0, 4).padEnd(4, '0');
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
