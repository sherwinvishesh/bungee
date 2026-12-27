// Launch eve: whole jobs of the real engine on the make-believe desktop.
//
// Every test runs the engine itself (its loop, the gate, the journal and snap back) on FakeDesktop,
// with a scripted model that reads its references off the screen it is shown, as a real model does.
// Nothing here touches a real app, a real model, the home folder or the network.

import { describe, expect, it } from 'vitest';
import { DriverError, FakeDesktop, scenes, type ActionReceipt, type FakeAppSpec, type FakeNode, type UserInputEvent } from '@bungee/driver';
import { ScriptedModel, type ScriptStep, type ScriptedTurn } from '../../providers/src/scripted';
import { DOUBLE_ESCAPE_MS, Engine, type ApprovalAnswer, type ApprovalRequest, type Approver, type EngineEvent, type TaskOptions, type TaskResult } from '../src/engine/engine';
import { Journal, MemoryJournalStore } from '../src/engine/journal';
import type { ModelAction } from '../src/actions/types';
import { ProviderError, type TurnRequest } from '../src/model/types';

// ---------------------------------------------------------------------------
// Helpers

class Yes implements Approver {
  readonly asked: ApprovalRequest[] = [];
  request(r: ApprovalRequest): Promise<ApprovalAnswer> {
    this.asked.push(r);
    return Promise.resolve('yes');
  }
}

/** The person never answers: the question stays up until something ends it. */
class Silent implements Approver {
  readonly asked: ApprovalRequest[] = [];
  ended = false;
  request(r: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer> {
    this.asked.push(r);
    return new Promise((resolve) =>
      signal.addEventListener('abort', () => {
        this.ended = true;
        resolve('timeout');
      }, { once: true }),
    );
  }
}

interface Rig {
  desk: FakeDesktop;
  model: ScriptedModel;
  store: MemoryJournalStore;
  journal: Journal;
  approver: Approver & { asked: ApprovalRequest[] };
  engine: Engine;
  events: EngineEvent[];
}

function rig(apps: FakeAppSpec[], turns: ScriptStep[], o: { after?: 'repeat-last'; approver?: Rig['approver'] } = {}): Rig {
  const desk = new FakeDesktop({ apps });
  const model = new ScriptedModel({ turns, ...(o.after ? { after: o.after } : {}) });
  const store = new MemoryJournalStore();
  const journal = new Journal(store);
  const approver = o.approver ?? new Yes();
  const events: EngineEvent[] = [];
  const engine = new Engine({ driver: desk, model, journal, approver, os: 'mac', onEvent: (e) => events.push(e) });
  return { desk, model, store, journal, approver, engine, events };
}

/** Everything the model was told in one turn, as one string. */
function told(req: TurnRequest | undefined): string {
  if (!req) return '';
  return req.messages.flatMap((m) => m.content.map((c) => ('text' in c ? c.text : ''))).join('\n');
}

/** The newest screen the model was shown. */
function screenOf(req: TurnRequest): string {
  return told(req).split('<screen>').pop() ?? '';
}

/** The reference the model was shown for a control, read off that screen as a model reads it. */
function seen(req: TurnRequest, name: string): string {
  const m = new RegExp(`^\\s*(e\\d+) \\S+ "${name}"`, 'm').exec(screenOf(req));
  if (!m) throw new Error(`The model was not shown "${name}".`);
  return m[1]!;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function until(what: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('Waited too long for the test to get where it was going.');
    await sleep(2);
  }
}

/** Every value, switch and choice on the desk, read straight from the fake. */
function controls(desk: FakeDesktop): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const app of desk.apps_) {
    for (const w of app.windows) {
      const walk = (n: FakeNode): void => {
        const state = n.selectedOption ?? n.checked ?? n.value;
        if (n.id !== 'root' && state !== undefined) out[`${app.name}: ${n.name ?? n.id}`] = state;
        n.children.forEach(walk);
      };
      walk(w.root);
    }
  }
  return out;
}

/** The steps of a task as the journal has them. */
function written(r: Rig, task: string): [string, string][] {
  return (r.journal.task(task)?.steps ?? []).map((s) => [s.action.do, s.status]);
}

/** What the engine says it is doing now. */
function stateNow(r: Rig): string {
  let state = 'idle';
  for (const e of r.events) if (e.type === 'state') state = e.state;
  return state;
}

/** What a person may be shown: a sentence, and nothing of the machinery. */
function expectPlainWords(res: TaskResult): void {
  expect(res.summary.trim()).not.toBe('');
  expect(res.summary).not.toMatch(/undefined|\bnull\b|\bNaN\b|\[object |Error:|DriverError|\n\s+at |\.ts:\d+|\d ms\b/);
}

/** What every stop leaves behind, however it came. */
async function expectStopped(r: Rig, res: TaskResult, by: 'person' | 'escape'): Promise<void> {
  expect(res).toMatchObject({ status: 'stopped', stoppedBy: by });
  expect(r.engine.busy).toBe(false);
  expect(r.desk.releaseCount).toBeGreaterThan(0);
  expect(r.journal.task(res.task)?.status).toBe('stopped');
  expectPlainWords(res);
  // Nothing more reaches the desk or the model once it has stopped.
  const sent = r.desk.recorded.length;
  const asked = r.model.requests.length;
  await sleep(60);
  expect(r.desk.recorded).toHaveLength(sent);
  expect(r.model.requests).toHaveLength(asked);
}

const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };

const TRIP = 'test.launch.trip';
const NOTES = 'app.bungee.playground.notes';

/** A small booking form: a field, a switch, a list to choose from, and a button that counts its presses. */
function tripApp(): FakeAppSpec {
  return {
    appId: TRIP,
    name: 'Trip Desk',
    windows: [
      {
        id: 'trip-main',
        title: 'New trip',
        root: [
          { id: 'traveller', role: 'textfield', name: 'Traveller', value: '' },
          { id: 'window-seat', role: 'switch', name: 'Window seat', checked: false },
          { id: 'meal', role: 'popup', name: 'Meal', options: ['Standard', 'Vegetarian', 'Vegan'], selectedOption: 'Standard' },
          { id: 'add', role: 'button', name: 'Add to trip', onPress: 'add' },
          { id: 'status', role: 'text', name: 'Status', value: 'Nothing added yet' },
        ],
      },
    ],
    behaviours: {
      add: ({ desk, app }) => {
        app.counters.added = (app.counters.added ?? 0) + 1;
        desk.node(TRIP, 'status').value = `Added ${desk.node(TRIP, 'traveller').value ?? ''}`;
      },
    },
  };
}

const TRIP_UNTOUCHED = {
  'Trip Desk: Traveller': '',
  'Trip Desk: Window seat': false,
  'Trip Desk: Meal': 'Standard',
  'Trip Desk: Status': 'Nothing added yet',
};
const NOTES_UNTOUCHED = {
  'Practice Notes: Title': 'Shopping',
  'Practice Notes: Note': 'Milk\nBread',
  'Practice Notes: Legacy field': 'old',
};

