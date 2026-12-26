// What the owner's own tests of 26 December showed: a page that had not opened yet, a control whose
// price loaded, a map nobody looked at, the same steps over and over, and a name heard wrong twice.
import { describe, expect, it } from 'vitest';
import { FakeDesktop, type FakeAppSpec, type FakeBehaviour, type FakeNodeSpec, type Snapshot, type SnapshotElement } from '@bungee/driver';
import { ScriptedModel, type ScriptStep } from '../../providers/src/scripted';
import { Engine, nameGrew, type TaskOptions } from '../src/engine/engine';
import { FLAGS, onlyFlags, resolveFlags } from '../src/engine/flags';
import { Journal, MemoryJournalStore } from '../src/engine/journal';
import { beforeBlock, instructionsFor, spokenBlock } from '../src/engine/prompt';
import { decideFrame, DEFAULT_SIGHT, frameNote, undescribed } from '../src/engine/sight';
import { validateAction } from '../src/actions/schema';
import type { TurnRequest } from '../src/model/types';

const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };
const told = (req: TurnRequest | undefined): string => (req ? req.messages.flatMap((m) => m.content.map((c) => ('text' in c ? c.text : ''))).join('\n') : '');
const pictures = (req: TurnRequest | undefined): number => (req ? req.messages.flatMap((m) => m.content).filter((c) => c.type === 'image').length : 0);

/** What the last message of a turn told the model: the notes and the screen. */
const latest = (req: TurnRequest): string => told({ ...req, messages: req.messages.slice(-1) });
/** Presses the control of that name on the screen the model was just shown. */
const click = (name: string): ScriptStep => (req) => ({ actions: [{ do: 'click', ref: new RegExp(`(e\\d+) \\w+ "${name}`).exec(latest(req))?.[1] ?? 'e0' }] });
const done: ScriptStep = (req) => ({ actions: [{ do: 'done', summary: 'It is there.', evidence: [/(e\d+) /.exec(latest(req))?.[1] ?? 'e1'] }] });

function rig(app: FakeAppSpec, turns: ScriptStep[], vision = false, answer: (name: string) => 'yes' | 'no' = () => 'yes') {
  const desk = new FakeDesktop({ apps: [app] });
  const model = new ScriptedModel({ turns, after: 'repeat-last', capabilities: { vision } });
  const engine = new Engine({ driver: desk, model, journal: new Journal(new MemoryJournalStore()), approver: { request: (q) => Promise.resolve(answer(q.target?.name ?? '')) }, os: 'mac' });
  return { desk, model, engine };
}

const APP = 'org.example.reader';
const page = (title: string, children: FakeNodeSpec[], behaviours: Record<string, FakeBehaviour> = {}): FakeAppSpec => ({ appId: APP, name: 'Reader', windows: [{ title, root: [{ role: 'webarea', name: title, children }] }], behaviours });

describe('page-opens: a pressed link is judged by the page, not by the press', () => {
  it('waits for a page that takes a moment, and tells the model which one is open', async () => {
    const r = rig(page('Front page', [{ role: 'link', name: 'Two lighthouses', onPress: 'later' }], { later: ({ window }) => void setTimeout(() => { window.title = 'Two lighthouses'; }, 420) }), [click('Two lighthouses'), done]);
    const out = await r.engine.run('open the story about lighthouses', FAST);
    expect(out.status).toBe('done');
    expect(latest(r.model.requests[1]!)).toContain('The page that is open now is "Two lighthouses"');
  });

  it('does not let "done" stand while no other page has opened, and says to wait and not to search', async () => {
    const r = rig(page('Front page', [{ role: 'link', name: 'Two lighthouses', onPress: 'nothing' }, { role: 'searchfield', name: 'Search' }], { nothing: () => undefined }), [click('Two lighthouses'), done]);
    await r.engine.run('open the story about lighthouses', FAST);
    const second = latest(r.model.requests[1]!);
    expect(second).toContain('no other page has opened yet');
    expect(second).toContain('Do not search for it');
    expect(r.model.requests.length).toBeGreaterThan(2);
  }, 15_000);

  it('does not wait for a link that answers on the page it is on', async () => {
    const r = rig(page('Front page', [{ role: 'link', name: 'Show more', onPress: 'more' }], { more: ({ node }) => { node.name = 'Show less'; } }), [click('Show more'), done]);
    const from = Date.now();
    await r.engine.run('show more', FAST);
    expect(Date.now() - from).toBeLessThan(1500);
  });
});

