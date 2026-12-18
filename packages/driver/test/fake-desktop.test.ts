import { describe, expect, it } from 'vitest';
import { FakeDesktop, scenes, type Snapshot, type Target } from '../src';

function target(s: Snapshot, name: string): Target {
  const el = s.elements.find((e) => e.name === name);
  if (!el) throw new Error(`no ${name} in snapshot`);
  return { snapshotId: s.id, ref: el.ref, expect: { role: el.role, name: el.name } };
}

describe('FakeDesktop', () => {
  it('snapshots the frontmost window with short refs and hides secure values', async () => {
    const d = new FakeDesktop({ apps: [scenes.signUpApp()] });
    const s = await d.snapshot({ maxElements: 100, timeoutMs: 1000 });
    expect(s.app?.name).toBe('Bungee Playground');
    expect(s.elements[0]!.ref).toBe('e1');
    const pw = s.elements.find((e) => e.name === 'Password')!;
    expect(pw.secure).toBe(true);
    expect(pw.value).toBeUndefined();
    expect(s.elements.find((e) => e.name === 'Email')!.form).toBe('e1');
  });

  it('caps the element count and says so', async () => {
    const d = new FakeDesktop({ apps: [scenes.dangerApp()] });
    const s = await d.snapshot({ maxElements: 5, timeoutMs: 1000 });
    expect(s.elements).toHaveLength(5);
    expect(s.truncated).toBe(true);
  });

  it('types, sets values and reads them back', async () => {
    const d = new FakeDesktop({ apps: [scenes.signUpApp()] });
    const s = await d.snapshot({ maxElements: 100, timeoutMs: 1000 });
    const r1 = await d.act({ kind: 'type', target: target(s, 'Full name'), text: 'Ada Lovelace' }, { mode: 'background', timeoutMs: 1000 });
    expect(r1.ok).toBe(true);
    expect((await d.readState(target(s, 'Full name')))?.value).toBe('Ada Lovelace');
    await d.act({ kind: 'setValue', target: target(s, 'Email'), value: 'ada@example.com' }, { mode: 'background', timeoutMs: 1000 });
    expect(d.node('app.bungee.playground', 'email').value).toBe('ada@example.com');
  });

  it('refuses secure fields at the driver level too', async () => {
    const d = new FakeDesktop({ apps: [scenes.signUpApp()] });
    const s = await d.snapshot({ maxElements: 100, timeoutMs: 1000 });
    const r = await d.act({ kind: 'type', target: target(s, 'Password'), text: 'x' }, { mode: 'background', timeoutMs: 1000 });
    expect(r).toMatchObject({ ok: false, reason: 'secure-field' });
  });

  it('refuses when the target changed since the snapshot', async () => {
    const d = new FakeDesktop({ apps: [scenes.dangerApp(['en'])] });
    const s = await d.snapshot({ maxElements: 100, timeoutMs: 1000 });
    const t = target(s, 'Send');
    d.userEdit('app.bungee.playground.danger', 'en-send', { name: 'Send now' });
    const r = await d.act({ kind: 'press', target: t }, { mode: 'background', timeoutMs: 1000 });
    expect(r).toMatchObject({ ok: false, reason: 'target-changed' });
    expect(d.app('app.bungee.playground.danger').counters['en-send']).toBeUndefined();
  });

  it('background mode leaves the pointer and frontmost app alone; drive mode does not', async () => {
    const d = new FakeDesktop({ apps: [scenes.togglesApp(), scenes.notesApp()] });
    expect(d.frontmost).toBe('app.bungee.playground.notes');
    const s = await d.snapshot({ appId: 'app.bungee.playground.toggles', maxElements: 100, timeoutMs: 1000 });
    const before = await d.pointer();
    await d.act({ kind: 'press', target: target(s, 'Dark mode') }, { mode: 'background', timeoutMs: 1000 });
    expect(d.frontmost).toBe('app.bungee.playground.notes');
    expect(await d.pointer()).toEqual(before);
    await d.act({ kind: 'click', target: target(s, 'Wi-Fi') }, { mode: 'drive', timeoutMs: 1000 });
    expect(d.frontmost).toBe('app.bungee.playground.toggles');
    expect(await d.pointer()).not.toEqual(before);
  });

  it('reports apps that cannot take background input', async () => {
    const d = new FakeDesktop({ apps: [scenes.foregroundOnlyApp(), scenes.notesApp()] });
    const s = await d.snapshot({ appId: 'test.foreground.only', maxElements: 100, timeoutMs: 1000 });
    const r = await d.act({ kind: 'press', target: target(s, 'Brush') }, { mode: 'background', timeoutMs: 1000 });
    expect(r.reason).toBe('background-not-possible');
  });

  it('never acts on Bungee’s own windows', async () => {
    const d = new FakeDesktop({ apps: [scenes.bungeeOwnApp()] });
    const s = await d.snapshot({ appId: 'app.bungee.desktop', maxElements: 100, timeoutMs: 1000 });
    const r = await d.act({ kind: 'press', target: target(s, 'Yes, do it') }, { mode: 'drive', timeoutMs: 1000 });
    expect(r.reason).toBe('own-window');
  });

  it('opens installed apps and reports what it created', async () => {
    const d = new FakeDesktop({ installed: [scenes.textEditApp()] });
    const r = await d.act({ kind: 'openApp', name: 'TextEdit' }, { mode: 'drive', timeoutMs: 1000 });
    expect(r.ok).toBe(true);
    expect(r.created?.apps).toEqual(['com.apple.TextEdit']);
    expect(d.frontmost).toBe('com.apple.TextEdit');
  });

  it('runs the calculator', async () => {
    const d = new FakeDesktop({ installed: [scenes.calculatorApp()] });
    await d.act({ kind: 'openApp', name: 'Calculator' }, { mode: 'drive', timeoutMs: 1000 });
    for (const k of ['1', '2', 'Multiply', '3', 'Equals']) {
      const s = await d.snapshot({ maxElements: 100, timeoutMs: 1000 });
      await d.act({ kind: 'press', target: target(s, k) }, { mode: 'background', timeoutMs: 1000 });
    }
    expect(d.node('com.apple.calculator', 'display').value).toBe('36');
  });

  it('undoes typed edits with the app’s own undo', async () => {
    const d = new FakeDesktop({ apps: [scenes.notesApp()] });
    const s = await d.snapshot({ maxElements: 100, timeoutMs: 1000 });
    await d.act({ kind: 'type', target: target(s, 'Legacy field'), text: '!!' }, { mode: 'background', timeoutMs: 1000 });
    expect(d.node('app.bungee.playground.notes', 'note-legacy').value).toBe('old!!');
    await d.act({ kind: 'key', combo: 'cmd+z' }, { mode: 'background', timeoutMs: 1000 });
    expect(d.node('app.bungee.playground.notes', 'note-legacy').value).toBe('old');
  });

  it('runs an app’s own shortcuts with what has focus', async () => {
    const seen: string[] = [];
    const d = new FakeDesktop({
      apps: [
        {
          appId: 'test.browser',
          name: 'Browser',
          windows: [{ title: 'Browser', root: [{ id: 'address', role: 'textfield', name: 'Address' }, { id: 'go', role: 'button', name: 'Go', isDefault: true }] }],
          behaviours: {
            'key:enter': ({ node }) => seen.push(`enter in ${node.id}`),
            'key:cmd+l': ({ desk }) => desk.focusNode('test.browser', 'address'),
          },
        },
      ],
    });
    await d.act({ kind: 'key', combo: 'cmd+l' }, { mode: 'background', timeoutMs: 1000 });
    await d.act({ kind: 'type', text: 'example.com' }, { mode: 'background', timeoutMs: 1000 });
    await d.act({ kind: 'key', combo: 'Return' }, { mode: 'background', timeoutMs: 1000 });
    expect(d.node('test.browser', 'address').value).toBe('example.com');
    // The app's own Enter ran instead of the default button.
    expect(seen).toEqual(['enter in address']);
    expect(d.app('test.browser').log).not.toContain('press:Go');
  });

  it('simulates a crash and a hang', async () => {
    const d = new FakeDesktop({ apps: [scenes.notesApp()] });
    d.hangNext(5000);
    await expect(d.snapshot({ maxElements: 10, timeoutMs: 20 })).rejects.toMatchObject({ code: 'timeout' });
    d.crash();
    await expect(d.windows()).rejects.toMatchObject({ code: 'died' });
  });

  it('delivers the person’s input to listeners', () => {
    const d = new FakeDesktop();
    const seen: string[] = [];
    const off = d.onUserInput((e) => seen.push(e.kind));
    d.simulateUserInput({ kind: 'mouse-move' });
    off();
    d.simulateUserInput({ kind: 'key', key: 'a' });
    expect(seen).toEqual(['mouse-move']);
  });

  it('delivers the talk key apart from the person’s input', () => {
    const d = new FakeDesktop({ now: () => 50 });
    const talk: string[] = [];
    const input: string[] = [];
    d.onUserInput((e) => input.push(e.kind));
    const off = d.onTalkKey((e) => talk.push(`${e.state}@${e.at}`));
    d.simulateTalkKey('down');
    d.simulateTalkKey('up', 90);
    off();
    d.simulateTalkKey('down');
    expect(talk).toEqual(['down@50', 'up@90']);
    expect(input).toEqual([]);
  });

  it('paints screenshots without Bungee’s windows and masks secure fields', async () => {
    const d = new FakeDesktop({ apps: [scenes.signUpApp(), scenes.bungeeOwnApp()] });
    const f = await d.screenshot({ maxEdge: 640 });
    expect(f.width).toBeLessThanOrEqual(640);
    expect(f.masked.length).toBe(1);
    expect(Buffer.from(f.png.subarray(1, 4)).toString()).toBe('PNG');
  });
});