const added = (desk: FakeDesktop): number => desk.findApp(TRIP)?.counters.added ?? 0;

/** The person closes every window of an app, as the fake does for a close it is asked for. */
function closeWindows(desk: FakeDesktop, appId: string): void {
  desk.app(appId).windows.length = 0;
  if (desk.frontmost === appId) {
    desk.focusedWindow = null;
    desk.focusedNode = null;
  }
}

/** The person quits an app, as the fake does for a quit it is asked for: the next app comes to the front. */
function quit(desk: FakeDesktop, appId: string): void {
  desk.apps_.splice(desk.apps_.indexOf(desk.app(appId)), 1);
  if (desk.frontmost !== appId) return;
  const next = desk.apps_.find((a) => !a.isOwn);
  desk.frontmost = next?.appId ?? null;
  desk.focusedWindow = next?.windows[0]?.id ?? null;
  desk.focusedNode = null;
}

/** The first half of the job, in the Trip Desk, as one reply. */
const bookTheTrip = (req: TurnRequest): ModelAction[] => [
  { do: 'fill', ref: seen(req, 'Traveller'), text: 'Ada Lovelace' },
  { do: 'check', ref: seen(req, 'Window seat'), on: true },
  { do: 'select', ref: seen(req, 'Meal'), option: 'Vegan' },
  { do: 'click', ref: seen(req, 'Add to trip') },
];

/** A model that keeps to one plan until the screen shows it: Ada Lovelace as the traveller. */
const fillOrFinish = (req: TurnRequest): ScriptedTurn =>
  /"Traveller" value="Ada Lovelace"/.test(screenOf(req))
    ? { actions: [{ do: 'done', summary: 'Ada Lovelace is the traveller.', evidence: [seen(req, 'Traveller')] }] }
    : { actions: [{ do: 'fill', ref: seen(req, 'Traveller'), text: 'Ada Lovelace' }] };

const nothingToDo: ScriptedTurn = { actions: [{ do: 'done', summary: 'There was nothing to do.' }] };

// ---------------------------------------------------------------------------

describe('launch eve: a whole job, and back again', () => {
  it('plans, carries out and confirms seven steps across two apps, and snap back returns every control it can', async () => {
    const r = rig(
      [scenes.notesApp(), tripApp()],
      [
        (req) => ({ actions: bookTheTrip(req) }),
        { actions: [{ do: 'switch', app: 'Practice Notes' }] },
        (req) => ({
          actions: [
            { do: 'fill', ref: seen(req, 'Title'), text: 'Trip for Ada' },
            { do: 'fill', ref: seen(req, 'Note'), text: 'Window seat, vegan meal' },
          ],
        }),
        (req) => ({ actions: [{ do: 'done', summary: 'Added Ada to the trip and wrote the note.', evidence: [seen(req, 'Title'), seen(req, 'Note')] }] }),
      ],
    );
    expect(controls(r.desk)).toEqual({ ...NOTES_UNTOUCHED, ...TRIP_UNTOUCHED });
    expect(r.desk.frontmost).toBe(TRIP);

    const res = await r.engine.run('Add Ada Lovelace to the trip with a window seat and a vegan meal, then write it down in Practice Notes.', FAST);
    expect(res).toMatchObject({ status: 'done', summary: 'Added Ada to the trip and wrote the note.', steps: 7, turns: 4 });
    expect(controls(r.desk)).toEqual({
      'Trip Desk: Traveller': 'Ada Lovelace',
      'Trip Desk: Window seat': true,
      'Trip Desk: Meal': 'Vegan',
      'Trip Desk: Status': 'Added Ada Lovelace',
      'Practice Notes: Title': 'Trip for Ada',
      'Practice Notes: Note': 'Window seat, vegan meal',
      'Practice Notes: Legacy field': 'old',
    });
    expect(added(r.desk)).toBe(1);
    expect(r.desk.frontmost).toBe(NOTES);
    // Nothing in it needed a yes, every step was sent once, and none used the real pointer.
    expect(r.approver.asked).toHaveLength(0);
    expect(r.desk.recorded.map((x) => [x.action.kind, x.ok, x.mode])).toEqual(['setValue', 'setChecked', 'select', 'press', 'activateApp', 'setValue', 'setValue'].map((kind) => [kind, true, 'background']));
    const task = r.journal.task(res.task)!;
    expect(task.status).toBe('done');
    expect(task.steps.map((s) => [s.action.do, s.status, s.confirmed, s.reversibility])).toEqual([
      ['fill', 'done', true, 'can'],
      ['check', 'done', true, 'can'],
      ['select', 'done', true, 'can'],
      // A press on a button is something Bungee can not model, and it says so before it presses.
      ['click', 'done', true, 'may-not'],
      ['switch', 'done', true, 'can'],
      ['fill', 'done', true, 'can'],
      ['fill', 'done', true, 'can'],
    ]);

    const back = await r.engine.snapBack();
    expect(back.ok).toBe(true);
    expect(back.steps.map((s) => [s.step, s.result])).toEqual([[7, 'reversed'], [6, 'reversed'], [5, 'reversed'], [4, 'may-not'], [3, 'reversed'], [2, 'reversed'], [1, 'reversed']]);
    expect(back.summary).toBe('Snapped back 6 steps. 1 may not have snapped back: Clicked "Add to trip".');
    // Every field, switch and choice is as it was, and the app that was in front is in front again.
    // Only what the button did stays, as snap back said it might.
    expect(controls(r.desk)).toEqual({ ...NOTES_UNTOUCHED, ...TRIP_UNTOUCHED, 'Trip Desk: Status': 'Added Ada Lovelace' });
    expect(r.desk.frontmost).toBe(TRIP);
    expect(r.journal.task(res.task)!.steps.map((s) => s.reversal?.result)).toEqual(['reversed', 'reversed', 'reversed', 'may-not', 'reversed', 'reversed', 'reversed']);
    expect(r.engine.timeline(res.task)!.steps.map((s) => [s.label, s.back?.result])).toEqual([
      ['Filled in "Traveller"', 'reversed'],
      ['Turned on "Window seat"', 'reversed'],
      ['Chose "Vegan" in "Meal"', 'reversed'],
      ['Clicked "Add to trip"', 'may-not'],
      ['Switched to Practice Notes', 'reversed'],
      ['Filled in "Title"', 'reversed'],
      ['Filled in "Note"', 'reversed'],
    ]);
  });
});

