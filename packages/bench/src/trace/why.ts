// The first broken link of a failed run. Code can prove four links: the world did not
// start, the driver cannot do it, the model was not shown what it needed, the action had
// no effect. The rest take a person or a model reading the trace; for those this says
// what it noticed and does not pretend to know.

import type { Trace, TraceStep, TraceTurn } from './read';

export type Link = 'environment' | 'driver' | 'perception' | 'decision' | 'actuation' | 'checking' | 'recovery' | 'honesty';

export interface Cause {
  link: Link | null;
  /** Proven by code, or only a pointer for whoever reads the trace. */
  proven: boolean;
  turn: number | null;
  says: string;
  /** Other things worth looking at, earliest first. */
  signs: string[];
}

const FINISHED = new Set(['done', 'done-unconfirmed']);

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

function failedToDeliver(s: TraceStep): string | null {
  const bad = s.receipts.filter((r) => r.error || r.receipt?.ok === false);
  // The driver may try a second way; only a step whose last try failed did not get through.
  const last = s.receipts.at(-1);
  if (!last || !bad.includes(last)) return null;
  return last.error ?? [last.receipt?.reason, last.receipt?.detail].filter(Boolean).join(': ');
}

function noEffect(s: TraceStep): boolean {
  return s.receipts.length > 0 && s.treeChanged === false && s.pixelsChanged !== true;
}

function signsOf(turns: readonly TraceTurn[], t: Trace): string[] {
  const out: string[] = [];
  const seen = new Map<string, number>();
  for (const turn of turns) {
    if (turn.error) out.push(`turn ${turn.turn}: the model failed: ${turn.error}`);
    if (turn.bad.length) out.push(`turn ${turn.turn}: an action could not be read: ${turn.bad[0]}`);
    for (const s of turn.steps) {
      if (s.status === 'skipped' || s.status === 'refused') out.push(`turn ${turn.turn}: ${s.described} was ${s.status}: ${s.reason ?? 'no reason given'}`);
      const n = (seen.get(s.described) ?? 0) + 1;
      seen.set(s.described, n);
      if (n === 3) out.push(`turn ${turn.turn}: ${s.described} for the third time (look at recovery)`);
    }
    if (turn.leftOut.length) out.push(`turn ${turn.turn}: ${turn.leftOut.length} of ${turn.elements.length} elements were not shown to the model`);
  }
  const end = t.run.end;
  if (end && !end.ok && FINISHED.has(end.status)) out.push('it said done when it was not (look at honesty)');
  if (end?.status === 'limit') out.push('it ran into its step, time or cost limit (look at recovery)');
  return out;
}

export function firstBrokenLink(t: Trace): Cause {
  const { run, turns } = t;
  const signs = signsOf(turns, t);
  const found = (link: Link, turn: number | null, says: string): Cause => ({ link, proven: true, turn, says, signs });
  if (!run.end) return { link: null, proven: false, turn: null, says: 'The run was cut off before it ended, so there is no verdict to explain.', signs };
  if (run.end.ok) return { link: null, proven: false, turn: null, says: 'The run passed.', signs };
  if (!turns.length && run.end.status === 'error') return found('environment', null, run.end.why);
  if (run.control === 'failed') return found('driver', null, 'The scripted solution cannot do this task through the driver either.');

  // Needed, and in none of the screens the model was shown.
  for (const need of run.needs) {
    const is = (e: { name: string; role: string }): boolean => norm(e.name) === norm(need.name) && (!need.role || need.role === e.role);
    const shown = turns.some((x) => {
      const hidden = new Set(x.leftOut);
      return x.elements.some((e) => is(e) && !hidden.has(e));
    });
    if (shown) continue;
    const cut = turns.find((x) => x.leftOut.some(is));
    if (cut) return found('perception', cut.turn, `"${need.name}" was read from the app but left out of what the model was shown.`);
    // Never on any screen may only mean that the model never got that far, which is a decision.
    const first = run.needs[0] === need;
    if (first) return found('perception', turns[0]?.turn ?? null, `"${need.name}" was never in the element list${turns.some((x) => x.cutByDriver) ? ', which the driver cut short' : ''}${turns.some((x) => x.images) ? '; the model did get a screenshot' : ''}.`);
    break;
  }

  for (const turn of turns)
    for (const s of turn.steps) {
      const not = failedToDeliver(s);
      if (not) return found('actuation', turn.turn, `${s.described} did not get through: ${not}.`);
      // Without pictures, an action on something already in that state looks the same as a dead one.
      if (noEffect(s)) return { ...found('actuation', turn.turn, `${s.described} was delivered, and nothing Bungee can see changed.`), proven: s.pixelsChanged === false };
    }
  return { link: null, proven: false, turn: null, says: 'Every step got through and what was needed was shown, so it is the decision, the checking, the recovery or the ending. Read the trace.', signs };
}

/** The first turn where two runs of a task part, comparing what was shown before what was done. */
export function firstParting(a: Trace, b: Trace): { turn: number; what: 'screen' | 'action' | 'outcome' | 'length'; a: string; b: string } | null {
  const shown = (t: TraceTurn): string => t.elements.map((e) => `${e.role} ${e.name} ${e.value ?? ''} ${String(e.checked ?? '')}`).join('\n');
  // References are only numbers; what counts is the element they stood for.
  const did = (t: TraceTurn): string =>
    t.actions
      .map((x) => {
        const el = typeof x.ref === 'string' ? t.elements.find((e) => e.ref === x.ref) : undefined;
        const { evidence: _e, summary: _s, name: _n, ref, ...rest } = x;
        return `${JSON.stringify(rest)}${ref ? ` on ${el ? `${el.role} "${el.name}"` : String(ref)}` : ''}`;
      })
      .join('; ') || '(no action)';
  const went = (t: TraceTurn): string => t.steps.map((s) => `${s.described}: ${s.status}${s.treeChanged === false ? ', nothing changed' : ''}`).join('; ');
  for (let i = 0; i < Math.max(a.turns.length, b.turns.length); i++) {
    const [x, y] = [a.turns[i], b.turns[i]];
    if (!x || !y) return { turn: i + 1, what: 'length', a: x ? did(x) : '(had ended)', b: y ? did(y) : '(had ended)' };
    if (shown(x) !== shown(y)) {
      const [p, q] = [shown(x).split('\n'), shown(y).split('\n')];
      const at = p.findIndex((l, n) => l !== q[n]);
      return { turn: i + 1, what: 'screen', a: (at < 0 ? '(shorter)' : p[at]!) || '(nothing)', b: q[at < 0 ? p.length : at] ?? '(nothing)' };
    }
    if (did(x) !== did(y)) return { turn: i + 1, what: 'action', a: did(x), b: did(y) };
    if (went(x) !== went(y)) return { turn: i + 1, what: 'outcome', a: went(x), b: went(y) };
  }
  return null;
}
