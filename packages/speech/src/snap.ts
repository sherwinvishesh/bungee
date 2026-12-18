// The correction step (ADR 0003). Speech recognisers mishear short commands as
// other short words ("next time" for "next tab", "pay job" for "page up").
// When a short transcript matches no instant command, it is compared by sound
// and by spelling with every phrase the command table can produce, and
// replaced by the nearest one only if that one is close and clearly closer
// than the next best. Longer sentences are never changed: they go to the
// model as heard.

import { INSTANT_COMMANDS, matchInstant, WELL_KNOWN_FOLDERS, type OsFamily } from '@bungee/core';

export interface SnapOptions {
  os: OsFamily;
  locale?: string;
  /** Largest distance (0 to 1) still accepted. Default 0.30. */
  threshold?: number;
  /** How much closer the best phrase must be than the runner-up. Default 0.06. */
  margin?: number;
  /** Transcripts with more words than this are left alone. Default 5. */
  maxWords?: number;
}

export interface Snapped {
  /** The command phrase to run instead of what was heard. */
  phrase: string;
  distance: number;
}

interface Candidate {
  phrase: string;
  /** Command id and slot values: two phrases with the same key do the same thing. */
  key: string;
  sound: string;
  letters: string;
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
/** Slot values tried when building phrases. Free-text slots ({app}, {name}, {text}) are skipped. */
const SLOT_VALUES: Record<string, string[]> = { n: NUMBER_WORDS.slice(1, 6), folder: Object.keys(WELL_KNOWN_FOLDERS) };
const MAX_PER_PHRASE = 400;

/** Every phrase a table entry can produce with the slot values above, or none if it has a free-text slot. */
export function expandPhrase(pattern: string, slots: Record<string, string[]> = SLOT_VALUES): string[] {
  const parts = pattern.match(/\[[^\]]*\]|\([^)]*\)|\{[a-z]+\}|[^\s[\](){}]+/g) ?? [];
  let out = [''];
  for (const part of parts) {
    let choices: string[];
    if (part.startsWith('[')) choices = ['', ...part.slice(1, -1).split('|')];
    else if (part.startsWith('(')) choices = part.slice(1, -1).split('|');
    else if (part.startsWith('{')) {
      const values = slots[part.slice(1, -1)];
      if (!values) return [];
      choices = values;
    } else choices = [part];
    out = out.flatMap((o) => choices.map((c) => `${o} ${c}`));
    if (out.length > MAX_PER_PHRASE) return [];
  }
  return out.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** Lower-case words, digits spelled out, everything else dropped. */
export function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/<unk>/g, ' ')
    .replace(/\d+/g, (d) => ` ${NUMBER_WORDS[Number(d)] ?? d} `)
    .replace(/[^a-z ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * A rough sound-alike key for an English word: common spellings of one sound
 * become one letter, vowels are dropped (a leading vowel is kept as "A"), and
 * voiced and unvoiced pairs (b/p, d/t, g/k, v/f) count as the same.
 */
export function soundKey(word: string): string {
  let s = word
    .replace(/^kn/, 'n')
    .replace(/^wr/, 'r')
    .replace(/^wh/, 'w')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/dg/g, 'j')
    .replace(/sh|ch/g, 'J')
    .replace(/th/g, '0')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/[cq]/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/g(?=[eiy])/g, 'j')
    .replace(/gh/g, '')
    .replace(/z/g, 's');
  const lead = /^[aeiou]/.test(s) ? 'A' : '';
  s = s
    .replace(/h(?![aeiou])/g, '')
    .replace(/[wy](?![aeiou])/g, '')
    .replace(/[aeiouy]/g, '')
    .replace(/[bp]/g, 'P')
    .replace(/[dt]/g, 'T')
    .replace(/[gk]/g, 'K')
    .replace(/[fv]/g, 'F')
    .replace(/s/g, 'S')
    .replace(/j/g, 'J');
  return lead + s.replace(/(.)\1+/g, '$1');
}

