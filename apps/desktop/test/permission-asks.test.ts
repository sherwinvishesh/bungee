import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AskLog, buildId, bundleIdFrom, ownBundleId } from '../src/main/permission-asks';

const dirs: string[] = [];
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), 'bungee-asks-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('permission asks', () => {
  it('shows the system request once per build, then opens the pane', () => {
    const path = join(dir(), 'asks.json');
    const log = new AskLog(path, 'build-a');
    expect(log.mark('accessibility')).toBe(true);
    expect(log.mark('accessibility')).toBe(false);
    expect(new AskLog(path, 'build-a').has('accessibility')).toBe(true);
    expect(new AskLog(path, 'build-a').has('screenRecording')).toBe(false);
    // A new build is a new app to the system, so it asks again.
    expect(new AskLog(path, 'build-b').mark('accessibility')).toBe(true);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('forgets a pane after a reset, and survives a broken file', () => {
    const path = join(dir(), 'asks.json');
    const log = new AskLog(path, 'x');
    log.mark('screenRecording');
    log.forget('screenRecording');
    expect(new AskLog(path, 'x').has('screenRecording')).toBe(false);
    const bad = join(dir(), 'bad.json');
    writeFileSync(bad, '{not json');
    expect(new AskLog(bad, 'x').mark('accessibility')).toBe(true);
    expect(JSON.parse(readFileSync(bad, 'utf8'))).toEqual(['accessibility@x']);
  });

  it('derives the build from the signature seal and reads the bundle id', () => {
    const exe = '/Applications/Bungee.app/Contents/MacOS/Bungee';
    const a = buildId(exe, () => Buffer.from('seal one'));
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(buildId(exe, () => Buffer.from('seal two'))).not.toBe(a);
    expect(buildId(exe, () => { throw new Error('none'); })).toBeNull();
    const plist = '<dict>\n\t<key>CFBundleIdentifier</key>\n\t<string>app.bungee.desktop</string>\n</dict>';
    expect(bundleIdFrom(plist)).toBe('app.bungee.desktop');
    expect(bundleIdFrom('<key>CFBundleIdentifier</key><string>bad id; rm</string>')).toBeNull();
    expect(ownBundleId(exe, (p) => (p.endsWith('/Contents/Info.plist') ? plist : ''))).toBe('app.bungee.desktop');
  });
});