describe('launch eve: stopping in the middle of a job', () => {
  it('while the model is thinking: ends at once with what was done, the next task starts straight away, and the stopped one can still be put back', async () => {
    const r = rig(
      [tripApp()],
      [
        (req) => ({ actions: [{ do: 'fill', ref: seen(req, 'Traveller'), text: 'Ada Lovelace' }, { do: 'check', ref: seen(req, 'Window seat'), on: true }] }),
        { hang: true },
        (req) => ({ actions: [{ do: 'select', ref: seen(req, 'Meal'), option: 'Vegan' }] }),
        (req) => ({ actions: [{ do: 'done', summary: 'The meal is vegan.', evidence: [seen(req, 'Meal')] }] }),
      ],
    );
    const running = r.engine.run('Book Ada Lovelace a window seat.', FAST);
    await until(() => r.model.requests.length === 2);
    const t0 = performance.now();
    await r.engine.stop('person');
    // Stop lets go of the keys and returns; the engine says when it is free for the next request.
    await r.engine.whenIdle();
    expect(performance.now() - t0).toBeLessThan(250);
    expect(r.engine.busy).toBe(false);
    const res = await running;
    await expectStopped(r, res, 'person');
    expect(r.model.aborted).toBe(1);
    expect(res.steps).toBe(2);
    expect(res.summary).toContain('Done before stopping');
    expect(written(r, res.task)).toEqual([['fill', 'done'], ['check', 'done']]);
    expect(controls(r.desk)).toEqual({ ...TRIP_UNTOUCHED, 'Trip Desk: Traveller': 'Ada Lovelace', 'Trip Desk: Window seat': true });

    const next = await r.engine.run('Make the meal vegan.', FAST);
    expect(next.status).toBe('done');
    expect(r.desk.node(TRIP, 'meal').selectedOption).toBe('Vegan');

    // The stopped task goes back, and what the task after it did is left alone.
    const back = await r.engine.snapBack({ task: res.task });
    expect(back.ok).toBe(true);
    expect(back.steps.map((s) => [s.step, s.result])).toEqual([[2, 'reversed'], [1, 'reversed']]);
    expect(controls(r.desk)).toEqual({ ...TRIP_UNTOUCHED, 'Trip Desk: Meal': 'Vegan' });
  });

  it('while a step is being carried out: lets go of the keys at once, sends nothing after that step, and writes it down as done', async () => {
    const r = rig([tripApp()], [(req) => ({ actions: bookTheTrip(req) }), nothingToDo]);
    // The app takes its time over the first thing it is given.
    const act = r.desk.act.bind(r.desk);
    let state: 'not yet' | 'on its way' | 'landed' = 'not yet';
    r.desk.act = async (a, o) => {
      if (state !== 'not yet') return act(a, o);
      state = 'on its way';
      await sleep(150);
      const receipt = await act(a, o);
      state = 'landed';
      return receipt;
    };
    const running = r.engine.run('Add Ada Lovelace to the trip with a window seat and a vegan meal.', FAST);
    await until(() => state === 'on its way');
    await sleep(20);
    const t0 = performance.now();
    await r.engine.stop('person');
    // Stop does not wait for the app: the keys are let go while the step is still on its way.
    expect(performance.now() - t0).toBeLessThan(100);
    expect(state).toBe('on its way');
    expect(r.desk.releaseCount).toBeGreaterThan(0);
    const res = await running;
    // The task itself ends as soon as the app has answered for that one step.
    expect(performance.now() - t0).toBeLessThan(150 + 250);
    await expectStopped(r, res, 'person');
    // That step landed and is written down; the three after it in the same reply were never sent.
    expect(r.desk.recorded.map((x) => x.action.kind)).toEqual(['setValue']);
    expect(written(r, res.task)).toEqual([['fill', 'done']]);
    expect(res.steps).toBe(1);
    expect(controls(r.desk)).toEqual({ ...TRIP_UNTOUCHED, 'Trip Desk: Traveller': 'Ada Lovelace' });
    expect(added(r.desk)).toBe(0);

    const back = await r.engine.snapBack();
    expect(back.steps.map((s) => s.result)).toEqual(['reversed']);
    expect(controls(r.desk)).toEqual(TRIP_UNTOUCHED);
    expect((await r.engine.run('Is the form empty?', FAST)).status).toBe('done');
  });

  it.each(['the desktop driver', 'the engine itself'] as const)('on two Esc presses heard through %s: cuts a wait short and does nothing after it', async (through) => {
    const r = rig(
      [tripApp()],
      [
        (req) => ({ actions: [{ do: 'fill', ref: seen(req, 'Traveller'), text: 'Ada Lovelace' }, { do: 'wait', ms: 4000 }, { do: 'check', ref: seen(req, 'Window seat'), on: true }] }),
        nothingToDo,
      ],
    );
    const press = (e: Omit<UserInputEvent, 'at'>): void => (through === 'the engine itself' ? r.engine.onUserInput({ ...e, at: Date.now() }) : r.desk.simulateUserInput(e));
    const running = r.engine.run('Put Ada Lovelace in, wait for the page, then give her a window seat.', FAST);
    await until(() => r.desk.recorded.length === 1);
    await sleep(30);
    press({ kind: 'key', key: 'escape' });
    await sleep(DOUBLE_ESCAPE_MS / 20);
    // One press alone stops nothing.
    expect(r.engine.busy).toBe(true);
    const t0 = performance.now();
    press({ kind: 'key', key: 'escape' });
    const res = await running;
    expect(performance.now() - t0).toBeLessThan(250);
    await expectStopped(r, res, 'escape');
    expect(r.desk.recorded.map((x) => x.action.kind)).toEqual(['setValue']);
    expect(controls(r.desk)).toEqual({ ...TRIP_UNTOUCHED, 'Trip Desk: Traveller': 'Ada Lovelace' });

    const back = await r.engine.snapBack();
    expect(back.steps.map((s) => s.result)).toEqual(['reversed']);
    expect(controls(r.desk)).toEqual(TRIP_UNTOUCHED);
    expect((await r.engine.run('Is the form empty?', FAST)).status).toBe('done');
  });

  it('while Bungee waits for a yes or no: takes the question down and does nothing', async () => {
    const silent = new Silent();
    const r = rig([tripApp()], [fillOrFinish, nothingToDo], { approver: silent });
    const running = r.engine.run('Put Ada Lovelace in as the traveller.', { ...FAST, level: 'every-step' });
    await until(() => silent.asked.length === 1);
    const t0 = performance.now();
    await r.engine.stop('person');
    const res = await running;
    expect(performance.now() - t0).toBeLessThan(250);
    await expectStopped(r, res, 'person');
    expect(silent.ended).toBe(true);
    expect(res.summary).toBe('Stopped. Nothing was done.');
    expect(r.desk.recorded).toHaveLength(0);
    expect(written(r, res.task)).toEqual([]);
    expect(controls(r.desk)).toEqual(TRIP_UNTOUCHED);
    expect((await r.engine.run('Is the form empty?', FAST)).status).toBe('done');
  });

  it('while Bungee waits to ask the model again after a rate limit: ends at once and does nothing', async () => {
    const r = rig([tripApp()], [{ error: new ProviderError('rate-limit', 'The model is busy.', 20_000) }, fillOrFinish, nothingToDo]);
    const running = r.engine.run('Put Ada Lovelace in as the traveller.', FAST);
    await until(() => r.events.some((e) => e.type === 'note' && e.text.includes('Trying again')));
    const t0 = performance.now();
    await r.engine.stop('person');
    const res = await running;
    expect(performance.now() - t0).toBeLessThan(250);
    await expectStopped(r, res, 'person');
    expect(res.summary).toBe('Stopped. Nothing was done.');
    expect(r.desk.recorded).toHaveLength(0);
    expect(controls(r.desk)).toEqual(TRIP_UNTOUCHED);
  });

  it('a stop that comes while Bungee is finding the app for a step keeps that step from being sent', async () => {
    const r = rig([scenes.notesApp(), tripApp()], [{ actions: [{ do: 'switch', app: 'Practice Notes' }] }, nothingToDo]);
    // The list of apps takes a moment to come, as it does from the real helper. Only the look-up for
    // the step itself is slowed: the one made after the step is written down and before it is sent.
    const installedApps = r.desk.installedApps.bind(r.desk);
    let finding = false;
    r.desk.installedApps = async () => {
      if (stateNow(r) === 'acting') {
        finding = true;
        await sleep(80);
      }
      return installedApps();
    };
    const running = r.engine.run('Go to my notes.', FAST);
    await until(() => finding);
    await r.engine.stop('person');
    // Nothing had been sent when the stop came back...
    expect(r.desk.recorded).toHaveLength(0);
    const res = await running;
    expect(res.status).toBe('stopped');
    // ...so nothing may be sent after it, and the app that was in front stays in front.
    expect(r.desk.recorded.map((x) => x.action.kind)).toEqual([]);
    expect(r.desk.frontmost).toBe(TRIP);
    expect(res.summary).toBe('Stopped. Nothing was done.');
  });

  it('says what was done before the stop in words a person can read, without references such as e1', async () => {
    const r = rig([tripApp()], [(req) => ({ actions: [{ do: 'fill', ref: seen(req, 'Traveller'), text: 'Ada Lovelace' }, { do: 'check', ref: seen(req, 'Window seat'), on: true }] }), { hang: true }]);
    const running = r.engine.run('Book Ada Lovelace a window seat.', FAST);
    await until(() => r.model.requests.length === 2);
    await r.engine.stop('person');
    const res = await running;
    expect(res.status).toBe('stopped');
    expect(res.summary).toContain('Done before stopping');
    // The bar shows this summary as it is. The timeline already words the same steps for a person:
    // 'Filled in "Traveller"', 'Turned on "Window seat"'.
    expect(res.summary).not.toMatch(/\be\d+\b/);
  });
});

