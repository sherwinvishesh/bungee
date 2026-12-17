// Acceptance 6: in Background mode Bungee works on an app that is not in front, and the
// frontmost app and the pointer stay exactly where they were. Calculator is put in front,
// the Playground is left behind it, and a watcher reads the frontmost app and the pointer
// from the system every 10 ms for the whole run. Each command's effect is checked in the
// Playground's own state log.
//
// Hands off the keyboard and mouse while this runs: about two minutes.

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activate, Desk, ENABLED, frontApp, type LogEvent, type Playground, type RunResult, waitFor } from './harness';

const PLAYGROUND = 'Bungee Playground';
const CALCULATOR = 'com.apple.calculator';

interface Sample {
  t: number;
  front: string;
  pid: number;
  x: number;
  y: number;
}

interface Case {
  say: string;
  check: (ev: LogEvent[]) => boolean;
  /** Sent to the model, not matched as an instant command. */
  model?: boolean;
}

interface Row {
  say: string;
  kind: string;
  status: string;
  summary: string;
  effect: 'confirmed' | 'not-seen';
  ms: number;
}

const has = (pred: (e: LogEvent) => boolean) => (ev: LogEvent[]) => ev.some(pred);
const clicked = (name: string) => has((e) => e.event === 'click' && e.name === name);
const scene = (name: string) => has((e) => e.event === 'scene' && e.scene === name);
const toggled = (name: string, on: boolean) => has((e) => e.event === 'toggle' && e.name === name && e.on === on);
const menu = (item: string) => has((e) => e.event === 'menu' && e.item === item);
const scrolled = (want: (p: { top: number; left: number }) => boolean) => has((e) => e.event === 'scrolled' && want(e as unknown as { top: number; left: number }));

