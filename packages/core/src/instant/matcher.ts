// Matches a typed or spoken sentence against the instant-command table.

import { saidAddress } from '../actions/web';
import { INSTANT_COMMANDS, WELL_KNOWN_FOLDERS, parseCount, type InstantCommandDef, type InstantStep, type OsFamily } from './commands';

export interface InstantMatch {
  command: InstantCommandDef;
  slots: Record<string, string>;
  steps: InstantStep[];
  /** The normalised sentence that matched. */
  normalised: string;
}

interface Compiled {
  def: InstantCommandDef;
  re: RegExp;
  slotNames: string[];
}

// Quoted spans become placeholders that only slots can absorb.
const Q_OPEN = '⟦';
const Q_CLOSE = '⟧';
const QUOTE_RE = /"([^"]*)"|“([^”]*)”|‘([^’]*)’|(?:^|(?<=\s))'([^']*)'(?=\s|$|[.,!?])/g;

const POLITE_PREFIX = /^(?:(?:hey |ok |okay )?bungee[,:]?\s+|please\s+|can you\s+|could you\s+|would you\s+|will you\s+|just\s+)+/i;
const POLITE_SUFFIX = /(?:\s+please|\s+for me|\s+now please|\s+thanks|\s+thank you)+$/i;

export interface Normalised {
  text: string;
  quotes: string[];
}

export function normalise(input: string): Normalised {
  const quotes: string[] = [];
  let s = input.normalize('NFKC').trim();
  s = s.replace(QUOTE_RE, (_m, a, b, c, d) => {
    quotes.push(String(a ?? b ?? c ?? d ?? ''));
    return `${Q_OPEN}${quotes.length - 1}${Q_CLOSE}`;
  });
  // Case is kept so slots like app names and click targets keep their spelling;
  // patterns match without regard to case.
  s = s.replace(/[.!?。！？]+$/u, '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) {
    s = s.replace(POLITE_PREFIX, '').replace(POLITE_SUFFIX, '').trim();
  }
  return { text: s, quotes };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Turns phrase syntax into an anchored regular expression. */
function compilePhrase(phrase: string): { source: string; slots: string[] } {
  const slots: string[] = [];
  const tokens = phrase.match(/\[[^\]]+\]|\([^)]+\)|\{[a-z]+\}|[^\s[\](){}]+/g) ?? [];
  const parts: { re: string; optional: boolean }[] = [];
  for (const t of tokens) {
    if (t.startsWith('[')) {
      const alts = t.slice(1, -1).split('|').map((a) => a.trim().split(/\s+/).map(escapeRe).join(' '));
      parts.push({ re: `(?:${alts.join('|')})`, optional: true });
    } else if (t.startsWith('(')) {
      const alts = t.slice(1, -1).split('|').map((a) => a.trim().split(/\s+/).map(escapeRe).join(' '));
      parts.push({ re: `(?:${alts.join('|')})`, optional: false });
    } else if (t.startsWith('{')) {
      const name = t.slice(1, -1);
      slots.push(name);
      parts.push({ re: name === 'n' ? `(?<${name}>\\d{1,3}(?: times?)?|[a-z]+(?: [a-z]+){0,2}?)` : `(?<${name}>.+?)`, optional: false });
    } else {
      parts.push({ re: escapeRe(t), optional: false });
    }
  }
  // Every token carries its own leading space; the sentence is matched with one
  // added in front. Optional tokens take their space with them.
  const source = parts.map((p) => (p.optional ? `(?: ${p.re})?` : ` ${p.re}`)).join('');
  return { source: `^${source}$`, slots };
}

let compiled: Compiled[] | null = null;
let compiledLocale = '';

function compileAll(locale: string): Compiled[] {
  if (compiled && compiledLocale === locale) return compiled;
  const out: Compiled[] = [];
  for (const def of INSTANT_COMMANDS) {
    const phrases = def.phrases[locale] ?? def.phrases.en;
    for (const p of phrases) {
      const { source, slots } = compilePhrase(p);
      out.push({ def, re: new RegExp(source, 'iu'), slotNames: slots });
    }
  }
  // Fixed phrases win over phrases with free-text slots, so "show desktop" is
  // never read as "switch to an app called desktop".
  const fixed = out.filter((c) => c.slotNames.length === 0);
  const counted = out.filter((c) => c.slotNames.length > 0 && c.slotNames.every((n) => n === 'n' || n === 'folder'));
  const free = out.filter((c) => !fixed.includes(c) && !counted.includes(c));
  compiled = [...fixed, ...counted, ...free];
  compiledLocale = locale;
  return compiled;
}

/** Restores quoted spans inside a captured slot, and rejects slots made only of filler. */
function restoreQuotes(slot: string, quotes: string[]): string {
  return slot.replace(new RegExp(`${Q_OPEN}(\\d+)${Q_CLOSE}`, 'g'), (_m, i) => quotes[Number(i)] ?? '').trim();
}

const SLOT_STOPWORDS = /\b(and then|then|and|after that|but|also|if|unless|when|while|without)\b/i;

export interface MatchOptions {
  os: OsFamily;
  locale?: string;
}

/**
 * Returns the instant command a sentence means, or null to send it to the model.
 * Slots never contain connective words ("and then", "but"), so compound requests
 * fall through to the model instead of half-running.
 */
export function matchInstant(input: string, o: MatchOptions): InstantMatch | null {
  const n = normalise(input);
  if (!n.text) return null;
  for (const c of compileAll(o.locale ?? 'en')) {
    const m = c.re.exec(` ${n.text}`);
    if (!m) continue;
    const slots: Record<string, string> = {};
    let rejected = false;
    for (const name of c.slotNames) {
      const raw = m.groups?.[name];
      if (raw === undefined) continue;
      const hasQuote = raw.includes(Q_OPEN);
      // A {literal} slot takes exactly one quoted span, so only quoted text is ever typed.
      if (name === 'literal' && !/^⟦\d+⟧$/.test(raw.trim())) {
        rejected = true;
        break;
      }
      if (!hasQuote && SLOT_STOPWORDS.test(raw)) {
        rejected = true;
        break;
      }
      const value = restoreQuotes(raw, n.quotes);
      if (!value) {
        rejected = true;
        break;
      }
      if (name === 'n' && parseCount(value) === null) {
        rejected = true;
        break;
      }
      if (name === 'folder' && !hasQuote && !(value.toLowerCase() in WELL_KNOWN_FOLDERS)) {
        rejected = true;
        break;
      }
      if (name === 'site' && saidAddress(value) === null) {
        rejected = true;
        break;
      }
      slots[name] = value;
    }
    if (rejected) continue;
    // A sentence that is only a quoted span is literal text, never a command.
    if (/^⟦\d+⟧$/.test(n.text)) return null;
    return { command: c.def, slots, steps: c.def.steps(slots, o.os), normalised: n.text };
  }
  return null;
}

/** Plain list of commands for help screens and docs. */
export function listInstantCommands(locale = 'en'): { id: string; summary: string; examples: string[] }[] {
  return INSTANT_COMMANDS.map((d) => ({ id: d.id, summary: d.summary, examples: (d.phrases[locale] ?? d.phrases.en).slice(0, 2) }));
}
