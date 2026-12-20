import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeDesktop, scenes, type DesktopDriver } from '@bungee/driver';
import { openDoor } from '../../../apps/desktop/src/engine/bench-door';
import { openRelay } from '../gauntlet/relay';
import { Watchdog, type Allowed, type Escape } from '../gauntlet/watchdog';

const NOTES = 'app.bungee.playground.notes';
const TOGGLES = 'app.bungee.playground.toggles';
const drive = { mode: 'drive', timeoutMs: 1000 } as const;
const look = { maxElements: 100, timeoutMs: 1000 };

function guarded(over: Partial<Allowed> = {}): { desk: FakeDesktop; d: DesktopDriver; dog: Watchdog; stops: Escape[] } {
  const desk = new FakeDesktop({ apps: [scenes.togglesApp(), scenes.notesApp()] });
  const stops: Escape[] = [];
  const allowed: Allowed = { pids: new Set(), appIds: new Set([TOGGLES]), names: new Set(['toggles']), hosts: new Set(['127.0.0.1:4000']), sandbox: '/work/sandbox', ...over };
  const dog = new Watchdog(desk, () => allowed, (e) => stops.push(e));
  return { desk, d: dog.driver(), dog, stops };
}

describe('the watchdog', () => {
  it('hides windows and apps that are not part of the test', async () => {
    const { d } = guarded();
    expect((await d.apps()).map((a) => a.appId)).toEqual([TOGGLES]);
    expect((await d.windows()).every((w) => w.app.appId === TOGGLES)).toBe(true);
    const front = await d.snapshot(look);
    expect(front.elements).toEqual([]);
    expect(front.app).toBeNull();
    expect((await d.snapshot({ ...look, appId: TOGGLES })).elements.length).toBeGreaterThan(0);
  });

  it('refuses keys, typing and clicks while another app is in front, and reports each', async () => {
    const { d, stops } = guarded();
    for (const a of [{ kind: 'key', combo: 'cmd+w' }, { kind: 'type', text: 'x' }, { kind: 'click', point: { x: 5, y: 5 } }, { kind: 'closeWindow', window: 'none' }] as const) await d.act(a, drive);
    expect(stops.map((s) => s.action)).toEqual(['key', 'type', 'click']);
  });

  it('refuses a ref from a window it hid', async () => {
    const { desk, d, stops } = guarded();
    const s = await desk.snapshot(look);
    const r = await d.act({ kind: 'press', target: { snapshotId: s.id, ref: s.elements[1]!.ref } }, drive);
    expect(r.ok).toBe(false);
    expect(stops).toHaveLength(1);
  });

  it('goes by process when an app id is shared with the owner’s own copy', async () => {
    const pids = new Set<number>();
    const { desk, d } = guarded({ appIds: new Set(), pids });
    expect(await d.apps()).toEqual([]);
    pids.add((await desk.apps()).find((a) => a.appId === NOTES)!.pid);
    expect((await d.apps()).map((a) => a.appId)).toEqual([NOTES]);
  });

  it('hands over nothing from a window that names the owner', async () => {
    const { desk, d, dog, stops } = guarded();
    const words = (await desk.snapshot({ ...look, appId: TOGGLES })).elements.map((e) => e.name).find((n) => n.length > 3)!;
    const g = guarded({ personal: new RegExp(words.slice(0, 4), 'i') });
    const s = await g.d.snapshot({ ...look, appId: TOGGLES });
    expect(s.elements).toEqual([]);
    expect(s.window).toBeNull();
    expect(g.dog.exposed).toBe(true);
    await expect(g.d.screenshot({ maxLongEdge: 800 } as never)).rejects.toThrow();
    expect((await d.snapshot({ ...look, appId: TOGGLES })).elements.length).toBeGreaterThan(0);
    expect(dog.exposed).toBe(false);
    expect(stops).toEqual([]);
  });

  it('leaves the owner’s folders out of a file panel that is on the test’s folder, and stops for any other', async () => {
    const panel = (folder: string) => async (d: FakeDesktop, o: Parameters<FakeDesktop['snapshot']>[0]) => {
      const s = await FakeDesktop.prototype.snapshot.call(d, o);
      const e = (ref: string, role: string, name: string, more: object = {}) => ({ ...s.elements[0]!, ref, role, name, ...more }) as (typeof s.elements)[number];
      return { ...s, elements: [e('e1', 'list', 'sidebar'), e('e2', 'listitem', 'robin.reed', { parent: 'e1' }), e('e3', 'text', 'Letters', { parent: 'e2' }), e('e4', 'list', 'files'), e('e5', 'text', 'harbour.txt', { parent: 'e4' }), e('e6', 'popup', 'Where:', { value: folder })] };
    };
    for (const [folder, ours] of [['sandbox', true], ['Letters', false]] as const) {
      const g = guarded({ personal: /robin/i });
      const real = panel(folder);
      g.desk.snapshot = (o) => real(g.desk, o);
      const s = await g.d.snapshot({ ...look, appId: TOGGLES });
      expect(s.elements.map((x) => x.name)).toEqual(ours ? ['files', 'harbour.txt', 'Where:'] : []);
      expect(g.dog.exposed).toBe(!ours);
      await expect(g.d.screenshot({ maxLongEdge: 800 } as never)).rejects.toThrow();
    }
  });

  it('keeps addresses, files and app names to the test’s own', async () => {
    const { d, stops } = guarded();
    await d.act({ kind: 'openPath', path: '/work/sandbox/../private.txt' }, drive);
    await d.act({ kind: 'openPath', path: '/work/sandbox-2/a.txt' }, drive);
    await d.act({ kind: 'openUrl', url: 'https://example.com/', appId: TOGGLES }, drive);
    await d.act({ kind: 'openUrl', url: 'http://127.0.0.1:4001/', appId: TOGGLES }, drive);
    await d.act({ kind: 'openApp', name: 'Mail' }, drive);
    await d.act({ kind: 'quitApp', appId: NOTES }, drive);
    expect(stops).toHaveLength(6);
    await d.act({ kind: 'openUrl', url: 'http://127.0.0.1:4000/a', appId: TOGGLES }, drive);
    expect(stops).toHaveLength(6);
  });
});

describe('the test door', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bd-'));
  const path = join(dir, 'd.sock');
  let close: (() => void) | null = null;
  afterEach(() => close?.());

  it('carries driver calls and pictures, and turns away a wrong token', async () => {
    const desk = new FakeDesktop({ apps: [scenes.togglesApp()] });
    const server = openDoor(path, 'right-token', desk);
    close = () => {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    };
    await new Promise((r) => server.once('listening', r));
    await expect(openRelay(path, 'wrong-token')).rejects.toThrow(/test door/);
    const d = await openRelay(path, 'right-token');
    const s = await d.snapshot(look);
    expect(s.elements.length).toBeGreaterThan(0);
    expect((await d.screenshot({ maxEdge: 100 })).png).toBeInstanceOf(Uint8Array);
    await d.close();
    await expect(d.apps()).rejects.toThrow();
  });
});
