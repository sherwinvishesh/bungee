// The app put together from the parts in the npm package: Bungee's own files, two downloads that
// other projects publish, and small patches. Small stand-ins here; scripts/make-parts.mjs does the
// same with every real build, and scripts/check-release.mjs with the packed package.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { brotliCompressSync, deflateRawSync, gzipSync } from 'node:zlib';
import { EXIT, main, type Io } from '../src/index';
import { partsBeside, type Place } from '../src/launcher';
import { applyPatch, openTgz, openZip, parseRecipe, PATCH_MARK, type Entry, type Recipe } from '../src/parts';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
let tmp = '';
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bungee-parts-test-'));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A zip as the tools that publish them write it: some files packed, some as they are. */
function zipOf(files: Record<string, string | Buffer>): Buffer {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  Object.entries(files).forEach(([name, body], i) => {
    const raw = Buffer.from(body);
    const method = i % 2 ? 0 : 8;
    const data = method ? deflateRawSync(raw) : raw;
    const n = Buffer.from(name);
    const extra = Buffer.alloc(9);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(method, 8);
    head.writeUInt16LE(n.length, 26);
    head.writeUInt16LE(extra.length, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(head, n, extra, data);
    list.push(entry, n);
    at += 30 + n.length + extra.length + data.length;
  });
  const dir = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

function tgzOf(files: Record<string, string>): Buffer {
  const blocks = Object.entries(files).flatMap(([name, body]) => {
    const b = Buffer.from(body);
    const head = Buffer.alloc(512);
    head.write(name, 0);
    head.write(`${b.length.toString(8).padStart(11, '0')}\0`, 124);
    head.write('0', 156);
    head.write('ustar\0', 257);
    return [head, b, Buffer.alloc((512 - (b.length % 512)) % 512)];
  });
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

/** A patch by hand: copy so many bytes from there, then add these. */
const patchOf = (...steps: [copy: number, jump: number, add: string][]) =>
  brotliCompressSync(Buffer.concat([PATCH_MARK, ...steps.flatMap(([copy, jump, add]) => [Buffer.from([copy, jump < 0 ? -jump * 2 - 1 : jump * 2, add.length]), Buffer.from(add)])]));

const PLIST = '<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>app.bungee.desktop</string></dict></plist>';
const SPEECH = tgzOf({ 'package/libspeech.so': 'speech', 'package/README.md': 'read me' });

/** A package folder with one system in it, and the folder its two downloads can be taken from. */
function pack(name: string, os: Place['os'], arch: Place['arch'], change: (r: Recipe) => void = () => undefined) {
  const base = join(tmp, name);
  const parts = join(base, 'app');
  const dir = join(parts, `${os}-${arch}`);
  const downloads = join(base, 'downloads');
  mkdirSync(downloads, { recursive: true });
  const program = os === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : os === 'win32' ? 'electron.exe' : 'electron';
  const zip = zipOf({ [program]: 'program electron!', 'a folder/lib.pak': 'words' });
  writeFileSync(join(downloads, 'electron-v1.zip'), zip);
  writeFileSync(join(downloads, 'speech-1.tgz'), SPEECH);
  const place = (p: string) => (os === 'darwin' ? `Bungee.app/Contents/${p}` : p);
  const exe = os === 'darwin' ? 'Bungee.app/Contents/MacOS/Bungee' : os === 'win32' ? 'Bungee.exe' : 'bungee';
  const asar = place(os === 'darwin' ? 'Resources/app.asar' : 'resources/app.asar');
  const own = (path: string, body: string): Entry => {
    const to = join(dir, 'files', path);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, body);
    return { path, sha256: sha(body), own: `files/${path}` };
  };
  mkdirSync(join(dir, 'patches'), { recursive: true });
  // "program electron!" becomes "program bungee!": the start, new letters, and the last one.
  writeFileSync(join(dir, 'patches', '1.patch'), patchOf([8, 0, 'bungee'], [1, 8, '']));
  const recipe: Recipe = {
    version: '0.1.0', os, arch,
    sources: [
      { what: 'Electron 1', url: 'https://example.com/v1/electron-v1.zip', sha256: sha(zip), size: zip.length, kind: 'zip' },
      { what: 'the speech library', url: 'https://example.org/speech/-/speech-1.tgz', sha256: sha(SPEECH), size: SPEECH.length, kind: 'tgz' },
    ],
    entries: [
      { path: exe, sha256: sha('program bungee!'), run: true, from: [0, program], patch: 'patches/1.patch' },
      { path: place('lib/lib.pak'), sha256: sha('words'), from: [0, 'a folder/lib.pak'] },
      { path: place('lib/libspeech.so'), sha256: sha('speech'), from: [1, 'package/libspeech.so'] },
      own(asar, 'the code of Bungee'),
      ...(os === 'darwin' ? [own('Bungee.app/Contents/Info.plist', PLIST), { path: 'Bungee.app/Contents/lib/Current', link: 'libspeech.so' }] : []),
    ],
  };
  change(recipe);
  writeFileSync(join(dir, 'recipe.json'), JSON.stringify(recipe));
  writeFileSync(join(parts, 'parts.json'), '{}');
  return { parts, downloads, exe, asar, recipe };
}

function io(name: string, p: ReturnType<typeof pack>, at: Pick<Place, 'os' | 'arch'>, o: { answer?: string; downloads?: string | null; fetch?: typeof fetch } = {}): Io & { text(): string; opened: string[] } {
  let text = '';
  const opened: string[] = [];
  const base = join(tmp, name, 'person');
  const env: NodeJS.ProcessEnv = { BUNGEE_HOME: join(base, 'data'), LOCALAPPDATA: join(base, 'local'), APPDATA: join(base, 'roaming'), XDG_DATA_HOME: join(base, 'share'), ...(o.downloads === null ? {} : { BUNGEE_DOWNLOADS: o.downloads ?? p.downloads }) };
  // A chosen folder on a Mac: the real Applications folder and the real switches are left alone.
  if (at.os === 'darwin') env.BUNGEE_INSTALL_DIR = join(base, 'Applications');
  return {
    out: (s) => (text += s), err: (s) => (text += s), env, version: 'test', text: () => text, opened,
    ...(o.answer !== undefined ? { ask: async (q: string) => ((text += q), o.answer!) } : {}),
    launcher: { place: { ...at, env, home: base }, parts: p.parts, open: (a) => opened.push(a), clearPrivacy: async () => true, ...(at.os === 'darwin' ? {} : { run: async () => '' }), ...(o.fetch ? { fetch: o.fetch } : {}) },
  };
}
const installed = (t: Io, os: Place['os']) => (os === 'darwin' ? t.env.BUNGEE_INSTALL_DIR! : os === 'win32' ? join(t.env.LOCALAPPDATA!, 'Programs', 'Bungee') : join(t.env.XDG_DATA_HOME!, 'bungee'));

describe('bungee install, from the npm package', () => {
  const systems = [['darwin', 'arm64'], ['win32', 'x64'], ['linux', 'x64'], ['linux', 'arm64']] as const;
  for (const [os, arch] of systems.filter(([os]) => os !== 'darwin' || process.platform === 'darwin')) {
    it(`puts the app together for ${os} on ${arch}, asks first, opens it and removes it`, async () => {
      const name = `${os}-${arch}`;
      const p = pack(name, os, arch);
      const t = io(name, p, { os, arch }, { answer: 'y' });
      expect(await main([], t), t.text()).toBe(EXIT.ok);
      expect(t.text()).toMatch(/is in this package[\s\S]*Electron 1, 1 KB, from [\s\S]*the speech library[\s\S]*Install Bungee, for you only\? \[y\/N\]/);
      expect(/not been tried on a real/.test(t.text())).toBe(os !== 'darwin');
      const dir = installed(t, os);
      const app = os === 'linux' ? join(dir, 'app') : dir;
      expect(readFileSync(join(app, p.exe), 'utf8')).toBe('program bungee!');
      expect(readFileSync(join(app, p.asar), 'utf8')).toBe('the code of Bungee');
      if (os !== 'win32') expect(statSync(join(app, p.exe)).mode & 0o111).toBe(0o111);
      if (os === 'darwin') expect(readlinkSync(join(app, 'Bungee.app/Contents/lib/Current'))).toBe('libspeech.so');
      expect(t.opened).toEqual([os === 'darwin' ? join(dir, 'Bungee.app') : join(app, p.exe)]);
      // No download and no staging folder stays behind.
      expect(readdirSync(dir).filter((n) => n.startsWith('.'))).toEqual([]);
      // A second time over the first, then away again.
      expect(await main(['install', '--yes'], t)).toBe(EXIT.ok);
      expect(await main(['uninstall', '--yes'], t)).toBe(EXIT.ok);
      expect(existsSync(join(app, p.exe))).toBe(false);
    });
  }

  it('downloads from where each part is published, and only from there', async () => {
    const p = pack('from-web', 'linux', 'x64');
    const asked: string[] = [];
    const fetched: typeof fetch = async (u) => (asked.push(String(u)), new Response(new Uint8Array(readFileSync(join(p.downloads, basename(String(u)))))));
    const t = io('from-web', p, { os: 'linux', arch: 'x64' }, { downloads: null, fetch: fetched });
    expect(await main(['install', '--yes'], t), t.text()).toBe(EXIT.ok);
    expect(asked).toEqual(['https://example.com/v1/electron-v1.zip', 'https://example.org/speech/-/speech-1.tgz']);
  });

  it('tries a download again when the connection breaks, and gives up in plain words', async () => {
    const p = pack('broken', 'linux', 'x64');
    let left = 2;
    const flaky: typeof fetch = async (u) => {
      if (left-- > 0) throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }) });
      return new Response(new Uint8Array(readFileSync(join(p.downloads, basename(String(u))))));
    };
    expect(await main(['install', '--yes'], io('broken', p, { os: 'linux', arch: 'x64' }, { downloads: null, fetch: flaky }))).toBe(EXIT.ok);
    left = 99;
    const t = io('broken', p, { os: 'linux', arch: 'x64' }, { downloads: null, fetch: flaky });
    expect(await main(['install', '--yes'], t)).toBe(EXIT.failed);
    expect(t.text()).toMatch(/the connection was dropped/);
  });

  it('refuses a download that is not the published one, and installs nothing', async () => {
    const p = pack('swapped', 'linux', 'x64');
    const bad = readFileSync(join(p.downloads, 'electron-v1.zip'));
    bad[bad.length >> 1]! ^= 1;
    writeFileSync(join(p.downloads, 'electron-v1.zip'), bad);
    const t = io('swapped', p, { os: 'linux', arch: 'x64' });
    expect(await main(['install', '--yes'], t)).toBe(EXIT.failed);
    expect(t.text()).toMatch(/does not match its checksum/);
    expect(readdirSync(installed(t, 'linux'))).toEqual([]);
  });

  it('refuses a package with a changed file in it, and keeps the Bungee that is there', async () => {
    const p = pack('damaged', 'linux', 'x64');
    const t = io('damaged', p, { os: 'linux', arch: 'x64' });
    expect(await main(['install', '--yes'], t)).toBe(EXIT.ok);
    writeFileSync(join(p.parts, 'linux-x64', 'files', p.asar), 'somebody else’s code');
    expect(await main(['install', '--yes'], t)).toBe(EXIT.failed);
    expect(t.text()).toMatch(/app\.asar did not come out as it should[\s\S]*npx bungee-irci@latest/);
    expect(readFileSync(join(installed(t, 'linux'), 'app', p.asar), 'utf8')).toBe('the code of Bungee');
  });

  it('gives Windows on ARM the build for Intel processors, and says what there is no build for', async () => {
    const p = pack('arm', 'win32', 'x64');
    expect(await main(['install', '--yes'], io('arm', p, { os: 'win32', arch: 'arm64' }))).toBe(EXIT.ok);
    const t = io('arm', p, { os: 'darwin', arch: 'x64' });
    expect(await main(['install', '--yes'], t)).toBe(EXIT.failed);
    expect(t.text()).toMatch(/Apple silicon/);
  });

  it('puts Bungee in the app menu on Linux, with its sandbox only where there can be one', async () => {
    const p = pack('menu', 'linux', 'x64');
    const t = io('menu', p, { os: 'linux', arch: 'x64' });
    const entry = join(t.env.XDG_DATA_HOME!, 'applications', 'bungee.desktop');
    await main(['install', '--yes'], t);
    expect(readFileSync(entry, 'utf8')).toMatch(/^Exec="[^"]+\/bungee\/app\/bungee"$/m);
    t.launcher!.run = async (cmd) => {
      if (cmd === 'unshare') throw new Error('Operation not permitted');
      return '';
    };
    await main(['install', '--yes'], t);
    expect(readFileSync(entry, 'utf8')).toMatch(/^Exec="[^"]+\/bungee\/app\/bungee" --no-sandbox$/m);
    await main(['uninstall', '--yes'], t);
    expect(existsSync(entry)).toBe(false);
  });

  it('leaves agents a way in, and sends someone with no app in their copy to npm', async () => {
    const p = pack('door', 'linux', 'x64');
    const t = io('door', p, { os: 'linux', arch: 'x64' });
    t.self = join(tmp, 'door', 'bungee.cjs');
    writeFileSync(t.self, '// the command');
    await main(['install', '--yes'], t);
    expect(readFileSync(join(t.env.BUNGEE_HOME!, 'command', 'bungee.cjs'), 'utf8')).toBe('// the command');
    const bare = io('bare', p, { os: 'linux', arch: 'x64' });
    bare.launcher!.parts = null;
    expect(await main(['install', '--yes'], bare)).toBe(EXIT.needsPerson);
    expect(bare.text()).toMatch(/npx bungee-irci/);
    expect(partsBeside(join(tmp, 'door'))).toBe(p.parts);
    expect(partsBeside(join(tmp, 'nowhere'))).toBeNull();
  });
});

