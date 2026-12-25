import { DEFAULT_SCREEN, resolveFlags, tryOut } from '@bungee/core';
import { bankName, bankReport } from './bank';
import { addRow, flips, rowOf, tellPicker, told } from './board';
import { checkZoo, isPage, pagesOf } from './check-zoo';
import { explore } from './explore';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobsOf } from './exams';
import { drift, lockOf, readLock, writeLock } from './lock';
import { chosen, proveAll } from './prove';
import { ZOO } from './zoo';
import type { RealAppName } from './realapps';
import { fromReport, readReported } from './reported';
import { SAMPLES } from './samples';
import { setOf } from './sets';
import { sight } from './sight';
import { BEST_PARTS, type BestPart, nameOf, PLAIN, VARIATIONS, type Variation } from './run';
import { readSweep, sweep } from './sweep';
import { SANDBOX } from './stage';
import { takeTurn } from './turn';

const HELP = `Usage: node scripts/gauntlet.mjs <command>
  controls [scene ids] [--seeds 3]      prove every judge, in a hidden browser
  prove [scene ids | mac | electron | web | real | live] [--seed 1,2] [--flag a,b]
                                        play every scripted solution through Bungee's driver on the real screen, with no model
  run <name> --model <spec> [--tasks a,b | --set smoke|table|pilot|look|varied] [--runs 3] [--seed 1]
      [--vary all | others | plain-small-front,…]
      [--flag a,no-b] [--best | --best-only screen,sight,thinking,wait] [--mode drive|background] [--budget 5]
                                        run tasks on the real screen; the same name picks up where it stopped
  controls --exam <1|2|3|final>          the same for an exam's pages, saying only pass or fail
  prove --exam <1|2|3|final>             check an exam's judges on the real screen, saying only pass or fail
  run <name> --model <spec> --exam <1|2|3|final>
                                        sit an exam: once, after its round's fixes are frozen
  explore <app> [step …]                write down what Bungee sees in one approved app, on a file of ours
  bank [scene ids] [--model <spec>] [--budget 1] [--flag a,b]
                                        target recall, and with a model its step accuracy; needs no screen
  from-report <file> [--screen 3] [--press "button:Its name"] [--step "what it should do there"]
                                        read a saved report of a bad run, and turn one of its screens into a regression test; needs no screen
  lock [write]                          check that no frozen task has changed; with write, freeze them
  board <run name> [--against <run name>] [--round "Round 0" [--picker]]
                                        what a run scored and which tasks changed sides; with --round, add its row to the scoreboard,
                                        and with --picker, show its numbers in the app's model picker
  sight [--times 6] [--wait 0,4000]      how soon a fresh window's contents are seen, with no model`;

const [cmd, ...rest] = process.argv.slice(2);
const opt: Record<string, string[]> = {};
const plain: string[] = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--best' || rest[i] === '--picker') opt[rest[i]!.slice(2)] = [];
  else if (rest[i]!.startsWith('--')) (opt[rest[i]!.slice(2)] ??= []).push(rest[++i] ?? '');
  else plain.push(rest[i]!);
}
const list = (k: string): string[] => (opt[k] ?? []).flatMap((x) => x.split(',')).filter(Boolean);
const num = (k: string, d: number): number => (opt[k] ? Number(opt[k][0]) : d);
const say = (s: string): void => console.log(s);
const modeOf = (m: string): 'drive' | 'background' => {
  if (m !== 'drive' && m !== 'background') throw new Error(`--mode takes drive or background, not ${m}.`);
  return m;
};
/** Some of best-case mode's four settings by themselves, to see which of them a pass was lost to. */
const bestOnly = (): BestPart[] | false => {
  const parts = list('best-only');
  const odd = parts.filter((x) => !(BEST_PARTS as readonly string[]).includes(x));
  if (odd.length > 0) throw new Error(`--best-only takes ${BEST_PARTS.join(', ')}; not ${odd.join(', ')}.`);
  return parts.length > 0 ? (parts as BestPart[]) : false;
};

/** The ways to set a task up: plain alone, all seven, the six that are not plain, or some by name. */
function variations(): Variation[] {
  const names = list('vary');
  if (names.length === 0) return [PLAIN];
  if (names.includes('all')) return [...VARIATIONS];
  if (names.includes('others')) return VARIATIONS.filter((v) => v !== PLAIN);
  return names.map((n) => {
    const v = VARIATIONS.find((x) => nameOf(x) === n);
    if (!v) throw new Error(`There is no variation called ${n}. Use all, others, or: ${VARIATIONS.map(nameOf).join(', ')}.`);
    return v;
  });
}

