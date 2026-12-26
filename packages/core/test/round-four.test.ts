// A map game in the owner's own browser, 26 December: a street photo called "Map" beside the map
// itself, adverts that loaded late, and a guess pressed before anyone looked where the pin went.
import { describe, expect, it } from 'vitest';
import { FakeDesktop, type FakeAppSpec, type FakeNodeSpec, type Snapshot, type SnapshotElement } from '@bungee/driver';
import { ScriptedModel, type ScriptStep } from '../../providers/src/scripted';
import { Engine, type TaskOptions } from '../src/engine/engine';
import { onlyFlags } from '../src/engine/flags';
import { Journal, MemoryJournalStore } from '../src/engine/journal';
import { surfaceAt, surfaces, surfacesNote, undescribed } from '../src/engine/sight';
import { resolveTarget } from '../src/engine/targeting';
import type { TurnRequest } from '../src/model/types';

const WIN = { x: 40, y: 30, width: 1280, height: 900 };
let n = 0;
const el = (role: SnapshotElement['role'], name: string, x: number, y: number, width: number, height: number, o: Partial<SnapshotElement> = {}): SnapshotElement => ({ ref: `e${++n}`, role, name, enabled: true, focused: false, secure: false, actions: [], depth: 4, bounds: { x, y, width, height }, ...(name ? {} : { unnamed: true }), ...o });

/** The page as the browser announced it, with or without the strip of adverts at the bottom. */
function mapGame(adverts = 0): Snapshot {
  n = 0;
  const web = el('webarea', 'A free map game', 40, 154, 1280, 776, { depth: 2 });
  const photo = el('group', 'Map', 40, 154, 1280, 776, { parent: web.ref });
  const street = el('group', 'Street photo', 40, 154, 1280, 776, { depth: 5, parent: photo.ref });
  const mini = el('group', 'Canvas', 997, 651, 256, 150, { depth: 3, parent: web.ref });
  const rest = [
    el('image', 'Logo', 63, 174, 165, 35), el('button', 'Settings', 1141, 172, 55, 40), el('button', 'Menu', 1203, 172, 102, 40), el('button', 'Go North', 634, 708, 142, 39), el('button', 'Go South', 576, 750, 148, 43),
    el('button', 'Zoom in', 1269, 828, 40, 40), el('button', 'Zoom out', 1269, 869, 40, 40), el('button', 'Keyboard shortcuts', 1022, 920, 88, 13), el('link', 'Report a problem', 1240, 921, 77, 12),
    el('button', 'Layers', 1007, 661, 35, 35, { parent: mini.ref }), el('text', 'Map data', 1096, 788, 110, 12), el('text', 'Singleplayer', 1012, 816, 94, 27), el('button', 'Return', 61, 875, 115, 40), el('button', 'Guess', 1005, 875, 240, 40),
  ].map((e) => ({ ...e, parent: e.parent ?? web.ref }));
  const strip = Array.from({ length: adverts }, (_, i) => el('text', `Save on tools ${i}`, 523 + (i % 6) * 50, 878 + Math.floor(i / 6) * 6, 48, 6, { depth: 9, parent: web.ref }));
  return { id: 's1', takenAt: 0, app: { appId: 'org.example.browser', name: 'Browser', pid: 1, frontmost: true, isOwn: false }, window: { id: 'w1', app: { appId: 'org.example.browser', name: 'Browser', pid: 1, frontmost: true, isOwn: false }, title: 'A free map game', bounds: WIN, focused: true, minimized: false }, elements: [web, photo, street, mini, ...rest, ...strip], truncated: false, secureFocus: false, elapsedMs: 1 };
}

describe('surface-spread: adverts at the bottom do not describe the picture above them', () => {
  it('still sees a large undescribed part after 30 adverts have loaded', () => {
    expect(undescribed(mapGame(0))).not.toBeNull();
    expect(undescribed(mapGame(30))).toBeNull(); // what it did, and why it went blind
    expect(undescribed(mapGame(30), true)?.name).toBe('A free map game');
  });
  it('knows a page of text and controls for a layout', () => {
    const s = mapGame(0);
    const rows = Array.from({ length: 40 }, (_, i) => el(i % 3 ? 'text' : 'link', `Row ${i}`, 60 + (i % 4) * 310, 180 + Math.floor(i / 4) * 72, 220, 18, { parent: 'e1' }));
    expect(undescribed({ ...s, elements: [s.elements[0]!, ...rows] }, true)).toBeNull();
  });
});

