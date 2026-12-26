// Finding, installing, opening and removing the Bungee app, for `bungee`,
// `bungee install` and `bungee uninstall`. The npm package holds what is Bungee's
// own, for every system (parts.ts); `--release` names a finished build instead.
// Nothing is downloaded without the person's yes. A download is used only after
// its size and SHA-256 match what was written down for it, and Bungee is
// installed for this user only, without admin rights.

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, createReadStream, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble, PartsError, recipeFor, type Recipe } from './parts';

/** The list of files in a release, next to them at the release location. */
export const MANIFEST = 'bungee-release.json';
export const APP_ID = 'app.bungee.desktop';
/** The app's parts, beside this program in the npm package (scripts/pack-npm.mjs). None in a source build. */
export function partsBeside(program: string | undefined = typeof __dirname === 'string' ? __dirname : undefined): string | null {
  const dir = program ? join(program, 'app') : null;
  return dir && existsSync(join(dir, 'parts.json')) ? dir : null;
}

export type Os = 'darwin' | 'linux' | 'win32';
export type CpuArch = 'arm64' | 'x64';

export interface ReleaseFile {
  os: Os;
  arch: CpuArch;
  name: string;
  sha256: string;
  size: number;
}

export interface Release {
  version: string;
  files: ReleaseFile[];
}

export class LauncherError extends Error {
  constructor(
    readonly code: 'no-release' | 'needs-yes' | 'bad-release' | 'refused' | 'no-build' | 'failed',
    message: string,
  ) {
    super(message);
  }
}

const MAX_MANIFEST = 256 * 1024;
const MAX_ARTIFACT = 2 * 1024 * 1024 * 1024;
const OS_WORDS: Record<Os, string> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };

/** Checks a release list strictly. Anything unexpected is refused, not guessed at. */
export function parseRelease(raw: unknown): Release {
  const bad = (why: string): never => {
    throw new LauncherError('bad-release', `The release list is not valid: ${why}.`);
  };
  if (!raw || typeof raw !== 'object') return bad('it is not an object');
  const r = raw as Record<string, unknown>;
  if (typeof r.version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,40})?$/.test(r.version)) return bad('the version is missing or odd');
  if (!Array.isArray(r.files) || r.files.length === 0 || r.files.length > 64) return bad('it lists no files, or too many');
  const files = r.files.map((f: unknown, i): ReleaseFile => {
    if (!f || typeof f !== 'object') return bad(`file ${i + 1} is not an object`);
    const x = f as Record<string, unknown>;
    if (x.os !== 'darwin' && x.os !== 'linux' && x.os !== 'win32') return bad(`file ${i + 1} has an unknown system`);
    if (x.arch !== 'arm64' && x.arch !== 'x64') return bad(`file ${i + 1} has an unknown processor`);
    // A bare file name: no folders, so a hostile list cannot point outside the release.
    if (typeof x.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(x.name) || x.name.includes('..')) return bad(`file ${i + 1} has an unsafe name`);
    if (typeof x.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(x.sha256)) return bad(`file ${i + 1} has no SHA-256`);
    if (typeof x.size !== 'number' || !Number.isInteger(x.size) || x.size <= 0 || x.size > MAX_ARTIFACT) return bad(`file ${i + 1} has an odd size`);
    return { os: x.os, arch: x.arch, name: x.name, sha256: x.sha256, size: x.size };
  });
  return { version: r.version, files };
}

export type Location = { kind: 'url'; base: URL } | { kind: 'dir'; dir: string };

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** Where a release is: an https address, a plain http one on this computer only, or a folder. */
export function releaseLocation(where: string, cwd = process.cwd()): Location {
  if (/^https?:\/\//i.test(where)) {
    let u: URL;
    try {
      u = new URL(where);
    } catch {
      throw new LauncherError('bad-release', `${where} is not a web address.`);
    }
    if (u.username || u.password) throw new LauncherError('bad-release', 'Leave names and passwords out of the release address.');
    if (u.protocol === 'http:' && !isLoopback(u.hostname)) throw new LauncherError('bad-release', 'Use an https address. Plain http is allowed only on this computer.');
    if (!u.pathname.endsWith('/')) u.pathname += '/';
    u.search = '';
    u.hash = '';
    return { kind: 'url', base: u };
  }
  const dir = where.startsWith('file:') ? fileURLToPath(where) : resolve(cwd, where);
  return { kind: 'dir', dir };
}