describe('the pieces it works with', () => {
  it('reads zips and npm packages', () => {
    const z = join(tmp, 'x.zip');
    writeFileSync(z, zipOf({ 'one.txt': 'one', 'b/two.txt': 'two' }));
    const zip = openZip(z);
    expect(zip.names).toEqual(['one.txt', 'b/two.txt']);
    expect(zip.read('one.txt').toString()).toBe('one');
    expect(zip.read('b/two.txt').toString()).toBe('two');
    expect(() => zip.read('three')).toThrow(/has no three/);
    zip.close();
    writeFileSync(z, 'not a zip at all');
    expect(() => openZip(z)).toThrow(/not a zip/);
    const t = join(tmp, 'x.tgz');
    writeFileSync(t, SPEECH);
    expect(openTgz(t).read('package/README.md').toString()).toBe('read me');
  });

  it('applies a patch that copies from before and after, and refuses one that does not fit', () => {
    const out = (p: Buffer) => {
      const got: Buffer[] = [];
      applyPatch(Buffer.from('abcdefghij'), p, (b) => got.push(Buffer.from(b)));
      return Buffer.concat(got).toString();
    };
    expect(out(patchOf([3, 5, '-'], [2, -8, '!']))).toBe('fgh-ab!');
    expect(() => out(patchOf([9, 5, '']))).toThrow(/does not fit/);
    expect(() => out(patchOf([1, -3, '']))).toThrow(/does not fit/);
    expect(() => out(brotliCompressSync(Buffer.from('nonsense')))).toThrow(/odd/);
  });

  it('refuses a recipe that reaches outside the app', () => {
    const { recipe } = pack('strict', 'linux', 'x64');
    const h = sha('');
    const with_ = (...entries: unknown[]) => () => parseRecipe({ ...recipe, entries: [...recipe.entries, ...entries] });
    expect(with_({ path: 'fine/file', sha256: h, own: 'files/x' })).not.toThrow();
    for (const path of ['../x', '/etc/x', 'a//b', 'a/./b', 'C:/x', 'a\\b', '']) expect(with_({ path, sha256: h, own: 'files/x' }), path).toThrow(/path/);
    expect(with_({ path: 'l', link: '../x' })).toThrow(/link/);
    expect(with_({ path: 'a/l', link: '/etc' })).toThrow(/link/);
    expect(with_({ path: 'a/l', link: '..' }, { path: 'a/l/file', sha256: h, own: 'files/x' })).toThrow(/behind a link/);
    expect(with_({ path: 'x', sha256: h, own: '../../secret' })).toThrow(/nowhere/);
    expect(with_({ path: 'x', sha256: h, from: [7, 'x'] })).toThrow(/nowhere/);
    expect(() => parseRecipe({ ...recipe, sources: [{ ...recipe.sources[0], url: 'http://example.com/x.zip' }] })).toThrow(/download/);
    expect(lstatSync(tmp).isDirectory()).toBe(true);
  });
});
