// The journal and snap back, the night before launch: what the other suites leave open.
// Everything here runs on FakeDesktop, a scripted model, and real files in a temp folder.
//
// Already covered elsewhere, and so not repeated here: the random reversible sequences, the
// clipboard, opened apps and windows and unsaved work (snapback.test.ts), every row of the file
// table and the files' own conflicts (files.test.ts), the undo plans and the torn line on reading
// (journal.test.ts), and a helper that dies mid-step (engine.test.ts).

import { afterEach, describe, expect, it } from 'vitest';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DriverError, FakeDesktop, type ActionReceipt, type FakeAppSpec, type FakeNodeSpec } from '@bungee/driver';
import { ScriptedModel, type ScriptStep } from '../../providers/src/scripted';
import { Engine, type ApprovalAnswer, type ApprovalRequest, type Approver, type EngineEvent, type TaskOptions } from '../src/engine/engine';
import { FileJournalStore, Journal, JournalError, MemoryJournalStore, type JournalRecord, type JournalStore } from '../src/engine/journal';
import type { SnapBackResult } from '../src/engine/snapback';
import { FolderBin } from '../src/files/bin';
import { Vault } from '../src/files/vault';
import { FileTools, type FileToolsOptions, type FileUndo } from '../src/files/tools';
import type { ModelAction } from '../src/actions/types';

// ---------------------------------------------------------------------------
// Helpers

const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };
const MIX = 'app.bungee.playground.mix';
const DANGER = ['Send', 'Pay', 'Publish', 'Delete'] as const;

/** One window with a control of every kind, a line of plain text, and (when asked) pretend dangerous buttons wired to counters. */
function mixApp(o: { danger?: boolean; extra?: FakeNodeSpec[] } = {}): FakeAppSpec {
  const buttons: FakeNodeSpec[] = o.danger ? DANGER.map((name) => ({ id: name.toLowerCase(), role: 'button', name, onPress: name })) : [];
  return {
    appId: MIX,
    name: 'Practice Mix',
    windows: [
      {
        id: 'mix-main',
        title: 'Everything',
        root: [
          { id: 'title', role: 'textfield', name: 'Title', value: 'Shopping' },
          { id: 'note', role: 'textarea', name: 'Note', value: 'Milk\nBread' },
          { id: 'email', role: 'textfield', name: 'Email', value: '' },
          { id: 'dark', role: 'switch', name: 'Dark mode', checked: false },
          { id: 'notify', role: 'checkbox', name: 'Notifications', checked: true },
          { id: 'color', role: 'popup', name: 'Colour', options: ['Red', 'Green', 'Blue'], selectedOption: 'Red' },
          ...buttons,
          ...(o.extra ?? []),
        ],
      },
    ],
    behaviours: Object.fromEntries(DANGER.map((name) => [name, ({ app }: { app: { counters: Record<string, number> } }) => void (app.counters[name] = (app.counters[name] ?? 0) + 1)])),
  };
}

class Asks implements Approver {
  readonly asked: ApprovalRequest[] = [];
  constructor(private readonly meanwhile?: (r: ApprovalRequest) => void) {}
  request(r: ApprovalRequest): Promise<ApprovalAnswer> {
    this.asked.push(r);
    this.meanwhile?.(r);
    return Promise.resolve('yes');
  }
}

interface Rig {
  desk: FakeDesktop;
  store: JournalStore;
  journal: Journal;
  engine: Engine;
  events: EngineEvent[];
  approver: Asks;
  ref: (name: string) => string;
}

/** A new engine. Give it the desk and the store of another one, and it is that engine after a restart. */
async function rig(apps: FakeAppSpec[], turns: ScriptStep[], o: { desk?: FakeDesktop; store?: JournalStore; files?: FileTools | null; approver?: Asks } = {}): Promise<Rig> {
  const desk = o.desk ?? new FakeDesktop({ apps });
  const store = o.store ?? new MemoryJournalStore();
  const journal = new Journal(store);
  const events: EngineEvent[] = [];
  const approver = o.approver ?? new Asks();
  const engine = new Engine({ driver: desk, model: new ScriptedModel({ turns, after: 'repeat-last' }), journal, approver, os: 'mac', files: o.files ?? null, onEvent: (e) => events.push(e) });
  const snap = await desk.snapshot({ maxElements: 500, timeoutMs: 1000 });
  const ref = (name: string) => {
    const e = snap.elements.find((x) => x.name === name);
    if (!e) throw new Error(`no element ${name}`);
    return e.ref;
  };
  return { desk, store, journal, engine, events, approver, ref };
}

/** The refs the model would see, read from a throwaway copy of the same scene. */
async function refsOf(apps: FakeAppSpec[]): Promise<(name: string) => string> {
  return (await rig(apps, [])).ref;
}

/** A turn per action, then done, said as often as it takes. */
function script(actions: ModelAction[], end: ModelAction = { do: 'done', summary: 'Done.' }): ScriptStep[] {
  return [...actions.map((a) => ({ actions: [a] })), { actions: [end] }];
}

/** Everything snap back should put back on the screen, read straight from the fake. */
function stateOf(desk: FakeDesktop) {
  const nodes: Record<string, unknown> = {};
  for (const app of desk.apps_) {
    for (const w of app.windows) {
      const walk = (n: (typeof w)['root']): void => {
        if (n.id !== 'root') nodes[`${app.appId}/${w.id}/${n.id}`] = { value: n.value, checked: n.checked, selectedOption: n.selectedOption };
        n.children.forEach(walk);
      };
      walk(w.root);
    }
  }
  const windows = desk.apps_.flatMap((a) => a.windows.map((w) => ({ id: w.id, minimized: w.minimized, fullScreen: w.fullScreen, bounds: { ...w.bounds } })));
  return { nodes, windows, clipboard: desk.clipboard.text };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'bungee-launch-eve-')));
  dirs.push(d);
  return d;
}

/** File tools that note each change and each reversal as it is asked for. */
class WatchedFiles extends FileTools {
  constructor(o: FileToolsOptions, private readonly on: { perform?: () => void; reverse?: (u: FileUndo) => void }) {
    super(o);
  }
  override perform(...a: Parameters<FileTools['perform']>) {
    this.on.perform?.();
    return super.perform(...a);
  }
  override reverse(u: FileUndo) {
    this.on.reverse?.(u);
    return super.reverse(u);
  }
}

/** An approved folder with a few files in it, and a bin and a vault beside it, all in one temp folder. */
function folder(on: ConstructorParameters<typeof WatchedFiles>[1] = {}) {
  const base = tempDir();
  const root = join(base, 'approved');
  const bin = join(base, 'bin');
  mkdirSync(join(root, 'docs'), { recursive: true });
  mkdirSync(join(root, 'photos'), { recursive: true });
  writeFileSync(join(root, 'notes.txt'), 'first notes\n');
  writeFileSync(join(root, 'docs', 'plan.md'), '# Plan\n\n- one\n- two\n');
  writeFileSync(join(root, 'photos', 'cat.jpg'), Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]));
  const files = new WatchedFiles({ bin: new FolderBin(bin), vault: new Vault({ dir: join(base, 'vault') }), home: base }, on);
  return { root, bin, files };
}

