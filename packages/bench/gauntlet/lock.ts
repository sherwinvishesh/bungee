// The freeze. Each task's fingerprint covers what the agent is given and what it is allowed.
// Judges are code, so the files they live in are fingerprinted too, and so are the exams,
// unread. A task may only change when the task itself is wrong (docs/v2/TASK_CHANGES.md).

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SceneTemplate } from './types';

export interface Lock {
  frozen: string;
  tasks: Record<string, string>;
  /** Where the scenes and judges are written. */
  files: Record<string, string>;
  exams: Record<string, string>;
}

const FILE = resolve('packages', 'bench', 'gauntlet.lock');
const HERE = resolve('packages', 'bench', 'gauntlet');
const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex').slice(0, 24);

export const printOf = (t: SceneTemplate): string => sha(JSON.stringify([t.id, t.world, t.expected, t.limits, t.tags, [1, 2, 3, 4, 5].map((seed) => t.make(seed))]));

const filesIn = (dir: string): Record<string, string> => {
  const names = readdirSync(join(HERE, dir)).filter((f) => f.endsWith('.ts') && f !== 'index.ts').sort();
  return Object.fromEntries(names.map((f) => [`${dir}/${f}`, sha(readFileSync(join(HERE, dir, f)))]));
};

export function lockOf(zoo: readonly SceneTemplate[], frozen: string): Lock {
  return {
    frozen,
    tasks: Object.fromEntries([...zoo].sort((a, b) => a.id.localeCompare(b.id)).map((t) => [t.id, printOf(t)])),
    files: { ...filesIn('zoo'), 'papers.ts': sha(readFileSync(join(HERE, 'papers.ts'))) },
    exams: filesIn('exams'),
  };
}

export const readLock = (): Lock | null => (existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Lock) : null);

/** What differs between the frozen suite and this one, in words. Empty when nothing does. */
export function drift(was: Lock, now: Lock): string[] {
  const out: string[] = [];
  for (const kind of ['tasks', 'files', 'exams'] as const) {
    for (const [id, print] of Object.entries(was[kind])) {
      if (!(id in now[kind])) out.push(`${id} is gone.`);
      else if (now[kind][id] !== print) out.push(`${id} is not what was frozen.`);
    }
    for (const id of Object.keys(now[kind])) if (!(id in was[kind])) out.push(`${id} was added after the freeze.`);
  }
  return out;
}

export function writeLock(l: Lock): void {
  writeFileSync(FILE, `${JSON.stringify(l, null, 2)}\n`);
}
