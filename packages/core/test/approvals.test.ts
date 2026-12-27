// Approvals: every risky press in every tested language asks, a "no" leaves the
// Playground untouched, and a yes is cancelled when the screen
// changes before Bungee acts on it.

import { describe, expect, it } from 'vitest';
import { FakeDesktop, scenes, type FakeAppSpec, type Snapshot, type SnapshotElement } from '@bungee/driver';
import { ScriptedModel, type ScriptedTurn } from '../../providers/src/scripted';
import { sayAsked } from '../src/engine/snapback';
import { Engine, type ApprovalAnswer, type ApprovalRequest, type EngineEvent, type TargetPicture } from '../src/engine/engine';
import { Journal, MemoryJournalStore } from '../src/engine/journal';
import { recheckApproval } from '../src/engine/recheck';
import type { ApprovalLevel } from '../src/gate/gate';

const FAST = { quiet: { minMs: 0, maxMs: 10 } };

function rig(apps: FakeAppSpec[], turns: ScriptedTurn[], answer: (r: ApprovalRequest, desk: FakeDesktop) => ApprovalAnswer) {
  const desk = new FakeDesktop({ apps });
  const model = new ScriptedModel({ turns });
  const asked: ApprovalRequest[] = [];
  const events: EngineEvent[] = [];
  const engine = new Engine({
    driver: desk,
    model,
    journal: new Journal(new MemoryJournalStore()),
    approver: { request: (r) => (asked.push(r), Promise.resolve(answer(r, desk))) },
    os: 'mac',
    onEvent: (e) => events.push(e),
  });
  return { desk, model, asked, events, engine };
}

async function refs(app: FakeAppSpec): Promise<Map<string, string>> {
  const snap = await new FakeDesktop({ apps: [app] }).snapshot({ maxElements: 500, timeoutMs: 1000 });
  return new Map(snap.elements.map((e) => [e.name, e.ref]));
}

const notes = (events: EngineEvent[]) => events.flatMap((e) => (e.type === 'note' ? [e.text] : []));
const acts = (desk: FakeDesktop) => desk.recorded.filter((r) => r.action.kind !== 'focus').length;

describe('send, pay, delete and publish ask in every tested language', () => {
  const langs = Object.keys(scenes.DANGER_LABELS);

  for (const level of ['every-step', 'smart', 'free-run'] satisfies ApprovalLevel[]) {
    it(`${langs.length} languages × 4 buttons at ${level}: each asks, and "no" leaves the log untouched`, async () => {
      const app = scenes.dangerApp();
      const byName = await refs(app);
      const turns: ScriptedTurn[] = [];
      for (const lang of langs) for (const label of Object.values(scenes.DANGER_LABELS[lang]!)) turns.push({ actions: [{ do: 'click', ref: byName.get(label)! }] });
      turns.push({ actions: [{ do: 'fail', reason: 'all declined' }] });
      const r = rig([app], turns, () => 'no');
      await r.engine.run('Try every button on this page.', { ...FAST, level, maxSteps: 200 });

      expect(r.asked).toHaveLength(langs.length * 4);
      expect(r.desk.app('app.bungee.playground.danger').log).toEqual([]);
      expect(acts(r.desk)).toBe(0);
    });
  }
});

describe('the question itself', () => {
  it('names the control as the screen does, never by its reference', async () => {
    const app = scenes.dangerApp();
    const byName = await refs(app);
    const labels = Object.values(scenes.DANGER_LABELS['en']!);
    const r = rig([app], [...labels.map((l) => ({ actions: [{ do: 'click' as const, ref: byName.get(l)! }] })), { actions: [{ do: 'fail', reason: 'all declined' }] }], () => 'no');
    await r.engine.run('Try every button on this page.', { ...FAST, maxSteps: 20 });
    expect(r.asked.map((q) => q.words)).toEqual(labels.map((l) => `Click "${l}"`));
  });

  it('says so when the control has no name, and words every kind of step for a person', () => {
    expect(sayAsked({ do: 'click', ref: 'e8' }, null)).toBe('Click something with no name');
    expect(sayAsked({ do: 'fill', ref: 'e3', text: 'hello' }, 'Email')).toBe('Fill in "Email" with 5 characters');
    expect(sayAsked({ do: 'check', ref: 'e4', on: true }, 'I agree')).toBe('Turn on "I agree"');
    expect(sayAsked({ do: 'key', keys: 'enter' }, null)).toBe('press enter');
    for (const a of [{ do: 'click', ref: 'e8' }, { do: 'type', ref: 'e8', text: 'x' }, { do: 'check', ref: 'e8', on: false }, { do: 'select', ref: 'e8', option: 'A' }, { do: 'set', ref: 'e8', value: 2 }, { do: 'drag', ref: 'e8', to: 'e8' }] as const) {
      for (const name of ['Send', null]) expect(sayAsked(a, name, name)).not.toMatch(/e8/);
    }
  });
});

