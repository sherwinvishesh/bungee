// Pulls complete actions out of a model reply while it is still streaming.
//
// Accepted shapes, so small local models are not punished for format slips:
//   {"actions": [ {...}, {...} ]}     the requested shape
//   [ {...}, {...} ]                  a bare array
//   {...}                             a single action
//   {...}\n{...}                      one action per line
// Prose, code fences and <think> blocks around the JSON are ignored.
//
// An action is handed over only once its closing brace has arrived, so a reply
// cut off by a token limit never runs its last, unfinished action.

import { validateAction } from './schema';
import type { ModelAction } from './types';

export type ParsedItem = { ok: true; action: ModelAction; index: number; repaired: string[] } | { ok: false; error: string; raw: string; index: number };

interface Frame {
  kind: 'obj' | 'arr';
  start: number;
  /** For objects: the most recent key seen. */
  lastKey: string | null;
  expectKey: boolean;
  /** For arrays: true if its items are actions. For objects: true if it sits in such an array. */
  actions: boolean;
  /** For objects: true if it holds an actions array. */
  wrapper: boolean;
}

const LIST_KEYS = new Set(['actions', 'steps', 'action_list']);
const THINK_OPEN = '<think>';
const THINK_CLOSE = '</think>';

export class ActionStreamParser {
  private text = '';
  private pending = '';
  private inThink = false;
  private pos = 0;
  private stack: Frame[] = [];
  private inString = false;
  private escape = false;
  private stringStart = -1;
  private pendingKey: string | null = null;
  private count = 0;
  private sawAnyJson = false;
  /** Set once a list of actions has closed; anything after it is prose. */
  private finished = false;

  /** Feed the next chunk of streamed text; returns any actions that are now complete. */
  push(chunk: string): ParsedItem[] {
    this.pending += chunk;
    this.drainThink();
    return this.scan();
  }

  /**
   * Call when the stream ends. `truncated` is true when the model stopped at a
   * token limit; an unfinished trailing action is then reported, never run.
   */
  end(truncated = false): { items: ParsedItem[]; problem: string | null } {
    if (!this.inThink) {
      this.text += this.pending;
      this.pending = '';
    }
    const items = this.scan();
    if (this.stack.length > 0) {
      return {
        items,
        problem: truncated ? 'the reply was cut off before its last action was complete' : 'the reply ended in the middle of an action',
      };
    }
    if (this.count === 0 && items.length === 0) {
      // A last try for replies that were never valid JSON while streaming.
      const lenient = lenientWhole(this.text);
      if (lenient.length) {
        const out = lenient.map((v) => this.item(v, JSON.stringify(v)));
        return { items: out, problem: null };
      }
      return { items, problem: this.sawAnyJson ? 'the reply had no actions in it' : 'the reply had no JSON in it' };
    }
    return { items, problem: null };
  }

  /** Number of items handed out so far. */
  get emitted(): number {
    return this.count;
  }

  private drainThink(): void {
    for (;;) {
      if (this.inThink) {
        const close = this.pending.indexOf(THINK_CLOSE);
        if (close === -1) {
          this.pending = this.pending.slice(-(THINK_CLOSE.length - 1));
          return;
        }
        this.pending = this.pending.slice(close + THINK_CLOSE.length);
        this.inThink = false;
        continue;
      }
      const open = this.pending.indexOf(THINK_OPEN);
      if (open !== -1) {
        this.text += this.pending.slice(0, open);
        this.pending = this.pending.slice(open + THINK_OPEN.length);
        this.inThink = true;
        continue;
      }
      // Hold back a tail that could be the start of "<think>".
      let keep = 0;
      for (let n = Math.min(THINK_OPEN.length - 1, this.pending.length); n > 0; n--) {
        if (THINK_OPEN.startsWith(this.pending.slice(-n))) {
          keep = n;
          break;
        }
      }
      this.text += this.pending.slice(0, this.pending.length - keep);
      this.pending = this.pending.slice(this.pending.length - keep);
      return;
    }
  }