describe('press-in-picture: a place in a picture is that place', () => {
  const at = (x: number, y: number, name: string) => ({ do: 'click' as const, x, y, name });
  it('tells the small map from the photo that is called Map', () => {
    const s = mapGame(30);
    expect(surfaces(s, { spread: true, share: 0.015 }).map((e) => e.name)).toEqual(expect.arrayContaining(['Map', 'Street photo', 'Canvas']));
    expect(surfaceAt(s, { x: 1130, y: 730 })?.name).toBe('Canvas');
    const note = surfacesNote(s, { region: WIN, width: 1280, height: 900 }, 'frame-pixels');
    expect(note).toMatch(/"Canvas" \(e4\): x 957 to 1213, y 621 to 771/);
    expect(note).toContain('A name can mislead');
  });
  it('presses the very spot, whatever the list calls the picture', () => {
    const s = mapGame(0);
    for (const name of ['Egypt', 'Map', 'Canvas']) expect(resolveTarget(at(1130, 730, name), s, null, { insists: false }), name).toMatchObject({ ok: true, target: null, point: { x: 1130, y: 730 }, element: { name: 'Canvas' } });
    // What it did before: the middle of the photo.
    expect(resolveTarget(at(1130, 730, 'Map'), s)).toMatchObject({ point: { x: 680, y: 542 } });
  });
  it('a button on the picture is still that button, and a wrong name for it is still refused', () => {
    const s = mapGame(0);
    expect(resolveTarget(at(1288, 846, 'Zoom in'), s, null, { insists: false })).toMatchObject({ ok: true, element: { name: 'Zoom in' }, target: { ref: 'e10' } });
    const wrong = resolveTarget(at(1125, 895, 'Egypt'), s, null, { insists: true });
    expect(wrong).toMatchObject({ ok: false, problem: 'no-match' });
    expect(wrong.ok ? '' : wrong.message).toMatch(/button "Guess" \(e\d+\)/);
  });
  it('one of several choices inside one big button is pressed where it is', () => {
    const s = mapGame(0);
    const big = el('button', 'Welcome! Start tutorial No, skip to menu', 40, 154, 1280, 776, { ref: 'e99', depth: 3 });
    expect(resolveTarget(at(640, 527, 'No, skip to menu'), { ...s, elements: [s.elements[0]!, big] }, null, { insists: false })).toMatchObject({ ok: true, target: null, point: { x: 640, y: 527 }, element: { ref: 'e99' } });
  });
  it('something the list knows nothing about is refused once, and then left to the gate, which asks', () => {
    const s = mapGame(0);
    const bare = { ...s, elements: [s.elements[0]!, ...Array.from({ length: 30 }, (_, i) => el('text', `Row ${i}`, 60 + (i % 3) * 400, 180 + Math.floor(i / 3) * 70, 200, 18))] };
    expect(resolveTarget(at(330, 240, 'Close'), bare, null, { insists: false })).toMatchObject({ ok: false });
    expect(resolveTarget(at(330, 240, 'Close'), bare, null, { insists: true })).toMatchObject({ ok: true, element: null, target: null });
  });
});

