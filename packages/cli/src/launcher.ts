// Finding, installing, opening and removing the Bungee app, for `bungee`,
// `bungee install` and `bungee uninstall`. Nothing is downloaded without the
// person's yes. A download is unpacked only after its size and SHA-256 match
// the release's list, and it is installed for this user only, without admin
// rights.

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, createReadStream, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The list of files in a release, next to them at the release location. */
export const MANIFEST = 'bungee-release.json';
export const APP_ID = 'app.bungee.desktop';
/** Filled in by `scripts/pack-npm.mjs --release <address>` when the npm package is packed for a release. */
declare const BUNGEE_DEFAULT_RELEASE: string | undefined;
/** Where `bungee install` downloads from without --release: the release the npm package was packed for. None in a source build. */
export const DEFAULT_RELEASE: string | null = typeof BUNGEE_DEFAULT_RELEASE === 'string' && BUNGEE_DEFAULT_RELEASE ? BUNGEE_DEFAULT_RELEASE : null;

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
      throw new LauncherError('failed', `Could not reach ${l.base.host}: ${e instanceof Error ? e.message : String(e)}`);
    }
    checkFinalUrl(res);
    if (!res.ok) throw new LauncherError('bad-release', `${l.base.host} has no release list (HTTP ${res.status}).`);
    text = await res.text();
    if (text.length > MAX_MANIFEST) throw new LauncherError('bad-release', 'The release list is too large.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new LauncherError('bad-release', 'The release list is not valid JSON.');
  }
  return parseRelease(raw);
}

/** The build for this system, preferring the app archive over installers. */
export function pickFile(r: Release, os: Os, arch: CpuArch): ReleaseFile {
  const ok = r.files.filter((f) => f.os === os && f.arch === arch);
  const want = os === 'darwin' ? /\.zip$/ : os === 'linux' ? /\.AppImage$/ : /\.zip$/;
  const f = ok.find((x) => want.test(x.name));
  if (!f) throw new LauncherError('no-build', `Release ${r.version} has no build for ${OS_WORDS[os]} on ${arch}.`);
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
    throw e;
  }
}

export interface Place {
  os: Os;
  arch: CpuArch;
  env: NodeJS.ProcessEnv;
  home?: string;
}

/** Where a per-user install goes. BUNGEE_INSTALL_DIR moves it, for tests or a custom place. */
export function installDir(p: Place): string {
  if (p.env.BUNGEE_INSTALL_DIR) return resolve(p.env.BUNGEE_INSTALL_DIR);
  const home = p.home ?? homedir();
  if (p.os === 'darwin') return join(home, 'Applications');
  if (p.os === 'win32') return join(p.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Programs', 'Bungee');
  return join(p.env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'bungee');
}

/** The app inside an install folder: what gets opened and what uninstall removes. */
export function appIn(dir: string, os: Os): string {
  return os === 'darwin' ? join(dir, 'Bungee.app') : os === 'win32' ? join(dir, 'Bungee.exe') : join(dir, 'Bungee.AppImage');
}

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
  const mine = appIn(installDir(p), p.os);
  if (p.os === 'darwin') {
    // A chosen install folder is the only place looked at.
    const places = p.env.BUNGEE_INSTALL_DIR ? [mine] : [mine, '/Applications/Bungee.app'];
    for (const app of places) if (await isBungeeApp(app, run)) return app;
    return null;
  }
  return existsSync(mine) ? mine : null;
}

/**
 * Unpacks a checked download into the install folder. The new app is put
 * together beside the old one and swapped in only when it is complete.
 */
