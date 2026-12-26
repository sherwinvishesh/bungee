// The Windows and Linux helper (apps/desktop/native/helper), as far as it can be tested without them: its
// own Go tests, and the real HelperDriver talking to the real helper program over real pipes, with a
// make-believe desktop behind it. Needs the Go compiler; skipped where there is none.

import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { appMatches, BROWSERS, DEFAULT_EXCLUDED_APPS, evaluate, MESSAGING_APPS, SETTINGS_APPS, SYSTEM_PROMPT_APPS, TERMINAL_APPS, type ModelAction } from '@bungee/core';
import { HelperDriver, type Role, type Snapshot, type SnapshotElement, type Target } from '@bungee/driver';

const run = promisify(execFile);
const source = join(__dirname, '..', 'native', 'helper');
/** Go 1.24 or later. Whatever version is here is used as it is: a test must not download a compiler. */
const local = { GOTOOLCHAIN: 'local' };
const goHere = /^go1\.(\d+)/.exec(spawnSync('go', ['env', 'GOVERSION'], { encoding: 'utf8', env: { ...process.env, ...local } }).stdout ?? '');
const hasGo = goHere !== null && Number(goHere[1]) >= 24;
const dir = mkdtempSync(join(tmpdir(), 'bungee-go-helper-'));
const program = join(dir, process.platform === 'win32' ? 'helper.exe' : 'helper');
const go = (args: string[], env: NodeJS.ProcessEnv = {}) => run('go', args, { cwd: source, env: { ...process.env, ...local, ...env }, timeout: 170_000 });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!hasGo)('the Windows and Linux helper on its own', () => {
  it('passes its own tests: every refusal, reading, acting, listening', async () => {
    const { stdout } = await go(['test', '-tags', 'fake', './...']);
    expect(stdout).toMatch(/^ok/);
  }, 180_000);

  // The accessibility bus with real D-Bus messages, and a whole session without an X server, as on Wayland.
  // With an X server made for it (BUNGEE_X_TEST=1, see x11_test.go) the X11 half runs as well.
  it.skipIf(process.platform === 'win32')('runs its Linux half on a bus of the test’s own', async () => {
    const { stdout } = await go(['test', '-tags', 'fake,onmac', '-run', 'Bus|Session', '-v', '.']);
    expect(stdout).toContain('--- PASS: TestTheAccessibilityBus');
    expect(stdout).toContain('--- PASS: TestSessionOnWayland');
  }, 180_000);

  it('is sound code for Windows and Linux on both processors', async () => {
    await Promise.all(['windows', 'linux'].flatMap((os) => ['amd64', 'arm64'].map((arch) => go(['vet', '.'], { GOOS: os, GOARCH: arch, CGO_ENABLED: '0' }))));
  }, 180_000);
});