let giveBack = (): void => undefined;
try {
  if (opt.tasks && list('tasks').length === 0) throw new Error('--tasks was given with no names. Leave it out to run every scene.');
  // These only read files, so they need no turn.
  if (cmd && !['bank', 'from-report', 'lock', 'board'].includes(cmd)) giveBack = takeTurn();
  if (cmd === 'controls' && opt.exam) {
    // Its pages only. As with prove, the details go to a file only the examiner opens.
    const notes: string[] = [];
    const pages = jobsOf(opt.exam[0]!).filter(({ t }) => isPage(t) && (plain.length === 0 || plain.includes(t.id)));
    const ok = await checkZoo(pages, (x) => notes.push(x)).catch((e: Error) => !notes.push(e.message));
    mkdirSync(join(SANDBOX, 'exams'), { recursive: true, mode: 0o700 });
    writeFileSync(join(SANDBOX, 'exams', `${opt.exam[0]}-pages.txt`), `${notes.join('\n')}\n`, { mode: 0o600 });
    say(ok ? 'pass' : 'fail');
    process.exitCode = ok ? 0 : 1;
  } else if (cmd === 'controls') process.exitCode = (await checkZoo(pagesOf(plain, num('seeds', 3)), say)) ? 0 : 1;
  else if (cmd === 'prove' && opt.exam) {
    // Says pass or fail and nothing else. The rest goes to a file only the examiner opens.
    const notes: string[] = [];
    let ok = false;
    try {
      ok = await proveAll(jobsOf(opt.exam[0]!).filter(({ t }) => plain.length === 0 || plain.includes(t.id)), false, (x) => notes.push(x));
    } catch (e) {
      notes.push((e as Error).message);
    }
    mkdirSync(join(SANDBOX, 'exams'), { recursive: true, mode: 0o700 });
    writeFileSync(join(SANDBOX, 'exams', `${opt.exam[0]}.txt`), `${notes.join('\n')}\n`, { mode: 0o600 });
    say(ok && !notes.some((x) => /^ *(GAP|SKIP)/.test(x)) ? 'pass' : 'fail');
    process.exitCode = ok ? 0 : 1;
  } else if (cmd === 'prove') process.exitCode = (await proveAll(chosen(plain, list('seed').length ? list('seed').map(Number) : [1]), true, say, tryOut(resolveFlags(list('flag'))))) ? 0 : 1;
  else if (cmd === 'run' && plain[0] && opt.model) {
    const out = await sweep({ name: plain[0], models: list('model'), tasks: opt.set ? setOf(opt.set[0]!) : list('tasks'), ...(opt.exam ? { exam: opt.exam[0]! } : {}), runs: num('runs', 3), seeds: list('seed').length ? list('seed').map(Number) : [1], variations: variations(), flags: resolveFlags(list('flag')), budget: num('budget', 5), best: opt.best !== undefined ? true : bestOnly(), ...(opt.mode ? { mode: modeOf(opt.mode[0]!) } : {}) }, say);
    say(`${out.filter((x) => x.ok).length} of ${out.length} runs passed.`);
  } else if (cmd === 'explore' && plain[0]) await explore(plain[0] as RealAppName, SAMPLES[plain[0]] ?? null, plain.slice(1), say);
  else if (cmd === 'bank') await bankReport(list('model'), { budget: num('budget', 1), only: plain, reported: readReported(), from: bankName(tryOut(resolveFlags(list('flag'))).tryOut), flags: resolveFlags(list('flag')), ...(list('flag').some((f) => f === 'whole-text' || f === 'telling-state') ? { screen: { ...DEFAULT_SCREEN, ...(list('flag').includes('whole-text') ? { whole: true } : {}), ...(list('flag').includes('telling-state') ? { telling: true } : {}) } } : {}) }, say);
  else if (cmd === 'from-report' && plain[0]) fromReport(plain[0], { screen: num('screen', 0), ...(opt.press ? { press: opt.press[0]! } : {}), ...(opt.step ? { step: opt.step[0]! } : {}) }, say);
  else if (cmd === 'lock') {
    const was = readLock();
    const now = lockOf(ZOO, was?.frozen ?? new Date().toISOString().slice(0, 10));
    if (plain[0] === 'write') {
      writeLock(now);
      say(`${Object.keys(now.tasks).length} tasks and ${Object.keys(now.exams).length} exams are frozen.`);
    } else {
      const changed = was ? drift(was, now) : ['Nothing is frozen yet. Freeze with: node scripts/gauntlet.mjs lock write'];
      for (const x of changed) say(x);
      if (changed.length === 0) say(`All ${Object.keys(now.tasks).length} tasks and ${Object.keys(now.exams).length} exams are as they were frozen.`);
      process.exitCode = changed.length === 0 ? 0 : 1;
    }
  } else if (cmd === 'board' && plain[0]) {
    if (opt.picker && !opt.round) throw new Error('--picker shows only numbers that are on the scoreboard. Add --round "<name>".');
    const lines = readSweep(plain[0]);
    if (lines.length === 0) throw new Error(`There is no run called ${plain[0]}.`);
    for (const model of new Set(lines.map((l) => l.model))) {
      const mine = lines.filter((l) => l.model === model);
      say(`\n${model}`);
      for (const x of told(mine)) say(x);
      if (opt.against) {
        const f = flips(readSweep(opt.against[0]!).filter((l) => l.model === model), mine);
        say(`  now passing more: ${f.fixed.join(', ') || 'none'}`);
        say(`  now passing less: ${f.broken.join(', ') || 'none'}`);
      }
      if (opt.round) addRow(rowOf(opt.round[0]!, model, mine));
      if (opt.picker) tellPicker(opt.round![0]!, model, mine);
    }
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