describe('name-grew: a control whose price loaded is the same control', () => {
  it('knows a filled-in ending from another control', () => {
    expect(nameGrew('Tuesday, January 5, 2027 ????', 'Tuesday, January 5, 2027 , 1549 US dollars')).toBe(true);
    expect(nameGrew('Notifications', 'Notifications (3)')).toBe(true);
    expect(nameGrew('Tuesday, January 5, 2027', 'Tuesday, January 6, 2027')).toBe(false);
    expect(nameGrew('Delete this message', 'Delete this message for everyone')).toBe(false);
    expect(nameGrew('Tuesday, January 5, 2027 , 1549 US dollars', 'Tuesday, January 6, 2027 , 1549 US dollars')).toBe(false);
    expect(nameGrew('Delete', 'Delete all 14')).toBe(false);
    expect(nameGrew('Archive Bruno Keller', 'Archive Bruno Kellerman')).toBe(false);
  });

  const DAY = 'Tuesday, 5 January 2027 …';
  const calendar = (answer?: (name: string) => 'yes' | 'no') => rig(page('Dates', [
    { id: 'day', role: 'button', name: DAY, bounds: { x: 40, y: 40, width: 60, height: 40 }, onPress: 'pick' },
    { id: 'state', role: 'text', name: 'Nothing chosen' },
  ], { pick: ({ desk }) => { desk.node(APP, 'state').name = 'Chosen'; } }), [click('Tuesday, 5 January 2027'), done], false, answer);
  /** The name changes between the look and the press. */
  const run = async (now: string, r = calendar()) => {
    const act = r.desk.act.bind(r.desk);
    let first = true;
    r.desk.act = (a, o) => {
      if (first) r.desk.node(APP, 'day').name = now;
      first = false;
      return act(a, o);
    };
    await r.engine.run('choose the fifth of January', FAST);
    return { chosen: r.desk.node(APP, 'state').name, turns: r.model.requests.length };
  };
  it('presses it at once, without another turn', async () => {
    expect(await run('Tuesday, 5 January 2027, 1549 dollars')).toEqual({ chosen: 'Chosen', turns: 2 });
  });
  it('leaves it alone when it became another control', async () => {
    expect((await run('Wednesday, 6 January 2027, 1549 dollars')).chosen).toBe('Nothing chosen');
  });
  it('judges it again under its new name, and a no is a no', async () => {
    const asked: string[] = [];
    const r = calendar((name) => { asked.push(name); return 'no'; });
    const out = await run('Tuesday, 5 January 2027: Pay 1549 dollars', r);
    expect(asked[0]).toBe('Tuesday, 5 January 2027: Pay 1549 dollars');
    expect(out.chosen).toBe('Nothing chosen');
  });
});