describe('in a task', () => {
  const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 }, mode: 'drive' };
  const latest = (r: TurnRequest): string => r.messages.at(-1)!.content.map((c) => ('text' in c ? c.text : '')).join('\n');
  const pictures = (r: TurnRequest): number => r.messages.flatMap((m) => m.content).filter((c) => c.type === 'image').length;
  const ref = (r: TurnRequest, name: string): string => new RegExp(`(e\\d+) \\w+ "${name}`).exec(latest(r))?.[1] ?? 'e0';
  const page: FakeNodeSpec[] = [
    { role: 'webarea', name: 'Map game', bounds: { x: 0, y: 40, width: 800, height: 560 }, children: [
      { role: 'group', name: 'Map', bounds: { x: 0, y: 40, width: 800, height: 560 } },
      { role: 'group', name: 'Canvas', bounds: { x: 600, y: 400, width: 160, height: 100 } },
      { role: 'button', name: 'Menu', bounds: { x: 700, y: 50, width: 80, height: 30 } },
      { role: 'button', name: 'Return', bounds: { x: 10, y: 540, width: 80, height: 30 } },
      { role: 'button', name: 'Guess', bounds: { x: 600, y: 540, width: 160, height: 30 }, onPress: 'guess' },
    ] },
  ];
  function rig(turns: ScriptStep[], flags?: TaskOptions['flags']) {
    const app: FakeAppSpec = { appId: 'org.example.reader', name: 'Reader', windows: [{ title: 'Map game', bounds: { x: 0, y: 0, width: 800, height: 600 }, root: page }], behaviours: { guess: () => undefined } };
    const desk = new FakeDesktop({ apps: [app] });
    const model = new ScriptedModel({ turns, after: 'repeat-last', capabilities: { vision: true } });
    const engine = new Engine({ driver: desk, model, journal: new Journal(new MemoryJournalStore()), approver: { request: () => Promise.resolve('yes') }, os: 'mac' });
    return { desk, model, run: () => engine.run('where is this on the map? make the guess', { ...FAST, ...(flags ? { flags } : {}) }) };
  }
  const batch: ScriptStep = (r) => ({ actions: [{ do: 'click', x: 700, y: 450, name: 'Egypt' }, { do: 'click', ref: ref(r, 'Guess'), name: 'Guess' }] });
  const stop: ScriptStep = { actions: [{ do: 'fail', reason: 'enough' }] };

  it('looks at where the pin went before the button that submits it', async () => {
    const r = rig([batch, stop]);
    await r.run();
    const clicks = r.desk.recorded.filter((a) => a.action.kind === 'click' || a.action.kind === 'press');
    expect(clicks).toHaveLength(1);
    expect(clicks[0]!.action).toMatchObject({ kind: 'click', appId: 'org.example.reader' });
    expect(clicks[0]!.action).not.toHaveProperty('target');
    expect(latest(r.model.requests[1]!)).toContain('That was a press on a place in a picture');
    expect(latest(r.model.requests[1]!)).not.toContain('Nothing seemed to change');
    expect(pictures(r.model.requests[1]!)).toBe(1);
  });
  it('does not press the middle of the photo when the model gives its reference', async () => {
    const r = rig([(q) => ({ actions: [{ do: 'click', ref: ref(q, 'Map'), name: 'Map' }] }), stop]);
    await r.run();
    expect(r.desk.recorded.filter((a) => a.action.kind === 'click' || a.action.kind === 'press')).toHaveLength(0);
    expect(latest(r.model.requests[1]!)).toContain('its reference presses the middle of it');
  });
  it('says near enough after a few presses in the same picture', async () => {
    const pin = (x: number): ScriptStep => ({ actions: [{ do: 'click', x, y: 450, name: 'Egypt' }] });
    const r = rig([pin(690), pin(695), pin(700), stop]);
    await r.run();
    expect(latest(r.model.requests[3]!)).toContain('small corrections do not get closer');
  });
  it('is off without its flag', async () => {
    const r = rig([batch, stop], onlyFlags(['see-surfaces']));
    await r.run();
    expect(latest(r.model.requests[1]!)).not.toContain('a place in a picture');
  });
});

describe('a short command in a window that has only just opened', () => {
  it('waits for the controls to be listed instead of going to the model', async () => {
    const desk = new FakeDesktop({ apps: [{ appId: 'org.example.reader', name: 'Reader', windows: [{ title: 'Practice', root: ['Saffron', 'Basil', 'Cedar', 'Iris'].map((name) => ({ role: 'button' as const, name })) }] }] });
    const real = desk.snapshot.bind(desk);
    let looks = 0;
    desk.snapshot = async (o) => { const s = await real(o); return ++looks <= 2 ? { ...s, elements: [] } : s; };
    const engine = new Engine({ driver: desk, model: new ScriptedModel({ turns: [] }), journal: new Journal(new MemoryJournalStore()), approver: { request: () => Promise.resolve('no') }, os: 'mac' });
    expect(await engine.instantFits([{ kind: 'clickByName', name: 'Saffron' }], FAST_LOOK)).toBe(true);
    // A name that is not on a window with plenty listed is known at once.
    looks = 10;
    const from = Date.now();
    expect(await engine.instantFits([{ kind: 'clickByName', name: 'Pepper' }], FAST_LOOK)).toBe(false);
    expect(Date.now() - from).toBeLessThan(200);
  });
});
const FAST_LOOK: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };
