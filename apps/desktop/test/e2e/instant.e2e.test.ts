// Acceptance 3: at least 30 instant commands run with no model call, inside the time
// budget, with the engine's network guard on. Each command's effect is checked against
// the Playground's own state log (or Launch Services, for apps), not taken on trust.
//
// Hands off the keyboard and mouse while this runs: about two minutes.

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activate, Desk, ENABLED, frontApp, median, type LogEvent, type Playground, type RunResult, waitFor } from './harness';

const PLAYGROUND = 'Bungee Playground';

interface Case {
  id: string;
  say: string;
  /** Returns true once the log shows the command worked. */
  check?: (events: LogEvent[], pg: Playground) => boolean;
  /** What the result must be when the command has no visible effect to check. */
  expectKind?: RunResult['kind'];
}

interface Row {
  id: string;
  say: string;
  mode: string;
  kind: string;
  status: string;
  engineMs: number | null;
  turns: number;
  tokens: number;
  effect: 'confirmed' | 'not-seen' | 'not-checked';
  summary: string;
}

const menu = (item: string) => (ev: LogEvent[]) => ev.some((e) => e.event === 'menu' && e.item === item);
const scene = (name: string) => (ev: LogEvent[]) => ev.some((e) => e.event === 'scene' && e.scene === name);
const windowChange = (change: string) => (ev: LogEvent[]) => ev.some((e) => e.event === 'window' && e.change === change);
const lastScroll = (ev: LogEvent[]) => ev.filter((e) => e.event === 'scrolled').at(-1) as { top: number; left: number } | undefined;
const noteText = (field: string, value: string) => (ev: LogEvent[]) => ev.some((e) => e.event === 'text' && e.field === field && e.value === value);