describe('launch eve: the control goes away or changes between the look and the step', () => {
  const GONE: { how: string; change: (d: FakeDesktop) => void; note: RegExp; why: string }[] = [
    { how: 'is taken off the window', change: (d) => d.userEdit(TRIP, 'add', { hidden: true }), note: /because the element is no longer there/, why: 'The element is no longer there.' },
    { how: 'is given another name', change: (d) => d.userEdit(TRIP, 'add', { name: 'Remove from trip' }), note: /because the element changed since the screen was read, so Bungee did not act/, why: 'The element changed since the screen was read, so Bungee did not act.' },
    { how: 'is greyed out', change: (d) => d.userEdit(TRIP, 'add', { enabled: false }), note: /the control is disabled/, why: 'The app does not allow that here.' },
    { how: 'loses its window', change: (d) => closeWindows(d, TRIP), note: /because the element is no longer there/, why: 'The element is no longer there.' },
    { how: 'loses its app', change: (d) => quit(d, TRIP), note: /because the element is no longer there/, why: 'The element is no longer there.' },
  ];

  it.each(GONE)('a button that $how is not pressed, the model is told why, and the task ends in plain words', async ({ change, note, why }) => {
    const r: Rig = rig(
      [scenes.notesApp(), tripApp()],
      [
        (req) => {
          const ref = seen(req, 'Add to trip');
          change(r.desk);
          return { actions: [{ do: 'click', ref }] };
        },
        { actions: [{ do: 'fail', reason: 'The button to add the trip went away before I could press it.' }] },
      ],
    );
    const res = await r.engine.run('Add this trip.', FAST);
    expect(added(r.desk)).toBe(0);
    expect(r.desk.recorded.filter((x) => x.ok)).toEqual([]);
    expect(told(r.model.requests[1])).toMatch(note);
    expect(res).toMatchObject({ status: 'failed', turns: 2, summary: 'The button to add the trip went away before I could press it.' });
    expect(res.tried).toEqual([{ what: 'Clicking "Add to trip"', why }]);
    expectPlainWords(res);
    expect(r.engine.busy).toBe(false);
    expect(controls(r.desk)).toMatchObject(NOTES_UNTOUCHED);
  });

  it('a shortcut meant for an app that has quit is not sent to the app that came to the front', async () => {
    const r: Rig = rig(
      [scenes.notesApp(), tripApp()],
      [
        () => {
          quit(r.desk, TRIP);
          return { actions: [{ do: 'key', keys: 'cmd+w' }] };
        },
        { actions: [{ do: 'fail', reason: 'The trip window went away before I could close it.' }] },
      ],
    );
    const res = await r.engine.run('Close this window.', FAST);
    expect(r.desk.frontmost).toBe(NOTES);
    // The note the person had open is still open.
    expect(r.desk.app(NOTES).windows.map((w) => w.id)).toEqual(['notes-main']);
    expect(r.desk.recorded.map((x) => [x.action.kind, x.ok, x.reason])).toEqual([['key', false, 'target-gone']]);
    expect(told(r.model.requests[1])).toContain('Not done: press cmd+w');
    expect(res).toMatchObject({ status: 'failed', summary: 'The trip window went away before I could close it.' });
    expect(controls(r.desk)).toEqual(NOTES_UNTOUCHED);
  });

  it('carries on with the button under its new name once the model has looked again', async () => {
    const r: Rig = rig(
      [tripApp()],
      [
        (req) => {
          const actions = bookTheTrip(req);
          r.desk.userEdit(TRIP, 'add', { name: 'Add traveller' });
          return { actions };
        },
        (req) => ({ actions: [{ do: 'click', ref: seen(req, 'Add traveller') }] }),
        (req) => ({ actions: [{ do: 'done', summary: 'Ada is on the trip.', evidence: [seen(req, 'Status')] }] }),
      ],
    );
    const res = await r.engine.run('Add Ada Lovelace to the trip with a window seat and a vegan meal.', FAST);
    expect(res).toMatchObject({ status: 'done', turns: 3 });
    expect(written(r, res.task)).toEqual([['fill', 'done'], ['check', 'done'], ['select', 'done'], ['click', 'failed'], ['click', 'done']]);
    expect(added(r.desk)).toBe(1);
    expect(controls(r.desk)).toEqual({ 'Trip Desk: Traveller': 'Ada Lovelace', 'Trip Desk: Window seat': true, 'Trip Desk: Meal': 'Vegan', 'Trip Desk: Status': 'Added Ada Lovelace' });
  });

  /** A model that goes on sending the click it first thought of, whatever it is told and shown. */
  const stubborn = (r: () => Rig, change: (d: FakeDesktop) => void): ScriptStep => {
    let click: ModelAction | null = null;
    return (req) => {
      if (!click) {
        click = { do: 'click', ref: seen(req, 'Add to trip'), name: 'Add to trip' };
        change(r().desk);
      }
      return { actions: [click] };
    };
  };

  // Greyed out is left out here only for time: each try waits a moment and a half for the button to come alive.
  it.each(GONE.filter((g) => g.how !== 'is greyed out'))('a model that goes on pressing a button that $how is given up on after a few turns, and nothing is pressed in its place', async ({ change }) => {
    const r: Rig = rig([scenes.notesApp(), tripApp()], [stubborn(() => r, change)], { after: 'repeat-last' });
    const res = await r.engine.run('Add this trip.', FAST);
    expect(res.status).toBe('failed');
    expect(res.turns).toBeLessThanOrEqual(8);
    expect(res.summary).toMatch(/^I could not finish this\. /);
    expect(res.question).toBeUndefined();
    expectPlainWords(res);
    expect(res.summary).not.toMatch(/\be\d+\b/);
    // The one press that was sent found nothing; nothing else was pressed, in this app or the other.
    expect(r.desk.recorded.map((x) => [x.action.kind, x.ok])).toEqual([['press', false]]);
    expect(added(r.desk)).toBe(0);
    expect(controls(r.desk)).toMatchObject(NOTES_UNTOUCHED);
    expect(r.engine.busy).toBe(false);
  });

  it('does not say it clicked something it refused to press', async () => {
    const renamed: Rig = rig([tripApp()], [stubborn(() => renamed, (d) => d.userEdit(TRIP, 'add', { name: 'Remove from trip' }))], { after: 'repeat-last' });
    const a = await renamed.engine.run('Add this trip.', FAST);
    expect(a.status).toBe('failed');
    // Nothing called "Remove from trip" was ever pressed: every try was turned down because the name did not fit.
    expect(renamed.desk.recorded.filter((x) => x.ok)).toEqual([]);
    expect(renamed.desk.app(TRIP).log).toEqual([]);
    expect(a.summary).not.toContain('Clicking "Remove from trip"');

    const removed: Rig = rig([tripApp()], [stubborn(() => removed, (d) => d.userEdit(TRIP, 'add', { hidden: true }))], { after: 'repeat-last' });
    const b = await removed.engine.run('Add this trip.', FAST);
    expect(removed.desk.app(TRIP).log).toEqual([]);
    expect(b.summary).not.toContain('Clicking "Status"');
  });

  it.each([
    { reason: 'target-gone', note: /because the element is no longer there/, turns: 3, first: 'failed' },
    // The same control is still there under the same name, so Bungee looks again and does it without another turn.
    { reason: 'target-changed', note: null, turns: 2, first: 'failed' },
    // No answer in time is not a no: the step may have happened, and is written down as not known.
    { reason: 'timeout', note: /because the app did not respond in time/, turns: 3, first: 'uncertain' },
  ] as const)('a driver that answers "$reason" once does not end the job: the step is tried again and the task is done', async ({ reason, note, turns, first }) => {
    const r = rig([tripApp()], [fillOrFinish], { after: 'repeat-last' });
    r.desk.failNext(reason);
    const res = await r.engine.run('Put Ada Lovelace in as the traveller.', FAST);
    expect(res).toMatchObject({ status: 'done', summary: 'Ada Lovelace is the traveller.', turns });
    if (note) expect(told(r.model.requests[1])).toMatch(note);
    expect(r.journal.task(res.task)!.steps.map((s) => [s.status, s.reason])).toEqual([[first, reason], ['done', undefined]]);
    expect(controls(r.desk)).toEqual({ ...TRIP_UNTOUCHED, 'Trip Desk: Traveller': 'Ada Lovelace' });

    const back = await r.engine.snapBack();
    expect(back.ok).toBe(true);
    expect(controls(r.desk)).toEqual(TRIP_UNTOUCHED);
  });

  it('an app that never answers a step ends the task in plain words, with that step marked uncertain and the engine free', async () => {
    const r = rig([tripApp()], [(req) => ({ actions: bookTheTrip(req) }), nothingToDo]);
    const act = r.desk.act.bind(r.desk);
    r.desk.act = (a, o) => {
      if (a.kind === 'setChecked') r.desk.hangNext(o.timeoutMs);
      return act(a, o);
    };
    const res = await r.engine.run('Add Ada Lovelace to the trip with a window seat and a vegan meal.', { ...FAST, actTimeoutMs: 40 });
    expect(res).toMatchObject({ status: 'failed', summary: 'Bungee stopped because the app or the desktop helper took too long to answer.', offer: 'again', steps: 1 });
    expectPlainWords(res);
    expect(res.cause).toContain('40 ms');
    expect(r.desk.releaseCount).toBeGreaterThan(0);
    expect(r.engine.busy).toBe(false);
    expect(written(r, res.task)).toEqual([['fill', 'done'], ['check', 'uncertain']]);
    expect(controls(r.desk)).toEqual({ ...TRIP_UNTOUCHED, 'Trip Desk: Traveller': 'Ada Lovelace' });

    // Snap back reads the uncertain step for itself instead of taking either answer on trust.
    const back = await r.engine.snapBack();
    expect(back.ok).toBe(true);
    expect(back.steps.map((s) => [s.step, s.result])).toEqual([[2, 'already'], [1, 'reversed']]);
    expect(controls(r.desk)).toEqual(TRIP_UNTOUCHED);
    expect((await r.engine.run('Is the form empty?', FAST)).status).toBe('done');
  });

  const BAD_LOOKS = [
    { how: 'takes too long', fail: (d: FakeDesktop, timeoutMs: number): void => d.hangNext(timeoutMs), said: 'Bungee stopped because the app or the desktop helper took too long to answer.' },
    {
      how: 'comes back unreadable',
      fail: (): void => {
        throw new DriverError('protocol', 'bad frame: {"id":7,"result":undefined}');
      },
      said: 'Bungee stopped because the desktop helper gave an answer it could not use.',
    },
  ];

  /** A desk whose looks at the screen go wrong `times` times in a row, from the look after the model's first reply. Counts every look from then on. */
  function badLooks(times: number, fail: (d: FakeDesktop, timeoutMs: number) => void) {
    let left = 0;
    const count = { looks: 0, counting: false };
    const r = rig(
      [tripApp()],
      [
        (req, turn) => {
          if (turn === 0) {
            left = times;
            count.counting = true;
          }
          return fillOrFinish(req);
        },
      ],
      { after: 'repeat-last' },
    );
    const snapshot = r.desk.snapshot.bind(r.desk);
    r.desk.snapshot = async (o) => {
      // Only whole looks at the window count here, not the small ones Bungee makes to check a step.
      const whole = (o.maxElements ?? 0) >= 300;
      if (whole && count.counting) count.looks += 1;
      if (whole && left > 0) {
        left -= 1;
        fail(r.desk, o.timeoutMs);
      }
      return snapshot(o);
    };
    return { r, count, arm: (n: number) => (left = n) };
  }

  it.each(BAD_LOOKS)('a look at the screen that $how once is made again, and the task goes on to its end', async ({ fail }) => {
    const { r } = badLooks(1, fail);
    const res = await r.engine.run('Put Ada Lovelace in as the traveller.', { ...FAST, snapshotTimeoutMs: 40 });
    expect(res).toMatchObject({ status: 'done', summary: 'Ada Lovelace is the traveller.' });
    expect(res.offer).toBeUndefined();
    expect(written(r, res.task)).toEqual([['fill', 'done']]);
    expect(r.engine.busy).toBe(false);
  });

  it.each(BAD_LOOKS)('a look that $how twice running ends the task in plain words after exactly two looks, and the same request then goes through', async ({ fail, said }) => {
    const { r, count } = badLooks(2, fail);
    const first = await r.engine.run('Put Ada Lovelace in as the traveller.', { ...FAST, snapshotTimeoutMs: 40 });
    expect(first).toMatchObject({ status: 'failed', summary: said, offer: 'again', steps: 1 });
    expectPlainWords(first);
    expect(first.cause).toBeTruthy();
    // One look and one more, never a third: the wait is bounded.
    expect(count.looks).toBe(2);
    expect(r.engine.busy).toBe(false);
    // The step before the bad looks was done and stays written down.
    expect(written(r, first.task)).toEqual([['fill', 'done']]);

    const again = await r.engine.run('Put Ada Lovelace in as the traveller.', { ...FAST, snapshotTimeoutMs: 40, retry: 'same' });
    expect(again).toMatchObject({ status: 'done', summary: 'Ada Lovelace is the traveller.' });
  });

  it('a stop that comes after a bad look keeps Bungee from looking again', async () => {
    let failed = false;
    const { r, count } = badLooks(1, () => {
      failed = true;
      throw new DriverError('timeout', 'the app did not answer in 40 ms');
    });
    const running = r.engine.run('Put Ada Lovelace in as the traveller.', { ...FAST, snapshotTimeoutMs: 40 });
    await until(() => failed);
    // Bungee is in its short wait before the second look.
    await r.engine.stop('person');
    const res = await running;
    expect(res).toMatchObject({ status: 'stopped', stoppedBy: 'person' });
    expect(count.looks).toBe(1);
    // Nothing is asked of the desktop after the stop, however long one waits.
    await sleep(450);
    expect(count.looks).toBe(1);
    expect(r.engine.busy).toBe(false);
  });

  it('a look that fails for a reason waiting can’t cure is not made again', async () => {
    const { r, count } = badLooks(1, () => {
      throw new DriverError('permission', 'not trusted for accessibility');
    });
    const res = await r.engine.run('Put Ada Lovelace in as the traveller.', { ...FAST, snapshotTimeoutMs: 40 });
    expect(res.status).toBe('failed');
    expect(res.summary).toMatch(/does not let it see or control apps/);
    expect(count.looks).toBe(1);
  });

  it('puts back a step the app carried out but was too slow to confirm', async () => {
    const r = rig([tripApp()], [fillOrFinish], { after: 'repeat-last' });
    // What the real helper driver answers when the app takes the step but answers too late:
    // "The action may still have happened." Here it did.
    const act = r.desk.act.bind(r.desk);
    let slow = true;
    r.desk.act = async (a, o): Promise<ActionReceipt> => {
      const receipt = await act(a, o);
      if (!slow) return receipt;
      slow = false;
      return { ok: false, delivered: 'none', reason: 'timeout', detail: 'The app did not answer in time. The action may still have happened.', elapsedMs: o.timeoutMs };
    };
    const res = await r.engine.run('Put Ada Lovelace in as the traveller.', FAST);
    // The model sees the name on the screen and, rightly, says the task is done.
    expect(res.status).toBe('done');
    expect(r.desk.node(TRIP, 'traveller').value).toBe('Ada Lovelace');

    // No answer in time is not a no. The field was empty before the task, and Bungee wrote down how to
    // empty it again before it acted, so snap back reads the field for itself and puts it back.
    const back = await r.engine.snapBack();
    expect(back.steps.map((s) => s.reason)).not.toContain('It did not happen, so there is nothing to put back.');
    expect(back.steps.map((s) => s.result)).toEqual(['reversed']);
    expect(r.desk.node(TRIP, 'traveller').value).toBe('');
  });
});

