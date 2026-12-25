import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT, main, type Io } from '../src/index';
import { exec, install, MANIFEST, parseRelease, pickFile, progressBar, readRelease, realArch, reasonOf, releaseLocation, sweepLeftovers, tooOld, type Place, type Release } from '../src/launcher';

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

describe('the computer it runs on', () => {
  it('sees Apple silicon behind a Node built for Intel', () => {
    expect(realArch('darwin', 'x64', () => true)).toBe('arm64');
    expect(realArch('darwin', 'x64', () => false)).toBe('x64');
    expect(realArch('darwin', 'arm64', () => false)).toBe('arm64');
    expect(realArch('linux', 'x64', () => true)).toBe('x64');
  });

  it('tells an Intel Mac why there is no build for it', () => {
    expect(() => pickFile(parseRelease(good), 'darwin', 'x64')).toThrow(/Apple silicon.*Intel/);
  });

  it('knows a macOS that is too old, and assumes nothing when the version is not known', () => {
    const at = (osRelease?: string): Place => ({ os: 'darwin', arch: 'arm64', env: {}, ...(osRelease ? { osRelease } : {}) });
    expect(tooOld(at('22.6.0'))).toMatch(/macOS 14/);
    expect(tooOld(at('23.0.0'))).toBeNull();
    expect(tooOld(at('25.3.0'))).toBeNull();
    expect(tooOld(at())).toBeNull();
  });

  it('gives the reason of a failure in plain words, from the cause Node hides', () => {
    const failed = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(`${code} x`), { code }) });
    expect(reasonOf(failed('ENOTFOUND'))).toMatch(/internet connection/);
    expect(reasonOf(failed('UND_ERR_SOCKET'))).toBe('the connection was dropped');
    expect(reasonOf(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }))).toBe('the disk is full');
    expect(reasonOf(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe('it took too long');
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

  /** A stand-in Bungee.app: the right shape, a symlink like Electron's frameworks have, and no real code. A seal stands for a signed build. */
  function fakeApp(dir: string, id: string, seal?: string): Buffer {
    const app = join(dir, 'Bungee.app');
    mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
    if (seal) {
      mkdirSync(join(app, 'Contents', '_CodeSignature'));
      writeFileSync(join(app, 'Contents', '_CodeSignature', 'CodeResources'), seal);
    }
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

  /**
   * Every test gets a stand-in for clearing the system's privacy entries: the real one works by
   * bundle id, so it would clear the switches of the Bungee this computer actually uses.
   */
  function io(env: NodeJS.ProcessEnv, answer?: string, at?: Place): Io & { text: () => string; opened: string[]; cleared: { app: string; there: boolean }[] } {
    let text = '';
    const opened: string[] = [];
    const cleared: { app: string; there: boolean }[] = [];
    return {
      out: (s) => (text += s),
      err: (s) => (text += s),
      env,
      version: 'test',
      ...(answer !== undefined ? { ask: async () => answer } : {}),
      launcher: {
        place: at ?? { os: 'darwin', arch: 'arm64', env },
        open: (a) => opened.push(a),
        clearPrivacy: async (app) => {
          cleared.push({ app, there: existsSync(app) });
          return true;
        },
      },
      text: () => text,
      opened,
      cleared,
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
    expect(s.text()).toMatch(/npm ci[\s\S]*package\.mjs[\s\S]*node packages\/cli\/dist\/bungee\.cjs install --release \.\/release/);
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
    const u = io(env);
    expect(await main(['uninstall', '--data', '--yes'], u)).toBe(EXIT.ok);
    expect(existsSync(env.BUNGEE_HOME)).toBe(false);
    // A chosen install folder is a test or a second copy; the system's lists belong to every copy.
    expect([...t.cleared, ...u.cleared]).toEqual([]);
  });

  const BUILD = 'Bungee-0.1.0-mac-arm64.zip';
  const chosen = (name: string) => {
    const d = join(tmp, name);
    mkdirSync(join(d, 'home'), { recursive: true });
    return { dir: join(d, 'apps'), env: { BUNGEE_HOME: join(d, 'home'), BUNGEE_INSTALL_DIR: join(d, 'apps') } };
  };

  it('stops before any download on a macOS that is too old', async () => {
    const { dir, env } = chosen('old-mac');
    const where = serve('old-mac', release([{ name: BUILD, body: zip }]), { [BUILD]: zip });
    const t = io(env, undefined, { os: 'darwin', arch: 'arm64', env, osRelease: '22.6.0' });
    expect(await main(['install', '--release', where, '--yes'], t)).toBe(EXIT.failed);
    expect(t.text()).toMatch(/needs macOS 14/);
    expect(existsSync(dir)).toBe(false);
  });

  it('never replaces another app that has the same name', async () => {
    const { dir, env } = chosen('stranger');
    mkdirSync(dir);
    execFileSync('/bin/cp', ['-R', join(tmp, 'b', 'Bungee.app'), dir]);
    const where = serve('stranger', release([{ name: BUILD, body: zip }]), { [BUILD]: zip });
    const t = io(env);
    expect(await main(['install', '--release', where, '--yes'], t)).toBe(EXIT.failed);
    expect(t.text()).toMatch(/it is not Bungee/);
    expect(readFileSync(join(dir, 'Bungee.app', 'Contents', 'Info.plist'), 'utf8')).toContain('com.example.other');
  });

  it('refuses a release list other than the one it was published with', async () => {
    const { env } = chosen('pinned');
    const list = release([{ name: BUILD, body: zip }]);
    const l = releaseLocation(serve('pinned', list, { [BUILD]: zip }));
    expect((await readRelease(l, fetch, sha(Buffer.from(JSON.stringify(list))))).version).toBe('0.1.0');
    const swapped = releaseLocation(serve('pinned', release([{ name: BUILD, body: foreignZip }]), { [BUILD]: foreignZip }));
    let asked = false;
    const go = install(swapped, { os: 'darwin', arch: 'arm64', env }, { pinned: sha(Buffer.from(JSON.stringify(list))), confirm: async () => (asked = true) });
    await expect(go).rejects.toThrow(/not the one this launcher was published with/);
    expect(asked).toBe(false);
  });

  it('says in plain words that a download broke off, on a line of its own, and leaves nothing', async () => {
    const { dir, env } = chosen('dropped');
    const big = Buffer.alloc(400_000, 1);
    const where = serve('dropped', release([{ name: BUILD, body: big }]), {});
    const t = io(env);
    t.tty = true;
    t.launcher!.fetch = async (u, init) => {
      if (!String(u).endsWith('.zip')) return fetch(u, init);
      let sent = false;
      return new Response(
        new ReadableStream({
          pull(c) {
            if (sent) return c.error(new TypeError('terminated', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) }));
            sent = true;
            c.enqueue(new Uint8Array(big.subarray(0, 200_000)));
          },
        }),
      );
    };
    expect(await main(['install', '--release', where, '--yes'], t)).toBe(EXIT.failed);
    expect(t.text()).toMatch(/\n[^\r\n]*stopped at 195 KB of 391 KB: the connection was dropped\. Nothing was installed\. Run the same command again\./);
    expect(t.text()).not.toMatch(/terminated/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('clears what an interrupted install left behind, and nothing else', () => {
    const dir = join(tmp, 'leftovers');
    const old = new Date(Date.now() - 2 * 60 * 60_000);
    for (const n of ['.bungee-install-old', '.bungee-install-new', 'Bungee.app.old-123', 'Bungee.app', 'Other.app.old-1']) {
      mkdirSync(join(dir, n), { recursive: true });
      if (n !== '.bungee-install-new') utimesSync(join(dir, n), old, old);
    }
    expect(sweepLeftovers(dir).sort()).toEqual(['.bungee-install-old', 'Bungee.app.old-123']);
    expect(readdirSync(dir).sort()).toEqual(['.bungee-install-new', 'Bungee.app', 'Other.app.old-1']);
    expect(sweepLeftovers(join(tmp, 'not-there'))).toEqual([]);
  });

  /** An install in the person's own place: no chosen folder, a home of its own. */
  const ownPlace = (name: string) => {
    const d = join(tmp, name);
    mkdirSync(join(d, 'home'), { recursive: true });
    const env = { BUNGEE_HOME: join(d, 'home') };
    const at: Place = { os: 'darwin', arch: 'arm64', env, home: join(d, 'user') };
    return { env, at, app: join(d, 'user', 'Applications', 'Bungee.app') };
  };

  it('clears Bungee from the privacy lists and forgets its asks before it removes the app', async () => {
    const { env, at, app } = ownPlace('own-remove');
    const where = serve('own-remove', release([{ name: 'Bungee-0.1.0-mac-arm64.zip', body: zip }]), { 'Bungee-0.1.0-mac-arm64.zip': zip });
    expect(await main(['install', '--release', where, '--yes'], io(env, undefined, at))).toBe(EXIT.ok);
    writeFileSync(join(env.BUNGEE_HOME, 'permission-asks.json'), '["accessibility@x"]');
    writeFileSync(join(env.BUNGEE_HOME, 'settings.json'), '{}');
    const t = io(env, undefined, at);
    expect(await main(['uninstall', '--yes'], t)).toBe(EXIT.ok);
    // macOS takes the bundle id only while the app is there, so the entries go first.
    expect(t.cleared).toEqual([{ app, there: true }]);
    expect(existsSync(app)).toBe(false);
    expect(existsSync(join(env.BUNGEE_HOME, 'permission-asks.json'))).toBe(false);
    expect(existsSync(join(env.BUNGEE_HOME, 'settings.json'))).toBe(true);
    expect(t.text()).toMatch(/Privacy & Security/);
  });

  it('clears the old switches when a different build replaces the installed one, and not for the same build', async () => {
    const { env, at, app } = ownPlace('own-upgrade');
    mkdirSync(join(tmp, 'seal-a'));
    mkdirSync(join(tmp, 'seal-b'));
    const a = fakeApp(join(tmp, 'seal-a'), 'app.bungee.desktop', 'build a');
    const b = fakeApp(join(tmp, 'seal-b'), 'app.bungee.desktop', 'build b');
    const from = (name: string, body: Buffer) => serve(name, release([{ name: 'Bungee-0.1.0-mac-arm64.zip', body }]), { 'Bungee-0.1.0-mac-arm64.zip': body });
    const first = io(env, undefined, at);
    expect(await main(['install', '--release', from('up-a1', a), '--yes'], first)).toBe(EXIT.ok);
    const same = io(env, undefined, at);
    expect(await main(['install', '--release', from('up-a2', a), '--yes'], same)).toBe(EXIT.ok);
    // Nothing was there, but a copy deleted by hand leaves its switches behind.
    expect(first.cleared).toEqual([{ app, there: true }]);
    expect(same.cleared).toEqual([]);
    const next = io(env, undefined, at);
    expect(await main(['install', '--release', from('up-b', b), '--yes'], next)).toBe(EXIT.ok);
    expect(next.cleared).toEqual([{ app, there: true }]);
    expect(next.text()).toMatch(/new build[\s\S]*Privacy & Security/);
  });

  it('keeps the switches when the new build comes from the same signer, which macOS treats as the same app', async () => {
    const { env, at } = ownPlace('own-signed');
    mkdirSync(join(tmp, 'signed-a'));
    mkdirSync(join(tmp, 'signed-b'));
    const a = fakeApp(join(tmp, 'signed-a'), 'app.bungee.desktop', 'signed a');
    const b = fakeApp(join(tmp, 'signed-b'), 'app.bungee.desktop', 'signed b');
    const from = (name: string, body: Buffer) => serve(name, release([{ name: 'Bungee-0.1.0-mac-arm64.zip', body }]), { 'Bungee-0.1.0-mac-arm64.zip': body });
    /** The system's tools, with codesign answering as it would for this signer. */
    const signer = (rule: string): Io => {
      const t = io(env, undefined, at);
      t.launcher!.run = (cmd, args) => (cmd.endsWith('codesign') ? Promise.resolve(rule) : exec(cmd, args));
      return t;
    };
    const mine = 'designated => identifier "app.bungee.desktop" and anchor apple generic and certificate leaf[subject.OU] = AB12CD34EF\n';
    const install = async (name: string, body: Buffer, rule: string) => {
      const t = signer(rule) as ReturnType<typeof io>;
      expect(await main(['install', '--release', from(name, body), '--yes'], t)).toBe(EXIT.ok);
      return t.cleared.length;
    };
    expect(await install('sg-1', a, mine)).toBe(1);
    expect(await install('sg-2', b, mine)).toBe(0);
    // An ad hoc app is known by its own hash, so the next build is a different app to macOS.
    expect(await install('sg-3', a, '# designated => cdhash H"0123456789abcdef0123456789abcdef01234567"\n')).toBe(1);
  });
});
