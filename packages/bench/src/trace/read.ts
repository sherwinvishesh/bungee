// Reads a recorded run back and folds the log into turns: what the model was shown,
// what it answered, and what came of each action.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { ActionReceipt } from '@bungee/driver';
import type { LogLine, TraceElement, TraceRun } from './format';

type Line<K extends LogLine['kind']> = Extract<LogLine, { kind: K }>;

export interface TraceStep {
  described: string;
  status: string;
  reason: string | null;
  target: string | null;
  /** What the gate said: allowed it, asked (and the answer), or refused it. */
  gate: string;
  receipts: { action: string; receipt: ActionReceipt | null; error: string | null }[];
  /** Whether the element list differs after the step. Null when nobody looked again. */
  treeChanged: boolean | null;
  pixelsChanged: boolean | null;
  actMs: number;
  settleMs: number;
}

export interface TraceTurn {
  turn: number;
  /** The newest message, exactly as the model got it. */
  shown: string;
  images: number;
  /** The elements read from the app for this turn. */
  elements: TraceElement[];
  /** Read from the app but not in what the model was shown. */
  leftOut: TraceElement[];
  cutByDriver: boolean;
  thought: string | null;
  notes: string[];
  reply: string;
  actions: { do: string; [k: string]: unknown }[];
  bad: string[];
  error: string | null;
  steps: TraceStep[];
  ms: { observe: number; firstToken: number | null; model: number; act: number; settle: number; check: number };
  usage: { in: number; out: number; cached: number } | null;
}

export interface Trace {
  dir: string;
  run: TraceRun;
  turns: TraceTurn[];
  frames: string[];
}

const REF_LINE = /^\s*(e\d+) /gm;

export function foldTurns(log: readonly LogLine[]): TraceTurn[] {
  const turns: TraceTurn[] = [];
  let elements: TraceElement[] = [];
  let print = '';
  let truncated = false;
  let observe = 0;
  let turn: TraceTurn | null = null;
  // Driver calls and questions come before the engine's word on the step they belong to.
  let acts: Line<'act'>[] = [];
  let asked: Line<'asked'> | null = null;
  let settle = 0;
  let pixels: boolean | null = null;
  /** Steps that reached the desktop and have not been followed by a look yet, with the last look before them. */
  let open: { steps: TraceStep[]; print: string } = { steps: [], print: '' };
  let printAtAct = '';
  let looked = false;

  for (const l of log) {
    switch (l.kind) {
      case 'snapshot': {
        if (l.elements) {
          elements = l.elements;
          // References are numbered afresh in some drivers, so they do not count as a change.
          print = `${l.app}|${l.window}|${JSON.stringify(elements.map((e) => ({ ...e, ref: '' })))}`;
        }
        truncated = l.truncated;
        if (acts.length && turn) turn.ms.check += l.ms;
        else observe += l.ms;
        looked = true;
        // No change clears nobody: none of them did anything. A change after several steps
        // could be any one of theirs, so it is not credited to each.
        if (open.print === print) for (const s of open.steps) s.treeChanged = false;
        else if (open.steps.length === 1) open.steps[0]!.treeChanged = true;
        else for (const s of open.steps) s.treeChanged = null;
        break;
      }
      case 'screenshot':
        if (l.why === 'after-act') {
          if (l.changed !== null) pixels = pixels === true || l.changed;
          const latest = open.steps.at(-1);
          if (latest && !acts.length) latest.pixelsChanged = pixels;
        } else observe += l.ms;
        break;
      case 'request': {
        const refs = new Set([...l.text.matchAll(REF_LINE)].map((m) => m[1]));
        turn = {
          turn: l.turn,
          shown: l.text,
          images: l.images,
          elements,
          leftOut: elements.filter((e) => !refs.has(e.ref)),
          cutByDriver: truncated,
          thought: null,
          notes: [],
          reply: '',
          actions: [],
          bad: [],
          error: null,
          steps: [],
          ms: { observe, firstToken: null, model: 0, act: 0, settle: 0, check: 0 },
          usage: null,
        };
        turns.push(turn);
        observe = 0;
        open = { steps: [], print };
        break;
      }
      case 'first-token':
        if (turn) turn.ms.firstToken = l.ms;
        break;
      case 'reply': {
        const of = turns.find((x) => x.turn === l.turn);
        if (of) Object.assign(of, { reply: l.text, actions: l.actions, bad: l.bad, usage: l.usage, ms: { ...of.ms, model: l.ms } });
        break;
      }
      case 'model-error': {
        const of = turns.find((x) => x.turn === l.turn);
        if (of) of.error = l.message;
        break;
      }
      case 'act':
        if (!acts.length) {
          printAtAct = print;
          pixels = null;
          looked = false;
        }
        acts.push(l);
        if (turn) turn.ms.act += l.ms;
        break;
      case 'quiet':
        settle += l.ms;
        if (turn) turn.ms.settle += l.ms;
        break;
      case 'asked':
        asked = l;
        break;
      case 'say':
        if (turn) {
          if (l.as === 'thought') turn.thought = l.text;
          else turn.notes.push(l.text);
        }
        break;
      case 'step': {
        const step: TraceStep = {
          described: l.described,
          status: l.status,
          reason: l.reason ?? null,
          target: l.target ?? null,
          gate: l.status === 'refused' ? 'refused' : asked ? `asked: ${asked.answer}` : l.status === 'skipped' ? 'not reached' : 'allowed',
          receipts: acts.map((a) => ({ action: a.action.kind, receipt: a.receipt, error: a.error ?? null })),
          treeChanged: acts.length && looked ? print !== printAtAct : null,
          pixelsChanged: acts.length ? pixels : null,
          actMs: acts.reduce((n, a) => n + a.ms, 0),
          settleMs: settle,
        };
        turn?.steps.push(step);
        if (acts.length) {
          if (looked || !open.steps.length) open = { steps: [step], print: printAtAct };
          else open.steps.push(step);
        }
        acts = [];
        asked = null;
        settle = 0;
        break;
      }
      case 'read-state':
      case 'state':
        break;
    }
  }
  return turns;
}

