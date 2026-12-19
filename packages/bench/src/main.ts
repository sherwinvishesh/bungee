// The bench's command line. scripts/bench.mjs bundles this file and runs it:
//
//   npm run bench -- --model ollama:qwen3-vl:2b-instruct --runs 3

import { relative, resolve } from 'node:path';
import { DEFAULT_TASK, resolveFlags, type Flags } from '@bungee/core';
import { HELP, parseArgs, type BenchArgs } from './args';
import { defaultModels, parseModel, resolveModel, type ModelSpec } from './models';
import { localDay, machineInfo, writeOutputs, type RawFile, type Skipped } from './report';
import { BENCH_OS, runModel, type RunRecord } from './run';
import { pickTasks, type BenchTask } from './tasks';
import { listRuns, readTrace, trace, writeSweepPage } from './trace';

declare const BUNGEE_VERSION: string;

const say = (line: string): void => void process.stdout.write(`${line}\n`);

function progress(r: RunRecord): string {
  const head = `  ${r.task} run ${r.run}: ${r.ok ? 'pass' : 'fail'}, ${r.steps} step${r.steps === 1 ? '' : 's'}, ${(r.totalMs / 1000).toFixed(1)} s`;
  return r.ok ? head : `${head}. ${r.why}`;
}

/** Never committed: sandbox/ is in .gitignore. */
const TRACES = resolve('sandbox', 'traces');

async function main(argv: readonly string[]): Promise<number> {
  if (argv[0] === 'trace') {
    try {
      return trace(argv.slice(1), TRACES, say);
    } catch (e) {
      process.stderr.write(`${(e as Error).message}\n`);
      return 2;
    }
  }
  let flags: Flags;
  let args: BenchArgs;
  let tasks: BenchTask[];
  let specs: ModelSpec[];
  try {
    args = parseArgs(argv);
    if (args.help) {
      process.stdout.write(HELP);
      return 0;
    }
    flags = resolveFlags(args.flags);
    tasks = pickTasks(args.tasks);
    if (args.list) {
      for (const t of tasks) say(`${t.id.padEnd(15)} ${t.title}\n${' '.repeat(16)}${t.request}`);
      return 0;
    }
    const seen = new Set<string>();
    specs = (args.models.length ? args.models : defaultModels()).map(parseModel).filter((m) => !seen.has(m.spec) && seen.add(m.spec));
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    return 2;
  }

  const out = resolve(args.out ?? 'docs/bench');
  const machine = machineInfo();
  const bungee = typeof BUNGEE_VERSION === 'string' ? BUNGEE_VERSION : 'dev';
  const files: RawFile[] = [];
  const skipped: Skipped[] = [];
  say(`Bench: ${tasks.length} task${tasks.length === 1 ? '' : 's'}, ${args.runs} run${args.runs === 1 ? '' : 's'} each, at most ${args.timeLimitS} s a run.`);
  for (const spec of specs) {
    const baseUrl = spec.kind === 'ollama' || spec.kind === 'openai-compatible' ? args.baseUrl : null;
    const r = await resolveModel(spec, { env: process.env, baseUrl });
    if (!r.ok) {
      skipped.push(r.skipped);
      say(`Skipped ${spec.spec}: ${r.skipped.why}`);
      continue;
    }
    say(`${spec.spec} (${r.facts.label}${r.facts.screenshots ? ', with screenshots' : ', text only'}):`);
    const start = new Date();
    const runs = await runModel(r.model, { tasks, runs: args.runs, timeLimitMs: args.timeLimitS * 1000, taskOptions: { flags }, record: args.record ? { root: TRACES, sweep: specs.length > 1 ? `${args.record}/${spec.spec.replace(/[^A-Za-z0-9._-]+/g, '-')}` : args.record } : null, onRun: (x) => say(progress(x)) });
    say(`  ${runs.filter((x) => x.ok).length} of ${runs.length} runs passed.`);
    files.push({
      bench: 1,
      date: start.toISOString(),
      day: localDay(start),
      model: r.facts,
      machine,
      versions: { bungee, node: process.version, ollama: r.ollama },
      settings: { runs: args.runs, timeLimitMs: args.timeLimitS * 1000, mode: DEFAULT_TASK.mode, level: DEFAULT_TASK.level, os: BENCH_OS, flags },
      tasks: tasks.map((t) => ({ id: t.id, title: t.title, covers: t.covers, request: t.request, success: t.success })),
      runs,
    });
  }
  if (args.record && files.length) {
    const dir = resolve(TRACES, args.record);
    say(`Recorded. Open ${writeSweepPage(args.record, listRuns(dir).map(readTrace), dir)}`);
  }
  const written = await writeOutputs(out, files, skipped);
  const here = (p: string): string => {
    const r = relative(process.cwd(), p);
    return r && !r.startsWith('..') ? r : p;
  };
  say(`Wrote ${here(written.results)}${written.raw.length ? ` and ${written.raw.map(here).join(', ')}` : ''}.`);
  return files.length ? 0 : 1;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`The bench stopped: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    process.exitCode = 1;
  },
);