describe('a step the app never confirmed, and snap back', () => {
  const TIMED_OUT = 'The app did not answer in time, so Bungee does not know whether this happened.';
  /** The app never answers the first step in time. `lands` says whether the step was carried out all the same. */
  function slowFirstStep(r: Rig, lands: boolean): void {
    const act = r.desk.act.bind(r.desk);
    let slow = true;
    r.desk.act = async (a, o): Promise<ActionReceipt> => {
      if (!slow) return act(a, o);
      slow = false;
      if (lands) await act(a, o);
      return { ok: false, delivered: 'none', reason: 'timeout', detail: 'The app did not answer in time. The action may still have happened.', elapsedMs: o.timeoutMs };
    };
  }
  const giveUp: ScriptedTurn = { actions: [{ do: 'fail', reason: 'The form did not take the name.' }] };
  const fillOnce = (req: TurnRequest): ScriptedTurn => ({ actions: [{ do: 'fill', ref: seen(req, 'Traveller'), text: 'Ada Lovelace' }] });

  it('leaves alone what the person typed in a field after a step there that never happened', async () => {
    const r = rig([tripApp()], [fillOnce, giveUp]);
    slowFirstStep(r, false);
    const res = await r.engine.run('Put Ada Lovelace in as the traveller.', FAST);
    expect(written(r, res.task)).toEqual([['fill', 'uncertain']]);
    expect(r.desk.node(TRIP, 'traveller').value).toBe('');
    // Afterwards the person writes a name of their own in that field.
    r.desk.userEdit(TRIP, 'traveller', { value: 'Grace Hopper' });

    const back = await r.engine.snapBack();
    // It is not as it was before, and it is not what Bungee would have written: it is the person's.
    expect(back.steps.map((s) => [s.step, s.result, s.reason])).toEqual([[1, 'conflict', `${TIMED_OUT} It is not as Bungee would have left it, so it was left as you have it.`]]);
    expect(r.desk.node(TRIP, 'traveller').value).toBe('Grace Hopper');
    expect(back.summary).not.toMatch(/^Everything|is back as it was/);
  });

  it('says nothing needed putting back when the step never happened and nobody touched the field', async () => {
    const r = rig([tripApp()], [fillOnce, giveUp]);
    slowFirstStep(r, false);
    await r.engine.run('Put Ada Lovelace in as the traveller.', FAST);
    const back = await r.engine.snapBack();
    expect(back.steps.map((s) => [s.step, s.result])).toEqual([[1, 'already']]);
    expect(r.desk.node(TRIP, 'traveller').value).toBe('');
  });

  it('takes back the step when it did happen, and leaves it when the person changed it after that', async () => {
    const landed = rig([tripApp()], [fillOnce, giveUp]);
    slowFirstStep(landed, true);
    await landed.engine.run('Put Ada Lovelace in as the traveller.', FAST);
    expect(landed.desk.node(TRIP, 'traveller').value).toBe('Ada Lovelace');
    expect((await landed.engine.snapBack()).steps.map((s) => s.result)).toEqual(['reversed']);
    expect(landed.desk.node(TRIP, 'traveller').value).toBe('');

    const edited = rig([tripApp()], [fillOnce, giveUp]);
    slowFirstStep(edited, true);
    await edited.engine.run('Put Ada Lovelace in as the traveller.', FAST);
    edited.desk.userEdit(TRIP, 'traveller', { value: 'Ada Lovelace, Countess' });
    expect((await edited.engine.snapBack()).steps.map((s) => s.result)).toEqual(['conflict']);
    expect(edited.desk.node(TRIP, 'traveller').value).toBe('Ada Lovelace, Countess');
  });

  it('does not say an app was put back when it cannot know whether it opened it', async () => {
    const r = rig([scenes.notesApp(), tripApp()], [{ actions: [{ do: 'switch', app: 'Practice Notes' }] }, nothingToDo]);
    // The app comes to the front, but its answer arrives too late: Bungee has nothing that says what to undo.
    slowFirstStep(r, true);
    const res = await r.engine.run('Go to my notes.', FAST);
    expect(written(r, res.task)).toEqual([['switch', 'uncertain']]);
    const back = await r.engine.snapBack();
    expect(back.steps.map((s) => [s.step, s.result])).toEqual([[1, 'may-not']]);
    expect(back.steps[0]!.reason).toBe(`${TIMED_OUT} If it did, Bungee has no record of what to close: look for yourself.`);
    expect(back.summary).toMatch(/^Nothing was put back\. 1 may not have snapped back: /);
    expect(back.summary).not.toMatch(/Put back|back as it was/);
  });

  it('lists such a step as one that may have happened, in the timeline too, and a confirmed one as done', async () => {
    const r = rig([tripApp()], [fillOnce, (req) => ({ actions: [{ do: 'check', ref: seen(req, 'Window seat'), on: true }] }), giveUp]);
    slowFirstStep(r, true);
    const res = await r.engine.run('Book Ada Lovelace a window seat.', FAST);
    expect(r.engine.timeline(res.task)!.steps.map((s) => [s.label, s.why])).toEqual([
      ['May have filled in "Traveller"', TIMED_OUT],
      ['Turned on "Window seat"', null],
    ]);
  });
});

