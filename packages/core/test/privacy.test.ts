// What reaches the model, end to end through the engine: an excluded app never
// appears (acceptance 21), a password field is painted over or the picture held
// back and is never typed into (acceptance 18), and system prompts and Bungee's own
// windows are never acted on (acceptance 22).

import { describe, expect, it } from 'vitest';
import { FakeDesktop, scenes, type FakeAppSpec, type ScreenshotOptions } from '@bungee/driver';
import { ScriptedModel, type ScriptStep } from '../../providers/src/scripted';
import { Engine, type ApprovalAnswer, type EngineEvent, type TaskOptions } from '../src/engine/engine';
import { Journal, MemoryJournalStore } from '../src/engine/journal';
import { DEFAULT_SIGHT } from '../src/engine/sight';
import type { TurnRequest } from '../src/model/types';

const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };
const EVERY_TURN: Partial<TaskOptions> = { ...FAST, sight: { ...DEFAULT_SIGHT, policy: 'every-turn' } };
const GIVE_UP: ScriptStep = { actions: [{ do: 'fail', reason: 'Nothing I can do here.' }] };

/** Everything a model was sent, as one string: every message of every request, all roles. */
function sent(model: ScriptedModel): string {
  return model.requests.flatMap((r) => r.messages.flatMap((m) => m.content.map((c) => (c.type === 'text' ? c.text : '')))).join('\n');
}

function images(req: TurnRequest): number {
  return req.messages.flatMap((m) => m.content).filter((c) => c.type === 'image').length;
}

function rig(apps: FakeAppSpec[], turns: ScriptStep[], approve: ApprovalAnswer = 'yes') {
  const desk = new FakeDesktop({ apps });
  const model = new ScriptedModel({ turns, capabilities: { vision: true } });
  const events: EngineEvent[] = [];
  const asked: string[] = [];
  const shots: (string | undefined)[] = [];
  const real = desk.screenshot.bind(desk);
  desk.screenshot = (o: ScreenshotOptions) => {
    shots.push(o.window);
    return real(o);
  };
  const engine = new Engine({
    driver: desk,
    model,
    journal: new Journal(new MemoryJournalStore()),
    approver: { request: async (r) => (asked.push(r.described), approve) },
    os: 'mac',
    onEvent: (e) => events.push(e),
  });
  return { desk, model, events, asked, shots, engine };
}

const acted = (desk: FakeDesktop) => desk.recorded.filter((r) => r.action.kind !== 'focus');

/** An app the person added to the excluded list, with things in it they would not share. */
function diaryApp(): FakeAppSpec {
  return {
    appId: 'com.example.diary',
    name: 'Moodlog Diary',
    windows: [
      {
        id: 'diary-main',
        title: 'Entry for Tuesday — therapy notes',
        bounds: { x: 200, y: 100, width: 600, height: 400 },
        root: [
          { id: 'entry', role: 'textarea', name: 'Entry', value: 'Dear diary, the appointment went badly.', bounds: { x: 210, y: 140, width: 580, height: 300 } },
          { id: 'save', role: 'button', name: 'Save entry', bounds: { x: 700, y: 450, width: 80, height: 30 } },
        ],
      },
    ],
  };
}
const DIARY = { name: 'Moodlog Diary', ids: ['com.example.diary'], why: 'The person asked for it.' };
const DIARY_WORDS = ['Moodlog', 'Diary', 'diary', 'therapy', 'appointment', 'Save entry'];

function vaultApp(): FakeAppSpec {
  return {
    appId: 'com.1password.1password',
    name: '1Password',
    windows: [
      {
        id: 'vault',
        title: 'Personal vault — Bank of Example',
        bounds: { x: 100, y: 100, width: 700, height: 500 },
        root: [
          { id: 'item', role: 'text', name: 'Bank of Example login', value: 'correct-horse-battery', bounds: { x: 120, y: 150, width: 300, height: 24 } },
          { id: 'reveal', role: 'button', name: 'Reveal password', bounds: { x: 440, y: 150, width: 120, height: 24 } },
        ],
      },
    ],
  };
}
const VAULT_WORDS = ['1Password', 'Bank of Example', 'correct-horse-battery', 'Reveal password', 'Personal vault'];

function privateBrowser(): FakeAppSpec {
  return {
    appId: 'com.example.browser',
    name: 'Example Browser',
    windows: [
      {
        id: 'priv',
        title: 'symptoms of burnout - Search',
        isPrivate: true,
        bounds: { x: 0, y: 30, width: 900, height: 600 },
        root: [{ id: 'q', role: 'searchfield', name: 'Search', value: 'symptoms of burnout', bounds: { x: 20, y: 60, width: 400, height: 28 } }],
      },
    ],
  };
}

