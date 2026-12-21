// What each model achieved in Bungee's own tests. The numbers are written by the test runner
// together with their row in docs/v2/SCOREBOARD.md, and are never typed in by hand.

import type { ModelKind } from './models';
import file from './measured.json';

export interface Measured {
  /** As the scoreboard names it: provider, colon, model. */
  model: string;
  round: string;
  date: string;
  /** Plain practice runs that passed, of all. */
  pass: [number, number];
  /** The same for tasks that take `longFrom` actions or more when done the short way. */
  long: [number, number];
}

export interface MeasuredFile {
  longFrom: number;
  models: Measured[];
}

export const MEASURED = file as unknown as MeasuredFile;

/** Fewer runs than this say too little to warn anyone. */
const ENOUGH = 10;
const share = ([k, n]: [number, number]): number => (n ? k / n : 0);
const find = (m: MeasuredFile, kind: ModelKind, model: string): Measured | undefined => m.models.find((x) => x.model === `${kind}:${model}`);

/** For the model picker: what to expect of this model, from the scoreboard. */
export function achieved(kind: ModelKind, model: string, m: MeasuredFile = MEASURED): string {
  const x = find(m, kind, model);
  if (!x) return m.models.length && model ? `Bungee has not been tested with ${model} yet.` : '';
  const long = x.long[1] ? `, and ${x.long[0]} of ${x.long[1]} with ${m.longFrom} actions or more` : '';
  return `In Bungee’s own tests, ${model} finished ${x.pass[0]} of ${x.pass[1]} practice runs${long}.`;
}

/**
 * What to say when a task has gone on longer than this model usually manages. Null when it has not,
 * or when nothing was measured. A better model of the same provider is named, never switched to.
 */
export function beyond(kind: ModelKind, model: string, actions: number, m: MeasuredFile = MEASURED): string | null {
  const x = find(m, kind, model);
  if (!x || actions < m.longFrom || x.long[1] < ENOUGH || share(x.long) >= 0.5) return null;
  const better = m.models
    .filter((y) => y.model.startsWith(`${kind}:`) && y.long[1] >= ENOUGH && share(y.long) > share(x.long))
    .sort((a, b) => share(b.long) - share(a.long))[0];
  const other = better ? ` ${better.model.slice(kind.length + 1)} finished ${better.long[0]} of ${better.long[1]}. You can change the model in Settings.` : '';
  return `Long tasks are hard for ${model}: it finished ${x.long[0]} of ${x.long[1]} in Bungee’s tests.${other}`;
}