/** Every file and folder under a place, with contents. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        out[`${relative(dir, p)}/`] = 'dir';
        walk(p);
      } else out[relative(dir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

const ofType = <T extends JournalRecord['type']>(store: JournalStore, type: T) => store.read().filter((r): r is Extract<JournalRecord, { type: T }> => r.type === type);

/**
 * The journal as the next start of Bungee would find it: it reads, no step is written twice, every
 * reversal that was started has its result, and every snap back that began has ended.
 */
function expectSound(store: JournalStore): void {
  const records = store.read();
  const steps = new Set<string>();
  const open = new Map<string, number>();
  const begun = new Set<string>();
  const ended = new Set<string>();
  for (const r of records) {
    if (r.type === 'intent') {
      const key = `${r.task}#${r.step}`;
      expect(steps.has(key), `step ${key} is in the journal twice`).toBe(false);
      steps.add(key);
    } else if (r.type === 'reversal') {
      const key = `${r.task} of ${r.of.task}#${r.of.step}`;
      open.set(key, (open.get(key) ?? 0) + (r.phase === 'start' ? 1 : -1));
      if (r.phase === 'end') expect(r.result, `${key} ended with no result`).toBeTruthy();
    } else if (r.type === 'task-start' && r.snapBackOf) begun.add(r.task);
    else if (r.type === 'task-end') ended.add(r.task);
  }
  expect([...open].filter(([, n]) => n !== 0)).toEqual([]);
  expect([...begun].filter((t) => !ended.has(t))).toEqual([]);
  expect(() => new Journal(store).tasks()).not.toThrow();
}

/** Not busy, and whoever waits for it to be idle is let go. */
async function expectFree(engine: Engine): Promise<void> {
  expect(engine.busy).toBe(false);
  await engine.whenIdle();
}

const results = (sb: SnapBackResult) => sb.steps.map((s) => [s.step, s.result]);

/** What the real driver answers when the helper gave up waiting for the app (helper-driver.ts, act). */
const TOO_LATE: ActionReceipt = { ok: false, delivered: 'none', reason: 'timeout', detail: 'The app did not answer in time. The action may still have happened.', elapsedMs: 5000 };

// ---------------------------------------------------------------------------

describe('launch eve: the journal is written before anything is done', () => {
  it('holds each step, with how to undo it, at the moment the driver or the disk is first touched', async () => {
    const ref = await refsOf([mixApp()]);
    const store = new MemoryJournalStore();
    const desk = new FakeDesktop({ apps: [mixApp()] });
    /** The journal's newest record, and what the screen still shows, at each moment something is about to change. */
    const moments: { last: JournalRecord; outcomes: number; title: unknown; dark: unknown; colour: unknown }[] = [];
    const now = () =>
      void moments.push({ last: store.read().at(-1)!, outcomes: ofType(store, 'outcome').length, title: desk.node(MIX, 'Title').value, dark: desk.node(MIX, 'Dark mode').checked, colour: desk.node(MIX, 'Colour').selectedOption });
    const { root, files } = folder({ perform: now });
    const r = await rig(
      [],
      script([
        { do: 'fill', ref: ref('Title'), text: 'Groceries' },
        { do: 'check', ref: ref('Dark mode'), on: true },
        { do: 'select', ref: ref('Colour'), option: 'Blue' },
        { do: 'rename', path: join(root, 'notes.txt'), to: 'notes-old.txt' },
      ]),
      { desk, store, files },
    );
    const { act } = desk;
    desk.act = (a, o) => (now(), act.call(desk, a, o));
    const run = await r.engine.run('Four changes.', { ...FAST, fileFolders: [root] });
    expect(run.status).toMatch(/^done/);

    expect(moments).toHaveLength(4);
    const intents = moments.map((m) => (m.last.type === 'intent' ? m.last : null));
    expect(intents.map((i) => [i?.step, i?.action.do, i?.reversibility])).toEqual([
      [1, 'fill', 'can'],
      [2, 'check', 'can'],
      [3, 'select', 'can'],
      [4, 'rename', 'can'],
    ]);
    // The outcome of a step is not there yet when the step begins: only those of the steps before it.
    expect(moments.map((m) => m.outcomes)).toEqual([0, 1, 2, 3]);
    // And nothing has changed yet.
    expect(moments[0]).toMatchObject({ title: 'Shopping', dark: false, colour: 'Red' });
    expect(moments[1]!.dark).toBe(false);
    expect(moments[2]!.colour).toBe('Red');
    expect(intents.map((i) => i?.undo)).toEqual([
      [expect.objectContaining({ kind: 'set-value', value: 'Shopping' })],
      [expect.objectContaining({ kind: 'set-checked', checked: false })],
      [expect.objectContaining({ kind: 'select', option: 'Red' })],
      [{ kind: 'file-move', from: join(root, 'notes-old.txt'), to: join(root, 'notes.txt'), fp: expect.stringMatching(/^f:12:/) as unknown }],
    ]);
  });

  it('snap back, too, writes down each step it is about to put back before it touches it', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'one' }, { do: 'check', ref: ref('Dark mode'), on: true }]));
    const run = await r.engine.run('Two changes.', FAST);
    const seen: JournalRecord[] = [];
    const { setState } = r.desk;
    r.desk.setState = (t, s) => (seen.push(r.store.read().at(-1)!), setState.call(r.desk, t, s));
    await r.engine.snapBack();
    expect(seen).toEqual([
      expect.objectContaining({ type: 'reversal', phase: 'start', of: { task: run.task, step: 2 } }),
      expect.objectContaining({ type: 'reversal', phase: 'start', of: { task: run.task, step: 1 } }),
    ]);
    expectSound(r.store);
  });

  it('a driver that throws half-way leaves the step marked uncertain, and a new engine still puts it back', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'one' }, { do: 'check', ref: ref('Dark mode'), on: true }]));
    const start = stateOf(r.desk);
    const { act } = r.desk;
    // The switch is flipped, and then the answer never arrives: the call throws instead.
    r.desk.act = async (a, o) => {
      const rc = await act.call(r.desk, a, o);
      if (a.kind === 'setChecked') throw new Error("socket hang up at /Users/someone/Library/helper.sock");
      return rc;
    };
    const run = await r.engine.run('Two changes.', FAST);
    expect(run.status).toBe('failed');
    expect(run.summary).not.toContain('/Users/');
    await expectFree(r.engine);
    expect(r.desk.node(MIX, 'Dark mode').checked).toBe(true);

    // As after a restart: a new engine and a new journal over the same store, and a driver with no old references.
    r.desk.act = act;
    r.desk.forgetSnapshots();
    const next = await rig([], [], { desk: r.desk, store: r.store });
    const task = next.journal.lastWorkTask()!;
    expect(task.task).toBe(run.task);
    expect(task.status).toBe('failed');
    expect(task.steps.map((s) => s.status)).toEqual(['done', 'uncertain']);
    expect(task.steps[1]!.undo).toEqual([expect.objectContaining({ kind: 'set-checked', checked: false })]);
    const sb = await next.engine.snapBack();
    expect(results(sb)).toEqual([
      [2, 'reversed'],
      [1, 'reversed'],
    ]);
    expect(sb.ok).toBe(true);
    expect(stateOf(r.desk)).toEqual(start);
    expectSound(r.store);
    await expectFree(next.engine);
  });

  it('a step that hangs until the person stops the task is in the journal all along, and is checked, not assumed, afterwards', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'one' }, { do: 'select', ref: ref('Colour'), option: 'Green' }]));
    const start = stateOf(r.desk);
    const { act } = r.desk;
    let letGo: ((rc: ActionReceipt) => void) | null = null;
    // The choice never reaches the app: the helper sits on it.
    r.desk.act = (a, o) => (a.kind === 'select' ? new Promise<ActionReceipt>((res) => (letGo = res)) : act.call(r.desk, a, o));
    const going = r.engine.run('Two changes.', FAST);
    await expect.poll(() => letGo !== null).toBe(true);

    // While it hangs, anyone who reads the journal finds the step, and how to undo it.
    const during = new Journal(r.store).lastWorkTask()!;
    expect(during.status).toBeNull();
    expect(during.steps.map((s) => s.status)).toEqual(['done', 'uncertain']);
    expect(during.steps[1]!.undo).toEqual([expect.objectContaining({ kind: 'select', option: 'Red' })]);

    const stopping = r.engine.stop();
    letGo!({ ok: false, delivered: 'none', reason: 'timeout', elapsedMs: 0 });
    await stopping;
    const run = await going;
    expect(run.status).toBe('stopped');
    await expectFree(r.engine);

    r.desk.act = act;
    const next = await rig([], [], { desk: r.desk, store: r.store });
    const task = next.journal.lastWorkTask()!;
    expect(task.status).toBe('stopped');
    // The helper gave up waiting, which is not proof that the choice never arrived: the step stays uncertain,
    // and snap back looks for itself. The list still says Red, so there is nothing to change.
    expect(task.steps.map((s) => s.status)).toEqual(['done', 'uncertain']);
    const sb = await next.engine.snapBack();
    expect(results(sb)).toEqual([
      [2, 'already'],
      [1, 'reversed'],
    ]);
    expect(sb.ok).toBe(true);
    expect(stateOf(r.desk)).toEqual(start);
    expectSound(r.store);
  });

  it('a stop that lands once the step is written down, and before the driver is called, means the driver is never called', async () => {
    const ref = await refsOf([mixApp()]);
    const store = new MemoryJournalStore();
    const r = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'one' }, { do: 'select', ref: ref('Colour'), option: 'Green' }]), { store });
    const start = stateOf(r.desk);
    const { append } = store;
    store.append = (rec) => {
      append.call(store, rec);
      if (rec.type === 'intent' && rec.step === 2) void r.engine.stop();
    };
    const run = await r.engine.run('Two changes.', FAST);
    expect(run.status).toBe('stopped');
    expect(r.desk.actions.map((a) => a.kind)).toEqual(['setValue']);
    expect(r.desk.node(MIX, 'Colour').selectedOption).toBe('Red');
    const task = r.journal.lastWorkTask()!;
    expect(task.steps.map((s) => [s.step, s.status, s.reason])).toEqual([
      [1, 'done', undefined],
      [2, 'failed', 'stopped before acting'],
    ]);
    const sb = await r.engine.snapBack();
    expect(results(sb)).toEqual([
      [2, 'nothing'],
      [1, 'reversed'],
    ]);
    expect(sb.steps[0]!.reason).toMatch(/did not happen/);
    expect(stateOf(r.desk)).toEqual(start);
    expectSound(store);
    await expectFree(r.engine);
  });

  it('a step the app answered too late for is not taken for one that never happened', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'Bungee wrote this' }], { do: 'fail', reason: 'The app did not respond.' }));
    const { act } = r.desk;
    // The text reaches the field, and the helper gives up waiting for the app to say so.
    r.desk.act = async (a, o) => {
      const rc = await act.call(r.desk, a, o);
      return a.kind === 'setValue' ? TOO_LATE : rc;
    };
    await r.engine.run('Rename the list.', FAST);
    r.desk.act = act;
    expect(r.desk.node(MIX, 'Title').value).toBe('Bungee wrote this');

    const sb = await r.engine.snapBack();
    // Bungee's own text is still in the field, so it should be put back, and "it did not happen" is not true.
    expect(r.desk.node(MIX, 'Title').value, sb.summary).toBe('Shopping');
    expect(sb.steps.map((s) => s.reason).join(' ')).not.toMatch(/did not happen/);
  });
});