describe('launch eve: a task always ends by itself', () => {
  it('a model that fills in the same field for ever is given up on after a few turns, and the field is filled once', async () => {
    const r = rig([tripApp()], [(req) => ({ actions: [{ do: 'fill', ref: seen(req, 'Traveller'), text: 'Ada Lovelace' }] })], { after: 'repeat-last' });
    const res = await r.engine.run('Put Ada Lovelace in as the traveller.', FAST);
    expect(res).toMatchObject({ status: 'failed', steps: 1 });
    expect(res.turns).toBeLessThanOrEqual(8);
    expect(res.summary).toMatch(/^I could not finish this\. /);
    expectPlainWords(res);
    expect(r.desk.recorded.map((x) => x.action.kind)).toEqual(['setValue']);
    // The second time it is told that this is done already, and it is not sent to the app again.
    expect(told(r.model.requests[2])).toContain('Bungee just did exactly that and it worked');
    expect(controls(r.desk)).toEqual({ ...TRIP_UNTOUCHED, 'Trip Desk: Traveller': 'Ada Lovelace' });
  });

  it('a model that turns one switch on and off for ever is given up on', async () => {
    let on = false;
    const r = rig([tripApp()], [(req) => ({ actions: [{ do: 'check', ref: seen(req, 'Window seat'), on: (on = !on) }] })], { after: 'repeat-last' });
    const res = await r.engine.run('Sort out the window seat.', FAST);
    expect(res.status).toBe('failed');
    expect(res.turns).toBeLessThanOrEqual(12);
    expect(res.summary).toMatch(/^I could not finish this\. /);
    expectPlainWords(res);
  });

  it.each([
    ['nothing at all', { text: '' }],
    ['only spaces', { text: ' \n\t ' }],
    ['an empty list of actions', { text: '{"actions":[]}' }],
    ['an action Bungee does not have', { text: '{"actions":[{"do":"dance","ref":"e1"}]}' }],
    ['an action with a part missing', { text: '{"actions":[{"do":"click"}]}' }],
    ['a reply that breaks off', { text: '{"actions":[{"do":"click","ref":"e', stop: 'length' }],
    ['a web page in place of a reply', { text: '<html><body>502 Bad Gateway</body></html>' }],
  ] as const)('a model that only ever sends %s is given up on after the turns it is allowed, and nothing is touched', async (_what, turn) => {
    const r = rig([tripApp()], [turn], { after: 'repeat-last' });
    const res = await r.engine.run('Add this trip.', { ...FAST, maxEmptyTurns: 2 });
    expect(res).toMatchObject({ status: 'failed', turns: 2, steps: 0, summary: 'The model did not answer with actions Bungee could use.' });
    expect(told(r.model.requests[1])).toContain('Reply with JSON actions only');
    expect(r.desk.recorded).toHaveLength(0);
    expect(controls(r.desk)).toEqual(TRIP_UNTOUCHED);
  });

  it('a model that scrolls a page that does not move is told so, then given up on', async () => {
    const r = rig([tripApp()], [{ actions: [{ do: 'scroll', direction: 'down' }] }], { after: 'repeat-last' });
    const res = await r.engine.run('Find the last row.', FAST);
    expect(res).toMatchObject({ status: 'failed', summary: 'I could not finish this. Scrolling down did nothing, and I found no other way.' });
    expect(res.turns).toBeLessThanOrEqual(6);
    expect(res.tried).toEqual([{ what: 'Scrolling down', why: 'Nothing changed.' }]);
    expect(told(r.model.requests[1])).toContain('The screen below is the same as before your last step (scroll down)');
    expect(r.desk.recorded.filter((x) => x.action.kind === 'scroll')).toHaveLength(2);
  });

  it('a model that scrolls a feed with no end is stopped at the step limit', async () => {
    let page = 0;
    const feed: FakeAppSpec = {
      appId: 'test.launch.feed',
      name: 'Endless Feed',
      windows: [{ id: 'feed', title: 'Feed', root: [{ role: 'text', name: 'Post 1' }, { role: 'text', name: 'Post 2' }, { role: 'text', name: 'Post 3' }] }],
      behaviours: {
        // Every scroll draws three posts nobody has seen yet.
        'scroll:down': ({ window }) => {
          page += 1;
          window.root.children.forEach((row, i) => void (row.name = `Post ${page * 3 + i + 1}`));
        },
      },
    };
    const r = rig([feed], [{ actions: [{ do: 'scroll', direction: 'down' }] }], { after: 'repeat-last' });
    const res = await r.engine.run('Find the last post.', { ...FAST, maxSteps: 6 });
    expect(res).toMatchObject({ status: 'limit', steps: 6, summary: 'Stopped after 6 steps, the most one task may take.' });
    expect(r.desk.recorded).toHaveLength(6);
    expect(page).toBe(6);
  });

  it('a model that only ever asks for a picture it can not have is stopped at the turn limit', async () => {
    const r = rig([tripApp()], [{ actions: [{ do: 'look' }] }], { after: 'repeat-last' });
    const res = await r.engine.run('What is on the screen?', { ...FAST, maxTurns: 5 });
    expect(res).toMatchObject({ status: 'limit', turns: 5, steps: 0, summary: 'Stopped after asking the model 5 times, the most one task may.' });
    expect(told(r.model.requests[1])).toContain('Bungee can not show a picture of this window here');
    expect(r.desk.recorded).toHaveLength(0);
  });
});

