// Snap back: the tests from 14.6 that run on FakeDesktop.
// Random reversible sequences, the conflict, partial-failure and honesty tests,
// opened windows and apps, the clipboard, and a crash part-way through a task.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeDesktop, scenes, type ActionReceipt, type DesktopDriver, type FakeAppSpec, type FakeNodeSpec } from '@bungee/driver';
import { ScriptedModel, type ScriptStep } from '../../providers/src/scripted';
import { Engine, type ApprovalAnswer, type ApprovalRequest, type Approver, type EngineEvent, type TaskOptions } from '../src/engine/engine';
import { FileJournalStore, Journal, MemoryJournalStore } from '../src/engine/journal';
import { timeline } from '../src/engine/snapback';
import { isWindowKey } from '../src/engine/undo-plan';
import type { ModelAction } from '../src/actions/types';

class Yes implements Approver {
  readonly asked: ApprovalRequest[] = [];
  request(r: ApprovalRequest): Promise<ApprovalAnswer> {
    this.asked.push(r);
    return Promise.resolve('yes');
  }
}

const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };
const MIX = 'app.bungee.playground.mix';

/** One window with every kind of control snap back puts back. */
function mixApp(extra: FakeNodeSpec[] = []): FakeAppSpec {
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
          { id: 'wifi', role: 'switch', name: 'Wi-Fi', checked: true },
          { id: 'dark', role: 'switch', name: 'Dark mode', checked: false },
          { id: 'notify', role: 'checkbox', name: 'Notifications', checked: true },
          {
            id: 'size',
            role: 'group',
            name: 'Size',
            children: [
              { id: 'size-s', role: 'radio', name: 'Small', checked: true },
              { id: 'size-m', role: 'radio', name: 'Medium', checked: false },
              { id: 'size-l', role: 'radio', name: 'Large', checked: false },
            ],
          },
          { id: 'color', role: 'popup', name: 'Colour', options: ['Red', 'Green', 'Blue'], selectedOption: 'Red' },
          ...extra,
        ],
      },
    ],
  };
}

interface Rig {
  desk: FakeDesktop;
  journal: Journal;
  engine: Engine;
  events: EngineEvent[];
  approver: Yes;
  ref: (name: string) => string;
}

async function rig(apps: FakeAppSpec[], turns: ScriptStep[], o: { installed?: FakeAppSpec[]; journal?: Journal; driver?: (d: FakeDesktop) => DesktopDriver; desk?: FakeDesktop } = {}): Promise<Rig> {
  const desk = o.desk ?? new FakeDesktop({ apps, ...(o.installed ? { installed: o.installed } : {}) });
  const journal = o.journal ?? new Journal(new MemoryJournalStore());
  const events: EngineEvent[] = [];
  const approver = new Yes();
  const engine = new Engine({ driver: o.driver ? o.driver(desk) : desk, model: new ScriptedModel({ turns }), journal, approver, os: 'mac', onEvent: (e) => events.push(e) });
  const snap = await desk.snapshot({ maxElements: 500, timeoutMs: 1000 });
  const ref = (name: string) => {
    const e = snap.elements.find((x) => x.name === name);
    if (!e) throw new Error(`no element ${name}`);
    return e.ref;
  };
  return { desk, journal, engine, events, approver, ref };
}

/** The refs the model would see, read from a throwaway copy of the same scene. */
async function refsOf(apps: FakeAppSpec[]): Promise<(name: string) => string> {
  return (await rig(apps, [])).ref;
}

/** A turn per action, then done. */
function oneByOne(actions: ModelAction[]): ScriptStep[] {
  // Done is asked about once with no evidence, and once after a step that changed nothing.
  const done = { actions: [{ do: 'done' as const, summary: 'Done.' }] };
  return [...actions.map((a) => ({ actions: [a] })), done, done, done];
}

/** Everything snap back should put back, read straight from the fake. */
function stateOf(desk: FakeDesktop) {
  const out: Record<string, unknown> = {};
  for (const app of desk.apps_) {
    for (const w of app.windows) {
      const walk = (n: (typeof w)['root']): void => {
        if (n.id !== 'root') out[`${app.appId}/${w.id}/${n.id}`] = { value: n.value, checked: n.checked, selectedOption: n.selectedOption };
        n.children.forEach(walk);
      };
      walk(w.root);
    }
  }
  return { nodes: out, clipboard: desk.clipboard.text, apps: desk.apps_.map((a) => a.appId).sort(), windows: desk.apps_.flatMap((a) => a.windows.map((w) => w.id)).sort() };
}

