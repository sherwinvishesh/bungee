import { resolveFlags } from '@bungee/core';
import { checkZoo } from './check-zoo';
import { proveAll } from './prove';
import { sight } from './sight';
import { PLAIN, sweep } from './sweep';
import { takeTurn } from './turn';

const HELP = `Usage: node scripts/gauntlet.mjs <command>
  controls [scene ids] [--seeds 3]      prove every judge, in a hidden browser
  prove [scene ids | mac | electron | web] [--seed 1,2]
                                        play every scripted solution through Bungee's driver on the real screen, with no model
  run <name> --model <spec> [--tasks a,b] [--runs 3] [--seed 1] [--flag a,no-b] [--budget 5]
                                        run tasks on the real screen; the same name picks up where it stopped
  sight [--times 6] [--wait 0,4000]      how soon a fresh window's contents are seen, with no model`;

const [cmd, ...rest] = process.argv.slice(2);
const opt: Record<string, string[]> = {};
const plain: string[] = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i]!.startsWith('--')) (opt[rest[i]!.slice(2)] ??= []).push(rest[++i] ?? '');
  else plain.push(rest[i]!);
}
const list = (k: string): string[] => (opt[k] ?? []).flatMap((x) => x.split(',')).filter(Boolean);
const num = (k: string, d: number): number => (opt[k] ? Number(opt[k][0]) : d);
const say = (s: string): void => console.log(s);

let giveBack = (): void => undefined;
try {
  if (cmd) giveBack = takeTurn();
  if (cmd === 'controls') process.exitCode = (await checkZoo(plain, num('seeds', 3), say)) ? 0 : 1;
  else if (cmd === 'prove') process.exitCode = (await proveAll(plain, list('seed').length ? list('seed').map(Number) : [1], say)) ? 0 : 1;
  else if (cmd === 'run' && plain[0] && opt.model) {
    const out = await sweep({ name: plain[0], models: list('model'), tasks: list('tasks'), runs: num('runs', 3), seeds: list('seed').length ? list('seed').map(Number) : [1], variations: [PLAIN], flags: resolveFlags(list('flag')), budget: num('budget', 5) }, say);
    say(`${out.filter((x) => x.ok).length} of ${out.length} runs passed.`);
  } else if (cmd === 'sight') await sight(num('times', 6), list('wait').length ? list('wait').map(Number) : [0], say);
  else {
    say(HELP);
    process.exitCode = 2;
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  giveBack();
}