describe('see-surfaces and ask-to-look: a map, a board or a game is looked at', () => {
  const el = (ref: string, role: string, name: string, b: [number, number, number, number], extra: Partial<SnapshotElement> = {}): SnapshotElement => ({ ref, role, name, enabled: true, focused: false, depth: 2, bounds: { x: b[0], y: b[1], width: b[2], height: b[3] }, ...extra } as SnapshotElement);
  const snap = (elements: SnapshotElement[]): Snapshot => ({ id: 's', app: null, window: { id: 'w', title: 'Where is this?', bounds: { x: 0, y: 0, width: 1200, height: 800 } }, elements, truncated: false } as unknown as Snapshot);
  const chrome = ['Back', 'Reload', 'Settings', 'Menu'].map((n, i) => el(`b${i}`, 'button', n, [i * 40, 4, 30, 30]));

  it('finds a map that is only a named group with a few buttons on it', () => {
    const s = snap([...chrome, el('m', 'group', 'Map', [0, 60, 1200, 740]), el('g', 'button', 'Guess', [900, 700, 200, 40]), el('z', 'button', 'Zoom in', [1150, 650, 40, 40])]);
    expect(undescribed(s)?.ref).toBe('m');
    const i = { snap: s, options: DEFAULT_SIGHT, modelSees: true, canCapture: true, hidden: false };
    expect(decideFrame({ ...i, surfaces: true })).toEqual({ send: true, why: 'a large part of the window is not described' });
    expect(decideFrame(i).send).toBe(false);
    expect(frameNote({ region: { x: 0, y: 0, width: 1200, height: 800 }, width: 1200, height: 800 }, 'frame-pixels', 'Map')).toMatch(/give x and y of that very place/);
  });

  it('leaves an ordinary page alone, whose group is full of text and controls', () => {
    const rows = Array.from({ length: 30 }, (_, i) => el(`r${i}`, 'text', `Line ${i}`, [20, 70 + i * 24, 1100, 20]));
    expect(undescribed(snap([...chrome, el('m', 'group', 'Article', [0, 60, 1200, 740]), ...rows]))).toBeNull();
    const few = Array.from({ length: 6 }, (_, i) => el(`p${i}`, 'text', `A paragraph ${i}`, [20, 70 + i * 110, 1150, 100]));
    expect(undescribed(snap([...chrome, el('m', 'group', 'Article', [0, 60, 1200, 740]), ...few]))).toBeNull();
    expect(undescribed(snap([...chrome, el('m', 'group', 'Sidebar', [0, 60, 200, 740])]))).toBeNull();
  });

  it('gives the model a picture when it asks for one, once', async () => {
    const app = page('Notes', ['One', 'Two', 'Three', 'Four'].map((name) => ({ role: 'button', name })));
    const r = rig(app, [{ actions: [{ do: 'look' }] }, { actions: [{ do: 'look' }] }, { actions: [{ do: 'done', summary: 'Seen.' }] }], true);
    await r.engine.run('what is on this page?', FAST);
    expect(r.model.requests.slice(0, 3).map(pictures)).toEqual([0, 1, expect.any(Number)]);
    expect(told(r.model.requests[2])).toContain('attached to that screen already');
  });

  it('says so when it can not show one', async () => {
    const r = rig(page('Notes', [{ role: 'button', name: 'One' }]), [{ actions: [{ do: 'look' }] }, { actions: [{ do: 'done', summary: 'Seen.' }] }]);
    await r.engine.run('what is on this page?', FAST);
    expect(told(r.model.requests[1])).toContain('can not show a picture');
  });

  it('reads the words small models use for it, and teaches it only when it is on', () => {
    for (const w of ['look', 'screenshot', 'see']) expect(validateAction({ do: w })).toMatchObject({ ok: true, action: { do: 'look' } });
    expect(instructionsFor(resolveFlags())).toContain('{"do":"look"}');
    expect(instructionsFor(onlyFlags([]))).not.toContain('{"do":"look"}');
  });
});

describe('going-round: steps that lead nowhere are called that', () => {
  it('tells the model after five turns without anything new, and not while things change', async () => {
    const hide = (on: boolean): FakeBehaviour => ({ desk }) => { for (const id of ['t', 'd']) desk.node(APP, id).hidden = on; };
    const app = page('Round 1', [{ role: 'button', name: 'Guess', onPress: 'toast' }, { id: 't', role: 'text', name: 'Place a pin first', hidden: true }, { id: 'd', role: 'button', name: 'Dismiss', hidden: true, onPress: 'away' }], { toast: hide(false), away: hide(true) });
    const r = rig(app, Array.from({ length: 9 }, (_, i) => click(i % 2 ? 'Dismiss' : 'Guess')));
    await r.engine.run('find this place', { ...FAST, maxTurns: 9 });
    const said = r.model.requests.map((q) => latest(q).includes('these steps lead nowhere'));
    expect(said.indexOf(true)).toBe(6);
    expect(said.filter(Boolean)).toHaveLength(1);
  });
});

describe('heard-wrong: a correction is taken as one', () => {
  it('says that the last reading was wrong, and that the first word may belong to the name', () => {
    const b = { asked: 'go to open harbour', summary: 'Harbour is open.', answers: false };
    expect(beforeBlock(b, true)).toMatch(/your last reading of that name was wrong. Do not give it again/);
    expect(beforeBlock(b)).not.toMatch(/last reading/);
    expect(spokenBlock([], [], true)).toMatch(/a first word such as open, go, play or my may belong to it/);
    expect(spokenBlock([])).not.toMatch(/first word such as open/);
  });
});

it('every rule of this round is on for everyone', () => {
  const three = Object.entries(FLAGS).filter(([, f]) => f.since === 'Round 3');
  expect(three.map(([k]) => k).sort()).toEqual(['ask-to-look', 'going-round', 'heard-wrong', 'name-grew', 'page-opens', 'see-surfaces']);
  expect(three.every(([, f]) => f.on)).toBe(true);
});
