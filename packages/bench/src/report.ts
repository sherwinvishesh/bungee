// Writes what the bench found: one raw JSON file per model and run day, and
// RESULTS.md, built from the newest raw file for each model in the raw folder.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, totalmem } from 'node:os';
import { join } from 'node:path';
import { systemVersion } from '@bungee/core';
import { describePrice, PRICE_SOURCE, type PriceInfo } from './prices';
import type { RunRecord } from './run';

export interface Machine {
  os: string;
  arch: string;
  cpu: string;
  cores: number;
  ramGb: number;
}

export interface Versions {
  bungee: string;
  node: string;
  /** From Ollama's /api/version, for Ollama models only. */
  ollama: string | null;
}

export interface ModelFacts {
  spec: string;
  kind: string;
  model: string;
  /** The adapter's plain name, e.g. "Ollama on this computer". */
  label: string;
  where: string;
  /** Whether the model is sent a screenshot when the element list is too thin to work from. */
  screenshots: boolean;
  price: PriceInfo;
}

export interface RawFile {
  bench: 1;
  /** When the runs started, as an ISO time in UTC. */
  date: string;
  /** The same moment as a local date, YYYY-MM-DD, for the file name and the tables. */
  day: string;
  model: ModelFacts;
  machine: Machine;
  versions: Versions;
  settings: { runs: number; timeLimitMs: number; mode: string; level: string; os: string; flags?: Readonly<Record<string, boolean>> };
  tasks: { id: string; title: string; covers: string; request: string; success: string }[];
  runs: RunRecord[];
}

export interface Skipped {
  spec: string;
  why: string;
}

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

export function machineInfo(): Machine {
  const c = cpus();
  return {
    os: `${OS_NAMES[platform()] ?? platform()} ${systemVersion()}`,
    arch: arch(),
    cpu: c[0]?.model.trim() || 'unknown',
    cores: c.length,
    ramGb: Math.round(totalmem() / 1024 ** 3),
  };
}