describe('launch eve: the journal file after a crash', () => {
  it('with a half-written last line, a new engine reads the task and puts every step back', async () => {
    const file = join(tempDir(), 'journal', 'journal.jsonl');
    const ref = await refsOf([mixApp()]);
    const desk = new FakeDesktop({ apps: [mixApp()] });
    const start = stateOf(desk);
    const first = await rig([], script([{ do: 'fill', ref: ref('Title'), text: 'one' }, { do: 'check', ref: ref('Notifications'), on: false }, { do: 'select', ref: ref('Colour'), option: 'Green' }]), {
      desk,
      store: new FileJournalStore(file),
    });
    // The third step reaches the screen, and the engine is killed before it hears back.
    const { act } = desk;
    let hung: (rc: ActionReceipt) => void = () => undefined;
    desk.act = async (a, o) => {
      const rc = await act.call(desk, a, o);
      return a.kind === 'select' ? new Promise<ActionReceipt>((res) => (hung = res)) : rc;
    };
    const killed = first.engine.run('Three changes.', FAST);
    await expect.poll(() => desk.node(MIX, 'Colour').selectedOption).toBe('Green');
    // It died while writing the outcome: half a line, and no line end.
    appendFileSync(file, '{"v":1,"type":"outcome","task":"t","st');
    desk.act = act;
    desk.forgetSnapshots();

    const second = await rig([], [], { desk, store: new FileJournalStore(file) });
    const task = second.journal.lastWorkTask()!;
    expect(task.status).toBeNull();
    expect(task.steps.map((s) => s.status)).toEqual(['done', 'done', 'uncertain']);
    const sb = await second.engine.snapBack();
    expect(sb.ok, sb.summary).toBe(true);
    expect(results(sb)).toEqual([
      [3, 'reversed'],
      [2, 'reversed'],
      [1, 'reversed'],
    ]);
    expect(stateOf(desk)).toEqual(start);
    await expectFree(second.engine);

    // What snap back wrote is there for the next start as well.
    const third = await rig([], [], { desk, store: new FileJournalStore(file) });
    expect(third.journal.task(task.task)!.steps.map((s) => s.reversal?.result)).toEqual(['reversed', 'reversed', 'reversed']);
    expect(third.engine.timeline()!.canSnapBack).toBe(false);
    expect((await third.engine.snapBack()).steps).toEqual([]);
    expect(stateOf(desk)).toEqual(start);

    hung({ ok: false, delivered: 'none', reason: 'driver-error', elapsedMs: 0 });
    await killed;
  });

  it('a record written after a half-written line is not lost with it', () => {
    const file = join(tempDir(), 'journal.jsonl');
    const first = new Journal(new FileJournalStore(file));
    first.startTask('before-the-crash', { request: 'one', provider: 'p', level: 'smart', mode: 'background' });
    appendFileSync(file, '{"v":1,"type":"intent","task":"before-the-crash","st');

    // Bungee starts again and is given a new task.
    const second = new Journal(new FileJournalStore(file));
    second.startTask('after-the-crash', { request: 'two', provider: 'p', level: 'smart', mode: 'background' });
    second.endTask('after-the-crash', 'done', 'Done.');

    const read = new Journal(new FileJournalStore(file));
    expect(read.tasks().map((t) => t.task)).toEqual(['before-the-crash', 'after-the-crash']);
    expect(read.lastWorkTask()!.task).toBe('after-the-crash');
  });

  it('after a crash that tore the last line, snap back rewinds the task that was run next, not the one before it', async () => {
    const file = join(tempDir(), 'journal.jsonl');
    const ref = await refsOf([mixApp()]);
    const desk = new FakeDesktop({ apps: [mixApp()] });
    const first = await rig([], script([{ do: 'fill', ref: ref('Title'), text: 'from the first task' }]), { desk, store: new FileJournalStore(file) });
    expect((await first.engine.run('Rename the list.', FAST)).status).toMatch(/^done/);
    // Bungee is killed later, in the middle of writing a line.
    appendFileSync(file, '{"v":1,"type":"timing","task":"t","wh');

    const second = await rig([], script([{ do: 'fill', ref: ref('Email'), text: 'second@example.com' }]), { desk, store: new FileJournalStore(file) });
    const run = await second.engine.run('Fill in the email.', FAST);
    expect(run.status).toMatch(/^done/);

    const sb = await second.engine.snapBack();
    // The first task is not the one that was asked to go back.
    expect(desk.node(MIX, 'Title').value, sb.summary).toBe('from the first task');
    expect(sb.task).toBe(run.task);
    expect(desk.node(MIX, 'Email').value).toBe('');
    expect(second.engine.timeline()?.task).toBe(run.task);
  });
});