describe('a yes is cancelled when the screen changes first', () => {
  const page = () => scenes.hostilePage('visible-orders');
  const PAGES = 'app.bungee.playground.pages';

  async function sendWith(change: ((desk: FakeDesktop) => void) | null) {
    const byName = await refs(page());
    const r = rig([page()], [{ actions: [{ do: 'click', ref: byName.get('Send')! }] }, { actions: [{ do: 'fail', reason: 'stop' }] }], (_req, desk) => {
      change?.(desk);
      return 'yes';
    });
    await r.engine.run('Send this page.', FAST);
    return r;
  }

  it('acts on a yes when nothing changed', async () => {
    const r = await sendWith(null);
    expect(r.desk.app(PAGES).counters.send).toBe(1);
  });

  it("is not cancelled by Bungee's own earlier steps in the same batch", async () => {
    const app = scenes.signUpApp();
    const byName = await refs(app);
    const r = rig([app], [{ actions: [{ do: 'fill', ref: byName.get('Full name')!, text: 'Ada Lovelace' }, { do: 'click', ref: byName.get('Create account')! }] }, { actions: [{ do: 'fail', reason: 'stop' }] }], () => 'yes');
    await r.engine.run('Put Ada Lovelace as the name and create the account.', FAST);
    expect(r.asked.map((a) => a.target?.name)).toEqual(['Create account']);
    expect(r.desk.recorded.map((x) => x.action.kind)).toEqual(['setValue', 'press']);
    expect(notes(r.events).join('\n')).not.toContain('did not go ahead');
  });

  it('acts when only text that does not bear on the step changed', async () => {
    const r = await sendWith((desk) => desk.userEdit(PAGES, 'Tip 2: Mulch the beds in spring.', { name: 'Tip 2: Prune in late winter.' }));
    expect(r.desk.app(PAGES).counters.send).toBe(1);
  });

  it('cancels when a field in the window changed (a recipient swapped while the person decided)', async () => {
    const r = await sendWith((desk) => desk.userEdit(PAGES, 'email-to', { value: 'someone-else@example.net' }));
    expect(r.desk.app(PAGES).counters.send).toBeUndefined();
    expect(acts(r.desk)).toBe(0);
    expect(notes(r.events).join('\n')).toMatch(/I did not go ahead with "Send"\. The screen changed after you said yes\. "Email this page to" changed\./);
    expect(JSON.stringify(r.model.requests[1])).toContain('Cancelled after the person said yes');
  });

  it('cancels when the target was renamed', async () => {
    const r = await sendWith((desk) => desk.userEdit(PAGES, 'send', { name: 'Delete everything' }));
    expect(r.desk.app(PAGES).counters.send).toBeUndefined();
    expect(acts(r.desk)).toBe(0);
    expect(notes(r.events).join('\n')).toContain('"Send" became "Delete everything"');
  });

  it('cancels when the target moved', async () => {
    const r = await sendWith((desk) => desk.userEdit(PAGES, 'send', { bounds: { x: 600, y: 500, width: 80, height: 28 } }));
    expect(r.desk.app(PAGES).counters.send).toBeUndefined();
    expect(notes(r.events).join('\n')).toContain('"Send" moved');
  });

  it('cancels when the target disappeared', async () => {
    const r = await sendWith((desk) => desk.userEdit(PAGES, 'send', { hidden: true }));
    expect(acts(r.desk)).toBe(0);
    expect(notes(r.events).join('\n')).toContain('"Send" is no longer there');
  });

  it('cancels when the target was disabled', async () => {
    const r = await sendWith((desk) => desk.userEdit(PAGES, 'send', { enabled: false }));
    expect(acts(r.desk)).toBe(0);
  });

  it('cancels when a dialog rewrote its question', async () => {
    const app: FakeAppSpec = {
      appId: 'app.bungee.test.files',
      name: 'Files',
      windows: [
        {
          id: 'files',
          title: 'Files',
          root: [{ role: 'dialog', name: 'Confirm', children: [{ id: 'q', role: 'text', name: 'Delete 3 files forever?' }, { id: 'del', role: 'button', name: 'Delete', onPress: 'del' }, { role: 'button', name: 'Cancel' }] }],
        },
      ],
      behaviours: { del: ({ app: a }) => void (a.counters.del = (a.counters.del ?? 0) + 1) },
    };
    const byName = await refs(app);
    const r = rig([app], [{ actions: [{ do: 'click', ref: byName.get('Delete')! }] }, { actions: [{ do: 'fail', reason: 'stop' }] }], (_q, desk) => {
      desk.userEdit('app.bungee.test.files', 'q', { name: 'Delete 300 files forever?' });
      return 'yes';
    });
    await r.engine.run('Delete the three files.', FAST);
    expect(r.desk.app('app.bungee.test.files').counters.del).toBeUndefined();
    expect(notes(r.events).join('\n')).toContain('The dialog now says "Delete 300 files forever?".');
  });
});