describe.skipIf(!ENABLED)('Background mode on this Mac', () => {
  let desk: Desk;
  let pg: Playground;
  let frontBefore = '';
  let modeBefore = '';
  let calculatorWasRunning = false;
  let calcPid = -1;
  let watchDir = '';
  let watcher: ChildProcess | null = null;
  const samples: Sample[] = [];
  const rows: Row[] = [];
  /** What the engine said while working, for reading a failure afterwards. */
  const trace: { t: number; e: Record<string, unknown> }[] = [];

  beforeAll(async () => {
    watchDir = mkdtempSync(join(tmpdir(), 'bungee-watch-'));
    const bin = join(watchDir, 'watch');
    execFileSync('swiftc', ['-O', '-o', bin, join(__dirname, 'watch.swift')], { stdio: 'ignore', timeout: 120_000 });

    desk = await Desk.open();
    desk.client.onEvent((m) => {
      if (m.ev === 'engine' && m.e && typeof m.e === 'object') trace.push({ t: Date.now(), e: m.e as Record<string, unknown> });
    });
    await desk.client.call('subscribe');
    expect(await desk.screenLocked(), 'Unlock the screen first').toBe(false);
    frontBefore = frontApp();
    modeBefore = await desk.mode();
    calculatorWasRunning = pids(CALCULATOR).length > 0;

    await desk.mode('background');
    pg = await desk.playground('grid');
    // Calculator goes in front of the Playground and must stay there.
    activate(CALCULATOR);
    await waitFor('Calculator to be in front', () => frontApp() === CALCULATOR, 10_000);
    calcPid = pids(CALCULATOR)[0] ?? -1;

    watcher = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    createInterface({ input: watcher.stdout! }).on('line', (l) => {
      try {
        samples.push(JSON.parse(l) as Sample);
      } catch {
        // A torn line at exit.
      }
    });
    await waitFor('the watcher to start', () => samples.length > 5, 5000);
  }, 180_000);

  afterAll(async () => {
    watcher?.stdin?.end();
    watcher?.kill();
    if (watchDir) rmSync(watchDir, { recursive: true, force: true });
    if (!desk) return;
    await desk.closePlayground().catch(() => undefined);
    if (!calculatorWasRunning) for (const pid of pids(CALCULATOR)) process.kill(pid, 'SIGTERM');
    if (modeBefore) await desk.mode(modeBefore as 'background').catch(() => undefined);
    activate(frontBefore);
    const dir = join(__dirname, '..', '..', '..', '..', 'test-results');
    mkdirSync(dir, { recursive: true });
    const first = samples[0];
    const moved = first ? samples.filter((s) => s.x !== first.x || s.y !== first.y).length : null;
    const notCalc = samples.filter((s) => s.pid !== calcPid).length;
    writeFileSync(join(dir, 'e2e-background.json'), JSON.stringify({ when: new Date().toISOString(), samples: samples.length, pointerMoved: moved, frontChanged: notCalc, rows, trace }, null, 2));
    await desk.close();
  }, 30_000);

  async function run(c: Case): Promise<Row> {
    pg.since();
    const t0 = Date.now();
    const r = c.model
      ? await desk.client.call<RunResult>('run', { text: c.say, app: PLAYGROUND }, 150_000)
      : await desk.run(c.say, PLAYGROUND);
    const ms = Date.now() - t0;
    const effect = await waitFor(c.say, () => c.check(pg.events()), 3000).then(
      () => 'confirmed' as const,
      () => 'not-seen' as const,
    );
    const row: Row = { say: c.say, kind: r.kind, status: r.result?.status ?? r.kind, summary: r.result?.summary ?? r.message ?? '', effect, ms };
    rows.push(row);
    return row;
  }

  it('acts on the Playground behind Calculator without bringing it forward or moving the pointer', async () => {
    const start = samples.at(-1)!;
    expect(start.pid, 'Calculator is in front before Bungee starts').toBe(calcPid);

    const cases: Case[] = [
      { say: 'click Juniper', check: clicked('Juniper') },
      { say: 'click Basil', check: clicked('Basil') },
      { say: 'click Thyme', check: clicked('Thyme') },
      // Quoted: an unquoted "and" sends a sentence to the model, so compound requests never half-run.
      { say: 'click "Switches and a list"', check: scene('toggles') },
      { say: 'click Dark theme', check: toggled('dark-theme', true) },
      { say: 'click Auto-save', check: toggled('auto-save', true) },
      { say: 'click Notifications', check: toggled('notifications', false) },
      { say: 'click A long, wide page', check: scene('long') },
      { say: 'scroll down', check: scrolled((p) => p.top > 0) },
      { say: 'scroll right', check: scrolled((p) => p.left > 0) },
      { say: 'zoom in', check: menu('zoom-in') },
      { say: 'zoom out', check: menu('zoom-out') },
      { say: 'actual size', check: menu('zoom-reset') },
      { say: 'go back', check: menu('back') },
      { say: 'click Buttons by name', check: scene('grid') },
      { say: 'click "Switches and a list"', check: scene('toggles') },
      { say: 'Turn the Dark theme switch off.', check: toggled('dark-theme', false), model: true },
    ];
    for (const c of cases) await run(c);
    const end = Date.now();

    const during = samples.filter((s) => s.t >= start.t && s.t <= end);
    const wrongFront = during.filter((s) => s.pid !== calcPid);
    const movedPointer = during.filter((s) => s.x !== start.x || s.y !== start.y);
    const confirmed = rows.filter((r) => r.effect === 'confirmed');
    console.log(
      `background: ${during.length} samples over ${((end - start.t) / 1000).toFixed(1)} s; front changed in ${wrongFront.length}, pointer moved in ${movedPointer.length}; ` +
        `${confirmed.length}/${rows.length} commands confirmed in the Playground log`,
    );
    for (const r of rows) console.log(`  ${r.effect === 'confirmed' ? 'ok ' : '-- '} ${r.say} → ${r.kind}/${r.status} in ${r.ms} ms${r.effect === 'confirmed' ? '' : `: ${r.summary}`}`);

    expect(during.length, 'the watcher kept sampling').toBeGreaterThan(100);
    expect(wrongFront.map((s) => s.front), 'the frontmost app never changed').toEqual([]);
    expect(movedPointer.length, 'the pointer never moved').toBe(0);
    expect(frontApp()).toBe(CALCULATOR);
    // Not a vacuous pass: the work really happened behind Calculator.
    expect(confirmed.length).toBeGreaterThanOrEqual(12);
  }, 600_000);
});

function pids(bundleId: string): number[] {
  try {
    return execFileSync('pgrep', ['-f', bundleId === CALCULATOR ? '/Calculator.app/Contents/MacOS/Calculator' : bundleId], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}