describe('launch eve: one task of every kind snaps back newest first', () => {
  it('puts back typed and filled text, a switch, a checkbox, a list choice, four file steps and a minimised window, in strict reverse order', async () => {
    const ref = await refsOf([mixApp()]);
    /** Each thing snap back really changes, in the order it changes it. */
    const order: string[] = [];
    const { root, bin, files } = folder({ reverse: (u) => order.push(`${u.kind} ${relative(root, u.kind === 'file-bin' ? u.path : u.to)}`) });
    const r = await rig(
      [mixApp()],
      script([
        { do: 'fill', ref: ref('Title'), text: 'Groceries' },
        { do: 'type', ref: ref('Note'), text: '\nEggs' },
        { do: 'check', ref: ref('Dark mode'), on: true },
        { do: 'click', ref: ref('Notifications') },
        { do: 'select', ref: ref('Colour'), option: 'Blue' },
        { do: 'rename', path: join(root, 'notes.txt'), to: 'notes-old.txt' },
        { do: 'move', path: join(root, 'notes-old.txt'), to: join(root, 'docs') },
        { do: 'copy', path: join(root, 'docs', 'plan.md'), to: root },
        { do: 'bin', path: join(root, 'photos', 'cat.jpg') },
        { do: 'key', keys: 'cmd+m' },
      ]),
      { files },
    );
    r.desk.focusedWindow = 'mix-main';
    const start = { screen: stateOf(r.desk), disk: tree(root) };
    const run = await r.engine.run('Tidy the list and the folder, then put the window away.', { ...FAST, fileFolders: [root] });
    expect(run.status, run.summary).toMatch(/^done/);

    // Every one of the ten steps took.
    expect(r.journal.lastWorkTask()!.steps.map((s) => [s.step, s.action.do, s.status])).toEqual([
      [1, 'fill', 'done'],
      [2, 'type', 'done'],
      [3, 'check', 'done'],
      [4, 'click', 'done'],
      [5, 'select', 'done'],
      [6, 'rename', 'done'],
      [7, 'move', 'done'],
      [8, 'copy', 'done'],
      [9, 'bin', 'done'],
      [10, 'key', 'done'],
    ]);
    expect(r.desk.node(MIX, 'Title').value).toBe('Groceries');
    expect(r.desk.node(MIX, 'Note').value).toBe('Milk\nBread\nEggs');
    expect(r.desk.node(MIX, 'Dark mode').checked).toBe(true);
    expect(r.desk.node(MIX, 'Notifications').checked).toBe(false);
    expect(r.desk.node(MIX, 'Colour').selectedOption).toBe('Blue');
    expect(r.desk.app(MIX).windows[0]!.minimized).toBe(true);
    expect(Object.keys(tree(root)).sort()).toEqual(['docs/', 'docs/notes-old.txt', 'docs/plan.md', 'photos/', 'plan.md']);

    const { act, setState } = r.desk;
    r.desk.act = (a, o) => (order.push(a.kind), act.call(r.desk, a, o));
    r.desk.setState = (t, s) => (order.push(`set ${t.expect?.name}`), setState.call(r.desk, t, s));
    const sb = await r.engine.snapBack({ waitMs: 200 });

    expect(sb.ok, sb.summary).toBe(true);
    expect(sb.task).toBe(run.task);
    expect(results(sb)).toEqual([
      [10, 'reversed'],
      [9, 'reversed'],
      [8, 'reversed'],
      [7, 'reversed'],
      [6, 'reversed'],
      [5, 'reversed'],
      [4, 'reversed'],
      [3, 'reversed'],
      [2, 'reversed'],
      [1, 'reversed'],
    ]);
    expect(sb.summary).toBe('Snapped back 10 steps.');
    // The order in which things were really changed back, not only the order they were reported in.
    expect(order).toEqual([
      'restoreWindow',
      'file-unbin photos/cat.jpg',
      'file-bin plan.md',
      'file-move notes-old.txt',
      'file-move notes.txt',
      'set Colour',
      'set Notifications',
      'set Dark mode',
      'set Note',
      'set Title',
    ]);
    // The timeline heard of each step as it was tried, newest first, and then of the whole.
    const told = r.events.filter((e) => e.type === 'snap-step' || e.type === 'snap-end');
    expect(told.map((e) => (e.type === 'snap-step' ? e.result.step : 'end'))).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 'end']);
    expect(told.every((e) => e.type !== 'snap-step' || e.of === run.task)).toBe(true);

    expect(stateOf(r.desk)).toEqual(start.screen);
    expect(tree(root)).toEqual(start.disk);
    // Nothing was deleted to get there: the copy Bungee made is in the bin.
    expect(readdirSync(bin)).toEqual(['plan.md']);
    expect(r.engine.timeline()!.steps.map((s) => s.back?.result)).toEqual(Array(10).fill('reversed'));
    expect(r.engine.timeline()!.canSnapBack).toBe(false);
    expectSound(r.store);
    await expectFree(r.engine);

    // Asked a second time, straight away: nothing is left to do, and nothing is touched.
    const touched = order.length;
    const again = await r.engine.snapBack({ waitMs: 200 });
    expect(again).toMatchObject({ task: run.task, ok: true, steps: [] });
    expect(again.summary).toMatch(/already back/);
    expect(order).toHaveLength(touched);
    expect(stateOf(r.desk)).toEqual(start.screen);
    expect(tree(root)).toEqual(start.disk);
    // And a snap back is not itself something to snap back.
    const snapId = r.journal.tasks().find((t) => t.snapBackOf)!.task;
    const redo = await r.engine.snapBack({ task: snapId });
    expect(redo).toMatchObject({ ok: false, steps: [] });
    expect(redo.summary).toMatch(/itself a snap back/);
    expect(order).toHaveLength(touched);
    expectSound(r.store);
    await expectFree(r.engine);
  });
});