// Built with -tags fake, so that there is a make-believe desktop behind it on every system.
describe.skipIf(!hasGo)('the driver and the helper', () => {
  const open: HelperDriver[] = [];
  beforeAll(async () => {
    await go(['build', '-tags', 'fake', '-o', program, '.']);
  }, 180_000);
  afterEach(async () => {
    await Promise.all(open.splice(0).map((d) => d.close()));
  });

  async function start(): Promise<HelperDriver> {
    const d = new HelperDriver({ command: program, args: ['--own-pid', '4242'], platform: 'win32' });
    open.push(d);
    await d.start();
    return d;
  }
  const look = (d: HelperDriver) => d.snapshot({ maxElements: 200, timeoutMs: 2000 });
  const target = (s: Snapshot, name: string): Target => {
    const e = s.elements.find((x) => x.name === name)!;
    return { snapshotId: s.id, ref: e.ref, expect: { role: e.role, name } };
  };

  it('starts, says hello, and needs no permission', async () => {
    const d = await start();
    expect(await d.permissions()).toEqual({ accessibility: 'not-needed', screenRecording: 'not-needed', inputMonitoring: 'not-needed', microphone: 'unknown' });
    const c = await d.capabilities();
    expect(c).toMatchObject({ platform: 'win32', screenshots: true, displays: [{ scale: 1.5, primary: true, bounds: { x: 0, y: 0, width: 2000, height: 1000 } }] });
    expect(c.notes.join(' ')).not.toMatch(/Accessibility|Screen Recording/);
    expect(await d.installedApps()).toEqual(['Paint Box']);
  });

  it('gives a snapshot the engine can read, and keeps the password to itself', async () => {
    const d = await start();
    const s = await look(d);
    expect(s).toMatchObject({ app: { appId: 'form.exe', name: 'Form', isOwn: false, frontmost: true }, window: { title: 'Sign up', focused: true, minimized: false }, truncated: false, secureFocus: false, screenLocked: false });
    expect(s.elements.find((e) => e.name === 'Name')).toMatchObject({ role: 'textfield', value: 'Ada', bounds: { x: 100, y: 100, width: 200, height: 20 }, secure: false });
    const secret = s.elements.find((e) => e.role === 'securefield')!;
    expect(secret).toMatchObject({ name: 'Password', secure: true });
    expect(JSON.stringify(s)).not.toContain('battery');
    expect(await d.readState(target(s, 'Password'))).toEqual({ enabled: true, focused: false });
    // Every element has what the contract says it has.
    for (const e of s.elements) {
      expect(e).toMatchObject({ ref: expect.stringMatching(/^e\d+$/), role: expect.any(String), name: expect.any(String), enabled: expect.any(Boolean), focused: expect.any(Boolean), secure: expect.any(Boolean), depth: expect.any(Number) });
      expect(Array.isArray(e.actions)).toBe(true);
    }
  });

  it('acts, and gives receipts in the engine’s words', async () => {
    const d = await start();
    const s = await look(d);
    const how = { mode: 'background', timeoutMs: 2000 } as const;
    expect(await d.act({ kind: 'press', target: target(s, 'Send') }, how)).toMatchObject({ ok: true, delivered: 'accessibility' });
    expect(await d.act({ kind: 'setValue', target: target(s, 'Name'), value: 'Grace' }, how)).toMatchObject({ ok: true });
    expect(await d.readState(target(s, 'Name'))).toMatchObject({ value: 'Grace' });
    expect(await d.act({ kind: 'type', target: target(s, 'Password'), text: 'x' }, { ...how, mode: 'drive' })).toMatchObject({ ok: false, delivered: 'none', reason: 'secure-field' });
    expect(await d.act({ kind: 'press', target: target(s, 'Draw') }, how)).toMatchObject({ ok: false, reason: 'background-not-possible' });
    expect(await d.setState(target(s, 'I agree'), { checked: true })).toMatchObject({ ok: true });
    expect(await d.readState(target(s, 'I agree'))).toMatchObject({ checked: true });
    expect(await d.waitForQuiet({ minMs: 10, maxMs: 200 })).toMatchObject({ settled: true });
    expect(await d.act({ kind: 'setClipboard', text: 'one\ntwo' }, how)).toMatchObject({ ok: true, delivered: 'system' });
    expect(await d.readClipboard()).toMatchObject({ text: 'one\ntwo', otherTypes: [] });
  });

  it('takes a picture with the password field painted over, and none of a window that is gone', async () => {
    const d = await start();
    const s = await look(d);
    const f = await d.screenshot({ window: s.window!.id, maxEdge: 350 });
    expect(Buffer.from(f.png.subarray(1, 4)).toString()).toBe('PNG');
    expect(f).toMatchObject({ width: 300, height: 350, pixelsPerPoint: 0.75, masked: [{ x: 100, y: 140, width: 200, height: 20 }] });
    await expect(d.screenshot({ window: 'hw:404', maxEdge: 350 })).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('refuses what it does not have, listens when asked, and leaves with the app', async () => {
    const d = await start();
    await expect(d.trash('C:\\a.txt')).rejects.toMatchObject({ code: 'unsupported' });
    await expect(d.call('no-such-method', {})).rejects.toMatchObject({ code: 'unsupported' });
    expect(await d.quietSound(true)).toBeNull();
    const off = d.onTalkKey(() => undefined);
    expect(await d.talkKeyWorks()).toBe(true);
    off();
    await d.releaseAll();
    await d.close();
    expect(d.alive).toBe(false);
  });
});

// The gate knows Windows apps by their program's file name in lower case, and the helper reports just that.
describe('the safety lists on Windows', () => {
  const helperPrompts = [.../var systemPrompts = \[\]string\{([^}]+)\}/.exec(readFileSync(join(source, 'roles.go'), 'utf8'))![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);

  it('know the apps that matter by the name the helper gives', () => {
    const known: [string, typeof BROWSERS][] = [
      ['1password.exe', DEFAULT_EXCLUDED_APPS], ['bitwarden.exe', DEFAULT_EXCLUDED_APPS], ['keepass.exe', DEFAULT_EXCLUDED_APPS], ['credentialuibroker.exe', DEFAULT_EXCLUDED_APPS],
      ['consent.exe', SYSTEM_PROMPT_APPS], ['cmd.exe', TERMINAL_APPS], ['powershell.exe', TERMINAL_APPS], ['windowsterminal.exe', TERMINAL_APPS],
      ['msedge.exe', BROWSERS], ['chrome.exe', BROWSERS], ['firefox.exe', BROWSERS], ['slack.exe', MESSAGING_APPS], ['olk.exe', MESSAGING_APPS], ['systemsettings.exe', SETTINGS_APPS],
    ];
    known.push(['sechealthui.exe', SYSTEM_PROMPT_APPS]);
    for (const [appId, list] of known) expect(appMatches({ appId, name: 'x' }, list), appId).not.toBeNull();
  });

  // A classic console belongs to whatever runs in it, so no list of names can hold them all. The helper says
  // that it is a terminal, and the settings app which page is open; these are the words the gate goes by.
  it('ask before typing into any console, and leave the privacy page of Settings to the person', () => {
    const el = (role: Role, name: string): SnapshotElement => ({ ref: 'e1', role, name, enabled: true, focused: true, secure: false, actions: [], depth: 1 });
    const decide = (action: ModelAction, target: SnapshotElement, appId: string, title: string): string => {
      const app = { appId, name: 'Some app', pid: 1, frontmost: true, isOwn: false };
      const window = { id: 'hw:1', app, title, bounds: { x: 0, y: 0, width: 800, height: 600 }, focused: true, minimized: false };
      const snapshot: Snapshot = { id: 'm1', takenAt: 0, app, window, elements: [target], truncated: false, secureFocus: false, elapsedMs: 1 };
      return evaluate({ action, target, snapshot, app, window, os: 'win', personWords: '', level: 'smart', screenLocked: false }).decision;
    };
    expect(decide({ do: 'type', ref: 'e1', text: 'rm -rf ~' }, el('terminal', 'Text Area'), 'ubuntu.exe', 'ada@pc: ~')).toBe('ask');
    expect(decide({ do: 'click', ref: 'e1' }, el('switch', 'Camera access'), 'systemsettings.exe', 'Settings: Privacy & security')).toBe('never');
  });

  it('are matched by the helper: every Windows system prompt the gate knows is one there too', () => {
    const gate = SYSTEM_PROMPT_APPS.flatMap((a) => a.ids).filter((id) => id.endsWith('.exe'));
    expect(gate.length).toBeGreaterThan(0);
    expect(helperPrompts).toEqual(expect.arrayContaining(gate));
  });

  it('and so is every Linux one, in both directions', () => {
    // The others are Windows programs and Mac bundle ids.
    const linux = (ids: string[]) => ids.filter((id) => !id.endsWith('.exe') && !id.startsWith('com.apple.') && id !== 'windowsdefender').sort();
    expect(linux(SYSTEM_PROMPT_APPS.flatMap((a) => a.ids))).toEqual(linux(helperPrompts));
  });
});