export function readTrace(dir: string): Trace {
  if (!existsSync(join(dir, 'run.json'))) throw new Error(`${dir} is not a recorded run.`);
  const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as TraceRun;
  const log: LogLine[] = [];
  for (const line of readFileSync(join(dir, 'log.jsonl'), 'utf8').split('\n')) {
    if (!line) continue;
    try {
      log.push(JSON.parse(line) as LogLine);
    } catch {
      break; // the run was cut off in the middle of a line
    }
  }
  const frames = existsSync(join(dir, 'frames')) ? readdirSync(join(dir, 'frames')).filter((f) => f.endsWith('.png')).sort() : [];
  return { dir, run, turns: foldTurns(log), frames };
}

/** Every recorded run under a folder, oldest path first. */
export function listRuns(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number): void => {
    if (existsSync(join(d, 'run.json'))) {
      out.push(d);
      return;
    }
    if (depth > 3 || !existsSync(d)) return;
    for (const n of readdirSync(d)) if (statSync(join(d, n)).isDirectory()) walk(join(d, n), depth + 1);
  };
  walk(root, 0);
  return out.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

/** A run by its path, or by the end of it: "sign-up/2" finds the newest sweep's. */
export function findRun(name: string, root: string): string {
  if (existsSync(join(name, 'run.json'))) return name;
  const hits = listRuns(root).filter((d) => `/${relative(root, d)}`.endsWith(`/${name.replace(/^\/+|\/+$/g, '')}`));
  if (!hits.length) throw new Error(`No recorded run called "${name}" in ${root}.`);
  return hits.sort((a, b) => statSync(join(a, 'run.json')).mtimeMs - statSync(join(b, 'run.json')).mtimeMs).at(-1)!;
}