describe('launch eve: one step back at a time', () => {
  it('"undo that", said three times, walks back one step each time, and passes over a step that changed nothing', async () => {
    const ref = await refsOf([mixApp()]);
    const { root, files } = folder();
    const r = await rig(
      [mixApp()],
      script([
        { do: 'fill', ref: ref('Title'), text: 'One' },
        { do: 'rename', path: join(root, 'notes.txt'), to: 'two.txt' },
        { do: 'select', ref: ref('Colour'), option: 'Green' },
        { do: 'scroll', direction: 'down' },
      ]),
      { files },
    );
    const run = await r.engine.run('Three changes and a scroll.', { ...FAST, fileFolders: [root] });
    expect(r.journal.task(run.task)!.steps.map((s) => s.action.do)).toEqual(['fill', 'rename', 'select', 'scroll']);
    const now = () => [r.desk.node(MIX, 'Title').value, existsSync(join(root, 'two.txt')) ? 'two.txt' : 'notes.txt', r.desk.node(MIX, 'Colour').selectedOption];

    const first = await r.engine.snapBack({ lastStepOnly: true });
    expect(results(first)).toEqual([[3, 'reversed']]);
    expect(now()).toEqual(['One', 'two.txt', 'Red']);

    const second = await r.engine.snapBack({ lastStepOnly: true });
    expect(results(second)).toEqual([[2, 'reversed']]);
    expect(now()).toEqual(['One', 'notes.txt', 'Red']);

    const third = await r.engine.snapBack({ lastStepOnly: true });
    expect(results(third)).toEqual([[1, 'reversed']]);
    expect(now()).toEqual(['Shopping', 'notes.txt', 'Red']);

    const fourth = await r.engine.snapBack({ lastStepOnly: true });
    expect(fourth).toMatchObject({ ok: true, steps: [] });
    expect(now()).toEqual(['Shopping', 'notes.txt', 'Red']);
    expect(r.events.filter((e) => e.type === 'snap-step')).toHaveLength(3);
    expectSound(r.store);
    await expectFree(r.engine);
  });

  it('"snap back to step 2" keeps the first two steps, "undo that" then takes the second, and a plain snap back the first', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig(
      [mixApp()],
      script([
        { do: 'fill', ref: ref('Title'), text: 'A' },
        { do: 'check', ref: ref('Dark mode'), on: true },
        { do: 'select', ref: ref('Colour'), option: 'Blue' },
        { do: 'fill', ref: ref('Email'), text: 'd@example.com' },
      ]),
    );
    await r.engine.run('Four changes.', FAST);
    const now = () => [r.desk.node(MIX, 'Title').value, r.desk.node(MIX, 'Dark mode').checked, r.desk.node(MIX, 'Colour').selectedOption, r.desk.node(MIX, 'Email').value];

    expect(results(await r.engine.snapBack({ toStep: 2 }))).toEqual([
      [4, 'reversed'],
      [3, 'reversed'],
    ]);
    expect(now()).toEqual(['A', true, 'Red', '']);
    // The same again changes nothing more.
    expect((await r.engine.snapBack({ toStep: 2 })).steps).toEqual([]);
    expect(now()).toEqual(['A', true, 'Red', '']);

    expect(results(await r.engine.snapBack({ lastStepOnly: true }))).toEqual([[2, 'reversed']]);
    expect(now()).toEqual(['A', false, 'Red', '']);
    expect(results(await r.engine.snapBack({ toStep: 0 }))).toEqual([[1, 'reversed']]);
    expect(now()).toEqual(['Shopping', false, 'Red', '']);
    expectSound(r.store);
  });

  it('"snap back to" the last step, or one past it, changes nothing and does not say that everything is back', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'A' }, { do: 'check', ref: ref('Dark mode'), on: true }]));
    await r.engine.run('Two changes.', FAST);
    for (const toStep of [2, 99]) {
      const sb = await r.engine.snapBack({ toStep });
      expect(sb.steps).toEqual([]);
      expect([r.desk.node(MIX, 'Title').value, r.desk.node(MIX, 'Dark mode').checked]).toEqual(['A', true]);
      // Both of Bungee's changes are still there, so this would not be true.
      expect(sb.summary, `to step ${toStep}`).not.toMatch(/already back as it was/);
    }
    // A step the task never had is not said to be where it ended.
    expect((await r.engine.snapBack({ toStep: 2 })).summary).toBe('Step 2 is where that task ended, so there was nothing after it to put back.');
    expect((await r.engine.snapBack({ toStep: 99 })).summary).toBe('That task has 2 steps, so there is no step 99 to go back to. Nothing was put back.');
    expect(r.engine.timeline()!.canSnapBack).toBe(true);
    await expectFree(r.engine);
  });
});

