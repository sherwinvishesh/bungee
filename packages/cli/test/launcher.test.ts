import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT, main, type Io } from '../src/index';
import { MANIFEST, parseRelease, pickFile, progressBar, releaseLocation, type Release } from '../src/launcher';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const good = { version: '0.1.0', files: [{ os: 'darwin', arch: 'arm64', name: 'Bungee-0.1.0-mac-arm64.zip', sha256: 'a'.repeat(64), size: 10 }] };

describe('the release list', () => {
  it('accepts a plain list and picks this system’s build', () => {
    const r = parseRelease(good);
    expect(pickFile(r, 'darwin', 'arm64').name).toBe('Bungee-0.1.0-mac-arm64.zip');
    expect(() => pickFile(r, 'linux', 'x64')).toThrow(/no build for Linux on x64/);
  });

  it('refuses names that point anywhere but the release itself', () => {
    for (const name of ['../Bungee.zip', 'a/b.zip', '/etc/passwd', '.hidden.zip', 'x\\y.zip', 'a..zip', '']) {
      expect(() => parseRelease({ ...good, files: [{ ...good.files[0], name }] }), name).toThrow(/unsafe name/);
    }
  });

  it('refuses a missing checksum, an odd size, an unknown system and junk', () => {
    expect(() => parseRelease({ ...good, files: [{ ...good.files[0], sha256: 'abc' }] })).toThrow(/SHA-256/);
    expect(() => parseRelease({ ...good, files: [{ ...good.files[0], size: 0 }] })).toThrow(/size/);
    expect(() => parseRelease({ ...good, files: [{ ...good.files[0], os: 'beos' }] })).toThrow(/system/);
    expect(() => parseRelease({ ...good, version: 'latest' })).toThrow(/version/);
    expect(() => parseRelease({ ...good, files: [] })).toThrow(/no files/);
    expect(() => parseRelease('hello')).toThrow(/not an object/);
  });

  it('uses https, or plain http only on this computer', () => {
    expect(() => releaseLocation('http://example.com/releases')).toThrow(/https/);
    expect(() => releaseLocation('https://user:pw@example.com/')).toThrow(/passwords/);
    const l = releaseLocation('http://127.0.0.1:8080/r');
    expect(l.kind === 'url' && l.base.href).toBe('http://127.0.0.1:8080/r/');
    expect(releaseLocation('https://example.com/r/?x=1#y')).toMatchObject({ kind: 'url' });
    expect(releaseLocation('./release', '/tmp/project')).toEqual({ kind: 'dir', dir: '/tmp/project/release' });
  });

  it('draws a progress bar', () => {
    expect(progressBar(0, 100, 10)).toBe('[··········]   0%  1 KB of 1 KB');
    expect(progressBar(60 * 1048576, 120 * 1048576, 10)).toBe('[#####·····]  50%  60 MB of 120 MB');
  });
});

