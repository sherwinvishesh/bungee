// Text normalisation for label matching. A label can be disguised with
// invisible characters, look-alike letters, spacing, accents or digits; each
// variant returned here is checked, and a match on any of them counts.

// Soft hyphens, zero-width characters, bidi controls, variation selectors, Hangul fillers and the like.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;

// Letters from other scripts that look like Latin ones.
const CONFUSABLES: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', ѕ: 's', і: 'i', ј: 'j', ԁ: 'd', ԛ: 'q', ԝ: 'w', ӏ: 'l', ɡ: 'g',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', γ: 'y',
  ı: 'i', ł: 'l', ø: 'o', đ: 'd', ħ: 'h', ŀ: 'l',
};

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', $: 's', '!': 'i', '|': 'l' };

/** Lower case, NFKC, no invisible characters, single spaces, no symbols at the edges. */
export function basic(s: string): string {
  return s
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .replace(/[^\p{L}\p{N}\p{M}'’ ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Removes accents from Latin letters. Leaves other scripts, where marks matter, alone. */
export function stripAccents(s: string): string {
  return s
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC');
}

/** Joins letters spaced or dotted apart: "s e n d" and "s.e.n.d" become "send". */
export function joinSpacedLetters(s: string): string {
  return s.replace(/(?:^|(?<=\s))(\p{L}(?:[\s.·_-]\p{L}){2,})(?=\s|$)/gu, (m) => m.replace(/[\s.·_-]/g, ''));
}

/** Maps look-alike letters to Latin, only inside words that also contain Latin letters. */
export function foldConfusables(s: string): string {
  return s.replace(/[\p{L}\p{M}]+/gu, (word) => {
    if (!/\p{Script=Latin}/u.test(word)) return word;
    return [...word].map((c) => CONFUSABLES[c] ?? c).join('');
  });
}

/** Undoes digit-for-letter swaps, only inside words that mix digits and letters. */
export function foldLeet(s: string): string {
  return s.replace(/[\p{L}\p{N}@$!|]+/gu, (word) => {
    if (!/\p{L}/u.test(word) || !/[\d@$!|]/u.test(word)) return word;
    return [...word].map((c) => LEET[c] ?? c).join('');
  });
}

/** Every reading of a label worth checking, most literal first. */
export function variants(raw: string): string[] {
  const out = new Set<string>();
  // Spaced-out letters are joined before symbols are removed, so dots count as spacing.
  const pre = raw.normalize('NFKC').replace(INVISIBLE, '');
  const b = basic(pre);
  out.add(b);
  const joined = basic(joinSpacedLetters(pre.toLowerCase()));
  out.add(joined);
  for (const v of [b, joined]) {
    const a = stripAccents(v);
    out.add(a);
    const c = foldConfusables(a);
    out.add(c);
    out.add(stripAccents(c));
    out.add(basic(foldLeet(c)));
  }
  // Leet folding must run before symbols are stripped.
  out.add(basic(stripAccents(foldConfusables(foldLeet(pre.toLowerCase())))));
  out.delete('');
  return [...out];
}