export function describeLocation(l: Location): string {
  return l.kind === 'url' ? l.base.host : l.dir;
}

const REASONS: Record<string, string> = {
  ENOTFOUND: 'the address could not be looked up, so check the internet connection',
  EAI_AGAIN: 'the address could not be looked up, so check the internet connection',
  ECONNREFUSED: 'the connection was refused',
  ECONNRESET: 'the connection was dropped',
  EPIPE: 'the connection was dropped',
  ETIMEDOUT: 'it took too long',
  ENETUNREACH: 'there is no internet connection',
  EHOSTUNREACH: 'there is no internet connection',
  UND_ERR_CONNECT_TIMEOUT: 'it took too long to connect',
  UND_ERR_SOCKET: 'the connection was dropped',
  ENOSPC: 'the disk is full',
  EACCES: 'this account may not write there',
  EPERM: 'this account may not write there',
  EROFS: 'that disk can only be read',
};

/** Why something failed, in a few plain words. Node keeps the real cause of a failed request one level down. */
export function reasonOf(e: unknown): string {
  const cause = e instanceof Error && e.cause instanceof Error ? e.cause : null;
  const code = (cause as NodeJS.ErrnoException | null)?.code ?? (e as NodeJS.ErrnoException | null)?.code;
  if (code && REASONS[code]) return REASONS[code];
  if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) return 'it took too long';
  return (cause?.message || (e instanceof Error ? e.message : String(e))).replace(/[.\s]+$/, '');
}

function checkFinalUrl(res: Response): void {
  if (!res.url) return;
  const u = new URL(res.url);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u.hostname))) throw new LauncherError('refused', 'The release address redirected to a plain http address. Refused.');
}