/** Edit distance divided by the longer length: 0 is the same, 1 is nothing alike. */
export function distance(a: string, b: string): number {
  if (!a.length && !b.length) return 0;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j]!;
      row[j] = Math.min(up + 1, row[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return row[b.length]! / Math.max(a.length, b.length);
}

const keyOf = (words: string[]) => ({ sound: words.map(soundKey).join(''), letters: words.join('') });

export class CommandSnapper {
  private readonly candidates: Candidate[] = [];
  private readonly threshold: number;
  private readonly margin: number;
  private readonly maxWords: number;

  constructor(o: SnapOptions) {
    this.threshold = o.threshold ?? 0.3;
    this.margin = o.margin ?? 0.06;
    this.maxWords = o.maxWords ?? 5;
    const locale = o.locale ?? 'en';
    const seen = new Set<string>();
    for (const c of INSTANT_COMMANDS) {
      for (const pattern of c.phrases[locale] ?? c.phrases.en) {
        for (const phrase of expandPhrase(pattern)) {
          if (seen.has(phrase)) continue;
          seen.add(phrase);
          // Only phrases the matcher really reads as this command, with the slots it really fills.
          const m = matchInstant(phrase, { os: o.os, locale });
          if (!m || m.command.id !== c.id) continue;
          const key = `${c.id}|${JSON.stringify(Object.entries(m.slots).sort()).toLowerCase()}`;
          this.candidates.push({ phrase, key, ...keyOf(wordsOf(phrase)) });
        }
      }
    }
  }

  get size(): number {
    return this.candidates.length;
  }

  /** The command phrase a short transcript most likely meant, or null to leave it as heard. */
  snap(text: string): Snapped | null {
    const words = wordsOf(text);
    if (words.length === 0 || words.length > this.maxWords) return null;
    const heard = keyOf(words);
    // Best distance per distinct command, so two wordings of one command don't count as rivals.
    const best = new Map<string, { d: number; phrase: string }>();
    for (const c of this.candidates) {
      const d = (distance(heard.sound, c.sound) + distance(heard.letters, c.letters)) / 2;
      const prev = best.get(c.key);
      if (!prev || d < prev.d) best.set(c.key, { d, phrase: c.phrase });
    }
    const ranked = [...best.values()].sort((a, b) => a.d - b.d);
    const top = ranked[0];
    if (!top || top.d > this.threshold) return null;
    const next = ranked[1];
    if (next && next.d - top.d < this.margin) return null;
    return { phrase: top.phrase, distance: top.d };
  }
}

/** Commands that undo work: when the words had to be corrected to reach one of these, the person confirms first. */
const CONFIRM_IF_CORRECTED = new Set(['snap-back', 'snap-back-to', 'undo-step']);

export interface Spoken {
  /** The words to act on. */
  text: string;
  /** True when the words heard were changed to the nearest command. */
  corrected: boolean;
  /** False when the words go into the bar for the person to check and press Enter. */
  run: boolean;
}

// Sounds people make while thinking, and what speech recognisers write for a breath or near
// silence ("Thank you.", "you"). Yes and no are left out: they can answer a question.
const FILLER = new Set(['um', 'umm', 'uh', 'uhh', 'er', 'erm', 'hmm', 'hm', 'mm', 'mhm', 'ah', 'oh', 'okay', 'ok', 'so', 'well', 'yeah', 'you', 'i', 'see', 'thank', 'thanks', 'bye']);

/** True when the words carry no request at all, so nothing is run and the person is told nothing was caught. */
export function onlyFiller(heard: string): boolean {
  const words = heard.toLowerCase().replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').match(/[\p{L}\p{N}']+/gu) ?? [];
  return words.every((w) => FILLER.has(w.replace(/'/g, '')));
}

/** What push-to-talk does: the words as heard if they already mean something, else a corrected command, else the words. */
export function resolveSpoken(heard: string, snapper: CommandSnapper, os: OsFamily): Spoken {
  const text = heard.trim();
  if (!text || matchInstant(text, { os })) return { text, corrected: false, run: text !== '' };
  const s = snapper.snap(text);
  if (!s) return { text, corrected: false, run: true };
  const id = matchInstant(s.phrase, { os })?.command.id ?? '';
  return { text: s.phrase, corrected: true, run: !CONFIRM_IF_CORRECTED.has(id) };
}
