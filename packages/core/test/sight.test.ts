import { describe, expect, it } from 'vitest';
import { FakeDesktop, scenes, type FakeAppSpec, type ModelCoordinateSpace, type Snapshot } from '@bungee/driver';
import { ScriptedModel, type ScriptStep } from '../../providers/src/scripted';
import { Engine, type ApprovalAnswer, type Approver, type EngineEvent, type TaskOptions } from '../src/engine/engine';
import { Journal, MemoryJournalStore } from '../src/engine/journal';
import { decideFrame, DEFAULT_SIGHT, thinReason, type SightInput } from '../src/engine/sight';
import { pointSpaceFor, type TurnRequest } from '../src/model/types';

const yes: Approver = { request: async (): Promise<ApprovalAnswer> => 'yes' };

/** A window that is mostly a drawing surface, with one named button. */
function sketchApp(): FakeAppSpec {
  return {
    appId: 'com.example.sketch',
    name: 'Sketch Pad',
    windows: [
      {
        id: 'sketch-main',
        title: 'Sketch',
        bounds: { x: 100, y: 50, width: 800, height: 600 },
        root: [
          { id: 'canvas', role: 'canvas', bounds: { x: 100, y: 90, width: 800, height: 560 } },
          { id: 'clear', role: 'button', name: 'Clear', bounds: { x: 110, y: 55, width: 60, height: 30 } },
        ],
      },
    ],
  };
}

interface Run {
  model: ScriptedModel;
  events: EngineEvent[];
  desk: FakeDesktop;
  engine: Engine;
}

function setup(apps: FakeAppSpec[], turns: ScriptStep[], o: { vision?: boolean; screenshots?: boolean; points?: ModelCoordinateSpace } = {}): Run {
  const desk = new FakeDesktop({ apps, capabilities: { screenshots: o.screenshots ?? true } });
  const model = new ScriptedModel({ turns, capabilities: { vision: o.vision ?? true }, ...(o.points ? { info: { points: o.points } } : {}) });
  const events: EngineEvent[] = [];
  const engine = new Engine({ driver: desk, model, journal: new Journal(new MemoryJournalStore()), approver: yes, os: 'mac', onEvent: (e) => events.push(e) });
  return { model, events, desk, engine };
}

function images(req: TurnRequest | undefined): { width: number; height: number; png: Uint8Array }[] {
  return (req?.messages ?? []).flatMap((m) => m.content.flatMap((c) => (c.type === 'image' ? [c] : [])));
}

function told(req: TurnRequest | undefined): string {
  return (req?.messages ?? []).flatMap((m) => m.content.map((c) => (c.type === 'text' ? c.text : ''))).join('\n');
}

const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };
const DONE: ScriptStep = { actions: [{ do: 'done', summary: 'Looked.', evidence: [] }] };

async function snapOf(apps: FakeAppSpec[]): Promise<Snapshot> {
  return new FakeDesktop({ apps }).snapshot({ maxElements: 500, timeoutMs: 1000 });
}

describe('sight: when the element list is too thin', () => {
  it('calls a rich form enough and a drawing surface thin', async () => {
    expect(thinReason(await snapOf([scenes.signUpApp()]))).toBeNull();
    expect(thinReason(await snapOf([sketchApp()]))).toMatch(/few named controls|canvas/);
  });

  it('calls a window full of unnamed controls thin', async () => {
    const unnamed: FakeAppSpec = {
      appId: 'com.example.icons',
      name: 'Icons',
      windows: [{ id: 'w', title: 'Toolbar', root: [{ role: 'button', name: 'Open' }, { role: 'button', name: 'Save' }, { role: 'button', name: 'Print' }, ...Array.from({ length: 5 }, () => ({ role: 'button' as const }))] }],
    };
    expect(thinReason(await snapOf([unnamed]))).toBe('most controls in the window have no name');
  });

  it('calls an empty window thin', async () => {
    const empty: FakeAppSpec = { appId: 'com.example.empty', name: 'Empty', windows: [{ id: 'w', title: 'Nothing', root: [] }] };
    expect(thinReason(await snapOf([empty]))).toMatch(/could not read any elements/);
  });
});