export async function readRelease(l: Location, f: typeof fetch = fetch): Promise<Release> {
  let text: string;
  if (l.kind === 'dir') {
    const p = join(l.dir, MANIFEST);
    if (!existsSync(p)) throw new LauncherError('bad-release', `There is no ${MANIFEST} in ${l.dir}.`);
    if (statSync(p).size > MAX_MANIFEST) throw new LauncherError('bad-release', 'The release list is too large.');
    text = readFileSync(p, 'utf8');
  } else {
    let res: Response;
    try {
      res = await f(new URL(MANIFEST, l.base), { signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      throw new LauncherError('failed', `Could not reach ${l.base.host}: ${reasonOf(e)}. Nothing was downloaded.`);
    }
    checkFinalUrl(res);
    if (!res.ok) throw new LauncherError('bad-release', `${l.base.host} has no release list (HTTP ${res.status}).`);
    let body: Buffer;
    try {
      body = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      throw new LauncherError('failed', `The release list from ${l.base.host} did not arrive: ${reasonOf(e)}. Nothing was downloaded.`);
    }
    if (body.length > MAX_MANIFEST) throw new LauncherError('bad-release', 'The release list is too large.');
    text = body.toString('utf8');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new LauncherError('bad-release', 'The release list is not valid JSON.');
  }
  return parseRelease(raw);
}

const intelMac = (os: Os, arch: CpuArch): string => (os === 'darwin' && arch === 'x64' ? ' Bungee is built for Macs with Apple silicon (M1 and later), and this Mac has an Intel processor.' : '');

/** The build for this system, preferring the app archive over installers. */
export function pickFile(r: Release, os: Os, arch: CpuArch): ReleaseFile {
  const ok = r.files.filter((f) => f.os === os && f.arch === arch);
  const want = os === 'darwin' ? /\.zip$/ : os === 'linux' ? /\.AppImage$/ : /\.zip$/;
  const f = ok.find((x) => want.test(x.name));
  if (!f) {
    throw new LauncherError('no-build', `Release ${r.version} has no build for ${OS_WORDS[os]} on ${arch}.${intelMac(os, arch)}`);
  }
  return f;
}

export type Progress = (done: number, total: number) => void;

/**
 * Copies one release file to `dest`, hashing it on the way. The file is kept
 * only if its size and SHA-256 match the release list; otherwise it is deleted
 * and the install stops.
 */
export async function fetchChecked(l: Location, file: ReleaseFile, dest: string, progress?: Progress, f: typeof fetch = fetch): Promise<void> {
  const hash = createHash('sha256');
  let bytes = 0;
  let fd: number | null = openSync(dest, 'w', 0o600);
  const take = (chunk: Uint8Array) => {
    bytes += chunk.byteLength;
    if (bytes > file.size) throw new LauncherError('refused', `${file.name} is larger than the release says. Refused.`);
    hash.update(chunk);
    writeSync(fd!, chunk);
    progress?.(bytes, file.size);
  };
  try {
    if (l.kind === 'dir') {
      const p = join(l.dir, file.name);
      if (!existsSync(p)) throw new LauncherError('bad-release', `${file.name} is not in ${l.dir}.`);
      for await (const chunk of createReadStream(p)) take(chunk as Buffer);
    } else {
      const res = await f(new URL(file.name, l.base), { signal: AbortSignal.timeout(30 * 60_000) });
      checkFinalUrl(res);
      if (!res.ok || !res.body) throw new LauncherError('failed', `Could not download ${file.name} (HTTP ${res.status}).`);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        take(value);
      }
    }
    if (bytes !== file.size) throw new LauncherError('refused', `${file.name} is ${bytes} bytes, but the release says ${file.size}. Refused.`);
    const got = hash.digest('hex');
    if (got !== file.sha256) throw new LauncherError('refused', `${file.name} does not match its checksum. It may have been changed or damaged. Refused, and nothing was installed.`);
    closeSync(fd);
    fd = null;
  } catch (e) {
    if (fd !== null) closeSync(fd);
    rmSync(dest, { force: true });
    if (e instanceof LauncherError) throw e;
    throw new LauncherError('failed', `${file.name} stopped at ${sizeWords(bytes)} of ${sizeWords(file.size)}: ${reasonOf(e)}. Nothing was installed. Run the same command again.`);
  }
}

export interface Place {
  os: Os;
  arch: CpuArch;
  env: NodeJS.ProcessEnv;
  home?: string;
  /** The system's own version, as os.release() gives it. Left out, nothing is assumed about it. */
  osRelease?: string;
}

/** The processor a computer really has. A Node built for Intel runs on Apple silicon through Rosetta and calls itself x64. */
export function realArch(os: Os, arch: string, hasAppleSilicon: () => boolean): CpuArch {
  return arch === 'arm64' || (os === 'darwin' && hasAppleSilicon()) ? 'arm64' : 'x64';
}

/** The build of Windows 10 that has everything the app and its installer use: version 1803. */
const OLDEST_WINDOWS = 17134;

/** Why this system is too old for the build, or null. The Mac app needs macOS 14, whose kernel is Darwin 23. */
export function tooOld(p: Place): string | null {
  if (!p.osRelease) return null;
  if (p.os === 'win32') {
    const [major, , build] = p.osRelease.split('.').map(Number);
    const old = Number.isInteger(major) && (major! < 10 || (major === 10 && Number.isInteger(build) && build! < OLDEST_WINDOWS));
    return old ? 'Bungee needs Windows 10, version 1803 or later, and this computer runs an older Windows. Nothing was downloaded.' : null;
  }
  if (p.os !== 'darwin') return null;
  const major = Number(p.osRelease.split('.')[0]);
  return Number.isInteger(major) && major < 23 ? 'Bungee needs macOS 14 (Sonoma) or later, and this Mac runs an older macOS. Nothing was downloaded.' : null;
}

const STAGING = '.bungee-install-';
const LEFT_BEHIND = /^(?:\.bungee-install-.+|(?:Bungee\.app|Bungee\.AppImage|app)\.old-\d+)$/;

/**
 * Removes what an interrupted install left in the install folder: only names this launcher
 * makes, and only ones over an hour old, so an install running beside this one is left alone.
 */
export function sweepLeftovers(dir: string, now = Date.now()): string[] {
  const gone: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return gone;
  }
  for (const n of names) {
    if (!LEFT_BEHIND.test(n)) continue;
    const at = join(dir, n);
    try {
      if (now - statSync(at).mtimeMs < 60 * 60_000) continue;
      rmSync(at, { recursive: true, force: true });
      gone.push(n);
    } catch {
      continue;
    }
  }
  return gone;
}