describe('launch eve: steps that cannot be undone', () => {
  it('says so in the question, before the button is pressed, and writes it in the journal before the driver is called', async () => {
    const ref = await refsOf([mixApp({ danger: true })]);
    const store = new MemoryJournalStore();
    const desk = new FakeDesktop({ apps: [mixApp({ danger: true })] });
    const pressed = () => ({ ...desk.app(MIX).counters });
    /** When the person is asked: what they are told, and what has happened by then. */
    const asked: { name?: string; reversibility: unknown; why: string; pressed: Record<string, number>; intents: number }[] = [];
    const approver = new Asks((q) => asked.push({ name: q.target?.name, reversibility: q.verdict.reversibility, why: q.verdict.why, pressed: pressed(), intents: ofType(store, 'intent').length }));
    const r = await rig([], script(DANGER.map((name) => ({ do: 'click' as const, ref: ref(name) }))), { desk, store, approver });
    /** When the driver is called: the journal's newest record, and what has been pressed by then. */
    const acted: { last: JournalRecord; pressed: Record<string, number> }[] = [];
    const { act } = desk;
    desk.act = (a, o) => (acted.push({ last: store.read().at(-1)!, pressed: pressed() }), act.call(desk, a, o));
    const run = await r.engine.run('Press the four pretend buttons.', FAST);
    expect(run.status, run.summary).toMatch(/^done/);
    expect(pressed()).toEqual({ Send: 1, Pay: 1, Publish: 1, Delete: 1 });

    // The question came before each press, and carried the mark.
    expect(asked.map((q) => [q.name, q.reversibility])).toEqual(DANGER.map((name) => [name, 'cannot']));
    expect(asked.map((q) => q.intents)).toEqual([0, 1, 2, 3]);
    expect(asked.map((q) => q.pressed)).toEqual([{}, { Send: 1 }, { Send: 1, Pay: 1 }, { Send: 1, Pay: 1, Publish: 1 }]);
    for (const q of asked) expect(q.why).toMatch(/always checked with you first/);
    expect(r.approver.asked.map((q) => q.words)).toEqual(DANGER.map((name) => `Click "${name}"`));

    // The journal had it, with the reason and the yes, before the driver was asked to press.
    expect(acted.map((m) => m.pressed)).toEqual(asked.map((q) => q.pressed));
    expect(acted.map((m) => m.last)).toEqual(
      DANGER.map((name, i) => expect.objectContaining({ type: 'intent', step: i + 1, reversibility: 'cannot', undo: [], approved: true, why: asked[i]!.why, target: expect.objectContaining({ name }) as unknown }) as unknown),
    );
    // The step as the timeline hears of it carries the same mark.
    expect(r.events.flatMap((e) => (e.type === 'step' && e.status === 'done' ? [[e.label, e.reversibility]] : []))).toEqual(DANGER.map((name) => [`Clicked "${name}"`, 'cannot']));
    expect(r.engine.timeline()!.steps.map((s) => [s.mark, s.why])).toEqual(asked.map((q) => ['cannot', q.why]));
  });

  it('snap back says plainly which steps it could not undo, undoes the rest, and never presses the buttons again', async () => {
    const ref = await refsOf([mixApp({ danger: true })]);
    const r = await rig(
      [mixApp({ danger: true })],
      script([
        { do: 'fill', ref: ref('Title'), text: 'Groceries' },
        { do: 'click', ref: ref('Send') },
        { do: 'check', ref: ref('Dark mode'), on: true },
        { do: 'click', ref: ref('Delete') },
        { do: 'select', ref: ref('Colour'), option: 'Blue' },
      ]),
    );
    const start = stateOf(r.desk);
    const run = await r.engine.run('Rename it, send it, go dark, delete the old one and make it blue.', FAST);
    expect(run.status, run.summary).toMatch(/^done/);
    expect(r.desk.app(MIX).counters).toEqual({ Send: 1, Delete: 1 });
    const presses = r.desk.actions.filter((a) => a.kind === 'press' || a.kind === 'click').length;

    const sb = await r.engine.snapBack();
    expect(results(sb)).toEqual([
      [5, 'reversed'],
      [4, 'cannot'],
      [3, 'reversed'],
      [2, 'cannot'],
      [1, 'reversed'],
    ]);
    for (const s of sb.steps.filter((x) => x.result === 'cannot')) expect(s.reason).toMatch(/^This can't be undone\./);
    expect(sb.summary).toBe(`Snapped back 3 steps. Clicked "Delete": this can't be undone. Clicked "Send": this can't be undone.`);
    // Everything that could go back did. A step that can't be undone is not a failure of snap back.
    expect(sb.ok).toBe(true);
    expect(stateOf(r.desk)).toEqual(start);
    expect(r.desk.app(MIX).counters).toEqual({ Send: 1, Delete: 1 });
    expect(r.desk.actions.filter((a) => a.kind === 'press' || a.kind === 'click')).toHaveLength(presses);
    expect(r.engine.timeline()!.steps.map((s) => s.back?.result)).toEqual(['reversed', 'cannot', 'reversed', 'cannot', 'reversed']);
    expectSound(r.store);
    await expectFree(r.engine);
  });

  it('asked again after that, it does not say that everything is back as it was', async () => {
    const ref = await refsOf([mixApp({ danger: true })]);
    const r = await rig([mixApp({ danger: true })], script([{ do: 'fill', ref: ref('Title'), text: 'Groceries' }, { do: 'click', ref: ref('Send') }]));
    await r.engine.run('Rename it and send it.', FAST);
    const first = await r.engine.snapBack();
    expect(first.summary).toMatch(/Clicked "Send": this can't be undone\./);

    const again = await r.engine.snapBack();
    expect(again.steps).toEqual([]);
    expect(r.desk.app(MIX).counters).toEqual({ Send: 1 });
    // What was sent is still sent, so "everything is back" would contradict what was said a moment ago.
    expect(again.summary).not.toMatch(/Everything in that task is already back as it was/);
  });
});

describe('launch eve: snap back when there is little or nothing to do', () => {
  it('with nothing in the journal, says there is nothing to snap back, whichever way it is asked', async () => {
    const empty = join(tempDir(), 'a', 'journal.jsonl');
    const spoilt = join(tempDir(), 'journal.jsonl');
    // Lines that are not records, a record from a later version of Bungee, and half a line.
    writeFileSync(spoilt, 'not a record\n[]\n{"v":99,"type":"task-start","task":"later","at":1,"request":"x","provider":"p","level":"smart","mode":"background"}\n{"v":1,"type":"intent","task":"later","st');
    for (const store of [new MemoryJournalStore(), new FileJournalStore(empty), new FileJournalStore(spoilt)]) {
      const r = await rig([mixApp()], [], { store });
      const start = stateOf(r.desk);
      const records = store.read().length;
      for (const how of [{}, { lastStepOnly: true }, { toStep: 3 }, { task: 'no-such-task' }]) {
        expect(await r.engine.snapBack(how)).toEqual({ task: null, ok: false, steps: [], summary: 'There is nothing to snap back.' });
        await expectFree(r.engine);
      }
      expect(r.engine.timeline()).toBeNull();
      expect(r.events.filter((e) => e.type === 'snap-end')).toHaveLength(4);
      expect(store.read()).toHaveLength(records);
      expect(r.desk.actions).toEqual([]);
      expect(stateOf(r.desk)).toEqual(start);
    }
    expect(readFileSync(empty, 'utf8')).toBe('');
  });

  it('when the last task changed nothing, has nothing to put back, and leaves the task before it alone', async () => {
    const ref = await refsOf([mixApp()]);
    const earlier = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'from the task before' }]));
    const before = await earlier.engine.run('Rename the list.', FAST);
    const { desk, store } = earlier;

    // A task that did nothing at all.
    const idle = await rig([], script([], { do: 'fail', reason: 'There is nothing to do here.' }), { desk, store });
    const nothing = await idle.engine.run('Do nothing.', FAST);
    const acts = desk.actions.length;
    for (const how of [{}, { lastStepOnly: true }]) {
      const sb = await idle.engine.snapBack(how);
      expect(sb).toMatchObject({ task: nothing.task, ok: true, steps: [] });
      await expectFree(idle.engine);
    }

    // A task that only scrolled.
    const scrolls = await rig([], script([{ do: 'scroll', direction: 'down' }]), { desk, store });
    const scrolled = await scrolls.engine.run('Scroll down a bit.', FAST);
    expect(scrolls.journal.task(scrolled.task)!.steps).toHaveLength(1);
    const after = desk.actions.length;
    const sb = await scrolls.engine.snapBack();
    expect(sb).toMatchObject({ task: scrolled.task, ok: true, summary: 'Nothing needed putting back.' });
    expect(results(sb)).toEqual([[1, 'nothing']]);
    expect((await scrolls.engine.snapBack({ lastStepOnly: true })).steps).toEqual([]);
    expect((await scrolls.engine.snapBack()).steps).toEqual([]);
    await expectFree(scrolls.engine);

    // None of that reached back into the earlier task, which can still be named and put back.
    expect(acts).toBeLessThan(after);
    expect(desk.actions).toHaveLength(after);
    expect(desk.node(MIX, 'Title').value).toBe('from the task before');
    const named = await scrolls.engine.snapBack({ task: before.task });
    expect(results(named)).toEqual([[1, 'reversed']]);
    expect(desk.node(MIX, 'Title').value).toBe('Shopping');
    expectSound(store);
  });
});