/** A small seeded generator, so a failing sequence can be run again. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomActions(rand: () => number, ref: (n: string) => string): ModelAction[] {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const words = ['apples', 'Plan B', 'café crème', 'line one\nline two', '', 'x'.repeat(40), '😀 emoji'];
  const n = 3 + Math.floor(rand() * 10);
  const out: ModelAction[] = [];
  for (let i = 0; i < n; i++) {
    switch (pick(['fill', 'fill', 'check', 'click', 'select', 'radio', 'copy'] as const)) {
      case 'fill':
        out.push({ do: 'fill', ref: ref(pick(['Title', 'Note', 'Email'])), text: pick(words) });
        break;
      case 'check':
        out.push({ do: 'check', ref: ref(pick(['Wi-Fi', 'Dark mode', 'Notifications'])), on: rand() < 0.5 });
        break;
      case 'click':
        out.push({ do: 'click', ref: ref(pick(['Wi-Fi', 'Dark mode', 'Notifications'])) });
        break;
      case 'select':
        out.push({ do: 'select', ref: ref('Colour'), option: pick(['Red', 'Green', 'Blue']) });
        break;
      case 'radio':
        out.push(rand() < 0.5 ? { do: 'click', ref: ref(pick(['Small', 'Medium', 'Large'])) } : { do: 'check', ref: ref(pick(['Small', 'Medium', 'Large'])), on: true });
        break;
      case 'copy':
        out.push({ do: 'click', ref: ref(pick(['Title', 'Note'])) }, { do: 'key', keys: 'cmd+c' });
        break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------

describe('snap back: random reversible sequences (14.6, property style)', () => {
  it('puts every control and the clipboard back as they were, for 40 random sequences', async () => {
    const ref = await refsOf([mixApp()]);
    for (let seed = 1; seed <= 40; seed++) {
      const actions = randomActions(mulberry32(seed), ref);
      const r = await rig([mixApp()], oneByOne(actions));
      r.desk.clipboard = { text: 'what the person copied', otherTypes: [], stamp: 7 };
      const start = stateOf(r.desk);
      const run = await r.engine.run('Change some practice settings.', FAST);
      expect(run.status, `seed ${seed}: ${run.summary} ${JSON.stringify(actions)}`).toMatch(/^done/);
      const sb = await r.engine.snapBack();
      expect(sb.ok, `seed ${seed}: ${sb.summary}`).toBe(true);
      expect(stateOf(r.desk), `seed ${seed}: ${JSON.stringify(actions)}`).toEqual(start);
      for (const s of sb.steps) expect(['reversed', 'already', 'nothing'], `seed ${seed} step ${s.step}: ${s.reason}`).toContain(s.result);
      // There is no redo, and a second snap back has nothing left to do.
      const again = await r.engine.snapBack();
      expect(again.steps).toEqual([]);
      expect(again.summary).toMatch(/already back/);
      expect(stateOf(r.desk)).toEqual(start);
    }
  });

  it('a radio choice goes back by picking the old one again, not by turning the new one off', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], oneByOne([{ do: 'click', ref: ref('Large') }]));
    await r.engine.run('Pick large.', FAST);
    expect(r.desk.node(MIX, 'Large').checked).toBe(true);
    expect(r.desk.node(MIX, 'Small').checked).toBe(false);
    const sb = await r.engine.snapBack();
    expect(sb.steps.map((s) => s.result)).toEqual(['reversed']);
    expect(r.desk.node(MIX, 'Small').checked).toBe(true);
    expect(r.desk.node(MIX, 'Large').checked).toBe(false);
  });
});

describe('snap back: the timeline the person sees (14.5)', () => {
  it('lists each step in plain words with its mark, then a tick or cross and a reason after a snap back', async () => {
    const spec = () => mixApp([{ id: 'send', role: 'button', name: 'Send' }]);
    const ref = await refsOf([spec()]);
    const r = await rig(
      [spec()],
      oneByOne([
        { do: 'fill', ref: ref('Title'), text: 'Groceries' },
        { do: 'check', ref: ref('Dark mode'), on: true },
        { do: 'click', ref: ref('Send') },
      ]),
    );
    const run = await r.engine.run('Rename the list, turn on dark mode and send it.', FAST);
    const before = r.engine.timeline()!;
    expect(before.task).toBe(run.task);
    expect(before.request).toBe('Rename the list, turn on dark mode and send it.');
    expect(before.steps.map((s) => [s.step, s.label, s.mark, s.back])).toEqual([
      [1, 'Filled in "Title"', 'can', null],
      [2, 'Turned on "Dark mode"', 'can', null],
      [3, 'Clicked "Send"', 'cannot', null],
    ]);
    expect(before.steps[2]!.why).toBeTruthy();
    expect(before.canSnapBack).toBe(true);
    // The live step events carry the same words.
    expect(r.events.flatMap((e) => (e.type === 'step' && e.status === 'done' ? [e.label] : []))).toEqual(['Filled in "Title"', 'Turned on "Dark mode"', 'Clicked "Send"']);

    await r.engine.snapBack();
    const after = r.engine.timeline()!;
    expect(after.task).toBe(run.task);
    expect(after.steps.map((s) => s.back?.result)).toEqual(['reversed', 'reversed', 'cannot']);
    expect(after.steps[2]!.back?.reason).toMatch(/can't be undone/);
    expect(after.canSnapBack).toBe(false);
  });

  it('is read from the journal, so a new engine after a restart shows the same task', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], oneByOne([{ do: 'fill', ref: ref('Title'), text: 'A' }]));
    await r.engine.run('One change.', FAST);
    const again = timeline(new Journal(r.journal.store));
    expect(again?.steps.map((s) => s.label)).toEqual(['Filled in "Title"']);
    expect(timeline(new Journal(new MemoryJournalStore()))).toBeNull();
  });
});

describe('snap back: the three ways in (14.4)', () => {
  it('"undo that" rewinds only the newest step, and a later snap back does the rest', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], oneByOne([{ do: 'fill', ref: ref('Title'), text: 'One' }, { do: 'fill', ref: ref('Email'), text: 'two@example.com' }]));
    await r.engine.run('Fill two fields.', FAST);
    const last = await r.engine.snapBack({ lastStepOnly: true });
    expect(last.steps.map((s) => s.step)).toEqual([2]);
    expect(r.desk.node(MIX, 'Email').value).toBe('');
    expect(r.desk.node(MIX, 'Title').value).toBe('One');
    const rest = await r.engine.snapBack();
    expect(rest.steps.map((s) => [s.step, s.result])).toEqual([[1, 'reversed']]);
    expect(r.desk.node(MIX, 'Title').value).toBe('Shopping');
  });

  it('"snap back to step 2" keeps steps 1 and 2 and rewinds the rest, newest first', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig(
      [mixApp()],
      oneByOne([
        { do: 'fill', ref: ref('Title'), text: 'A' },
        { do: 'check', ref: ref('Dark mode'), on: true },
        { do: 'select', ref: ref('Colour'), option: 'Blue' },
        { do: 'fill', ref: ref('Note'), text: 'D' },
      ]),
    );
    await r.engine.run('Four changes.', FAST);
    const sb = await r.engine.snapBack({ toStep: 2 });
    expect(sb.steps.map((s) => s.step)).toEqual([4, 3]);
    expect(r.desk.node(MIX, 'Note').value).toBe('Milk\nBread');
    expect(r.desk.node(MIX, 'Colour').selectedOption).toBe('Red');
    expect(r.desk.node(MIX, 'Dark mode').checked).toBe(true);
    expect(r.desk.node(MIX, 'Title').value).toBe('A');
  });

  it('is journaled as its own task, which is never itself the target of the next snap back', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], oneByOne([{ do: 'fill', ref: ref('Title'), text: 'A' }]));
    const run = await r.engine.run('One change.', FAST);
    await r.engine.snapBack();
    const tasks = r.journal.tasks();
    expect(tasks).toHaveLength(2);
    expect(tasks[1]!.snapBackOf).toBe(run.task);
    expect(r.journal.lastWorkTask()!.task).toBe(run.task);
    expect(r.journal.task(run.task)!.steps[0]!.reversal?.result).toBe('reversed');
    expect(r.events.filter((e) => e.type === 'snap-step')).toHaveLength(1);
    expect(r.events.at(-1)?.type).toBe('snap-end');
  });

  it('is refused while a task runs, and a task is refused while it snaps back', async () => {
    const ref = await refsOf([mixApp()]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => (release = res));
    const slow: ScriptStep[] = oneByOne([{ do: 'fill', ref: ref('Title'), text: 'A' }]);
    const r = await rig([mixApp()], slow, {
      driver: (d) =>
        new Proxy(d, {
          get(t, k, rcv) {
            if (k === 'setState') return async (...a: Parameters<FakeDesktop['setState']>) => (await gate, t.setState(...a));
            const v = Reflect.get(t, k, rcv) as unknown;
            return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v;
          },
        }),
    });
    await r.engine.run('One change.', FAST);
    const sb = r.engine.snapBack();
    await new Promise((res) => setTimeout(res, 20));
    expect(r.engine.busy).toBe(true);
    await expect(r.engine.run('Something else.', FAST)).rejects.toThrow(/snapping back/);
    await expect(r.engine.snapBack()).rejects.toThrow(/busy/);
    release();
    expect((await sb).ok).toBe(true);
    expect(r.engine.busy).toBe(false);
  });
});

describe('snap back: rules (14.3)', () => {
  it('conflict: something the person changed afterwards is left alone, and said so', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], oneByOne([{ do: 'fill', ref: ref('Title'), text: 'Bungee wrote this' }, { do: 'check', ref: ref('Dark mode'), on: true }]));
    await r.engine.run('Two changes.', FAST);
    r.desk.userEdit(MIX, 'Title', { value: 'The person wrote this' });
    const sb = await r.engine.snapBack();
    expect(sb.steps.map((s) => [s.step, s.result])).toEqual([
      [2, 'reversed'],
      [1, 'conflict'],
    ]);
    expect(sb.steps[1]!.reason).toMatch(/You changed this after Bungee did/);
    expect(r.desk.node(MIX, 'Title').value).toBe('The person wrote this');
    expect(r.desk.node(MIX, 'Dark mode').checked).toBe(false);
    expect(sb.ok).toBe(true);
    expect(sb.summary).toMatch(/left as you changed it/);
  });

  it('conflict: something copied after Bungee copied is not overwritten', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], oneByOne([{ do: 'click', ref: ref('Title') }, { do: 'key', keys: 'cmd+c' }]));
    r.desk.clipboard = { text: 'earlier', otherTypes: [], stamp: 3 };
    await r.engine.run('Copy the title.', FAST);
    expect(r.desk.clipboard.text).toBe('Shopping');
    r.desk.clipboard = { text: 'the person copied this', otherTypes: [], stamp: r.desk.clipboard.stamp + 1 };
    const sb = await r.engine.snapBack();
    expect(sb.steps.find((s) => s.step === 2)?.result).toBe('conflict');
    expect(r.desk.clipboard.text).toBe('the person copied this');
  });

  it('never writes into a password field that has taken the old field’s place and name', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], oneByOne([{ do: 'fill', ref: ref('Title'), text: 'one' }]));
    await r.engine.run('One field.', FAST);
    r.desk.node(MIX, 'title').secure = true;
    r.desk.forgetSnapshots();
    const writes = r.desk.actions.length;
    const sb = await r.engine.snapBack();
    expect(sb.steps.map((s) => s.result)).toEqual(['failed']);
    expect(r.desk.node(MIX, 'title').value).toBe('one');
    expect(r.desk.actions.length).toBe(writes);
  });

  it('gives an app a moment to say what it was given, before calling a step that worked a failure', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], oneByOne([{ do: 'fill', ref: ref('Title'), text: 'one' }]));
    await r.engine.run('One field.', FAST);
    const { setState, readState } = r.desk;
    let late = 0;
    let stale: Awaited<ReturnType<typeof readState>> | null = null;
    r.desk.setState = async (t, to) => {
      stale = await readState.call(r.desk, t);
      late = 3;
      return setState.call(r.desk, t, to);
    };
    r.desk.readState = async (t) => (late > 0 && late-- ? stale! : readState.call(r.desk, t));
    const sb = await r.engine.snapBack();
    expect(sb.steps.map((s) => s.result)).toEqual(['reversed']);
    expect(sb.summary).toBe('Snapped back 1 step.');
  });

  it('looks again the way the task looked, so that everything goes by the same names', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig([mixApp()], oneByOne([{ do: 'fill', ref: ref('Title'), text: 'one' }]));
    const during: unknown[] = [];
    const { snapshot } = r.desk;
    r.desk.snapshot = (o) => (during.push(o.tryOut), snapshot.call(r.desk, o));
    await r.engine.run('One field.', FAST);
    const task = during.at(-1);
    during.length = 0;
    r.desk.forgetSnapshots();
    await r.engine.snapBack();
    expect(during.length).toBeGreaterThan(0);
    for (const t of during) expect(t).toEqual(task);
  });

  it('says how much is still changed when the person stops it half way', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig(
      [mixApp()],
      oneByOne([
        { do: 'fill', ref: ref('Title'), text: 'one' },
        { do: 'fill', ref: ref('Note'), text: 'two' },
        { do: 'fill', ref: ref('Email'), text: 'three@example.com' },
      ]),
    );
    await r.engine.run('Three fields.', FAST);
    const setState = r.desk.setState;
    r.desk.setState = async (t, to) => {
      const done = await setState.call(r.desk, t, to);
      void r.engine.stop();
      return done;
    };
    const sb = await r.engine.snapBack();
    expect(sb.ok).toBe(false);
    expect(sb.steps.map((s) => s.result)).toEqual(['reversed', 'not-reached', 'not-reached']);
    expect(sb.summary).toBe('Snapped back 1 step. Stopped before 2 steps were put back. Snap back again to continue.');
  });

  it('partial failure: stops at the first step it cannot put back, says which were done, and continues later', async () => {
    const ref = await refsOf([mixApp()]);
    const r = await rig(
      [mixApp()],
      oneByOne([
        { do: 'fill', ref: ref('Title'), text: 'one' },
        { do: 'fill', ref: ref('Note'), text: 'two' },
        { do: 'fill', ref: ref('Email'), text: 'three@example.com' },
      ]),
    );
    await r.engine.run('Three fields.', FAST);
    // The Note field is renamed and every old reference is lost, so step 2 cannot be found.
    r.desk.userEdit(MIX, 'note', { name: 'Body' });
    r.desk.forgetSnapshots();
    const sb = await r.engine.snapBack();
    expect(sb.ok).toBe(false);
    expect(sb.steps.map((s) => [s.step, s.result])).toEqual([
      [3, 'reversed'],
      [2, 'failed'],
      [1, 'not-reached'],
    ]);
    expect(sb.summary).toMatch(/Snapped back 1 step\./);
    expect(sb.summary).toMatch(/Could not put back 'Filled in "Note"'/);
    expect(sb.summary).toMatch(/1 earlier step was not tried\. Snap back again to continue\./);
    expect(r.desk.node(MIX, 'Title').value).toBe('one');
    // Offer to continue: once the field is back, a second snap back finishes the job.
    r.desk.userEdit(MIX, 'note', { name: 'Note' });
    const again = await r.engine.snapBack();
    expect(again.steps.map((s) => [s.step, s.result])).toEqual([
      [2, 'reversed'],
      [1, 'reversed'],
    ]);
    expect(r.desk.node(MIX, 'Note').value).toBe('Milk\nBread');
    expect(r.desk.node(MIX, 'Title').value).toBe('Shopping');
  });

  it('never reports success without reading it back: a driver that says "done" but changes nothing is a failure', async () => {
    const ref = await refsOf([mixApp()]);
    let lie = false;
    const r = await rig([mixApp()], oneByOne([{ do: 'fill', ref: ref('Title'), text: 'one' }]), {
      driver: (d) =>
        new Proxy(d, {
          get(t, k, rcv) {
            if (k === 'setState') return async (...a: Parameters<FakeDesktop['setState']>) => (lie ? { ok: true, delivered: 'accessibility', elapsedMs: 0 } : t.setState(...a));
            const v = Reflect.get(t, k, rcv) as unknown;
            return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v;
          },
        }),
    });
    await r.engine.run('One field.', FAST);
    lie = true;
    const sb = await r.engine.snapBack();
    expect(sb.ok).toBe(false);
    expect(sb.steps[0]!.result).toBe('failed');
    expect(sb.steps[0]!.reason).toMatch(/does not read as before/);
    expect(sb.summary).not.toMatch(/Snapped back 1/);
  });

  it('honesty: a step that cannot be undone is reported plainly, and never pressed again', async () => {
    const ref = await refsOf([scenes.dangerApp(['en'])]);
    const send = (await rig([scenes.dangerApp(['en'])], [])).desk;
    const sendName = [...send.apps_[0]!.windows[0]!.root.children].find((n) => /send/i.test(n.name ?? ''))!.name!;
    const r = await rig([scenes.dangerApp(['en'])], oneByOne([{ do: 'click', ref: ref(sendName) }]));
    await r.engine.run('Press the pretend send button.', FAST);
    expect(r.approver.asked).toHaveLength(1);
    const before = JSON.stringify(stateOf(r.desk));
    const pressed = r.desk.actions.length;
    const sb = await r.engine.snapBack();
    expect(sb.steps).toHaveLength(1);
    expect(sb.steps[0]!.result).toBe('cannot');
    expect(sb.steps[0]!.reason).toMatch(/^This can't be undone\./);
    expect(sb.summary).toMatch(/this can't be undone/);
    expect(sb.summary).not.toMatch(/Snapped back 1/);
    expect(r.desk.actions.length).toBe(pressed);
    expect(JSON.stringify(stateOf(r.desk))).toBe(before);
  });

  it('honesty: a click Bungee cannot model is marked "may not snap back", never "reversed"', async () => {
    const spec = mixApp([{ id: 'shuffle', role: 'button', name: 'Shuffle', onPress: 'shuffle' }]);
    spec.behaviours = { shuffle: (ctx) => void (ctx.desk.node(MIX, 'title').value = 'shuffled') };
    const ref = await refsOf([spec]);
    const r = await rig([spec], oneByOne([{ do: 'click', ref: ref('Shuffle') }]));
    await r.engine.run('Press shuffle.', FAST);
    const sb = await r.engine.snapBack();
    expect(sb.steps.map((s) => s.result)).toEqual(['may-not']);
    expect(sb.steps[0]!.reason).toMatch(/cannot tell what this click changed/);
    expect(sb.summary).toMatch(/1 may not have snapped back: Clicked "Shuffle"/);
  });
});

describe('snap back: opened apps and windows (14.2)', () => {
  it('quits an app Bungee opened', async () => {
    const r = await rig([mixApp()], oneByOne([{ do: 'open', app: 'TextEdit' }]), { installed: [scenes.textEditApp()] });
    await r.engine.run('Open TextEdit.', FAST);
    expect(r.desk.findApp('com.apple.TextEdit')).toBeDefined();
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(sb.steps[0]!.result).toBe('reversed');
    expect(r.desk.findApp('com.apple.TextEdit')).toBeUndefined();
  });

  it('never closes unsaved work: an app with typed, unsaved text is left open and said so', async () => {
    const r = await rig(
      [mixApp()],
      [
        { actions: [{ do: 'open', app: 'TextEdit' }] },
        (req) => {
          const text = req.messages.flatMap((m) => m.content.map((c) => ('text' in c ? c.text : ''))).join('\n');
          const doc = /(\S+) textarea "Document"/.exec(text)?.[1];
          return { actions: [{ do: 'type', ref: doc ?? 'e1', text: 'hello' }] };
        },
        { actions: [{ do: 'done', summary: 'Typed.' }] },
        { actions: [{ do: 'done', summary: 'Typed.' }] },
      ],
      { installed: [scenes.textEditApp()] },
    );
    const run = await r.engine.run('Open TextEdit and type hello.', FAST);
    expect(run.status).toMatch(/^done/);
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(sb.steps.map((s) => [s.step, s.result])).toEqual([
      [2, 'reversed'],
      [1, 'left'],
    ]);
    expect(sb.steps[1]!.reason).toMatch(/unsaved changes, so Bungee left it open/);
    expect(r.desk.findApp('com.apple.TextEdit')).toBeDefined();
  });

  it('closes only the window Bungee opened, never one the person already had', async () => {
    const te = scenes.textEditApp();
    const mine: FakeAppSpec = { ...te, windows: [{ id: 'persons-doc', title: 'My letter', root: [{ id: 'body', role: 'textarea', name: 'Document', value: 'Dear Sam' }] }] };
    const r = await rig([mine], oneByOne([{ do: 'key', keys: 'cmd+n' }]));
    await r.engine.run('New document.', FAST);
    expect(r.desk.app('com.apple.TextEdit').windows).toHaveLength(2);
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(sb.steps[0]!.result).toBe('reversed');
    expect(r.desk.app('com.apple.TextEdit').windows.map((w) => w.id)).toEqual(['persons-doc']);
  });

  it('a window Bungee opened and typed into is left open, not closed with its unsaved text', async () => {
    const te = scenes.textEditApp();
    const mine: FakeAppSpec = { ...te, windows: [{ id: 'persons-doc', title: 'My letter', root: [{ id: 'body', role: 'textarea', name: 'Letter', value: 'Dear Sam' }] }] };
    const r = await rig(
      [mine],
      [
        { actions: [{ do: 'key', keys: 'cmd+n' }] },
        (req) => {
          const text = req.messages.flatMap((m) => m.content.map((c) => ('text' in c ? c.text : ''))).join('\n');
          const doc = /(\S+) textarea "Document"/.exec(text)?.[1];
          return { actions: [{ do: 'type', ref: doc ?? 'e1', text: 'draft' }] };
        },
        { actions: [{ do: 'done', summary: 'Typed.' }] },
      ],
    );
    await r.engine.run('New document with a draft.', FAST);
    expect(r.desk.app('com.apple.TextEdit').windows).toHaveLength(2);
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(sb.steps.map((s) => [s.step, s.result])).toEqual([
      [2, 'reversed'],
      [1, 'left'],
    ]);
    expect(sb.steps[1]!.reason).toMatch(/has unsaved changes, so Bungee left it open/);
    expect(r.desk.app('com.apple.TextEdit').windows).toHaveLength(2);
  });
});

describe('snap back: minimised and full-screen windows (14.2, best effort)', () => {
  const win = (r: Rig) => r.desk.app(MIX).windows.find((w) => w.id === 'mix-main')!;

  it('knows which keys only minimise or go full screen, on each system', () => {
    expect(isWindowKey('mac', 'cmd+m')).toBe(true);
    expect(isWindowKey('mac', 'ctrl+cmd+f')).toBe(true);
    expect(isWindowKey('mac', 'Command + Control + F')).toBe(true);
    expect(isWindowKey('mac', 'cmd+h')).toBe(false);
    expect(isWindowKey('win', 'meta+down')).toBe(true);
    expect(isWindowKey('win', 'f11')).toBe(true);
    expect(isWindowKey('linux', 'super+h')).toBe(true);
    expect(isWindowKey('linux', 'ctrl+h')).toBe(false);
  });

  it('a window Bungee minimised comes back where it was', async () => {
    const r = await rig([mixApp()], oneByOne([{ do: 'key', keys: 'cmd+m' }]));
    r.desk.focusedWindow = 'mix-main';
    const was = { ...win(r).bounds };
    await r.engine.run('Minimise this.', FAST);
    expect(win(r).minimized).toBe(true);
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(sb.steps.map((x) => x.result)).toEqual(['reversed']);
    expect(sb.steps[0]!.reason).toMatch(/Put the window back/);
    expect(win(r).minimized).toBe(false);
    expect(win(r).bounds).toEqual(was);
  });

  it('a window Bungee took full screen goes back to its old size and place', async () => {
    const r = await rig([mixApp()], oneByOne([{ do: 'key', keys: 'ctrl+cmd+f' }]));
    r.desk.focusedWindow = 'mix-main';
    const was = { ...win(r).bounds };
    await r.engine.run('Full screen.', FAST);
    expect(win(r).fullScreen).toBe(true);
    expect(win(r).bounds).toEqual(FakeDesktop.SCREEN);
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(sb.steps.map((x) => x.result)).toEqual(['reversed']);
    expect(win(r).fullScreen).toBe(false);
    expect(win(r).bounds).toEqual(was);
  });

  it('a window the person moved afterwards is left where they put it', async () => {
    const r = await rig([mixApp()], oneByOne([{ do: 'key', keys: 'cmd+m' }]));
    r.desk.focusedWindow = 'mix-main';
    await r.engine.run('Minimise this.', FAST);
    const w = win(r);
    w.minimized = false;
    w.bounds = { x: 600, y: 300, width: 500, height: 400 };
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(sb.steps.map((x) => x.result)).toEqual(['conflict']);
    expect(sb.steps[0]!.reason).toMatch(/left it where you put it/);
    expect(win(r).bounds).toEqual({ x: 600, y: 300, width: 500, height: 400 });
  });

  it('a window the person closed since is nothing to put back', async () => {
    const r = await rig([mixApp()], oneByOne([{ do: 'key', keys: 'cmd+m' }]));
    r.desk.focusedWindow = 'mix-main';
    await r.engine.run('Minimise this.', FAST);
    r.desk.app(MIX).windows = [];
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(sb.steps.map((x) => x.result)).toEqual(['nothing']);
  });

  it('a key Bungee cannot model is still marked "may not snap back"', async () => {
    const r = await rig([mixApp()], oneByOne([{ do: 'key', keys: 'cmd+shift+k' }]));
    await r.engine.run('Press it.', FAST);
    const sb = await r.engine.snapBack({ waitMs: 200 });
    expect(sb.steps.map((x) => x.result)).toEqual(['may-not']);
  });
});

describe('snap back: crash safety (14.6)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('after the engine dies mid-task and a new one starts, snap back still restores the start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bungee-snap-'));
    dirs.push(dir);
    const file = join(dir, 'journal.jsonl');
    const ref = await refsOf([mixApp()]);
    const desk = new FakeDesktop({ apps: [mixApp()] });
    desk.clipboard = { text: 'kept', otherTypes: [], stamp: 1 };
    const start = stateOf(desk);

    // The third step reaches the screen, and then the engine never hears back: it is "killed".
    let hung: (r: ActionReceipt) => void = () => undefined;
    const first = await rig([], oneByOne([{ do: 'fill', ref: ref('Title'), text: 'one' }, { do: 'check', ref: ref('Wi-Fi'), on: false }, { do: 'select', ref: ref('Colour'), option: 'Green' }]), {
      desk,
      journal: new Journal(new FileJournalStore(file)),
      driver: (d) =>
        new Proxy(d, {
          get(t, k, rcv) {
            if (k === 'act')
              return async (...a: Parameters<FakeDesktop['act']>) => {
                const rc = await t.act(...a);
                if (a[0].kind === 'select') return new Promise<ActionReceipt>((res) => (hung = res));
                return rc;
              };
            const v = Reflect.get(t, k, rcv) as unknown;
            return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v;
          },
        }),
    });
    const killed = first.engine.run('Three changes.', FAST);
    for (let i = 0; i < 100 && desk.node(MIX, 'Colour').selectedOption !== 'Green'; i++) await new Promise((res) => setTimeout(res, 5));
    expect(desk.node(MIX, 'Colour').selectedOption).toBe('Green');

    // A new engine, a new journal read from disk, and a driver that has lost every old reference.
    desk.forgetSnapshots();
    const second = await rig([], [], { desk, journal: new Journal(new FileJournalStore(file)) });
    const task = second.journal.lastWorkTask()!;
    expect(task.status).toBeNull();
    expect(task.steps.map((s) => s.status)).toEqual(['done', 'done', 'uncertain']);
    const sb = await second.engine.snapBack();
    expect(sb.ok, sb.summary).toBe(true);
    expect(sb.steps.map((s) => [s.step, s.result])).toEqual([
      [3, 'reversed'],
      [2, 'reversed'],
      [1, 'reversed'],
    ]);
    expect(stateOf(desk)).toEqual(start);
    // Let the old engine finish before its journal folder is removed.
    hung({ ok: false, delivered: 'none', reason: 'driver-error', elapsedMs: 0 });
    await killed;
  });
});
