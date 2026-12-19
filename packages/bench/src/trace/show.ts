// Recorded runs as text for a terminal, and one local HTML page per sweep.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Trace, TraceStep, TraceTurn } from './read';
import { firstBrokenLink, firstParting, type Cause } from './why';

const MAX_LINES = 39;

function cut(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

const secs = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

function stepLine(turn: TraceTurn, s: TraceStep): string {
  const how = s.receipts.map((r) => (r.error ? 'driver error' : r.receipt?.ok ? r.receipt.delivered : (r.receipt?.reason ?? 'failed'))).join(', ');
  const seen = s.treeChanged === null ? '' : s.treeChanged || s.pixelsChanged ? '' : ', nothing changed';
  const gate = s.gate === 'allowed' || s.gate === 'not reached' ? '' : `, ${s.gate}`;
  return `${String(turn.turn).padStart(3)}  ${cut(s.described, 60)}${s.target && !s.described.includes(s.target) ? ` [${cut(s.target, 30)}]` : ''}: ${s.status}${how ? ` (${how})` : ''}${gate}${seen}${s.reason ? `. ${cut(s.reason, 90)}` : ''}`;
}

function turnLines(turn: TraceTurn): string[] {
  if (turn.steps.length) return turn.steps.map((s) => stepLine(turn, s));
  const said = turn.actions.map((a) => `${a.do}${typeof a.summary === 'string' ? ` "${cut(a.summary, 80)}"` : typeof a.question === 'string' ? ` "${cut(a.question, 80)}"` : typeof a.reason === 'string' ? ` "${cut(a.reason, 80)}"` : ''}`).join(', ');
  return [`${String(turn.turn).padStart(3)}  ${turn.error ? `model error: ${cut(turn.error, 90)}` : said || '(no usable action)'}`];
}

export function causeText(c: Cause): string {
  const head = c.link ? `${c.link}${c.proven ? '' : ' (likely, not proven)'}${c.turn ? `, turn ${c.turn}` : ''}: ${c.says}` : c.says;
  return [head, ...c.signs.slice(0, 8).map((s) => `  - ${cut(s, 160)}`)].join('\n');
}

export function showText(t: Trace): string {
  const { run, turns } = t;
  const on = Object.entries(run.flags).filter(([, v]) => v).map(([k]) => k);
  const head = [
    `${run.task}, run ${run.run} of sweep ${run.sweep}, on ${run.model.spec}${on.length ? `, flags: ${on.join(', ')}` : ''}`,
    `Asked: ${cut(run.request, 200)}`,
  ];
  const tail = run.end
    ? [
        `${run.end.ok ? 'PASS' : 'FAIL'}: ${cut(run.end.why, 200)}`,
        `Bungee ended with ${run.end.status}: "${cut(run.end.summary, 160)}"`,
        `${turns.length} turns, ${run.end.steps} steps, ${secs(run.end.totalMs)}: ${(['observe', 'model', 'act', 'settle', 'check'] as const).map((k) => `${k} ${secs(turns.reduce((n, x) => n + x.ms[k], 0))}`).join(', ')}${run.end.costUsd === null ? '' : `, $${run.end.costUsd.toFixed(4)}`}`,
        ...(run.end.ok ? [] : [`First broken link: ${causeText({ ...firstBrokenLink(t), signs: [] })}`]),
      ]
    : ['The run was cut off before it ended.'];
  let body = turns.flatMap(turnLines);
  const room = MAX_LINES - head.length - tail.length;
  if (body.length > room) {
    const start = Math.ceil((room - 1) / 2);
    const end = room - 1 - start;
    body = [...body.slice(0, start), `     … ${body.length - start - end} more …`, ...body.slice(body.length - end)];
  }
  return [...head, ...body, ...tail].join('\n');
}

export function diffText(a: Trace, b: Trace): string {
  const name = (t: Trace): string => `${t.run.sweep}/${t.run.task}/${t.run.run} (${t.run.end ? (t.run.end.ok ? 'pass' : 'fail') : 'cut off'})`;
  if (a.run.task !== b.run.task) return `These are runs of different tasks: ${a.run.task} and ${b.run.task}.`;
  const warn: string[] = [];
  if (a.run.model.spec !== b.run.model.spec) warn.push(`Different models: ${a.run.model.spec} and ${b.run.model.spec}.`);
  if (a.run.seed !== b.run.seed) warn.push(`Different seeds: ${a.run.seed} and ${b.run.seed}.`);
  const flags = [...new Set([...Object.keys(a.run.flags), ...Object.keys(b.run.flags)])].filter((f) => a.run.flags[f] !== b.run.flags[f]);
  if (flags.length) warn.push(`Different flags: ${flags.join(', ')}.`);
  const p = firstParting(a, b);
  if (!p) return [...warn, `${name(a)} and ${name(b)} saw and did the same thing in all ${a.turns.length} turns.`].join('\n');
  const what = { screen: 'the screen was not the same', action: 'the model chose differently on the same screen', outcome: 'the same action went differently', length: 'one of them had ended' }[p.what];
  return [...warn, `They part at turn ${p.turn}: ${what}.`, `  ${name(a)}: ${cut(p.a, 300)}`, `  ${name(b)}: ${cut(p.b, 300)}`].join('\n');
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** One page for a sweep: pass and fail per task, and what Bungee did, with its pictures. Opens from disk and loads nothing. */
export function sweepPage(sweep: string, traces: readonly Trace[], dir: string): string {
  const tasks = [...new Set(traces.map((t) => t.run.task))];
  const models = [...new Set(traces.map((t) => t.run.model.spec))];
  const passed = traces.filter((t) => t.run.end?.ok).length;
  const mark = (t: Trace): string => (t.run.end ? (t.run.end.ok ? 'pass' : 'fail') : 'cut');
  const strip = (t: Trace): string => t.frames.map((f) => `<img loading="lazy" alt="" src="${esc(`${relative(dir, t.dir)}/frames/${f}`)}">`).join('');
  const rows = tasks.map((task) => {
    const mine = traces.filter((t) => t.run.task === task);
    return `<tr><td><a href="#${esc(task)}">${esc(task)}</a></td>${models.map((m) => `<td>${mine.filter((t) => t.run.model.spec === m).map((t) => `<span class="${mark(t)}">${mark(t)}</span>`).join(' ')}</td>`).join('')}</tr>`;
  });
  const parts = tasks.map((task) => {
    const mine = traces.filter((t) => t.run.task === task);
    return `<section id="${esc(task)}"><h2>${esc(task)}</h2>${mine.map((t) => `<details${mark(t) === 'fail' ? ' open' : ''}><summary><span class="${mark(t)}">${mark(t)}</span> run ${t.run.run}, ${esc(t.run.model.spec)}</summary><pre>${esc(showText(t))}</pre><div class="strip">${strip(t)}</div></details>`).join('')}</section>`;
  });
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'">
<title>Sweep ${esc(sweep)}</title>
<style>
:root{color-scheme:light dark}
body{font:15px/1.5 system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem}
table{border-collapse:collapse}td,th{padding:.3rem .8rem;text-align:left;border-bottom:1px solid #8884}
pre{white-space:pre-wrap;font-size:13px}.strip{display:flex;gap:.5rem;overflow-x:auto}.strip img{height:180px;border:1px solid #8886}
.pass{color:#1a7f37}.fail{color:#cf222e;font-weight:600}.cut{color:#9a6700}
</style>
<h1>Sweep ${esc(sweep)}</h1>
<p>${passed} of ${traces.length} runs passed.</p>
<table><tr><th>Task</th>${models.map((m) => `<th>${esc(m)}</th>`).join('')}</tr>${rows.join('')}</table>
${parts.join('\n')}
</html>
`;
}

export function writeSweepPage(sweep: string, traces: readonly Trace[], dir: string): string {
  const file = join(dir, 'index.html');
  writeFileSync(file, sweepPage(sweep, traces, dir), { mode: 0o600 });
  // Read back, so a caller never reports a page that is not there.
  readFileSync(file);
  return file;
}