/** Where a per-user install goes. BUNGEE_INSTALL_DIR moves it, for tests or a custom place. */
export function installDir(p: Place): string {
  if (p.env.BUNGEE_INSTALL_DIR) return resolve(p.env.BUNGEE_INSTALL_DIR);
  const home = p.home ?? homedir();
  if (p.os === 'darwin') return join(home, 'Applications');
  if (p.os === 'win32') return join(p.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Programs', 'Bungee');
  return join(p.env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'bungee');
}

/** The app inside an install folder: what gets opened. On Linux it may also be one AppImage file, from `--release`. */
export function appIn(dir: string, os: Os): string {
  return os === 'darwin' ? join(dir, 'Bungee.app') : os === 'win32' ? join(dir, 'Bungee.exe') : join(dir, 'app', 'bungee');
}
const appImageIn = (dir: string): string => join(dir, 'Bungee.AppImage');

export type Exec = (cmd: string, args: string[]) => Promise<string>;

export const exec: Exec = (cmd, args) =>
  new Promise((ok, fail) => {
    execFile(cmd, args, { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (e, out, err) => (e ? fail(new Error(`${cmd} failed: ${String(err || e.message).trim()}`)) : ok(String(out))));
  });

/** Whether a Mac app at this path is Bungee, by its bundle identifier. */
async function isBungeeApp(app: string, run: Exec): Promise<boolean> {
  if (!existsSync(join(app, 'Contents', 'Info.plist'))) return false;
  const id = await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')]).catch(() => '');
  return id.trim() === APP_ID;
}

/** An installed Bungee: the per-user place first, then the system-wide one. */
export async function findApp(p: Place, run: Exec = exec): Promise<string | null> {
  if (p.os === 'darwin') {
    const mine = appIn(installDir(p), p.os);
    // A chosen install folder is the only place looked at.
    const places = p.env.BUNGEE_INSTALL_DIR ? [mine] : [mine, '/Applications/Bungee.app'];
    for (const app of places) if (await isBungeeApp(app, run)) return app;
    return null;
  }
  return findIn(installDir(p), p.os);
}

/**
 * On Windows the install folder is the app, and a person may have chosen a folder with other things in it.
 * So what an install puts there is written down, and only that is ever replaced or removed.
 */
const WINDOWS_FILES = 'bungee-files.json';

/** What an earlier install put in a folder: plain names in that folder. Null when there is no list, or one this launcher did not write. */
function installedNames(dir: string): string[] | null {
  try {
    const { files } = JSON.parse(readFileSync(join(dir, WINDOWS_FILES), 'utf8')) as { files: unknown };
    if (!Array.isArray(files) || files.length === 0 || files.length > 500) return null;
    const plain = (n: unknown): n is string => typeof n === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_. -]{0,127}$/.test(n) && !n.includes('..');
    return files.every(plain) && files.includes('Bungee.exe') ? files : null;
  } catch {
    return null;
  }
}

/** Puts an unpacked Windows app in its folder: the old one is moved aside whole, and back again if anything goes wrong. */
function swapWindowsApp(built: string, dir: string, staging: string): void {
  const names = readdirSync(built);
  const before = installedNames(dir) ?? [];
  const taken = names.filter((n) => existsSync(join(dir, n)) && !before.includes(n));
  if (taken.length) {
    throw new LauncherError('refused', `${dir} already holds ${taken.slice(0, 3).join(', ')}${taken.length > 3 ? ' and more' : ''}, which this command did not put there, so it is not Bungee’s to replace. Move it away, or choose an empty folder with BUNGEE_INSTALL_DIR. Nothing was changed.`);
  }
  const aside = join(staging, 'old');
  mkdirSync(aside);
  const done: [from: string, to: string][] = [];
  const move = (from: string, to: string) => {
    renameSync(from, to);
    done.push([from, to]);
  };
  try {
    for (const n of before) if (existsSync(join(dir, n))) move(join(dir, n), join(aside, n));
    if (existsSync(join(dir, WINDOWS_FILES))) move(join(dir, WINDOWS_FILES), join(aside, WINDOWS_FILES));
    for (const n of names) move(join(built, n), join(dir, n));
    writeFileSync(join(dir, WINDOWS_FILES), JSON.stringify({ files: names.sort() }, null, 2) + '\n');
  } catch (e) {
    for (const [from, to] of done.reverse()) renameSync(to, from);
    throw new LauncherError('failed', `Bungee could not be put in place: ${reasonOf(e)}. If Bungee is open, quit it from its tray icon and run this again. The Bungee that was there is unchanged.`);
  }
}

/** Removes an installed app. On Windows that is what the install put in the folder, and the folder itself once it is empty. */
export function removeApp(app: string, os: Os): void {
  if (os !== 'win32') {
    // On Linux the app is a folder of its own, unless it is one AppImage file.
    rmSync(os === 'linux' && basename(app) === 'bungee' ? dirname(app) : app, { recursive: true, force: true });
    return;
  }
  const dir = dirname(app);
  const names = installedNames(dir);
  if (!names) throw new LauncherError('refused', `The Bungee in ${dir} was not installed by this command, so it can't tell which files are Bungee's. Quit Bungee and delete that folder yourself.`);
  // The program first: if it is still running, Windows refuses here, with everything else in place.
  try {
    for (const n of ['Bungee.exe', ...names.filter((x) => x !== 'Bungee.exe'), WINDOWS_FILES]) rmSync(join(dir, n), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch (e) {
    throw new LauncherError('failed', `Bungee could not be removed: ${reasonOf(e)}. If it is open, quit it from its tray icon and run this again.`);
  }
  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
}

/** Unpacks a checked build from a release into `unpacked`, and says where the app is in it. */
async function unpackBuild(archive: string, file: ReleaseFile, p: Place, unpacked: string, run: Exec): Promise<string> {
  if (p.os === 'darwin') {
    // ditto keeps the app's symlinks and permissions, which Electron's frameworks need.
    await run('/usr/bin/ditto', ['-x', '-k', archive, unpacked]);
    const top = readdirSync(unpacked).filter((n) => n !== '__MACOSX');
    if (top.length !== 1 || top[0] !== 'Bungee.app') throw new LauncherError('refused', `${file.name} does not hold just Bungee.app. Refused.`);
    return join(unpacked, 'Bungee.app');
  }
  if (p.os === 'linux') {
    const built = join(unpacked, 'Bungee.AppImage');
    renameSync(archive, built);
    chmodSync(built, 0o755);
    return built;
  }
  // Windows 10 and later ship bsdtar, which reads zip archives. It is named by its full path:
  // a bare 'tar' would be looked for in the current folder first, where anyone could plant one.
  const tar = join(p.env.SystemRoot ?? process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');
  if (!existsSync(tar)) throw new LauncherError('failed', `Windows' own tar.exe was not found at ${tar}, so the download cannot be unpacked.`);
  await run(tar, ['-xf', archive, '-C', unpacked]);
  return unpacked;
}

/**
 * Puts a complete app where Bungee lives. It was put together beside the old one, which is
 * swapped out only now, and back in if anything goes wrong.
 */
async function putInPlace(built: string, what: string, p: Place, staging: string, run: Exec): Promise<string> {
  const dir = installDir(p);
  if (p.os === 'win32') {
    for (const part of ['Bungee.exe', join('resources', 'app.asar')]) if (!existsSync(join(built, part))) throw new LauncherError('refused', `${what} does not hold ${part}, so it is not Bungee. Refused.`);
    swapWindowsApp(built, dir, staging);
    return appIn(dir, p.os);
  }
  if (p.os === 'darwin' && !(await isBungeeApp(built, run))) throw new LauncherError('refused', `The app in ${what} is not Bungee (${APP_ID}). Refused.`);
  const image = p.os === 'linux' && statSync(built).isFile();
  const app = image ? appImageIn(dir) : appIn(dir, p.os);
  const target = p.os === 'linux' && !image ? dirname(app) : app;
  const old = `${target}.old-${process.pid}`;
  if (existsSync(target)) renameSync(target, old);
  try {
    renameSync(built, target);
  } catch (e) {
    if (existsSync(old)) renameSync(old, target);
    throw e;
  }
  rmSync(old, { recursive: true, force: true });
  // On Linux there are two shapes of Bungee, and only the new one stays.
  if (p.os === 'linux') rmSync(image ? dirname(appIn(dir, p.os)) : appImageIn(dir), { recursive: true, force: true });
  return app;
}

/** A hash of a Mac app's code seal. Each build has its own; null when there is none. */
export function sealOf(app: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(join(app, 'Contents', '_CodeSignature', 'CodeResources'))).digest('hex');
  } catch {
    return null;
  }
}

/**
 * The rule macOS knows a signed app by, which every build from the same Developer
 * ID shares. Null for an ad hoc app: its rule is its own hash, so each build is a
 * different app to macOS.
 */
export async function signerRule(app: string, run: Exec = exec): Promise<string | null> {
  const said = await run('/usr/bin/codesign', ['-d', '-r-', app]).catch(() => '');
  const rule = /^designated => (.+)$/m.exec(said)?.[1];
  return rule && !rule.includes('cdhash') ? rule : null;
}

/** The privacy lists macOS keeps Bungee in: Accessibility, Screen Recording, Input Monitoring, posting input, the microphone. */
export const PRIVACY_LISTS = ['Accessibility', 'ScreenCapture', 'ListenEvent', 'PostEvent', 'Microphone'] as const;

/** The app's record of which system requests this build has shown, in its data folder. */
export const ASK_RECORD = 'permission-asks.json';

const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/**
 * Takes Bungee off the system's privacy lists. It never turns anything on.
 *
 * macOS knows an ad hoc build by its code hash (signerRule). After a
 * new build, or a reinstall, the old switch stays on in System Settings while
 * meaning nothing, and Bungee reads "off" under a switch that shows "on".
 * Clearing the entries lets the installed build ask again. macOS takes the
 * bundle id only while an app with it is installed and known to it.
 */
export async function clearPrivacy(app: string, run: Exec = exec): Promise<boolean> {
  await run(LSREGISTER, ['-f', app]).catch(() => '');
  let all = true;
  for (const list of PRIVACY_LISTS) {
    const ok = await run('/usr/bin/tccutil', ['reset', list, APP_ID]).then(
      () => true,
      () => false,
    );
    all &&= ok;
  }
  return all;
}

/**
 * Whether to touch the system's privacy lists. They belong to the bundle id, so
 * every copy of Bungee shares them; a chosen install folder (a test, or a second
 * copy) leaves them to the copy the person uses.
 */
export function ownsPrivacy(p: Place): boolean {
  return p.os === 'darwin' && !p.env.BUNGEE_INSTALL_DIR;
}

/** Whether this is the copy a running Bungee comes from, which has to quit before it is replaced. */
export function isMainCopy(p: Place): boolean {
  return !p.env.BUNGEE_INSTALL_DIR;
}

/** Windows keeps a file that something still has open. What stays now, the next install clears away. */
function clearLater(staging: string): void {
  try {
    rmSync(staging, { recursive: true, force: true });
  } catch {
    return;
  }
}

/** What an install is about to download, for the question to the person. */
export interface Offer {
  version: string;
  /** Bytes to download. */
  size: number;
  /** The downloads: what each is and where it comes from. */
  downloads: { what: string; from: string; size: number }[];
  /** The app itself is in this package, and only what others publish is downloaded. */
  own: boolean;
}

/** An app that has been offered: called after a yes, it downloads, checks and lays out the app in `staging`. */
interface Job {
  offer: Offer;
  what: string;
  build(staging: string, progress?: Progress): Promise<string>;
}

export interface Parts {
  recipe: Recipe;
  dir: string;
}

/** The parts in this package for a system. Windows on ARM runs the build for Intel processors. */
export function partsFor(parts: string, p: Place): Parts {
  try {
    const found = recipeFor(parts, p.os, p.arch) ?? (p.os === 'win32' && p.arch === 'arm64' ? recipeFor(parts, 'win32', 'x64') : null);
    if (found) return found;
  } catch (e) {
    throw new LauncherError('bad-release', `This copy of bungee-irci is damaged: ${reasonOf(e)}. Get a new one: npx bungee-irci@latest`);
  }
  throw new LauncherError('no-build', `There is no Bungee for ${OS_WORDS[p.os]} on ${p.arch}.${intelMac(p.os, p.arch)}`);
}

const DOWNLOAD_TRIES = 3;

/**
 * The app from the parts in this package. `instead` is another place to take the downloads from: a
 * folder or an address that has files of the same names, for a computer that can't reach the makers'
 * own. The checksums are the same, so it does not have to be trusted.
 */
function fromParts(parts: Parts, f: typeof fetch | undefined, instead: Location | null): Job {
  const { recipe, dir } = parts;
  const files = recipe.sources.map((s) => {
    const u = new URL(s.url);
    const name = basename(u.pathname);
    const at: Location = instead ?? { kind: 'url', base: new URL('./', u) };
    return { s, at, file: { os: recipe.os, arch: recipe.arch, name, sha256: s.sha256, size: s.size } satisfies ReleaseFile };
  });
  const total = files.reduce((n, x) => n + x.file.size, 0);
  return {
    what: 'the app put together from its parts',
    offer: { version: recipe.version, size: total, own: true, downloads: files.map((x) => ({ what: x.s.what, from: describeLocation(x.at), size: x.file.size })) },
    build: async (staging, progress) => {
      let before = 0;
      const got: string[] = [];
      for (const { at, file } of files) {
        const to = join(staging, file.name);
        for (let left = DOWNLOAD_TRIES; ; ) {
          try {
            await fetchChecked(at, file, to, progress && ((done) => progress(before + done, total)), f);
            break;
          } catch (e) {
            // Only a connection that broke is worth another try: a wrong file stays wrong.
            if (--left === 0 || !(e instanceof LauncherError) || e.code !== 'failed' || at.kind === 'dir') throw e;
          }
        }
        before += file.size;
        got.push(to);
      }
      const unpacked = join(staging, 'unpacked');
      mkdirSync(unpacked);
      try {
        assemble(recipe, dir, got, unpacked);
      } catch (e) {
        throw new LauncherError(e instanceof PartsError ? 'refused' : 'failed', `Bungee could not be put together: ${reasonOf(e)}. Nothing was installed.${e instanceof PartsError ? ' Get a new copy: npx bungee-irci@latest' : ''}`);
      }
      return recipe.os === 'darwin' ? join(unpacked, 'Bungee.app') : unpacked;
    },
  };
}

/** A finished build from a release: a folder, or an address. */
async function fromRelease(l: Location, p: Place, f: typeof fetch | undefined, run: Exec): Promise<Job> {
  const release = await readRelease(l, f);
  const file = pickFile(release, p.os, p.arch);
  return {
    what: file.name,
    offer: { version: release.version, size: file.size, own: false, downloads: [{ what: `Bungee ${release.version}`, from: describeLocation(l), size: file.size }] },
    build: async (staging, progress) => {
      const archive = join(staging, file.name);
      await fetchChecked(l, file, archive, progress, f);
      const unpacked = join(staging, 'unpacked');
      mkdirSync(unpacked);
      return unpackBuild(archive, file, p, unpacked, run);
    },
  };
}

/** The whole path: see what there is for this system, ask, download, check, put it in place. */
export async function install(
  from: Location | Parts,
  p: Place,
  hooks: {
    confirm(offer: Offer): Promise<boolean>;
    progress?: Progress;
    fetch?: typeof fetch;
    run?: Exec;
    /** Another place to take a package's downloads from. */
    instead?: Location | null;
    /** Called once the new app is complete, just before an app that is there is replaced. */
    beforeReplace?(old: string): Promise<void>;
  },
): Promise<{ app: string; version: string; newBuild: boolean; replaced: boolean } | null> {
  const old = tooOld(p);
  if (old) throw new LauncherError('no-build', old);
  const run = hooks.run ?? exec;
  const dir = installDir(p);
  const target = appIn(dir, p.os);
  // Another app that happens to have Bungee's name is never replaced.
  if (p.os === 'darwin' && existsSync(target) && !(await isBungeeApp(target, run))) {
    throw new LauncherError('refused', `${target} is already there and it is not Bungee. Move or rename it and run this again. Nothing was changed.`);
  }
  const job = 'recipe' in from ? fromParts(from, hooks.fetch, hooks.instead ?? null) : await fromRelease(from, p, hooks.fetch, run);
  if (!(await hooks.confirm(job.offer))) return null;
  let staging: string;
  try {
    mkdirSync(dir, { recursive: true });
    sweepLeftovers(dir);
    staging = mkdtempSync(join(dir, STAGING));
  } catch (e) {
    throw new LauncherError('failed', `Could not write to ${dir}: ${reasonOf(e)}. Nothing was installed.`);
  }
  // Ctrl+C skips the finally below, and would leave a half download or a whole unpacked app behind.
  const interrupted = () => {
    rmSync(staging, { recursive: true, force: true });
    process.exit(130);
  };
  process.once('SIGINT', interrupted);
  try {
    const built = await job.build(staging, hooks.progress);
    const there = findIn(dir, p.os);
    const before = p.os === 'darwin' ? sealOf(target) : null;
    const signer = before === null ? null : await signerRule(target, run);
    if (there) await hooks.beforeReplace?.(there);
    const app = await putInPlace(built, job.what, p, staging, run);
    const known = before !== null && (sealOf(app) === before || (signer !== null && (await signerRule(app, run)) === signer));
    // With no app there before, one may have been deleted by hand, leaving its switches behind.
    return { app, version: job.offer.version, newBuild: !known, replaced: there !== null };
  } finally {
    process.removeListener('SIGINT', interrupted);
    if (p.os === 'win32') clearLater(staging);
    else rmSync(staging, { recursive: true, force: true });
  }
}

/** Whatever Bungee is in this install folder already. */
function findIn(dir: string, os: Os): string | null {
  return [appIn(dir, os), ...(os === 'linux' ? [appImageIn(dir)] : [])].find((x) => existsSync(x)) ?? null;
}

/** On a Linux that doesn't let programs make a sandbox of their own, Chromium starts only without its sandbox. The AppImage asks the same way. */
async function linuxArgs(run: Exec): Promise<string[]> {
  return run('unshare', ['-Ur', 'true']).then(
    () => [],
    () => ['--no-sandbox'],
  );
}

/**
 * Opens the app the normal way, so the system's permissions belong to Bungee and not to this terminal.
 * Quietly: on a Mac, whatever the person is working in stays in front.
 */
export async function openApp(app: string, os: Os, o: { quietly?: boolean; run?: Exec } = {}): Promise<void> {
  const [cmd, args] = os === 'darwin' ? ['/usr/bin/open', [...(o.quietly ? ['-g'] : []), app]] : [app, os === 'linux' && !app.endsWith('.AppImage') ? await linuxArgs(o.run ?? exec) : []];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  // Without a listener, a program that can't start would end this one.
  child.on('error', () => undefined);
  child.unref();
}

/** Where the person's own list of apps has its entry for Bungee. A Mac finds an app in the Applications folder by itself. */
function menuEntry(p: Place): string | null {
  const home = p.home ?? homedir();
  if (p.os === 'win32') return join(p.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Bungee.lnk');
  if (p.os === 'linux') return join(p.env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'applications', 'bungee.desktop');
  return null;
}

/** Puts Bungee in the Start menu or the app menu. A copy in a chosen folder stays out of it. Whether it worked; Bungee runs without it. */
export async function addToMenu(app: string, p: Place, run: Exec = exec): Promise<boolean> {
  const at = menuEntry(p);
  if (!at || p.env.BUNGEE_INSTALL_DIR) return false;
  try {
    mkdirSync(dirname(at), { recursive: true });
    if (p.os === 'win32') {
      const q = (w: string) => `'${w.replaceAll("'", "''")}'`;
      const powershell = join(p.env.SystemRoot ?? process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(at)}); $s.TargetPath = ${q(app)}; $s.WorkingDirectory = ${q(dirname(app))}; $s.Save()`]);
      return true;
    }
    // In a .desktop file a quoted word may hold spaces, and these four need a backslash; a percent sign is doubled.
    const word = (w: string) => `"${w.replace(/["`$\\]/g, '\\$&').replaceAll('%', '%%')}"`;
    const icon = join(dirname(app), 'resources', 'icon.png');
    const args = app.endsWith('.AppImage') ? [] : await linuxArgs(run);
    writeFileSync(at, ['[Desktop Entry]', 'Type=Application', 'Name=Bungee', 'Comment=Say what you want done, and snap back what was done', `Exec=${[word(app), ...args].join(' ')}`, ...(existsSync(icon) ? [`Icon=${icon}`] : []), 'StartupWMClass=Bungee', 'Categories=Utility;', 'Terminal=false', ''].join('\n'));
    return true;
  } catch {
    return false;
  }
}

export function removeFromMenu(p: Place): void {
  const at = menuEntry(p);
  if (at && !p.env.BUNGEE_INSTALL_DIR) rmSync(at, { force: true });
}

export function sizeWords(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function osWords(os: Os): string {
  return OS_WORDS[os];
}

/** A one-line bar for a terminal: [##########··········] 52%  59/114 MB */
export function progressBar(done: number, total: number, width = 24): string {
  const f = total > 0 ? Math.min(1, done / total) : 0;
  const n = Math.round(f * width);
  return `[${'#'.repeat(n)}${'·'.repeat(width - n)}] ${String(Math.floor(f * 100)).padStart(3)}%  ${sizeWords(done)} of ${sizeWords(total)}`;
}

export const FROM_SOURCE = `To build Bungee yourself you need Node 22.12 or later, git, and on macOS the
Xcode command line tools, on Windows Go. In a copy of the Bungee repository:

  npm ci
  npm run setup
  node scripts/package.mjs
  node packages/cli/dist/bungee.cjs install --release ./release

The last step checks the build against the list package.mjs writes, installs it
for you only and leaves your system settings alone. On Windows the build is in
./release/windows and on Linux in ./release/linux, and neither has been tried on
a real computer yet.
`;