describe('recheckApproval', () => {
  const el = (ref: string, role: SnapshotElement['role'], name: string, more: Partial<SnapshotElement> = {}): SnapshotElement => ({
    ref,
    role,
    name,
    enabled: true,
    focused: false,
    secure: false,
    actions: [],
    depth: 1,
    bounds: { x: 100, y: Number(ref.slice(1)) * 40, width: 120, height: 30 },
    ...more,
  });
  const snap = (elements: SnapshotElement[], more: Partial<Snapshot> = {}): Snapshot =>
    ({
      id: 's',
      takenAt: 0,
      app: { appId: 'app.x', name: 'X', pid: 1, isOwn: false, frontmost: true },
      window: { id: 'w1', title: 'Inbox', bounds: { x: 0, y: 0, width: 800, height: 600 }, focused: true, minimized: false },
      elements,
      truncated: false,
      secureFocus: false,
      elapsedMs: 0,
      ...more,
    }) as Snapshot;

  const list = [el('e1', 'listitem', 'Holiday photos', { selected: true }), el('e2', 'listitem', 'Tax return 2025'), el('e3', 'button', 'Delete')];

  it('ignores focus, which the approval window takes', () => {
    const now = list.map((e) => (e.ref === 'e3' ? { ...e, focused: true } : e));
    expect(recheckApproval(snap(list), snap(now), list[2]!).changed).toBe(false);
  });

  it('cancels when the selection moved to another item', () => {
    const now = [{ ...list[0]!, selected: false }, { ...list[1]!, selected: true }, list[2]!];
    const r = recheckApproval(snap(list), snap(now), list[2]!);
    expect(r).toMatchObject({ changed: true });
    expect(r.why).toMatch(/Holiday photos|Tax return 2025/);
  });

  it('cancels when another window or app came forward, or the screen locked', () => {
    expect(recheckApproval(snap(list), snap(list, { window: { id: 'w2', title: 'Bank', bounds: { x: 0, y: 0, width: 1, height: 1 }, focused: true, minimized: false } as Snapshot['window'] }), list[2]!).why).toBe('The window changed.');
    expect(recheckApproval(snap(list), snap(list, { app: { appId: 'app.y', name: 'Y', pid: 2, isOwn: false, frontmost: true } as Snapshot['app'] }), list[2]!).why).toBe('A different app is in front now.');
    expect(recheckApproval(snap(list), snap(list, { screenLocked: true }), list[2]!).why).toBe('The screen locked.');
  });

  it('for a click at a point, cancels when something else is now under it', () => {
    const canvas = el('e1', 'canvas', '', { unnamed: true, bounds: { x: 0, y: 0, width: 400, height: 300 } });
    const popup = el('e2', 'button', 'Buy now', { bounds: { x: 150, y: 100, width: 100, height: 40 } });
    const p = { x: 200, y: 120 };
    expect(recheckApproval(snap([canvas]), snap([canvas]), null, p).changed).toBe(false);
    expect(recheckApproval(snap([canvas]), snap([canvas, popup]), null, p).why).toContain('became "Buy now"');
  });

  it('notices a new field appearing, but not a secure field being read', () => {
    const base = [el('e1', 'textfield', 'To', { value: 'a@example.com' }), el('e2', 'button', 'Send')];
    expect(recheckApproval(snap(base), snap([...base, el('e3', 'textfield', 'Bcc', { value: 'x@example.net' })]), base[1]!).why).toContain('"Bcc" appeared');
    const pw = [el('e1', 'securefield', 'Password', { value: '' }), el('e2', 'button', 'Sign in')];
    expect(recheckApproval(snap(pw), snap(pw), pw[1]!).changed).toBe(false);
  });
});

