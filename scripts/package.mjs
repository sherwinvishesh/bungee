#!/usr/bin/env node
// Packages Bungee for release with electron-builder.
//
//   node scripts/package.mjs            this platform and architecture
//   node scripts/package.mjs --windows  the Windows app (x64), from any system with Go
//   node scripts/package.mjs --linux [--arch arm64]   the Linux app (x64 unless asked), the same way
//
// Output goes to ./release/. On macOS: a zip of Bungee.app, signed ad hoc unless
// the environment names an Apple Developer ID (scripts/signing.mjs; RELEASING.md
// says what each means for people downloading it).
//
// The Windows app is an unsigned zip in ./release/windows/, with a release list of its
// own, and the Linux app an AppImage in ./release/linux/. They stay out of ./release/
// because scripts/release.mjs publishes the list it finds there and uploads only the Mac zip.
//
// Each app is also taken apart into release/parts/<system>-<processor>/, which is what the npm
// package holds of it (scripts/make-parts.mjs, scripts/pack-npm.mjs).
//
// The app is staged first in build/release-app/ with only what it runs: the
// minified bundles and a package.json with no dependencies. esbuild has already
// inlined every library, so electron-builder has nothing to collect or rebuild.

import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeParts } from './make-parts.mjs';
import { checkSignature, signingFrom } from './signing.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { build, Platform, Arch } = require('electron-builder');
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');