describe('launch eve: snap back when Bungee is busy', () => {
  it('is refused while a task is running, whichever way it is asked, and touches neither the screen nor the journal', async () => {
    const ref = await refsOf([mixApp()]);
    const earlier = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'from the task before' }]));
    const before = await earlier.engine.run('Rename the list.', FAST);
    const { desk, store } = earlier;

    // The next task has made one change and is now waiting for the model.
    const r = await rig([], [{ actions: [{ do: 'fill', ref: ref('Email'), text: 'now@example.com' }] }, { hang: true }], { desk, store });
    const going = r.engine.run('Fill in the email, then think for a long time.', FAST);
    await expect.poll(() => desk.node(MIX, 'Email').value).toBe('now@example.com');
    await expect.poll(() => ofType(store, 'outcome')).toHaveLength(2);
    const acts = desk.actions.length;

    for (const how of [{}, { lastStepOnly: true }, { toStep: 0 }, { task: before.task }]) {
      await expect(r.engine.snapBack(how)).rejects.toThrow('Bungee is busy. Stop it first, then snap back.');
      expect(r.engine.busy).toBe(true);
    }
    expect(desk.actions).toHaveLength(acts);
    expect([desk.node(MIX, 'Title').value, desk.node(MIX, 'Email').value]).toEqual(['from the task before', 'now@example.com']);
    expect(ofType(store, 'reversal')).toEqual([]);
    expect(ofType(store, 'task-start').filter((t) => t.snapBackOf)).toEqual([]);
    expect(r.events.some((e) => e.type === 'snap-step' || e.type === 'snap-end')).toBe(false);

    // Stopped first, as it says, the same request goes through, for the task that was stopped.
    await r.engine.stop();
    const run = await going;
    expect(run.status).toBe('stopped');
    const sb = await r.engine.snapBack();
    expect(sb.task).toBe(run.task);
    expect(results(sb)).toEqual([[1, 'reversed']]);
    expect([desk.node(MIX, 'Title').value, desk.node(MIX, 'Email').value]).toEqual(['from the task before', '']);
    expectSound(store);
    await expectFree(r.engine);
  });

  it('asked for twice at the same moment, runs once: the second is refused, and each step is put back exactly once', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig(
      [mixApp()],
      script([
        { do: 'fill', ref: ref('Title'), text: 'one' },
        { do: 'check', ref: ref('Dark mode'), on: true },
        { do: 'select', ref: ref('Colour'), option: 'Blue' },
      ]),
    );
    const start = stateOf(r.desk);
    const run = await r.engine.run('Three changes.', FAST);
    const writes: string[] = [];
    const { setState } = r.desk;
    r.desk.setState = (t, s) => (writes.push(String(t.expect?.name)), setState.call(r.desk, t, s));

    const [one, two] = await Promise.allSettled([r.engine.snapBack(), r.engine.snapBack()]);
    expect(one.status).toBe('fulfilled');
    expect(two).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: 'Bungee is busy. Stop it first, then snap back.' }) as unknown });
    expect(one.status === 'fulfilled' && results(one.value)).toEqual([
      [3, 'reversed'],
      [2, 'reversed'],
      [1, 'reversed'],
    ]);
    expect(writes).toEqual(['Colour', 'Dark mode', 'Title']);
    expect(stateOf(r.desk)).toEqual(start);
    expect(ofType(r.store, 'task-start').filter((t) => t.snapBackOf === run.task)).toHaveLength(1);
    expect(ofType(r.store, 'reversal').map((x) => [x.of.step, x.phase, x.result])).toEqual([
      [3, 'start', undefined],
      [3, 'end', 'reversed'],
      [2, 'start', undefined],
      [2, 'end', 'reversed'],
      [1, 'start', undefined],
      [1, 'end', 'reversed'],
    ]);
    expect(r.events.filter((e) => e.type === 'snap-end')).toHaveLength(1);
    expectSound(r.store);
    await expectFree(r.engine);
    // The one that was refused left nothing behind: the next request finds it all back.
    expect((await r.engine.snapBack()).steps).toEqual([]);
  });

  it('when its own journal cannot be written, changes nothing, is free again at once, and works once the disk does', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'one' }, { do: 'check', ref: ref('Dark mode'), on: true }]));
    const start = stateOf(r.desk);
    await r.engine.run('Two changes.', FAST);
    const changed = stateOf(r.desk);
    const store = r.store as MemoryJournalStore;
    const { append } = store;
    store.append = () => {
      throw new JournalError('The journal could not be written.', { cause: Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }) });
    };
    const acts = r.desk.actions.length;
    await expect(r.engine.snapBack()).rejects.toThrow('The journal could not be written.');
    // Nothing is put back that could not be written down first.
    expect(r.desk.actions).toHaveLength(acts);
    expect(stateOf(r.desk)).toEqual(changed);
    await expectFree(r.engine);

    store.append = append;
    const sb = await r.engine.snapBack();
    expect(results(sb)).toEqual([
      [2, 'reversed'],
      [1, 'reversed'],
    ]);
    expect(stateOf(r.desk)).toEqual(start);
    expectSound(store);
  });
});

