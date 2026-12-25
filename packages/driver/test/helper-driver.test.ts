import { afterEach, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { DriverError, HelperDriver, parseTalkKey } from '../src';

const FAKE = fileURLToPath(new URL('./fixtures/fake-helper.mjs', import.meta.url));
const live: HelperDriver[] = [];

function helper(mode = 'normal', extra: Partial<ConstructorParameters<typeof HelperDriver>[0]> = {}): HelperDriver {
  const d = new HelperDriver({ command: process.execPath, args: [FAKE, mode], platform: 'darwin', startTimeoutMs: 2000, ...extra });
  live.push(d);
  return d;
}

afterEach(async () => {
  await Promise.all(live.splice(0).map((d) => d.close().catch(() => undefined)));
});

describe('HelperDriver', () => {
  it('starts, says hello and reports capabilities in plain words', async () => {
    const d = helper();
    const hello = await d.start();
    expect(hello.permissions.accessibility).toBe('granted');
    const caps = await d.capabilities();
    expect(caps).toMatchObject({ platform: 'darwin', screenshots: false, displays: [{ scale: 2 }] });
    expect(caps.notes.join(' ')).toContain('Screen Recording is off');
    // The Mac helper has no limits of its own to tell.
    expect(await d.limits()).toEqual([]);
  });

  it('paints over the secure fields from the latest look in every screenshot', async () => {
    const d = helper();
    await d.start();
    await d.snapshot({ maxElements: 50, timeoutMs: 1000 });
    const f = await d.screenshot({ maxEdge: 100, masks: [{ x: 1, y: 2, width: 3, height: 4 }] });
    const sent = JSON.parse(Buffer.from(f.png).toString('utf8')) as unknown[];
    expect(sent).toEqual([{ x: 1, y: 2, width: 3, height: 4 }, { x: 10, y: 20, width: 100, height: 20 }]);
    expect(f.png).toBeInstanceOf(Uint8Array);
  });

  it('names the behaviours being measured in a request, and sends the everyday request when there are none', async () => {
    const d = helper();
    await d.start();
    const sent = async (tryOut?: string[]) => JSON.parse((await d.act({ kind: 'key', combo: 'enter' }, { mode: 'drive', timeoutMs: 500, ...(tryOut ? { tryOut } : {}) })).detail!) as unknown;
    const everyday = { action: { kind: 'key', combo: 'enter' }, mode: 'drive', timeoutMs: 500 };
    expect(await sent()).toEqual(everyday);
    expect(await sent([])).toEqual(everyday);
    expect(await sent(['find-again'])).toEqual({ ...everyday, tryOut: ['find-again'] });
  });

  it('passes helper errors through with their code', async () => {
    const d = helper();
    await d.start();
    await expect(d.call('fail', {})).rejects.toMatchObject({ code: 'permission' });
    await expect(d.call('nope', {})).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('mutes for talking, and hands back what was muted to put it right', async () => {
    const d = helper();
    await d.start();
    const was = await d.quietSound(true);
    expect(was).toEqual({ device: 7, mute: true });
    expect(await d.quietSound(false, was)).toEqual({ restored: was });
  });

  it('times out a slow call without killing the helper', async () => {
    const d = helper();
    await d.start();
    await expect(d.call('hang', {}, 100)).rejects.toMatchObject({ code: 'timeout' });
    expect(d.alive).toBe(true);
    await expect(d.permissions()).rejects.toBeInstanceOf(DriverError); // the fake has no 'permissions'; still answered
  });

  it('reports a slow action as a timeout receipt, not as success', async () => {
    const d = helper('normal', { graceMs: 100 });
    await d.start();
    const r = await d.act({ kind: 'key', combo: 'slow' }, { mode: 'background', timeoutMs: 50 });
    expect(r).toMatchObject({ ok: false, reason: 'timeout' });
    expect(r.detail).toContain('may still have happened');
  });

  it('fails every waiting and later call with "died" when the helper crashes', async () => {
    const d = helper();
    await d.start();
    let why = '';
    d.onExit((w) => (why = w));
    const waiting = d.call('hang', {}, 5000);
    await expect(d.call('crash', {})).rejects.toMatchObject({ code: 'died' });
    await expect(waiting).rejects.toMatchObject({ code: 'died' });
    await expect(d.apps()).rejects.toMatchObject({ code: 'died' });
    expect(why).toContain('code 3');
    expect(d.alive).toBe(false);
    await d.releaseAll(); // never throws once the helper is gone
  });

  it('refuses to start when the helper never says ready or dies at once', async () => {
    await expect(helper('never-ready', { startTimeoutMs: 200 }).start()).rejects.toMatchObject({ code: 'timeout' });
    await expect(helper('die-at-start').start()).rejects.toMatchObject({ code: 'died' });
    await expect(new HelperDriver({ command: '/nonexistent/bungee-helper', platform: 'darwin' }).start()).rejects.toMatchObject({ code: 'died' });
  });

  it('turns listening on with the first listener and off with the last', async () => {
    const d = helper();
    await d.start();
    const seen: string[] = [];
    const off = d.onUserInput((e) => seen.push(`${e.kind}:${e.key}`));
    await new Promise((r) => setTimeout(r, 80));
    expect(seen).toEqual(['key:escape']);
    off();
  });

  it('passes on the talk key: down, up and cancel, and nothing malformed', async () => {
    const d = helper();
    await d.start();
    const seen: string[] = [];
    const input: string[] = [];
    d.onUserInput((e) => input.push(e.kind));
    const off = d.onTalkKey((e) => seen.push(`${e.state}@${e.at}`));
    expect(await d.talkKeyWorks()).toBe(true);
    await new Promise((r) => setTimeout(r, 80));
    expect(seen).toEqual(['down@1', 'up@2', 'down@3', 'cancel@4']);
    // Holding the talk key is not the person's input.
    expect(input).toEqual(['key']);
    off();
    expect(await d.talkKeyWorks()).toBe(false);
  });

  it('says so when the helper may not watch the talk key', async () => {
    const d = helper('no-talk');
    await d.start();
    d.onTalkKey(() => undefined);
    expect(await d.talkKeyWorks()).toBe(false);
  });

  it('reads talk-key lines strictly', () => {
    expect(parseTalkKey({ ev: 'talk', state: 'down', at: 5 })).toEqual({ state: 'down', at: 5 });
    expect(parseTalkKey({ ev: 'talk', state: 'cancel', at: 0 })).toEqual({ state: 'cancel', at: 0 });
    expect(parseTalkKey({ ev: 'talk', state: 'Down', at: 5 })).toBeNull();
    expect(parseTalkKey({ ev: 'talk', state: 'up', at: Number.NaN })).toBeNull();
    expect(parseTalkKey({ ev: 'talk', state: 'up', at: '5' })).toBeNull();
    expect(parseTalkKey({ ev: 'talk', at: 5 })).toBeNull();
  });

  it('restores state with one action per field and stops at the first failure', async () => {
    const d = helper();
    await d.start();
    const t = { snapshotId: 'm1', ref: 'e2' };
    const r = await d.setState(t, { value: 'old', checked: true });
    expect(r.ok).toBe(true);
    expect(JSON.parse(r.detail!)).toMatchObject({ action: { kind: 'setChecked', checked: true } });
    expect((await d.setState(t, {})).reason).toBe('not-supported');
  });

  it('closes cleanly: the helper exits when its input closes', async () => {
    const d = helper();
    await d.start();
    await d.close();
    expect(d.alive).toBe(false);
  });
});