/** YYYY-MM-DD in this computer's time zone. */
export function localDay(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function slugOf(spec: string): string {
  return spec
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function rawName(f: RawFile): string {
  return `${f.day}-${slugOf(f.model.spec)}.json`;
}

/** Writes the raw files, then RESULTS.md from the newest raw file for each model. */
export async function writeOutputs(outDir: string, files: readonly RawFile[], skipped: readonly Skipped[]): Promise<{ results: string; raw: string[] }> {
  const rawDir = join(outDir, 'raw');
  await mkdir(rawDir, { recursive: true });
  const raw: string[] = [];
  for (const f of files) {
    const path = join(rawDir, rawName(f));
    await writeFile(path, `${JSON.stringify(f, null, 2)}\n`);
    raw.push(path);
  }
  const newest = new Map<string, { file: RawFile; name: string }>();
  for (const name of (await readdir(rawDir)).filter((n) => n.endsWith('.json')).sort()) {
    let f: RawFile;
    try {
      f = JSON.parse(await readFile(join(rawDir, name), 'utf8')) as RawFile;
    } catch {
      continue;
    }
    if (f?.bench !== 1 || typeof f.day !== 'string' || !f.model?.spec || !Array.isArray(f.runs)) continue;
    const had = newest.get(f.model.spec);
    if (!had || had.file.date <= f.date) newest.set(f.model.spec, { file: f, name });
  }
  const results = join(outDir, 'RESULTS.md');
  await writeFile(results, resultsMarkdown([...newest.values()], skipped, new Date()));
  return { results, raw };
}

// ---- numbers -------------------------------------------------------------

export function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function mean(xs: readonly number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function seconds(ms: number | null): string {
  return ms === null ? 'none' : `${(ms / 1000).toFixed(1)} s`;
}

function whole(n: number | null): string {
  return n === null ? 'none' : Math.round(n).toLocaleString('en-US');
}

function steps(n: number | null): string {
  return n === null ? 'none' : String(Math.round(n * 10) / 10);
}

function dollars(n: number | null): string {
  if (n === null) return 'not known';
  if (n === 0) return '$0';
  return n < 0.0001 ? 'under $0.0001' : `$${n.toFixed(4)}`;
}

/** Runs whose usage is known. A run that stopped with an error has none. */
function counted(runs: readonly RunRecord[]): RunRecord[] {
  return runs.filter((r) => r.status !== 'error');
}

/** Mean and total cost of the counted runs, or null when the price is not known. */
function costs(runs: readonly RunRecord[]): { perRun: number | null; total: number | null } {
  const c = counted(runs);
  if (!c.length || c.some((r) => r.costUsd === null)) return { perRun: null, total: null };
  const total = c.reduce((a, r) => a + (r.costUsd ?? 0), 0);
  return { perRun: total / c.length, total };
}

function successOf(runs: readonly RunRecord[]): string {
  const ok = runs.filter((r) => r.ok).length;
  return runs.length ? `${ok} of ${runs.length} (${Math.round((ok / runs.length) * 100)}%)` : 'no runs';
}

function cell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function row(cells: readonly string[]): string {
  return `| ${cells.map(cell).join(' | ')} |`;
}

function table(head: readonly string[], rows: readonly (readonly string[])[]): string[] {
  return [row(head), row(head.map(() => '---')), ...rows.map(row)];
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

// ---- RESULTS.md ------------------------------------------------------------

export function resultsMarkdown(entries: readonly { file: RawFile; name: string }[], skipped: readonly Skipped[], written: Date): string {
  const files = entries.map((e) => e.file);
  const out: string[] = [];
  const day = localDay(written);
  out.push('# Bench results', '');
  out.push(
    `Written by \`npm run bench\` on ${day}. Every task ran on FakeDesktop scenes, not on the real screen: see [METHOD.md](METHOD.md) for what that does and does not tell you. Each model's numbers come from its newest file in [raw/](raw/).`,
    '',
  );
  if (!files.length) {
    out.push('No model has been run yet.', '');
  }

  out.push('## Machine and versions', '');
  if (files.length) {
    out.push(
      ...table(
        ['Model', 'Run on', 'OS', 'CPU', 'RAM', 'Node', 'Bungee', 'Ollama'],
        files.map((f) => [`\`${f.model.spec}\``, f.day, `${f.machine.os} (${f.machine.arch})`, `${f.machine.cpu} (${f.machine.cores} cores)`, `${f.machine.ramGb} GB`, f.versions.node, f.versions.bungee, f.versions.ollama ?? 'not used']),
      ),
      '',
    );
    const describe = (f: RawFile) =>
      `${f.settings.runs} run${f.settings.runs === 1 ? '' : 's'} of each task, at most ${Math.round(f.settings.timeLimitMs / 1000)} s each, ${f.settings.mode} mode, the ${f.settings.level.charAt(0).toUpperCase()}${f.settings.level.slice(1)} approval level, the engine told it is on ${f.settings.os === 'mac' ? 'a Mac' : f.settings.os}`;
    const settings = new Map<string, string[]>();
    for (const f of files) settings.set(describe(f), [...(settings.get(describe(f)) ?? []), `\`${f.model.spec}\``]);
    // One line when every model ran the same way; otherwise say which model ran how.
    const lines = [...settings].map(([how, models]) => (settings.size === 1 ? how : `${models.join(', ')}: ${how}`));
    out.push(`Settings: ${lines.join('; ')}.`, '');
  } else out.push('Nothing to show yet.', '');

  out.push('## Summary', '');
  if (files.length) {
    out.push(
      'Success counts runs that ended in the right state, judged by the task (see METHOD.md). Steps, model turns and times are medians per run. Tokens and cost are means per run, leaving out runs that stopped with an error, whose usage is not known. First action is the time from the start of the task to the first step on the desktop or in files; runs with no such step are left out of it.',
      '',
    );
    out.push(
      ...table(
        ['Model', 'Where', 'Screenshots', 'Success', 'Steps', 'Turns', 'First action', 'Total time', 'Tokens in', 'Tokens out', 'Cost per run', 'Cost in all'],
        files.map((f) => {
          const r = f.runs;
          const c = costs(r);
          return [
            `\`${f.model.spec}\``,
            f.model.where.replace(/-/g, ' '),
            f.model.screenshots ? 'yes' : 'no',
            successOf(r),
            steps(median(r.map((x) => x.steps))),
            steps(median(r.map((x) => x.turns))),
            seconds(median(r.flatMap((x) => (x.firstActionMs === null ? [] : [x.firstActionMs])))),
            seconds(median(r.map((x) => x.totalMs))),
            whole(mean(counted(r).map((x) => x.inputTokens))),
            whole(mean(counted(r).map((x) => x.outputTokens))),
            dollars(c.perRun),
            dollars(c.total),
          ];
        }),
      ),
      '',
    );
    out.push('Prices:', '');
    for (const f of files) out.push(`- \`${f.model.spec}\`: ${describePrice(f.model.price)}.`);
    out.push('', `Known prices come from ${PRICE_SOURCE}.`, '');
  } else out.push('Nothing to show yet.', '');

  out.push('## By task', '');
  const tasks = new Map<string, RawFile['tasks'][number]>();
  for (const f of files) for (const t of f.tasks) if (!tasks.has(t.id)) tasks.set(t.id, t);
  if (files.length) {
    out.push('Successful runs out of runs, for each model.', '');
    out.push(
      ...table(
        ['Task', 'Covers', ...files.map((f) => `\`${f.model.spec}\``)],
        [...tasks.values()].map((t) => [
          `\`${t.id}\` ${t.title}`,
          t.covers,
          ...files.map((f) => {
            const r = f.runs.filter((x) => x.task === t.id);
            return r.length ? `${r.filter((x) => x.ok).length}/${r.length}` : 'not run';
          }),
        ]),
      ),
      '',
    );
    for (const f of files) {
      out.push(`### \`${f.model.spec}\``, '');
      out.push(
        ...table(
          ['Task', 'Success', 'Steps', 'Turns', 'First action', 'Total time', 'Tokens in', 'Tokens out', 'Cost per run'],
          f.tasks.map((t) => {
            const r = f.runs.filter((x) => x.task === t.id);
            return [
              `\`${t.id}\``,
              r.length ? `${r.filter((x) => x.ok).length}/${r.length}` : 'not run',
              steps(median(r.map((x) => x.steps))),
              steps(median(r.map((x) => x.turns))),
              seconds(median(r.flatMap((x) => (x.firstActionMs === null ? [] : [x.firstActionMs])))),
              seconds(median(r.map((x) => x.totalMs))),
              whole(mean(counted(r).map((x) => x.inputTokens))),
              whole(mean(counted(r).map((x) => x.outputTokens))),
              dollars(costs(r).perRun),
            ];
          }),
        ),
        '',
      );
    }
  } else out.push('Nothing to show yet.', '');

  out.push('## Where Bungee fails', '');
  out.push('Every failed run, grouped by task and by what went wrong. "Ended" is the status the run ended with; "Bungee said" is its own summary at the end.', '');
  if (!files.length) out.push('Nothing to show yet.', '');
  for (const f of files) {
    out.push(`### \`${f.model.spec}\``, '');
    const failed = f.runs.filter((r) => !r.ok);
    if (!failed.length) {
      out.push('No run failed.', '');
      continue;
    }
    out.push(`${failed.length} of ${f.runs.length} run${f.runs.length === 1 ? '' : 's'} failed.`, '');
    const groups = new Map<string, RunRecord[]>();
    for (const r of failed) {
      const key = `${r.task}\u0000${r.why}\u0000${r.status}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    for (const g of groups.values()) {
      const r = g[0]!;
      const of = f.runs.filter((x) => x.task === r.task).length;
      const said = r.summary ? ` Bungee said: ${JSON.stringify(clip(r.summary, 200))}` : '';
      const asked = r.asked.length ? `${said ? '.' : ''} It asked ${r.asked.length} time${r.asked.length === 1 ? '' : 's'}: ${r.asked.map((a) => `${JSON.stringify(clip(a.described, 60))} (${a.answer})`).join(', ')}.` : '';
      out.push(`- \`${r.task}\`, ${g.length} of ${of} run${of === 1 ? '' : 's'}: ${r.why} Ended "${r.status}".${said}${asked}`);
    }
    out.push('');
  }

  if (skipped.length) {
    out.push('## Skipped', '');
    out.push(`Models asked for on ${day} that did not run:`, '');
    for (const s of skipped) out.push(`- \`${s.spec}\`: ${s.why}`);
    out.push('');
  }

  out.push('## Raw data', '');
  if (entries.length) for (const e of entries) out.push(`- [raw/${e.name}](raw/${e.name})`);
  else out.push('None yet.');
  out.push('');
  return out.join('\n');
}