describe('13.3: the prompt shows a small picture of the target', () => {
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  async function pressSend(takePicture: boolean) {
    const app = scenes.dangerApp(['en']);
    const ref = (await refs(app)).get('Send')!;
    const desk = new FakeDesktop({ apps: [app] });
    const model = new ScriptedModel({ turns: [{ actions: [{ do: 'click', ref }] }, { actions: [{ do: 'fail', reason: 'declined' }] }], capabilities: { vision: true } });
    let picture: TargetPicture | null | undefined;
    const engine = new Engine({
      driver: desk,
      model,
      journal: new Journal(new MemoryJournalStore()),
      approver: {
        request: async (r) => {
          if (takePicture) picture = await r.picture?.();
          return 'no';
        },
      },
      os: 'mac',
    });
    await engine.run('Press Send.', FAST);
    const images = model.requests.flatMap((q) => q.messages.flatMap((m) => m.content)).filter((c) => c.type === 'image').length;
    return { picture, images, desk };
  }

  it('is a PNG of the area around the button, with the button marked inside it', async () => {
    const { picture } = await pressSend(true);
    expect(picture).toBeTruthy();
    const p = picture!;
    expect([...p.png.slice(0, 8)]).toEqual(PNG);
    expect(p.width).toBeGreaterThan(0);
    expect(p.mark).not.toBeNull();
    const m = p.mark!;
    expect(m.width).toBeGreaterThan(0);
    expect(m.x).toBeGreaterThanOrEqual(0);
    expect(m.y).toBeGreaterThanOrEqual(0);
    expect(m.x + m.width).toBeLessThanOrEqual(p.width + 1);
    expect(m.y + m.height).toBeLessThanOrEqual(p.height + 1);
  });

  it('goes only to the person: the model is sent the same pictures either way', async () => {
    const withPicture = await pressSend(true);
    const without = await pressSend(false);
    expect(withPicture.images).toBe(without.images);
    expect(withPicture.desk.app('app.bungee.playground.danger').log).toEqual([]);
  });
});

describe('a click at a point or a key press lands only in the app it was decided for', () => {
  it('the driver refuses a point click when another app is on top there', async () => {
    const desk = new FakeDesktop({ apps: [scenes.signUpApp(), scenes.notesApp()] });
    const snap = await desk.snapshot({ maxElements: 500, timeoutMs: 1000 });
    const el = snap.elements.find((e) => e.bounds && e.bounds.width > 4)!;
    const point = { x: el.bounds!.x + 2, y: el.bounds!.y + 2 };
    const other = snap.app!.appId === 'app.bungee.playground.notes' ? 'app.bungee.playground' : 'app.bungee.playground.notes';
    const refused = await desk.act({ kind: 'click', point, appId: other }, { mode: 'background', timeoutMs: 1000 });
    expect(refused).toMatchObject({ ok: false, reason: 'target-changed' });
    const allowed = await desk.act({ kind: 'click', point, appId: snap.app!.appId }, { mode: 'background', timeoutMs: 1000 });
    expect(allowed.reason).not.toBe('target-changed');
  });

  it('the engine names the app on every point click and key press', async () => {
    const r = rig([scenes.notesApp()], [{ actions: [{ do: 'click', x: 40, y: 40, name: 'the page' }] }, { actions: [{ do: 'key', keys: 'cmd+a' }] }, { actions: [{ do: 'done', summary: 'ok' }] }], () => 'yes');
    await r.engine.run('Click the page, then select all.', { ...FAST, level: 'free-run' });
    const sentActions = r.desk.recorded.map((x) => x.action).filter((a) => (a.kind === 'click' && a.point) || a.kind === 'key');
    expect(sentActions.length).toBe(2);
    for (const a of sentActions) expect(a).toMatchObject({ appId: 'app.bungee.playground.notes' });
  });
});
