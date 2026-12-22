#!/usr/bin/env node
// Packages Bungee for release with electron-builder.
//
//   node scripts/package.mjs            this platform and architecture
//
// Output goes to ./release/. On macOS: a zip of Bungee.app, signed ad hoc unless
// the environment names an Apple Developer ID (scripts/signing.mjs; RELEASING.md
// says what each means for people downloading it).
//
// The app is staged first in build/release-app/ with only what it runs: the
// minified bundles and a package.json with no dependencies. esbuild has already
// inlined every library, so electron-builder has nothing to collect or rebuild.

import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
const stage = join(root, 'build', 'release-app');
const out = join(root, 'release');
const helperName = process.platform === 'win32' ? 'bungee-helper.exe' : 'bungee-helper';
const helper = join(root, 'build', 'helper', helperName);

// Before the slow part, so settings that can't work stop it here.
const signing = signingFrom(process.env);
// Never let electron-builder look through the keychain for a signing identity: it gets the one named, or none.
process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';

console.log('• Building release bundles');
run(node, [join(root, 'scripts', 'build.mjs'), '--release']);
if (process.platform === 'darwin') {
  // Always from source: a helper left from an earlier build would ship without its latest fixes.
  console.log('• Building the macOS helper');
  run(node, [join(root, 'scripts', 'build-helper.mjs')]);
}
console.log('• Staging the speech library');
run(node, [join(root, 'scripts', 'stage-speech.mjs')]);
const speech = join(root, 'build', 'speech');

console.log('• Staging the app');
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(join(root, 'apps', 'desktop', 'dist'), join(stage, 'dist'), { recursive: true, filter: (p) => !p.endsWith('.map') });
writeFileSync(
  join(stage, 'package.json'),
  JSON.stringify({ name: 'bungee', productName: 'Bungee', version, description: 'An open-source desktop agent.', author: 'Bungee contributors', license: 'Apache-2.0', main: 'dist/main.cjs' }, null, 2) + '\n',
);

let icon;
if (process.platform === 'darwin') {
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

const voice = 'Bungee listens only while you hold the talk shortcut, so you can say what to do.';
const config = {
  appId: 'app.bungee.desktop',
  productName: 'Bungee',
  copyright: 'Copyright © 2026 Sherwin Vishesh Jathanna. Apache-2.0 licence.',
  electronVersion,
  electronDist: join(root, 'node_modules', 'electron', 'dist'),
  directories: { output: out, buildResources: join(stage, 'res') },
  files: ['dist/**/*', 'package.json'],
  asar: true,
  npmRebuild: false,
  nodeGypRebuild: false,
  extraResources: [
    { from: licences, to: 'THIRD_PARTY_LICENSES.txt' },
    { from: join(root, 'LICENSE'), to: 'LICENSE' },
    { from: join(root, 'NOTICE'), to: 'NOTICE' },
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
  mac: {
    target: 'dir',
    ...signing.mac,
    category: 'public.app-category.productivity',
    minimumSystemVersion: '14.0',
    darkModeSupport: true,
    icon,
    extendInfo: { LSUIElement: true, NSMicrophoneUsageDescription: voice, NSAudioCaptureUsageDescription: voice },
  },
  publish: null,
};

const arch = process.arch === 'arm64' ? Arch.arm64 : Arch.x64;
const platform = process.platform === 'darwin' ? Platform.MAC : process.platform === 'win32' ? Platform.WINDOWS : Platform.LINUX;
if (platform !== Platform.MAC) {
  console.error('Packaging is wired up for macOS so far. Windows and Linux come with their drivers.');
  process.exit(1);
}

console.log(`• Packaging with electron-builder (Electron ${electronVersion}, ${process.arch})`);
const t = Date.now();
await build({ projectDir: stage, config, targets: platform.createTarget(['dir'], arch), publish: 'never' });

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
const exe = join(appPath, 'Contents', 'MacOS', 'Bungee');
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
// The zip is what gets installed. A Bungee.app left in this folder shows up in Spotlight beside the
// installed one, and opening it runs a second copy from inside the project.
rmSync(dirname(appPath), { recursive: true, force: true });
console.log(`
Packaged in ${((Date.now() - t) / 1000).toFixed(1)} s
  ${zip}  (${(statSync(zip).size / 1048576).toFixed(0)} MB; the app inside is ${appMb} MB)
  Install it with: node packages/cli/dist/bungee.cjs install --release ./release
  ${signing.words}, fuses: ${Object.entries(fuseState).map(([k, v]) => `${k}=${v}`).join(' ')}`);