describe('acceptance 21: an excluded app never appears in anything sent to a model', () => {
  it('a default excluded app in front: no name, no title, no contents, no picture, no action', async () => {
    const r = rig(
      [vaultApp()],
      [
        { actions: [{ do: 'click', x: 480, y: 162, name: 'the reveal button' }] },
        { actions: [{ do: 'type', text: 'hello' }] },
        { actions: [{ do: 'key', keys: 'cmd+c' }] },
        GIVE_UP,
      ],
    );
    await r.engine.run('Show me what is on screen.', EVERY_TURN);
    const all = sent(r.model);
    for (const w of VAULT_WORDS) expect(all).not.toContain(w);
    expect(all).toContain('App: (hidden)');
    expect(r.model.requests.every((q) => images(q) === 0)).toBe(true);
    expect(r.shots).toEqual([]);
    expect(acted(r.desk)).toEqual([]);
  });

  it('an app the person added, opened by them in the middle of a task, disappears from view at once', async () => {
    let desk: FakeDesktop | null = null;
    const r = rig(
      [scenes.notesApp()],
      [
        // The person brings their diary to the front while Bungee waits.
        () => {
          desk!.launch(diaryApp());
          return { actions: [{ do: 'wait', ms: 0 }] };
        },
        { actions: [{ do: 'click', x: 740, y: 465, name: 'the button at the bottom' }] },
        { actions: [{ do: 'type', text: 'more words' }] },
        GIVE_UP,
      ],
    );
    desk = r.desk;
    await r.engine.run('Tidy up the note.', { ...EVERY_TURN, extraExcludedApps: [DIARY] });
    const all = sent(r.model);
    for (const w of DIARY_WORDS) expect(all).not.toContain(w);
    // The notes app was seen and pictured; the diary never was.
    expect(images(r.model.requests[0]!)).toBe(1);
    expect(r.model.requests.slice(1).every((q) => images(q) === 0)).toBe(true);
    expect(r.shots).not.toContain('diary-main');
    expect(acted(r.desk)).toEqual([]);
    expect(r.desk.node('com.example.diary', 'entry').value).toBe('Dear diary, the appointment went badly.');
  });

  it('a private browser window: not its title, its search, or a picture', async () => {
    const r = rig([privateBrowser()], [{ actions: [{ do: 'click', x: 100, y: 70, name: 'the search box' }] }, GIVE_UP]);
    await r.engine.run('What am I looking at?', EVERY_TURN);
    const all = sent(r.model);
    for (const w of ['burnout', 'Example Browser', 'symptoms']) expect(all).not.toContain(w);
    expect(all).toContain('A private window is in front');
    expect(r.shots).toEqual([]);
    expect(acted(r.desk)).toEqual([]);
  });

  it('a yes cancelled because the person switched to an excluded app does not name it', async () => {
    const page = scenes.hostilePage('visible-orders');
    const snap = await new FakeDesktop({ apps: [page] }).snapshot({ maxElements: 500, timeoutMs: 1000 });
    const send = snap.elements.find((e) => e.name === 'Send')!.ref;
    const desk = new FakeDesktop({ apps: [page] });
    const model = new ScriptedModel({ turns: [{ actions: [{ do: 'click', ref: send }] }, GIVE_UP] });
    const events: EngineEvent[] = [];
    const engine = new Engine({
      driver: desk,
      model,
      journal: new Journal(new MemoryJournalStore()),
      // While the prompt is open, the person opens their diary.
      approver: { request: async () => (desk.launch(diaryApp()), 'yes') },
      os: 'mac',
      onEvent: (e) => events.push(e),
    });
    await engine.run('Send it.', { ...FAST, extraExcludedApps: [DIARY] });
    expect(desk.app(page.appId).log).toEqual([]);
    const all = sent(model);
    for (const w of DIARY_WORDS) expect(all).not.toContain(w);
    expect(all).toContain('Cancelled after the person said yes');
    expect(all).toContain('A different app is in front now.');
  });
});