const node = process.execPath;
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], ...opts }).toString();
const appPkg = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8'));
const electronVersion = JSON.parse(readFileSync(join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const version = appPkg.version;
const windows = process.platform === 'win32' || process.argv.includes('--windows');
const linux = !windows && (process.platform === 'linux' || process.argv.includes('--linux'));
const elsewhere = windows ? 'windows' : linux ? 'linux' : null;
const cpu = process.argv.includes('--arch') ? process.argv[process.argv.indexOf('--arch') + 1] : elsewhere ? 'x64' : process.arch;
if (cpu !== 'x64' && cpu !== 'arm64') throw new Error('--arch takes x64 or arm64.');
if (windows && cpu !== 'x64') throw new Error('The Windows app is for x64 only.');
const forThem = elsewhere ? [`--${elsewhere}`, '--arch', cpu] : [];
const stage = join(root, 'build', elsewhere ? `release-app-${elsewhere}` : 'release-app');
const out = elsewhere ? join(root, 'release', elsewhere) : join(root, 'release');
const helperName = windows ? 'bungee-helper.exe' : 'bungee-helper';
const helperFile = linux && process.platform !== 'linux' ? `bungee-helper-linux-${cpu}` : helperName;
const helper = join(root, 'build', 'helper', helperFile);

// Before the slow part, so settings that can't work stop it here.
const signing = elsewhere ? null : signingFrom(process.env);
// Never let electron-builder look through the keychain for a signing identity: it gets the one named, or none.
process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';

console.log('• Building release bundles');
run(node, [join(root, 'scripts', 'build.mjs'), '--release']);
// Always from source: a helper left from an earlier build would ship without its latest fixes.
console.log(`• Building the ${windows ? 'Windows' : linux ? 'Linux' : 'macOS'} helper`);
run(node, [join(root, 'scripts', 'build-helper.mjs'), ...forThem]);
console.log('• Staging the speech library');
run(node, [join(root, 'scripts', 'stage-speech.mjs'), ...forThem]);
const speech = join(root, 'build', windows ? 'speech-windows' : linux ? `speech-linux-${cpu}` : 'speech');

console.log('• Staging the app');
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(join(root, 'apps', 'desktop', 'dist'), join(stage, 'dist'), { recursive: true, filter: (p) => !p.endsWith('.map') });
writeFileSync(
  join(stage, 'package.json'),
  JSON.stringify({ name: 'bungee', productName: 'Bungee', ...(linux ? { desktopName: 'bungee.desktop' } : {}), version, description: 'An open-source desktop agent.', author: 'Bungee contributors', license: 'Apache-2.0', main: 'dist/main.cjs' }, null, 2) + '\n',
);

let icon;
if (windows) {
  icon = join(root, 'apps', 'desktop', 'assets', 'icon.ico');
} else if (linux) {
  icon = join(root, 'apps', 'desktop', 'assets', 'icon.png');
} else {
  const iconset = join(stage, 'res', 'icon.iconset');
  mkdirSync(iconset, { recursive: true });
  const png = join(root, 'apps', 'desktop', 'assets', 'icon.png');
  for (const s of [16, 32, 128, 256, 512]) {
    run('sips', ['-z', String(s), String(s), png, '--out', join(iconset, `icon_${s}x${s}.png`)]);
    run('sips', ['-z', String(s * 2), String(s * 2), png, '--out', join(iconset, `icon_${s}x${s}@2x.png`)]);
  }
  icon = join(stage, 'res', 'icon.icns');
  run('iconutil', ['-c', 'icns', iconset, '-o', icon]);
  rmSync(iconset, { recursive: true, force: true });
}

// Licence texts for everything shipped inside the app, next to Bungee's own.
const licences = join(stage, 'res', 'THIRD_PARTY_LICENSES.txt');
mkdirSync(dirname(licences), { recursive: true });
run(process.execPath, [join(root, 'scripts', 'notices.mjs'), '--check', '--licenses', licences]);

/** Electron's own build for another system, checked against the checksums inside the electron package. */
async function electronForThem() {
  const platform = windows ? 'win32' : 'linux';
  if (process.platform === platform && process.arch === cpu) return join(root, 'node_modules', 'electron', 'dist');
  const fromElectron = createRequire(join(root, 'node_modules', 'electron', 'package.json'));
  console.log(`• Fetching Electron ${electronVersion} for ${windows ? 'Windows' : 'Linux'} (${cpu})`);
  return fromElectron('@electron/get').downloadArtifact({ version: electronVersion, artifactName: 'electron', platform, arch: cpu, checksums: fromElectron('./checksums.json') });
}

const voice = 'Bungee listens only while you hold the talk shortcut, so you can say what to do.';
const config = {
  appId: 'app.bungee.desktop',
  productName: 'Bungee',
  copyright: 'Copyright © 2026 Sherwin Vishesh Jathanna. Apache-2.0 licence.',
  electronVersion,
  electronDist: elsewhere ? await electronForThem() : join(root, 'node_modules', 'electron', 'dist'),
  directories: { output: out, buildResources: join(stage, 'res') },
  files: ['dist/**/*', 'package.json'],
  asar: true,
  npmRebuild: false,
  nodeGypRebuild: false,
  extraResources: [
    { from: licences, to: 'THIRD_PARTY_LICENSES.txt' },
    { from: join(root, 'LICENSE'), to: 'LICENSE' },
    { from: join(root, 'NOTICE'), to: 'NOTICE' },
    // For the entry in the app menu, which the launcher writes.
    ...(linux ? [{ from: icon, to: 'icon.png' }] : []),
    ...(existsSync(helper) ? [{ from: helper, to: join('helper', helperName) }] : []),
    // Push-to-talk's speech library, for this platform only. The model itself is downloaded in Settings.
    ...(existsSync(speech) ? [{ from: speech, to: 'speech', filter: ['**/*', '!staged.json'] }] : []),
  ],
  // Locks the packaged app down: no running as plain Node, no NODE_OPTIONS or
  // --inspect, code only from the signed archive, and the archive checked.
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  afterPack: join(root, 'scripts', 'after-pack.cjs'),
  ...(linux
    ? {
        // The runtime that needs nothing installed: the older one asks for FUSE 2, which new systems no longer have.
        toolsets: { appimage: '1.0.3' },
        appImage: { artifactName: `Bungee-${version}-linux-${cpu}.AppImage` },
        linux: { target: 'AppImage', icon, category: 'Utility', executableName: 'bungee', synopsis: 'An open-source desktop agent', syncDesktopName: true, desktop: { entry: { StartupWMClass: 'Bungee', Comment: 'Say what you want done, and snap back what was done' } } },
      }
    : {}),
  ...(windows ? { win: { target: 'dir', icon, signExecutable: false, requestedExecutionLevel: 'asInvoker' } } : {}),
  mac: {
    target: 'dir',
    ...signing?.mac,
    category: 'public.app-category.productivity',
    minimumSystemVersion: '14.0',
    darkModeSupport: true,
    icon,
    extendInfo: { LSUIElement: true, NSMicrophoneUsageDescription: voice, NSAudioCaptureUsageDescription: voice },
  },
  publish: null,
};

const arch = cpu === 'arm64' ? Arch.arm64 : Arch.x64;
const platform = windows ? Platform.WINDOWS : linux ? Platform.LINUX : Platform.MAC;

console.log(`• Packaging with electron-builder (Electron ${electronVersion}, ${windows ? 'Windows ' : linux ? 'Linux ' : ''}${cpu})`);
const t = Date.now();
await build({ projectDir: stage, config, targets: platform.createTarget([linux ? 'AppImage' : 'dir'], arch), publish: 'never' });

/** The fuses as they are in a finished program, or an error when one is not as intended. */
async function fusesOf(exe) {
  const wire = await getCurrentFuseWire(exe);
  const fuseState = Object.fromEntries(
    Object.entries(FuseV1Options)
      .filter(([k]) => Number.isNaN(Number(k)))
      .map(([name, idx]) => [name, String.fromCharCode(wire[idx])]),
  );
  const bad = [
    ['RunAsNode', '0'],
    ['EnableNodeOptionsEnvironmentVariable', '0'],
    ['EnableNodeCliInspectArguments', '0'],
    ['EnableEmbeddedAsarIntegrityValidation', '1'],
    ['OnlyLoadAppFromAsar', '1'],
  ].filter(([k, want]) => fuseState[k] !== want);
  if (bad.length) throw new Error(`Fuses not set as intended: ${JSON.stringify(bad)}`);
  return Object.entries(fuseState).map(([k, v]) => `${k}=${v}`).join(' ');
}

/** What the npm package holds of this app. */
function parts(app) {
  return makeParts({ app, os: windows ? 'win32' : linux ? 'linux' : 'darwin', arch: cpu, version, electron: electronVersion, dest: join(root, 'release', 'parts') });
}

if (elsewhere) {
  await (windows ? finishWindows() : finishLinux());
  process.exit(0);
}

/** Checks the unpacked Linux app that went into the AppImage. Nothing here runs it. */
async function finishLinux() {
  const app = join(out, cpu === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked');
  const all = readdirSync(app, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
  for (const p of ['bungee', 'resources/app.asar', `resources/helper/${helperName}`, 'resources/THIRD_PARTY_LICENSES.txt', `resources/speech/node_modules/sherpa-onnx-linux-${cpu}/package.json`]) {
    if (!existsSync(join(app, p))) throw new Error(`${p} is missing from the Linux app.`);
  }
  // Every program in it is one for Linux and this processor.
  const programs = all.map((p) => [p, elfOf(p)]).filter(([p, kind]) => kind !== null || /\.(so(\.\d+)*|node)$/.test(p));
  const wrong = programs.filter(([, kind]) => kind !== cpu);
  if (wrong.length) throw new Error(`Not for Linux on ${cpu}: ${wrong.map(([p, kind]) => `${p} (${kind})`).join(', ')}`);
  if (!(statSync(join(app, 'resources', 'helper', helperName)).mode & 0o111)) throw new Error('The helper is not marked as a program.');
  const fuses = await fusesOf(join(app, 'bungee'));
  const image = join(out, `Bungee-${version}-linux-${cpu}.AppImage`);
  if (elfOf(image) !== cpu) throw new Error(`${image} is not an AppImage for ${cpu}.`);
  run(node, [join(root, 'scripts', 'release-manifest.mjs'), out]);
  await parts(app);
  rmSync(app, { recursive: true, force: true });
  console.log(`
Packaged in ${((Date.now() - t) / 1000).toFixed(1)} s
  ${image}  (${(statSync(image).size / 1048576).toFixed(0)} MB, ${programs.length} programs and libraries, all for Linux on ${cpu})
  On Linux, install it with: node packages/cli/dist/bungee.cjs install --release ./release/linux
  not signed; not run on Linux by this script; fuses: ${fuses}`);
}

/** Which processor a Linux program is for, from its own header. Null for a file that is no program. */
function elfOf(path) {
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(20);
    if (readSync(fd, b, 0, 20, 0) < 20 || b.toString('latin1', 0, 4) !== '\x7fELF') return null;
    return { 62: 'x64', 183: 'arm64', 3: 'x86' }[b.readUInt16LE(18)] ?? 'unknown';
  } finally {
    closeSync(fd);
  }
}

/** Checks the unpacked Windows app and zips it. Nothing here runs it: that takes a Windows computer. */
async function finishWindows() {
  const app = join(out, 'win-unpacked');
  const all = readdirSync(app, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
  const has = (...p) => {
    if (!existsSync(join(app, ...p))) throw new Error(`${p.join('/')} is missing from the Windows app.`);
  };
  has('Bungee.exe');
  has('resources', 'app.asar');
  has('resources', 'helper', helperName);
  has('resources', 'THIRD_PARTY_LICENSES.txt');
  has('resources', 'speech', 'node_modules', 'sherpa-onnx-node', 'package.json');
  has('resources', 'speech', 'node_modules', 'sherpa-onnx-win-x64', 'package.json');
  // Every program in it is one for 64-bit Windows, none for the system it was put together on.
  const programs = all.filter((p) => /\.(exe|dll|node)$/i.test(p));
  const wrong = programs.filter((p) => machineOf(p) !== 'x64');
  if (wrong.length) throw new Error(`Not for 64-bit Windows: ${wrong.join(', ')}`);
  const fuses = await fusesOf(join(app, 'Bungee.exe'));
  const zip = join(out, `Bungee-${version}-win-x64.zip`);
  rmSync(zip, { force: true });
  // The files lie at the top of the zip, because on Windows the install folder is the app. This is the
  // same tar that Windows has and that the launcher unpacks it with.
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
  run(tar, ['--format', 'zip', '-cf', zip, '-C', app, ...readdirSync(app).sort()]);
  run(node, [join(root, 'scripts', 'release-manifest.mjs'), out]);
  const mb = (n) => (n / 1048576).toFixed(0);
  const size = all.reduce((n, p) => n + statSync(p).size, 0);
  await parts(app);
  rmSync(app, { recursive: true, force: true });
  console.log(`
Packaged in ${((Date.now() - t) / 1000).toFixed(1)} s
  ${zip}  (${mb(statSync(zip).size)} MB; the app inside is ${mb(size)} MB, ${programs.length} programs and libraries, all for 64-bit Windows)
  On Windows, install it with: node packages/cli/dist/bungee.cjs install --release ./release/windows
  not signed; never run on Windows by this script; fuses: ${fuses}`);
}

/** Which processor a Windows program is for, from its own header. */
function machineOf(path) {
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(4096);
    const n = readSync(fd, b, 0, b.length, 0);
    const at = n > 64 && b.toString('latin1', 0, 2) === 'MZ' ? b.readUInt32LE(60) : -1;
    if (at < 0 || at + 6 > n || b.toString('latin1', at, at + 4) !== 'PE\0\0') return 'not a Windows program';
    return { 0x8664: 'x64', 0xaa64: 'arm64', 0x14c: 'x86' }[b.readUInt16LE(at + 4)] ?? 'unknown';
  } finally {
    closeSync(fd);
  }
}

const appPath = join(out, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Bungee.app');
if (!existsSync(appPath)) throw new Error(`electron-builder finished but ${appPath} is missing.`);

// Checks: signature, fuses, identity.
run('codesign', ['--verify', '--deep', '--strict', appPath]);
// codesign describes a signature on stderr.
const wrong = checkSignature(signing, spawnSync('codesign', ['-dvv', appPath], { encoding: 'utf8' }).stderr);
if (wrong.length) throw new Error(`The app is not signed as asked: ${wrong.join('; ')}.`);
if (signing.notarize) {
  run('xcrun', ['stapler', 'validate', appPath]);
  run('spctl', ['--assess', '--type', 'execute', appPath]);
}
const fuses = await fusesOf(join(appPath, 'Contents', 'MacOS', 'Bungee'));
const id = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', join(appPath, 'Contents', 'Info.plist')]).trim();
if (id !== config.appId) throw new Error(`Unexpected bundle id ${id}`);
if (existsSync(helper) && !existsSync(join(appPath, 'Contents', 'Resources', 'helper', helperName))) throw new Error('The helper is missing from the app.');
if (existsSync(speech) && !existsSync(join(appPath, 'Contents', 'Resources', 'speech', 'node_modules', 'sherpa-onnx-node', 'package.json'))) throw new Error('The speech library is missing from the app.');

const zip = join(out, `Bungee-${version}-mac-${process.arch}.zip`);
rmSync(zip, { force: true });
run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, zip]);
// The list bungee install checks downloads against.
run(node, [join(root, 'scripts', 'release-manifest.mjs'), out]);
const mb = (p) => (Number(run('du', ['-sk', p]).split('\t')[0]) / 1024).toFixed(0);
const appMb = mb(appPath);
await parts(dirname(appPath));
// The zip is what gets installed. A Bungee.app left in this folder shows up in Spotlight beside the
// installed one, and opening it runs a second copy from inside the project.
rmSync(dirname(appPath), { recursive: true, force: true });
console.log(`
Packaged in ${((Date.now() - t) / 1000).toFixed(1)} s
  ${zip}  (${(statSync(zip).size / 1048576).toFixed(0)} MB; the app inside is ${appMb} MB)
  Install it with: node packages/cli/dist/bungee.cjs install --release ./release
  ${signing.words}, fuses: ${fuses}`);