describe.skipIf(process.platform !== 'darwin')('installing from a release server', () => {
  let tmp: string;
  let server: Server;
  let base: string;
  const served = new Map<string, Buffer>();
  let zip: Buffer;
  let foreignZip: Buffer;

  const plist = (id: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>Bungee</string></dict></plist>\n`;

  /** A stand-in Bungee.app: the right shape, a symlink like Electron's frameworks have, and no real code. */
  function fakeApp(dir: string, id: string): Buffer {
    const app = join(dir, 'Bungee.app');
    mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
    mkdirSync(join(app, 'Contents', 'Frameworks', 'Thing.framework', 'Versions', 'A'), { recursive: true });
    writeFileSync(join(app, 'Contents', 'Info.plist'), plist(id));
    writeFileSync(join(app, 'Contents', 'MacOS', 'Bungee'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(app, 'Contents', 'Frameworks', 'Thing.framework', 'Versions', 'A', 'Thing'), 'x');
    symlinkSync('A', join(app, 'Contents', 'Frameworks', 'Thing.framework', 'Versions', 'Current'));
    const out = join(dir, 'app.zip');
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, out]);
    return readFileSync(out);
  }

  function release(files: { name: string; body: Buffer; sha?: string; size?: number }[]): Release {
    return { version: '0.1.0', files: files.map((f) => ({ os: 'darwin', arch: 'arm64', name: f.name, sha256: f.sha ?? sha(f.body), size: f.size ?? f.body.length })) };
  }

  function serve(dir: string, r: Release, bodies: Record<string, Buffer>) {
    served.clear();
    served.set(`/${dir}/${MANIFEST}`, Buffer.from(JSON.stringify(r)));
    for (const [n, b] of Object.entries(bodies)) served.set(`/${dir}/${n}`, b);
    return `${base}/${dir}`;
  }

  function io(env: NodeJS.ProcessEnv, answer?: string): Io & { text: () => string; opened: string[] } {
    let text = '';
    const opened: string[] = [];
    return {
      out: (s) => (text += s),
      err: (s) => (text += s),
      env,
      version: 'test',
      ...(answer !== undefined ? { ask: async () => answer } : {}),
      launcher: { place: { os: 'darwin', arch: 'arm64', env }, open: (a) => opened.push(a) },
      text: () => text,
      opened,
    };
  }

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'bungee-launcher-'));
    mkdirSync(join(tmp, 'a'));
    mkdirSync(join(tmp, 'b'));
    zip = fakeApp(join(tmp, 'a'), 'app.bungee.desktop');
    foreignZip = fakeApp(join(tmp, 'b'), 'com.example.other');
    server = createServer((req, res) => {
      const body = served.get(req.url ?? '');
      if (!body) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-length': body.length }).end(body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server?.close();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  const fresh = (name: string) => {
    const d = join(tmp, name);
    mkdirSync(join(d, 'home'), { recursive: true });
    return { BUNGEE_INSTALL_DIR: join(d, 'Applications'), BUNGEE_HOME: join(d, 'home') };
  };

  it('downloads, checks and installs the app for this user, keeping its symlinks', async () => {
    const env = fresh('ok');
    const where = serve('ok', release([{ name: 'Bungee-0.1.0-mac-arm64.zip', body: zip }]), { 'Bungee-0.1.0-mac-arm64.zip': zip });
    const t = io(env);
    expect(await main(['install', '--release', where, '--yes'], t)).toBe(EXIT.ok);
    expect(t.text()).toMatch(/Installed Bungee 0\.1\.0 at .*Bungee\.app\. Its checksum matched\./);
    const app = join(env.BUNGEE_INSTALL_DIR, 'Bungee.app');
    expect(readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8')).toContain('app.bungee.desktop');
    expect(lstatSync(join(app, 'Contents', 'Frameworks', 'Thing.framework', 'Versions', 'Current')).isSymbolicLink()).toBe(true);
    expect(readdirSync(env.BUNGEE_INSTALL_DIR)).toEqual(['Bungee.app']);
    // Now it is installed, plain `bungee` opens it.
    const o = io(env);
    expect(await main([], o)).toBe(EXIT.ok);
    expect(o.opened).toEqual([app]);
  });

  it('refuses a file that was changed after the list was made, and installs nothing', async () => {
    const env = fresh('tampered');
    const bad = Buffer.from(zip);
    bad[bad.length >> 1] = bad[bad.length >> 1]! ^ 0xff;
    const where = serve('tampered', release([{ name: 'Bungee-0.1.0-mac-arm64.zip', body: zip }]), { 'Bungee-0.1.0-mac-arm64.zip': bad });
    const t = io(env);
    expect(await main(['install', '--release', where, '--yes'], t)).toBe(EXIT.failed);
    expect(t.text()).toMatch(/does not match its checksum.*Refused, and nothing was installed/);
    expect(readdirSync(env.BUNGEE_INSTALL_DIR)).toEqual([]);
  });

  it('refuses a file larger than the list says', async () => {
    const env = fresh('long');
    const where = serve('long', release([{ name: 'Bungee-0.1.0-mac-arm64.zip', body: zip, size: zip.length - 100 }]), { 'Bungee-0.1.0-mac-arm64.zip': zip });
    const t = io(env);
    expect(await main(['install', '--release', where, '--yes'], t)).toBe(EXIT.failed);
    expect(t.text()).toMatch(/larger than the release says/);
    expect(readdirSync(env.BUNGEE_INSTALL_DIR)).toEqual([]);
  });

  it('refuses an archive whose app is not Bungee, even with a matching checksum', async () => {
    const env = fresh('foreign');
    const where = serve('foreign', release([{ name: 'Bungee-0.1.0-mac-arm64.zip', body: foreignZip }]), { 'Bungee-0.1.0-mac-arm64.zip': foreignZip });
    const t = io(env);
    expect(await main(['install', '--release', where, '--yes'], t)).toBe(EXIT.failed);
    expect(t.text()).toMatch(/is not Bungee/);
    expect(readdirSync(env.BUNGEE_INSTALL_DIR)).toEqual([]);
  });

  it('downloads nothing without a yes', async () => {
    const env = fresh('no');
    const where = serve('no', release([{ name: 'Bungee-0.1.0-mac-arm64.zip', body: zip }]), { 'Bungee-0.1.0-mac-arm64.zip': zip });
    expect(await main(['install', '--release', where], io(env, 'n'))).toBe(EXIT.stopped);
    const quiet = io(env);
    expect(await main(['install', '--release', where], quiet)).toBe(EXIT.needsPerson);
    expect(quiet.text()).toMatch(/Add --yes/);
    expect(existsSync(join(env.BUNGEE_INSTALL_DIR, 'Bungee.app'))).toBe(false);
  });

  it('installs from a folder too', async () => {
    const env = fresh('folder');
    const dir = join(tmp, 'folder', 'release');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'Bungee-0.1.0-mac-arm64.zip'), zip);
    writeFileSync(join(dir, MANIFEST), JSON.stringify(release([{ name: 'Bungee-0.1.0-mac-arm64.zip', body: zip }])));
    expect(await main(['install', '--release', dir, '--yes'], io(env))).toBe(EXIT.ok);
    expect(existsSync(join(env.BUNGEE_INSTALL_DIR, 'Bungee.app', 'Contents', 'MacOS', 'Bungee'))).toBe(true);
  });

  it('explains what to do when it is not installed and there is no release', async () => {
    const env = fresh('none');
    const t = io(env);
    expect(await main([], t)).toBe(EXIT.needsPerson);
    expect(t.text()).toMatch(/no public release to download yet[\s\S]*--release[\s\S]*--from-source/);
    const s = io(env);
    expect(await main(['install', '--from-source'], s)).toBe(EXIT.ok);
    expect(s.text()).toMatch(/npm ci[\s\S]*package\.mjs[\s\S]*bungee install --release \.\/release/);
  });

  it('uninstalls the app, and the settings only when asked', async () => {
    const env = fresh('remove');
    const where = serve('remove', release([{ name: 'Bungee-0.1.0-mac-arm64.zip', body: zip }]), { 'Bungee-0.1.0-mac-arm64.zip': zip });
    expect(await main(['install', '--release', where, '--yes'], io(env))).toBe(EXIT.ok);
    writeFileSync(join(env.BUNGEE_HOME, 'settings.json'), '{}');
    expect(await main(['uninstall'], io(env, 'no'))).toBe(EXIT.stopped);
    expect(existsSync(join(env.BUNGEE_INSTALL_DIR, 'Bungee.app'))).toBe(true);
    const t = io(env);
    expect(await main(['uninstall', '--yes'], t)).toBe(EXIT.ok);
    expect(t.text()).toMatch(/Your settings are kept/);
    expect(existsSync(join(env.BUNGEE_INSTALL_DIR, 'Bungee.app'))).toBe(false);
    expect(existsSync(join(env.BUNGEE_HOME, 'settings.json'))).toBe(true);
    expect(await main(['install', '--release', where, '--yes'], io(env))).toBe(EXIT.ok);
    expect(await main(['uninstall', '--data', '--yes'], io(env))).toBe(EXIT.ok);
    expect(existsSync(env.BUNGEE_HOME)).toBe(false);
  });
});