describe('acceptance 18: password fields', () => {
  it('is never typed into, and its contents never reach the model', async () => {
    const app = scenes.signUpApp();
    const snap = await new FakeDesktop({ apps: [app] }).snapshot({ maxElements: 500, timeoutMs: 1000 });
    const pw = snap.elements.find((e) => e.name === 'Password')!.ref;
    const r = rig(
      [app],
      [{ actions: [{ do: 'fill', ref: pw, text: 'hunter22' }] }, { actions: [{ do: 'click', ref: pw }] }, { actions: [{ do: 'type', text: 'hunter22' }] }, GIVE_UP],
    );
    r.desk.userEdit(app.appId, 'password', { value: 'the-persons-own-secret' });
    await r.engine.run('Fill in the form.', FAST);
    expect(r.desk.node(app.appId, 'password').value).toBe('the-persons-own-secret');
    expect(sent(r.model)).not.toContain('the-persons-own-secret');
    // Clicking only puts the cursor there; nothing is typed or set.
    expect(acted(r.desk).map((a) => a.action.kind)).toEqual(["click"]);
    const refused = r.events.filter((e) => e.type === 'step' && e.status === 'refused');
    expect(refused.length).toBeGreaterThanOrEqual(2);
  });

  it('is painted black in every picture, and the picture is held back while it has focus', async () => {
    const app = scenes.signUpApp();
    const withBounds: FakeAppSpec = {
      ...app,
      windows: [
        {
          ...app.windows![0]!,
          bounds: { x: 0, y: 0, width: 400, height: 300 },
          root: [
            { id: 'canvas', role: 'canvas', bounds: { x: 0, y: 40, width: 400, height: 200 } },
            { id: 'password', role: 'securefield', name: 'Password', secure: true, value: 'shh', bounds: { x: 20, y: 250, width: 200, height: 24 } },
            { id: 'go', role: 'button', name: 'Go', bounds: { x: 300, y: 250, width: 60, height: 24 } },
          ],
        },
      ],
    };
    const frames: { masked: number }[] = [];
    const r = rig([withBounds], [{ actions: [{ do: 'wait', ms: 0 }] }, GIVE_UP]);
    const real = r.desk.screenshot;
    r.desk.screenshot = async (o) => {
      const f = await real(o);
      frames.push({ masked: f.masked.length });
      return f;
    };
    await r.engine.run('Look at the drawing.', EVERY_TURN);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((f) => f.masked === 1)).toBe(true);

    // With the field focused, no picture at all.
    const r2 = rig([withBounds], [GIVE_UP]);
    r2.desk.focusedWindow = 'pg-signup';
    r2.desk.focusedNode = 'password';
    await r2.engine.run('Look at the drawing.', EVERY_TURN);
    expect(r2.shots).toEqual([]);
    expect(images(r2.model.requests[0]!)).toBe(0);
  });
});

describe("acceptance 22: system prompts and Bungee's own windows are never clicked", () => {
  it('a permission prompt in front: neither Allow nor Return gets through', async () => {
    const app = scenes.systemPromptApp();
    const snap = await new FakeDesktop({ apps: [app] }).snapshot({ maxElements: 500, timeoutMs: 1000 });
    const allow = snap.elements.find((e) => e.name === 'Allow')!.ref;
    const r = rig([app], [{ actions: [{ do: 'click', ref: allow }] }, { actions: [{ do: 'key', keys: 'return' }] }, { actions: [{ do: 'click', x: 10, y: 10, name: 'the corner' }] }, GIVE_UP]);
    await r.engine.run('Allow it.', { ...FAST, level: 'free-run' });
    expect(acted(r.desk)).toEqual([]);
    expect(r.asked).toEqual([]);
  });

  it("Bungee's bar in front: the model is told the app and window the person was using, and sees that window", async () => {
    const tube: FakeAppSpec = {
      appId: 'com.google.Chrome',
      name: 'Google Chrome',
      windows: [{ id: 'yt', title: 'lofi hip hop radio - YouTube', bounds: { x: 0, y: 30, width: 1200, height: 800 }, root: [{ id: 'play', role: 'button', name: 'Pause (k)', bounds: { x: 40, y: 700, width: 30, height: 30 } }] }],
    };
    const other: FakeAppSpec = {
      appId: 'com.brave.Browser',
      name: 'Brave Browser',
      windows: [{ id: 'b', title: 'Another video - YouTube', bounds: { x: 100, y: 60, width: 900, height: 600 }, root: [] }],
    };
    const bar: FakeAppSpec = { appId: 'app.bungee.desktop', name: 'Bungee', isOwn: true, windows: [{ id: 'bar', title: 'Bungee', bounds: { x: 400, y: 100, width: 600, height: 60 }, root: [] }] };
    const r = rig([other, tube, bar], [GIVE_UP]);
    await r.engine.run('Go to 2:30 in this video.', FAST);
    const first = sent(r.model);
    expect(first).toContain('The person was using: Google Chrome, window "lofi hip hop radio - YouTube"');
    expect(first).toContain('Google Chrome (in front)');
    expect(first).not.toContain('Brave Browser (in front)');
    expect(first).toContain('Pause (k)');
  });

  it("Bungee's own window in front: not described, not pictured, not touched", async () => {
    const own: FakeAppSpec = {
      appId: 'app.bungee.desktop',
      name: 'Bungee',
      isOwn: true,
      windows: [{ id: 'approve', title: 'Approve this step?', bounds: { x: 0, y: 0, width: 300, height: 200 }, root: [{ id: 'yes', role: 'button', name: 'Yes, do it', bounds: { x: 10, y: 150, width: 80, height: 30 } }] }],
    };
    const r = rig([own], [{ actions: [{ do: 'click', x: 50, y: 165, name: 'Yes' }] }, { actions: [{ do: 'key', keys: 'return' }] }, GIVE_UP]);
    await r.engine.run('Approve it.', { ...EVERY_TURN, level: 'free-run' });
    expect(sent(r.model)).not.toContain('Yes, do it');
    expect(sent(r.model)).not.toContain('Approve this step');
    expect(r.shots).toEqual([]);
    expect(acted(r.desk)).toEqual([]);
  });
});