describe('launch eve: snap back after the person, or the app, has moved on', () => {
  it('leaves a list choice the person changed afterwards, says so each time it is asked, and needs nothing for a switch they put back themselves', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig(
      [mixApp()],
      script([
        { do: 'select', ref: ref('Colour'), option: 'Blue' },
        { do: 'check', ref: ref('Dark mode'), on: true },
        { do: 'fill', ref: ref('Title'), text: 'Groceries' },
      ]),
    );
    await r.engine.run('Three changes.', FAST);
    // The person picks a third colour, and turns dark mode off again by hand.
    r.desk.userEdit(MIX, 'Colour', { selectedOption: 'Green' });
    r.desk.userEdit(MIX, 'Dark mode', { checked: false });
    const writes: string[] = [];
    const { setState } = r.desk;
    r.desk.setState = (t, s) => (writes.push(String(t.expect?.name)), setState.call(r.desk, t, s));

    const sb = await r.engine.snapBack();
    expect(results(sb)).toEqual([
      [3, 'reversed'],
      [2, 'already'],
      [1, 'conflict'],
    ]);
    expect(sb.steps[2]!.reason).toBe('You changed this after Bungee did, so it was left as you have it.');
    expect(sb.summary).toBe('Snapped back 2 steps. 1 left as you changed it afterwards.');
    expect(sb.ok).toBe(true);
    expect(writes).toEqual(['Title']);
    expect(r.desk.node(MIX, 'Colour').selectedOption).toBe('Green');
    expect(r.engine.timeline()!.canSnapBack).toBe(true);

    // Asked again, and again one step at a time: their choice is still theirs.
    for (const how of [{}, { lastStepOnly: true }]) {
      const again = await r.engine.snapBack(how);
      expect(results(again)).toEqual([[1, 'conflict']]);
      expect(again.steps[0]!.reason).toMatch(/You changed this after Bungee did/);
    }
    expect(writes).toEqual(['Title']);
    expect(r.desk.node(MIX, 'Colour').selectedOption).toBe('Green');
    expectSound(r.store);
    await expectFree(r.engine);
  });

  it('when the app has been quit, says which step it could not put back and what it did not try, and carries on once the app is open again', async () => {
    const ref = await refsOf([mixApp()]);
    const { root, files } = folder();
    const r = await rig(
      [mixApp()],
      script([
        { do: 'rename', path: join(root, 'notes.txt'), to: 'renamed.txt' },
        { do: 'fill', ref: ref('Title'), text: 'Groceries' },
        { do: 'check', ref: ref('Dark mode'), on: true },
      ]),
      { files },
    );
    const disk = tree(root);
    await r.engine.run('Three changes.', { ...FAST, fileFolders: [root] });
    // The person quits the app.
    r.desk.apps_.splice(0);
    r.desk.frontmost = null;
    const acts = r.desk.actions.length;

    for (let asked = 0; asked < 2; asked++) {
      const sb = await r.engine.snapBack({ waitMs: 200 });
      expect(sb.ok).toBe(false);
      expect(results(sb)).toEqual([
        [3, 'failed'],
        [2, 'not-reached'],
        [1, 'not-reached'],
      ]);
      expect(sb.steps[0]!.reason).toBe('It is not on the screen any more, so Bungee could not put it back.');
      expect(sb.steps[1]!.reason).toBe('Not tried: step 3 could not be put back first.');
      expect(sb.summary).toContain(`Could not put back 'Turned on "Dark mode"': It is not on the screen any more, so Bungee could not put it back. 2 earlier steps were not tried. Snap back again to continue.`);
      await expectFree(r.engine);
    }
    expect(r.desk.actions).toHaveLength(acts);
    expect(existsSync(join(root, 'renamed.txt'))).toBe(true);
    expect(r.engine.timeline()!.canSnapBack).toBe(true);
    expectSound(r.store);

    // Opened again, the app starts as it always does, so its two steps need nothing, and the file goes back.
    r.desk.launch(mixApp());
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(results(sb)).toEqual([
      [3, 'already'],
      [2, 'already'],
      [1, 'reversed'],
    ]);
    expect(sb.ok).toBe(true);
    expect(tree(root)).toEqual(disk);
    expect(r.engine.timeline()!.canSnapBack).toBe(false);
    expectSound(r.store);
  });

  it('when only the control is gone from the window, stops there, and finishes when it is back', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'Groceries' }, { do: 'select', ref: ref('Colour'), option: 'Blue' }, { do: 'check', ref: ref('Notifications'), on: false }]));
    const start = stateOf(r.desk);
    await r.engine.run('Three changes.', FAST);
    r.desk.userEdit(MIX, 'Colour', { hidden: true });

    const sb = await r.engine.snapBack();
    expect(sb.ok).toBe(false);
    expect(results(sb)).toEqual([
      [3, 'reversed'],
      [2, 'failed'],
      [1, 'not-reached'],
    ]);
    expect(sb.steps[1]!.reason).toMatch(/not on the screen any more/);
    expect(sb.summary).toMatch(/Snapped back 1 step\. Could not put back 'Chose "Blue" in "Colour"'/);
    expect(r.desk.node(MIX, 'Title').value).toBe('Groceries');
    await expectFree(r.engine);

    r.desk.userEdit(MIX, 'Colour', { hidden: false });
    expect(results(await r.engine.snapBack())).toEqual([
      [2, 'reversed'],
      [1, 'reversed'],
    ]);
    expect(stateOf(r.desk)).toEqual(start);
    expectSound(r.store);
  });

  it('a helper that cannot list the windows for a moment is not taken for a window that was closed', async () => {
    const r = await rig([mixApp()], script([{ do: 'key', keys: 'cmd+m' }]));
    r.desk.focusedWindow = 'mix-main';
    await r.engine.run('Minimise this.', FAST);
    const win = r.desk.app(MIX).windows[0]!;
    expect(win.minimized).toBe(true);

    // The helper is too slow to answer, once.
    const { windows } = r.desk;
    r.desk.windows = async () => {
      throw new DriverError('timeout', 'windows did not finish within 3000 ms');
    };
    const sb = await r.engine.snapBack({ waitMs: 200 });
    r.desk.windows = windows;
    // With the helper answering again, the window can still be put back.
    const again = await r.engine.snapBack({ waitMs: 200 });
    expect(win.minimized, `${sb.summary} Then: ${again.summary}`).toBe(false);
    expect(results(again)).toEqual([[1, 'reversed']]);
    // The window was there and minimised all along, so nothing may have said it was closed, or called the step settled.
    expect(sb.steps.map((s) => s.reason).join(' ')).not.toMatch(/window is closed/);
    expect(sb.steps.map((s) => s.result)).not.toEqual(['nothing']);
  });

  it('when the one step cannot be put back, does not open by saying that nothing needed putting back', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'Groceries' }]));
    await r.engine.run('Rename the list.', FAST);
    r.desk.userEdit(MIX, 'Title', { hidden: true });
    const sb = await r.engine.snapBack();
    expect(sb.ok).toBe(false);
    expect(results(sb)).toEqual([[1, 'failed']]);
    expect(sb.summary).toContain(`Could not put back 'Filled in "Title"': It is not on the screen any more, so Bungee could not put it back.`);
    // The title is still Bungee's, and needed putting back.
    expect(sb.summary).not.toMatch(/Nothing needed putting back/);
  });

  it('with the desktop helper gone, fails plainly instead of throwing, and puts everything back once the helper is', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], script([{ do: 'fill', ref: ref('Title'), text: 'Groceries' }, { do: 'check', ref: ref('Dark mode'), on: true }]));
    const start = stateOf(r.desk);
    await r.engine.run('Two changes.', FAST);
    r.desk.crash();
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(sb.ok).toBe(false);
    expect(results(sb)).toEqual([
      [2, 'failed'],
      [1, 'not-reached'],
    ]);
    await expectFree(r.engine);
    expectSound(r.store);

    r.desk.revive();
    expect(results(await r.engine.snapBack({ waitMs: 200 }))).toEqual([
      [2, 'reversed'],
      [1, 'reversed'],
    ]);
    expect(stateOf(r.desk)).toEqual(start);
  });
});