describe('sight: whether a picture may leave', () => {
  const base = async (over: Partial<SightInput> = {}, snapOver: Partial<Snapshot> = {}): Promise<{ send: boolean; why: string }> => {
    const snap = { ...(await snapOf([sketchApp()])), ...snapOver };
    return decideFrame({ snap, options: DEFAULT_SIGHT, modelSees: true, canCapture: true, hidden: false, ...over });
  };

  it('sends one for a thin window when everything allows it', async () => {
    expect((await base()).send).toBe(true);
  });

  it('holds it back for every reason in the privacy rules', async () => {
    expect(await base({ options: { ...DEFAULT_SIGHT, policy: 'never' } })).toMatchObject({ send: false, why: 'screenshots are turned off' });
    expect(await base({ modelSees: false })).toMatchObject({ send: false, why: 'the model reads text only' });
    expect(await base({ canCapture: false })).toMatchObject({ send: false });
    expect(await base({ hidden: true })).toMatchObject({ send: false });
    expect(await base({}, { secureFocus: true })).toMatchObject({ send: false, why: 'a password field has focus' });
    // A password field past the cut would not be painted over, so no picture.
    expect(await base({}, { truncated: true })).toMatchObject({ send: false, why: expect.stringContaining('cut short') });
    expect(await base({ options: { ...DEFAULT_SIGHT, policy: 'every-turn' } }, { truncated: true })).toMatchObject({ send: false });
    // Scrolled out of view is not in the picture either, so it does not hold it back.
    expect(await base({}, { offscreen: true })).toMatchObject({ send: true });
    expect(await base({ wanted: true }, { truncated: true })).toMatchObject({ send: false });
    expect(await base({}, { screenLocked: true })).toMatchObject({ send: false, why: 'the screen is locked' });
    expect(await base({}, { window: null })).toMatchObject({ send: false });
    const snap = await snapOf([sketchApp()]);
    expect(await base({}, { window: { ...snap.window!, isSystemPrompt: true } })).toMatchObject({ send: false, why: 'the window is a system prompt' });
  });

  it('sends every turn only when asked to, and never past the privacy rules', async () => {
    const rich = await snapOf([scenes.signUpApp()]);
    const every = { ...DEFAULT_SIGHT, policy: 'every-turn' as const };
    expect(decideFrame({ snap: rich, options: DEFAULT_SIGHT, modelSees: true, canCapture: true, hidden: false }).send).toBe(false);
    expect(decideFrame({ snap: rich, options: every, modelSees: true, canCapture: true, hidden: false }).send).toBe(true);
    expect(decideFrame({ snap: { ...rich, secureFocus: true }, options: every, modelSees: true, canCapture: true, hidden: false }).send).toBe(false);
  });
});