export async function installFrom(archive: string, file: ReleaseFile, p: Place, staging: string, run: Exec = exec): Promise<string> {
  const dir = installDir(p);
  const target = appIn(dir, p.os);
  const unpacked = join(staging, 'unpacked');
  mkdirSync(unpacked, { recursive: true });
  let built: string;
  if (p.os === 'darwin') {
    // ditto keeps the app's symlinks and permissions, which Electron's frameworks need.
    await run('/usr/bin/ditto', ['-x', '-k', archive, unpacked]);
    const top = readdirSync(unpacked).filter((n) => n !== '__MACOSX');
    if (top.length !== 1 || top[0] !== 'Bungee.app') throw new LauncherError('refused', `${file.name} does not hold just Bungee.app. Refused.`);
    built = join(unpacked, 'Bungee.app');
    if (!(await isBungeeApp(built, run))) throw new LauncherError('refused', `The app in ${file.name} is not Bungee (${APP_ID}). Refused.`);
  } else if (p.os === 'linux') {
    built = join(unpacked, 'Bungee.AppImage');
    renameSync(archive, built);
    chmodSync(built, 0o755);
  } else {
    // Windows 10 and later ship bsdtar, which reads zip archives. It is named by its full path:
    // a bare 'tar' would be looked for in the current folder first, where anyone could plant one.
    const tar = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');
    if (!existsSync(tar)) throw new LauncherError('failed', `Windows' own tar.exe was not found at ${tar}, so the download cannot be unpacked.`);
    await run(tar, ['-xf', archive, '-C', unpacked]);
    if (!existsSync(join(unpacked, 'Bungee.exe'))) throw new LauncherError('refused', `${file.name} has no Bungee.exe. Refused.`);
    built = unpacked;
  }
  if (p.os === 'win32') {
    // On Windows the folder is the app: clear out an old Bungee, never anything else.
    if (existsSync(target)) for (const n of readdirSync(dir)) if (!n.startsWith('.bungee-install-')) rmSync(join(dir, n), { recursive: true, force: true });
    for (const n of readdirSync(built)) renameSync(join(built, n), join(dir, n));
    return target;
  }
  const old = `${target}.old-${process.pid}`;
  if (existsSync(target)) renameSync(target, old);
  try {
    renameSync(built, target);
  } catch (e) {
    if (existsSync(old)) renameSync(old, target);
    throw e;
  }
  rmSync(old, { recursive: true, force: true });
  return target;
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

/** The whole path: read the list, pick this system's build, check it, install it. */
export async function install(
  l: Location,
  p: Place,
  hooks: { confirm(release: Release, file: ReleaseFile): Promise<boolean>; progress?: Progress; fetch?: typeof fetch; run?: Exec },
): Promise<{ app: string; release: Release; file: ReleaseFile; newBuild: boolean } | null> {
  const release = await readRelease(l, hooks.fetch);
  const file = pickFile(release, p.os, p.arch);
  if (!(await hooks.confirm(release, file))) return null;
  const dir = installDir(p);
  mkdirSync(dir, { recursive: true });
  const staging = mkdtempSync(join(dir, '.bungee-install-'));
  try {
    const archive = join(staging, file.name);
    await fetchChecked(l, file, archive, hooks.progress, hooks.fetch);
    const old = appIn(dir, p.os);
    const before = p.os === 'darwin' ? sealOf(old) : null;
    const signer = before === null ? null : await signerRule(old, hooks.run);
    const app = await installFrom(archive, file, p, staging, hooks.run);
    const known = before !== null && (sealOf(app) === before || (signer !== null && (await signerRule(app, hooks.run)) === signer));
    // With no app there before, one may have been deleted by hand, leaving its switches behind.
    return { app, release, file, newBuild: !known };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Opens the app the normal way, so the system's permissions belong to Bungee and not to this terminal. */
export function openApp(app: string, os: Os): void {
  const child = os === 'darwin' ? spawn('/usr/bin/open', [app], { detached: true, stdio: 'ignore' }) : spawn(app, [], { detached: true, stdio: 'ignore' });
  child.unref();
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
Xcode command line tools. In a copy of the Bungee repository:

  npm ci
  npm run setup
  node scripts/package.mjs
  bungee install --release ./release

The last step checks the build against the list package.mjs writes, installs it
for you only and leaves your system settings alone.
`;