describe('launch eve: Drive mode, with the person at the mouse and keyboard', () => {
  /** A model that does whatever the screen shows is still missing, then says so. */
  const whatIsLeft: ScriptStep = (req) => {
    const screen = screenOf(req);
    const actions: ModelAction[] = [];
    if (!/"Traveller" value="Ada Lovelace"/.test(screen)) actions.push({ do: 'fill', ref: seen(req, 'Traveller'), text: 'Ada Lovelace' });
    if (!/"Window seat" on/.test(screen)) actions.push({ do: 'check', ref: seen(req, 'Window seat'), on: true });
    if (!/"Meal" value="Vegan"/.test(screen)) actions.push({ do: 'select', ref: seen(req, 'Meal'), option: 'Vegan' });
    if (actions.length) return { actions, chunkSize: 8, chunkDelayMs: 2 };
    return { actions: [{ do: 'done', summary: 'Ada has a window seat and a vegan meal.', evidence: [seen(req, 'Traveller'), seen(req, 'Window seat'), seen(req, 'Meal')] }] };
  };

  it('a click by the person in the middle of a reply holds the rest of it back, and the job is finished once they stop, every step once', async () => {
    const r = rig([tripApp()], [whatIsLeft], { after: 'repeat-last' });
    // The person clicks just as the first step lands.
    const act = r.desk.act.bind(r.desk);
    let clicked = false;
    r.desk.act = async (a, o) => {
      const receipt = await act(a, o);
      if (!clicked) r.desk.simulateUserInput({ kind: 'mouse-button' });
      clicked = true;
      return receipt;
    };
    const running = r.engine.run('Give Ada Lovelace a window seat and a vegan meal.', { ...FAST, mode: 'drive', carryOn: { moveMs: 60, pressMs: 60 } });
    await until(() => r.events.some((e) => e.type === 'state' && e.state === 'paused'));
    // While their hand is on the mouse, the two steps left in that reply are not sent.
    expect(r.desk.recorded.map((x) => x.action.kind)).toEqual(['setValue']);
    expect(r.desk.releaseCount).toBeGreaterThan(0);
    expect(r.engine.busy).toBe(true);

    const res = await running; // nobody says "continue"
    expect(res).toMatchObject({ status: 'done', steps: 3 });
    expect(r.desk.recorded.map((x) => [x.action.kind, x.mode])).toEqual([['setValue', 'drive'], ['setChecked', 'drive'], ['select', 'drive']]);
    expect(controls(r.desk)).toEqual({ ...TRIP_UNTOUCHED, 'Trip Desk: Traveller': 'Ada Lovelace', 'Trip Desk: Window seat': true, 'Trip Desk: Meal': 'Vegan' });
    expect(told(r.model.requests[1])).toContain('your last action may not have happened');
    expect(r.store.read().some((x) => x.type === 'timing' && x.what === 'pause-press')).toBe(true);
  });

  it.each([
    { hands: 'a key press', input: { kind: 'key', key: 'a' }, by: 'person' },
    { hands: 'a nudge of the mouse', input: { kind: 'mouse-move' }, by: 'person' },
    { hands: 'a key press', input: { kind: 'key', key: 'a' }, by: 'escape' },
  ] as const)('a task held by $hands and then stopped ($by) ends at once, and does not wake up later', async ({ input, by }) => {
    const r = rig([tripApp()], [(req) => ({ ...fillOrFinish(req), delayMs: 60 }), nothingToDo]);
    const running = r.engine.run('Put Ada Lovelace in as the traveller.', { ...FAST, mode: 'drive', carryOn: { moveMs: 400, pressMs: 400 } });
    await until(() => r.model.requests.length === 1);
    r.desk.simulateUserInput(input);
    await until(() => r.events.some((e) => e.type === 'state' && e.state === 'paused'));
    // Long enough for the reply to have come. A key throws the turn away, since the screen may have changed;
    // a mouse that only moved lets the reply come, and its step waits for the hand to be off.
    await sleep(120);
    expect(r.model.aborted).toBe(input.kind === 'key' ? 1 : 0);
    expect(r.events.some((e) => e.type === 'model-text')).toBe(input.kind === 'mouse-move');
    expect(r.desk.recorded).toHaveLength(0);

    const t0 = performance.now();
    if (by === 'person') await r.engine.stop('person');
    else {
      r.engine.onUserInput({ kind: 'key', key: 'escape', at: 1000 });
      r.engine.onUserInput({ kind: 'key', key: 'escape', at: 1100 });
    }
    const res = await running;
    expect(performance.now() - t0).toBeLessThan(250);
    await expectStopped(r, res, by);
    expect(res.summary).toBe('Stopped. Nothing was done.');

    // The wait to carry on ended with the task.
    await sleep(450);
    expect(r.desk.recorded).toHaveLength(0);
    expect(r.model.requests).toHaveLength(1);
    expect(r.engine.busy).toBe(false);
    expect(controls(r.desk)).toEqual(TRIP_UNTOUCHED);
    expect((await r.engine.run('Is the form empty?', FAST)).status).toBe('done');
  });
});