describe('engine: screenshots for models that can see', () => {
  it('attaches a shrunk picture of the window when the list is thin, and says so', async () => {
    const r = setup([sketchApp()], [DONE]);
    const res = await r.engine.run('Look at the drawing.', { ...FAST, sight: { policy: 'when-needed', maxEdge: 400 } });
    const pics = images(r.model.requests[0]);
    expect(pics).toHaveLength(1);
    expect([pics[0]!.width, pics[0]!.height]).toEqual([400, 300]);
    // A real PNG.
    expect([...pics[0]!.png.slice(1, 4)].map((b) => String.fromCharCode(b)).join('')).toBe('PNG');
    expect(told(r.model.requests[0])).toContain('A screenshot of this window is attached, 400×300 pixels.');
    expect(res.frames).toBe(1);
  });

  it('sends none when the element list is enough', async () => {
    const r = setup([scenes.signUpApp()], [DONE]);
    const res = await r.engine.run('Look at the form.', FAST);
    expect(images(r.model.requests[0])).toHaveLength(0);
    expect(told(r.model.requests[0])).not.toContain('screenshot of this window');
    expect(res.frames).toBe(0);
  });

  it('sends none to a text-only model, when turned off, or without screen capture', async () => {
    for (const [o, sight] of [
      [{ vision: false }, DEFAULT_SIGHT],
      [{}, { ...DEFAULT_SIGHT, policy: 'never' as const }],
      [{ screenshots: false }, { ...DEFAULT_SIGHT, policy: 'every-turn' as const }],
    ] as const) {
      const r = setup([sketchApp()], [DONE], o);
      const res = await r.engine.run('Look at the drawing.', { ...FAST, sight });
      expect(images(r.model.requests[0])).toHaveLength(0);
      expect(res.frames).toBe(0);
    }
  });

  it('never captures an excluded app, even when asked for every turn', async () => {
    const r = setup([scenes.passwordManagerApp()], [DONE]);
    let captured = 0;
    const real = r.desk.screenshot.bind(r.desk);
    r.desk.screenshot = (o) => {
      captured += 1;
      return real(o);
    };
    await r.engine.run('Look.', { ...FAST, sight: { ...DEFAULT_SIGHT, policy: 'every-turn' } });
    expect(captured).toBe(0);
    expect(images(r.model.requests[0])).toHaveLength(0);
  });

  it('keeps only the latest picture in the conversation', async () => {
    // Done with no evidence is asked about once, so the model says it twice.
    const r = setup([sketchApp()], [{ actions: [{ do: 'wait', ms: 0 }] }, { actions: [{ do: 'key', keys: 'cmd+a' }] }, DONE, DONE]);
    const res = await r.engine.run('Look twice.', { ...FAST, sight: { ...DEFAULT_SIGHT, policy: 'every-turn' } });
    expect(r.model.requests.length).toBeGreaterThanOrEqual(2);
    for (const req of r.model.requests) expect(images(req)).toHaveLength(1);
    // The picture sits with the last screen, in the last message.
    const last = r.model.requests.at(-1)!;
    expect(last.messages.at(-1)!.content.some((c) => c.type === 'image')).toBe(true);
    expect(res.frames).toBe(r.model.requests.length);
  });

  it('turns a point in the picture into a point on the desktop', async () => {
    // Window 800×600 at (100, 50), shrunk to 400×300: picture (200, 160) is desktop (500, 370).
    const r = setup([sketchApp()], [{ actions: [{ do: 'click', x: 200, y: 160, name: 'the red square' }] }, DONE]);
    await r.engine.run('Click the red square.', { ...FAST, sight: { policy: 'when-needed', maxEdge: 400 } });
    const acting = r.events.find((e) => e.type === 'acting');
    expect(acting).toMatchObject({ point: { x: 500, y: 370 } });
  });

  it('asks a model trained on a 0 to 1000 scale for that scale, and converts its answer', async () => {
    // Window 800×600 at (100, 50): (500, 500) on the 0–1000 scale is its middle, desktop (500, 350).
    const r = setup([sketchApp()], [{ actions: [{ do: 'click', x: 500, y: 500, name: 'the middle of the drawing' }] }, DONE], { points: 'normalized-1000' });
    await r.engine.run('Click the middle of the drawing.', { ...FAST, sight: { policy: 'when-needed', maxEdge: 400 } });
    expect(told(r.model.requests[0])).toContain('from 0 to 1000 across the screenshot');
    expect(told(r.model.requests[0])).not.toContain('pixels of that screenshot');
    expect(r.events.find((e) => e.type === 'acting')).toMatchObject({ point: { x: 500, y: 350 } });
  });

  it('knows which models point on a 0 to 1000 scale', () => {
    expect(pointSpaceFor('qwen3-vl:2b-instruct')).toBe('normalized-1000');
    expect(pointSpaceFor('Qwen/Qwen3-VL-8B-Instruct')).toBe('normalized-1000');
    expect(pointSpaceFor('qwen2.5vl:7b')).toBe('frame-pixels');
    expect(pointSpaceFor('gpt-6-luna')).toBe('frame-pixels');
  });

  it('carries on with the element list when a capture fails, and does not try again', async () => {
    const r = setup([sketchApp()], [{ actions: [{ do: 'wait', ms: 0 }] }, DONE]);
    let tries = 0;
    r.desk.screenshot = async () => {
      tries += 1;
      throw new Error('capture refused');
    };
    const res = await r.engine.run('Look.', FAST);
    expect(tries).toBe(1);
    expect(r.model.requests).toHaveLength(2);
    expect(images(r.model.requests[1])).toHaveLength(0);
    expect(res.frames).toBe(0);
  });
});