  private scan(): ParsedItem[] {
    const out: ParsedItem[] = [];
    const t = this.text;
    for (; this.pos < t.length && !this.finished; this.pos++) {
      const ch = t[this.pos];
      const top = this.stack[this.stack.length - 1];
      if (this.inString) {
        if (this.escape) this.escape = false;
        else if (ch === '\\') this.escape = true;
        else if (ch === '"') {
          this.inString = false;
          if (top?.kind === 'obj' && top.expectKey) {
            this.pendingKey = safeJsonString(t.slice(this.stringStart, this.pos + 1));
          }
        }
        continue;
      }
      if (!top) {
        // Outside any JSON: skip prose until an object or array starts.
        if (ch === '{' || ch === '[') {
          this.sawAnyJson = true;
          this.open(ch, null);
        }
        continue;
      }
      switch (ch) {
        case '"':
          this.inString = true;
          this.stringStart = this.pos;
          break;
        case ':':
          if (top.kind === 'obj') {
            top.lastKey = this.pendingKey;
            top.expectKey = false;
          }
          break;
        case ',':
          if (top.kind === 'obj') top.expectKey = true;
          break;
        case '{':
        case '[':
          this.open(ch, top);
          break;
        case '}':
        case ']': {
          const f = this.stack.pop();
          if (!f) break;
          if (f.kind === 'obj' && (f.actions || (this.stack.length === 0 && !f.wrapper))) {
            out.push(this.item(undefined, t.slice(f.start, this.pos + 1)));
          }
          if (this.stack.length === 0 && (f.wrapper || f.kind === 'arr')) this.finished = true;
          break;
        }
        default:
          break;
      }
    }
    return out;
  }

  private open(ch: string, parent: Frame | null | undefined): void {
    if (ch === '[') {
      const isActions = !parent || (parent.kind === 'obj' && this.stack.length === 1 && LIST_KEYS.has((parent.lastKey ?? '').toLowerCase()));
      if (isActions && parent) parent.wrapper = true;
      this.stack.push({ kind: 'arr', start: this.pos, lastKey: null, expectKey: false, actions: isActions, wrapper: false });
    } else {
      const inActions = parent?.kind === 'arr' && parent.actions;
      this.stack.push({ kind: 'obj', start: this.pos, lastKey: null, expectKey: true, actions: !!inActions, wrapper: false });
    }
  }

  private item(value: unknown, raw: string): ParsedItem {
    const index = this.count++;
    let v = value;
    if (v === undefined) {
      const parsed = parseLenient(raw);
      if (!parsed.ok) return { ok: false, error: `not valid JSON: ${parsed.error}`, raw: clip(raw), index };
      v = parsed.value;
    }
    const r = validateAction(v);
    if (!r.ok) return { ok: false, error: r.error, raw: clip(raw), index };
    return { ok: true, action: r.action, index, repaired: r.repaired };
  }
}

function clip(s: string): string {
  return s.length > 400 ? `${s.slice(0, 400)}…` : s;
}

function safeJsonString(s: string): string | null {
  try {
    return JSON.parse(s) as string;
  } catch {
    return null;
  }
}

/** Fixes slips that local models really make, then parses. */
export function parseLenient(s: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch (e) {
    const fixed = repairJsonText(s);
    try {
      return { ok: true, value: JSON.parse(fixed) };
    } catch {
      return { ok: false, error: (e as Error).message };
    }
  }
}

/** Repairs outside of string literals only: trailing commas, Python literals, smart quotes used as quotes. */
export function repairJsonText(s: string): string {
  let out = '';
  let inStr = false;
  let esc = false;
  const src = s.replace(/[“”]/g, '"');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i] as string;
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      const rest = src.slice(i + 1).match(/^\s*([}\]])/);
      if (rest) continue; // drop a trailing comma
    }
    const word = /^(True|False|None)\b/.exec(src.slice(i));
    if (word && !/[A-Za-z0-9_]/.test(src[i - 1] ?? '')) {
      out += word[1] === 'True' ? 'true' : word[1] === 'False' ? 'false' : 'null';
      i += (word[1] as string).length - 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function lenientWhole(text: string): unknown[] {
  const start = text.search(/[[{]/);
  if (start === -1) return [];
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (end <= start) return [];
  const p = parseLenient(text.slice(start, end + 1));
  if (!p.ok) return [];
  const v = p.value;
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object') {
    for (const k of LIST_KEYS) {
      const list = (v as Record<string, unknown>)[k];
      if (Array.isArray(list)) return list;
    }
    return [v];
  }
  return [];
}

/** Parses a whole, finished reply. */
export function parseReply(text: string, truncated = false): { items: ParsedItem[]; problem: string | null } {
  const p = new ActionStreamParser();
  const first = p.push(text);
  const rest = p.end(truncated);
  return { items: [...first, ...rest.items], problem: rest.problem };
}

/** The plan a reply gives before its actions, once that string is complete; null until then or if there is none. */
export function readThought(text: string): string | null {
  return readText(text, 'thought', 400);
}

/** What the model says the screen will show once the whole task is done; null if the reply sets none. */
export function readGoal(text: string): string | null {
  return readText(text, 'goal', 300);
}

/** A top-level string of the reply, once it is complete, on one line and cut to `max` characters. */
function readText(text: string, key: string, max: number): string | null {
  const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text);
  if (!m) return null;
  try {
    const t = (JSON.parse(`"${m[1]}"`) as string).replace(/\s+/g, ' ').trim();
    return t ? t.slice(0, max) : null;
  } catch {
    return null;
  }
}
