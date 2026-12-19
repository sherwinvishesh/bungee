// bungee trace show | diff | why | page

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { findRun, listRuns, readTrace } from './read';
import { causeText, diffText, showText, writeSweepPage } from './show';
import { firstBrokenLink } from './why';

export const TRACE_HELP = `bungee trace: look at recorded test runs

  bungee trace list                 The sweeps that were recorded
  bungee trace show <run>           One run in under forty lines
  bungee trace diff <run> <run>     Where two runs of the same task part
  bungee trace why <run>            The first thing that broke, as far as code can tell
  bungee trace page <sweep>         Write one page for a sweep, with its pictures

A run is a folder, or the end of its path: sign-up/2, or my-sweep/sign-up/2.
Record a sweep with: npm run bench -- --record <name>
`;

export function trace(args: readonly string[], root: string, say: (s: string) => void): number {
  const [verb, ...rest] = args;
  const want = (n: number): void => {
    if (rest.length !== n) throw new Error(`bungee trace ${verb} takes ${n === 1 ? 'one name' : `${n} names`}. See bungee trace help.`);
  };
  const load = (name: string) => readTrace(findRun(name, root));
  switch (verb) {
    case undefined:
    case 'help':
    case '--help':
      say(TRACE_HELP);
      return 0;
    case 'list': {
      const sweeps = existsSync(root) ? readdirSync(root).filter((d) => statSync(join(root, d)).isDirectory()) : [];
      say(sweeps.map((s) => `${s}: ${listRuns(join(root, s)).length} runs`).join('\n') || 'Nothing has been recorded yet.');
      return 0;
    }
    case 'show':
      want(1);
      say(showText(load(rest[0]!)));
      return 0;
    case 'why':
      want(1);
      say(causeText(firstBrokenLink(load(rest[0]!))));
      return 0;
    case 'diff':
      want(2);
      say(diffText(load(rest[0]!), load(rest[1]!)));
      return 0;
    case 'page': {
      want(1);
      const dir = join(root, rest[0]!);
      const runs = listRuns(dir);
      if (!runs.length) throw new Error(`No recorded runs in ${dir}.`);
      say(`Wrote ${writeSweepPage(rest[0]!, runs.map(readTrace), dir)}`);
      return 0;
    }
    default:
      throw new Error(`Unknown command "${verb}". See bungee trace help.`);
  }
}
