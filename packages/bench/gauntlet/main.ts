import { checkZoo } from './check-zoo';

const [cmd, ...rest] = process.argv.slice(2);
const at = rest.indexOf('--seeds');
const seeds = at >= 0 ? Number(rest[at + 1]) : 3;
const ids = rest.filter((x, i) => !x.startsWith('--') && (at < 0 || i !== at + 1));

if (cmd === 'controls') {
  process.exitCode = (await checkZoo(ids, seeds, (s) => console.log(s))) ? 0 : 1;
} else {
  console.log('Usage: node scripts/gauntlet.mjs controls [scene ids] [--seeds n]');
  process.exitCode = 2;
}