describe.skipIf(!ENABLED)('instant commands on this Mac', () => {
  let desk: Desk;
  let frontBefore = '';
  let modeBefore = '';
  let calculatorWasRunning = false;
  const rows: Row[] = [];
  let pos = { top: 0, left: 0 };

  beforeAll(async () => {
    desk = await Desk.open();
    expect(await desk.screenLocked(), 'Unlock the screen first').toBe(false);
    frontBefore = frontApp();
    modeBefore = await desk.mode();
    calculatorWasRunning = running('com.apple.calculator').length > 0;
  }, 30_000);

  afterAll(async () => {
    if (!desk) return;
    await desk.closePlayground().catch(() => undefined);
    if (!calculatorWasRunning) for (const pid of running('com.apple.calculator')) process.kill(pid, 'SIGTERM');
    if (modeBefore) await desk.mode(modeBefore as 'background').catch(() => undefined);
    activate(frontBefore);
    const dir = join(__dirname, '..', '..', '..', '..', 'test-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'e2e-instant.json'), JSON.stringify({ when: new Date().toISOString(), rows }, null, 2));
    await desk.close();
  }, 30_000);

  async function run(c: Case, pg: Playground | null): Promise<Row> {
    const mode = await desk.mode();
    pg?.since();
    const r = await desk.run(c.say, PLAYGROUND);
    let effect: Row['effect'] = 'not-checked';
    if (c.check) {
      effect = await waitFor(c.id, () => c.check!(pg ? pg.events() : [], pg!), 3000).then(
        () => 'confirmed' as const,
        () => 'not-seen' as const,
      );
    }
    const u = r.result?.usage;
    const row: Row = {
      id: c.id,
      say: c.say,
      mode,
      kind: r.kind,
      status: r.result?.status ?? r.kind,
      engineMs: r.result?.elapsedMs ?? null,
      turns: r.result?.turns ?? 0,
      tokens: (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0),
      effect,
      summary: r.result?.summary ?? r.message ?? '',
    };
    rows.push(row);
    return row;
  }

  /** Runs every case and notes what went wrong, so one failure does not hide the rest. */
  const problems: string[] = [];
  async function expectWorked(c: Case, pg: Playground | null): Promise<void> {
    const row = await run(c, pg);
    const wrong: string[] = [];
    if (row.turns !== 0) wrong.push('asked a model');
    if (row.tokens !== 0) wrong.push('used tokens');
    if (c.expectKind ? row.kind !== c.expectKind : row.kind !== 'instant' || row.status !== 'done') wrong.push(`${row.kind}/${row.status}: ${row.summary}`);
    if (c.check && row.effect !== 'confirmed') wrong.push('no sign of it in the Playground log');
    if (wrong.length) problems.push(`${c.id} ("${c.say}", ${row.mode}): ${wrong.join('; ')}`);
  }
  function noProblems(): void {
    const now = problems.splice(0);
    expect(now, now.join('\n')).toEqual([]);
  }

  it('runs page, view, tab and window commands in the background', async () => {
    await desk.mode('background');
    let pg = await desk.playground('grid');
    const grid: Case[] = [
      { id: 'click', say: 'click Juniper', check: (ev) => ev.some((e) => e.event === 'click' && e.name === 'Juniper') },
      { id: 'click', say: 'click A long, wide page', check: scene('long') },
    ];
    for (const c of grid) await expectWorked(c, pg);

    const moved = (want: (p: { top: number; left: number }, was: { top: number; left: number }) => boolean) => (ev: LogEvent[]) => {
      const p = lastScroll(ev);
      if (!p || !want(p, pos)) return false;
      pos = p;
      return true;
    };
    const page: Case[] = [
      { id: 'scroll-down', say: 'scroll down', check: moved((p, was) => p.top > was.top) },
      { id: 'scroll-up', say: 'scroll up', check: moved((p, was) => p.top < was.top) },
      { id: 'scroll-right', say: 'scroll right', check: moved((p, was) => p.left > was.left) },
      { id: 'scroll-left', say: 'scroll left', check: moved((p, was) => p.left < was.left) },
      { id: 'page-down', say: 'page down', check: moved((p, was) => p.top > was.top) },
      { id: 'page-up', say: 'page up', check: moved((p, was) => p.top < was.top) },
      { id: 'bottom', say: 'go to the bottom', check: moved((p, was) => p.top > was.top) },
      { id: 'top', say: 'go to the top', check: moved((p) => p.top === 0) },
      { id: 'zoom-in', say: 'zoom in', check: menu('zoom-in') },
      { id: 'zoom-out', say: 'zoom out', check: menu('zoom-out') },
      { id: 'zoom-reset', say: 'actual size', check: (ev) => ev.some((e) => e.event === 'menu' && e.item === 'zoom-reset' && e.zoom === 0) },
      { id: 'back', say: 'go back', check: (ev) => menu('back')(ev) && scene('grid')(ev) },
      { id: 'forward', say: 'go forward', check: (ev) => menu('forward')(ev) && scene('long')(ev) },
      { id: 'reload', say: 'reload the page', check: (ev) => menu('reload')(ev) && scene('long')(ev) },
      { id: 'find', say: 'find', check: menu('find') },
      { id: 'new-tab', say: 'new tab', check: menu('new-tab') },
      { id: 'reopen-tab', say: 'reopen closed tab', check: menu('reopen-tab') },
      { id: 'next-tab', say: 'next tab', check: menu('next-tab') },
      { id: 'previous-tab', say: 'previous tab', check: menu('previous-tab') },
      { id: 'new-window', say: 'new window', check: menu('new-window') },
      { id: 'fullscreen', say: 'full screen', check: windowChange('full-screen') },
      { id: 'fullscreen', say: 'full screen', check: windowChange('windowed') },
      { id: 'minimise', say: 'minimise this window', check: windowChange('minimised') },
    ];
    for (const c of page) await expectWorked(c, pg);

    // A minimised window stays down; start again for the next command.
    pg = await desk.playground('grid');
    if (frontBefore) activate(frontBefore);
    await waitFor('another app to be in front', () => !frontApp().includes('bungee') || frontBefore.includes('bungee'), 3000).catch(() => undefined);
    const front = (pid: number) => () => frontPid() === pid;
    await expectWorked({ id: 'switch-app', say: `switch to ${PLAYGROUND}`, check: front(pg.pid) }, pg);
    noProblems();
  }, 180_000);

  it('runs edit commands in Drive mode, where the app has a focused field', async () => {
    await desk.mode('drive');
    const pg = await desk.playground('notes');
    const edits: Case[] = [
      { id: 'click', say: 'click Title', check: (ev) => ev.some((e) => e.event === 'selected' && e.field === 'title') },
      { id: 'select-all', say: 'select all', check: (ev) => ev.some((e) => e.event === 'selected' && e.field === 'title' && e.start === 0 && e.end === 'Shopping'.length) },
      { id: 'type', say: "type 'Groceries'", check: noteText('title', 'Groceries') },
      { id: 'app-undo', say: 'undo', check: noteText('title', 'Shopping') },
      { id: 'app-redo', say: 'redo', check: noteText('title', 'Groceries') },
    ];
    for (const c of edits) await expectWorked(c, pg);
    noProblems();
  }, 120_000);

  it('opens an app and answers stop and help without a model', async () => {
    await desk.mode('background');
    await expectWorked({ id: 'open-app', say: 'open Calculator', check: () => running('com.apple.calculator').length > 0 }, null);
    await waitFor('Calculator to start', () => running('com.apple.calculator').length > 0, 5000);
    await expectWorked({ id: 'stop', say: 'stop', expectKind: 'stopped' }, null);
    await expectWorked({ id: 'help', say: 'help', expectKind: 'refused' }, null);
    noProblems();
  }, 60_000);

  it('made no connection off this computer, and the median is inside the budget', async () => {
    const s = await desk.status();
    expect(s.networkGuard, 'the network guard is on').not.toBeNull();
    expect(s.networkGuard?.refused).toEqual([]);
    const ok = rows.filter((r) => r.turns === 0 && r.tokens === 0 && (r.effect === 'confirmed' || (r.effect === 'not-checked' && r.kind !== 'model')));
    const ids = new Set(ok.map((r) => r.id));
    const times = ok.filter((r) => r.id !== 'open-app' && r.engineMs !== null).map((r) => r.engineMs!);
    console.log(`instant commands confirmed: ${ids.size} distinct (${ok.length} runs); engine median ${median(times)} ms`);
    expect(ids.size).toBeGreaterThanOrEqual(30);
    expect(median(times)).toBeLessThan(300);
  });
});

function running(bundleId: string): number[] {
  try {
    return execFileSync('pgrep', ['-f', bundleId === 'com.apple.calculator' ? '/Calculator.app/Contents/MacOS/Calculator' : bundleId], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

function frontPid(): number {
  const asn = execFileSync('lsappinfo', ['front'], { encoding: 'utf8' }).trim();
  const out = execFileSync('lsappinfo', ['info', '-only', 'pid', asn], { encoding: 'utf8' });
  return Number(/(\d+)\s*$/.exec(out.trim())?.[1] ?? -1);
}
