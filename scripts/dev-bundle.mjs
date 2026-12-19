#!/usr/bin/env node
// Makes build/Bungee Dev.app on macOS and stages the current build for it.
//
// The bundle is a copy of Electron with its own name and bundle id, whose only
// code is a tiny loader. macOS ties Accessibility and Screen Recording
// permission to an app's identity, so the person grants them once to
// "Bungee Dev" and rebuilding the code never asks again.
//
// The loader runs a copy of apps/desktop/dist (and the helper) staged in Bungee
// Dev's own app-data folder, ~/Library/Application Support/Bungee Dev/code. It
// does not read the project folder directly: the project may sit in Downloads,
// Documents or Desktop, which macOS guards, and the app would then have to ask
// for that whole folder.
//
// The bundle is signed ad hoc once. Signing it again changes its identity and
// macOS forgets the permissions, so this script leaves an existing bundle alone
// unless its Electron version or layout changed, or --force is given. Staging
// runs every time.
//
//   node scripts/dev-bundle.mjs [--force]

import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.log('The development bundle is only needed on macOS.');
  process.exit(0);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const electronApp = join(root, 'node_modules', 'electron', 'dist', 'Electron.app');
const target = join(root, 'build', 'Bungee Dev.app');
const resources = join(target, 'Contents', 'Resources');
const markerPath = join(resources, 'bungee-dev.json');
const dist = join(root, 'apps', 'desktop', 'dist');
const helper = join(root, 'build', 'helper', 'bungee-helper');
// The loader below works this path out for itself at run time; keep the two in step.
const codeDir = join(homedir(), 'Library', 'Application Support', 'Bungee Dev', 'code');
const appPkg = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8'));
const electronVersion = JSON.parse(readFileSync(join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const marker = { electron: electronVersion, bundleId: 'app.bungee.desktop.dev', layout: 2 };

if (!existsSync(electronApp)) {
  console.error('Electron is not installed. Run `npm run setup` first.');
  process.exit(1);
}
if (!existsSync(join(dist, 'main.cjs'))) {
  console.error('The app is not built. Run `npm run build` first.');
  process.exit(1);
}

const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

function makeBundle() {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  // ditto keeps the framework symlinks and extended attributes intact.
  run('ditto', [electronApp, target]);

  const plist = join(target, 'Contents', 'Info.plist');
  const set = (key, type, value) => run('plutil', ['-replace', key, `-${type}`, value, plist]);
  set('CFBundleIdentifier', 'string', marker.bundleId);
  set('CFBundleName', 'string', 'Bungee Dev');
  set('CFBundleDisplayName', 'string', 'Bungee Dev');
  set('CFBundleShortVersionString', 'string', appPkg.version);
  set('CFBundleVersion', 'string', appPkg.version);
  // A menu-bar app: no Dock icon. The Playground asks for one when it opens.
  set('LSUIElement', 'bool', 'YES');
  set('NSMicrophoneUsageDescription', 'string', 'Bungee listens only while you hold the talk shortcut, so you can say what to do.');
  set('NSAudioCaptureUsageDescription', 'string', 'Bungee listens only while you hold the talk shortcut, so you can say what to do.');
  for (const key of ['NSCameraUsageDescription', 'NSBluetoothAlwaysUsageDescription', 'NSBluetoothPeripheralUsageDescription']) {
    try {
      run('plutil', ['-remove', key, plist]);
    } catch {
      // Not present in this Electron version.
    }
  }

  // Our icon, as an .icns built from the 1024 px PNG.
  const icon = join(root, 'apps', 'desktop', 'assets', 'icon.png');
  if (existsSync(icon)) {
    const work = join(root, 'build', '.icon-work');
    rmSync(work, { recursive: true, force: true });
    const iconset = join(work, 'icon.iconset');
    mkdirSync(iconset, { recursive: true });
    for (const s of [16, 32, 128, 256, 512]) {
      run('sips', ['-z', String(s), String(s), icon, '--out', join(iconset, `icon_${s}x${s}.png`)]);
      run('sips', ['-z', String(s * 2), String(s * 2), icon, '--out', join(iconset, `icon_${s}x${s}@2x.png`)]);
    }
    run('iconutil', ['-c', 'icns', iconset, '-o', join(resources, 'electron.icns')]);
    rmSync(work, { recursive: true, force: true });
  }

  // The loader. It never changes after signing.
  rmSync(join(resources, 'default_app.asar'), { force: true });
  const appDir = join(resources, 'app');
  mkdirSync(appDir);
  writeFileSync(join(appDir, 'package.json'), JSON.stringify({ name: 'bungee-dev', productName: 'Bungee Dev', version: appPkg.version, main: 'loader.cjs' }, null, 2) + '\n');
  writeFileSync(
    join(appDir, 'loader.cjs'),
    [
      '// Bungee Dev: runs the development build that scripts/dev-bundle.mjs staged',
      "// in Bungee Dev's app-data folder.",
      "const { join } = require('node:path');",
      "const { homedir } = require('node:os');",
      "require(join(homedir(), 'Library', 'Application Support', 'Bungee Dev', 'code', 'app', 'main.cjs'));",
      '',
    ].join('\n'),
  );
  writeFileSync(markerPath, JSON.stringify(marker, null, 2) + '\n');

  run('codesign', ['--force', '--deep', '--sign', '-', target]);
  run('codesign', ['--verify', '--deep', '--strict', target]);
  console.log(`Made ${target} (Electron ${electronVersion}, signed ad hoc).`);
}

let fresh = true;
if (existsSync(markerPath) && !process.argv.includes('--force')) {
  const old = JSON.parse(readFileSync(markerPath, 'utf8'));
  fresh = JSON.stringify(old) !== JSON.stringify(marker);
  if (fresh) console.log('Bungee Dev.app is out of date and will be rebuilt. macOS will ask for its permissions again.');
}
if (fresh) makeBundle();

// Stage the build and the helper where the loader looks for them.
mkdirSync(codeDir, { recursive: true, mode: 0o700 });
chmodSync(dirname(codeDir), 0o700);
rmSync(join(codeDir, 'app'), { recursive: true, force: true });
cpSync(dist, join(codeDir, 'app'), { recursive: true });
writeFileSync(join(codeDir, 'app', 'dev-stage.json'), JSON.stringify({ stagedAt: new Date().toISOString(), version: appPkg.version }, null, 2) + '\n');
mkdirSync(join(codeDir, 'helper'), { recursive: true });
const swift = join(root, 'apps', 'desktop', 'native', 'macos', 'Sources');
const newest = Math.max(...readdirSync(swift).map((f) => statSync(join(swift, f)).mtimeMs));
if (!existsSync(helper) || statSync(helper).mtimeMs < newest) {
  execFileSync(process.execPath, [join(root, 'scripts', 'build-helper.mjs')], { stdio: 'inherit', cwd: root });
}
if (existsSync(helper)) {
  copyFileSync(helper, join(codeDir, 'helper', 'bungee-helper'));
  chmodSync(join(codeDir, 'helper', 'bungee-helper'), 0o755);
} else {
  console.log('No helper to stage yet: run `node scripts/build-helper.mjs`. Bungee Dev starts, but cannot see or act.');
}
// The speech library for push-to-talk, copied only when it changed.
execFileSync(process.execPath, [join(root, 'scripts', 'stage-speech.mjs')], { stdio: 'inherit' });
const speech = join(root, 'build', 'speech');
const stagedSpeech = join(codeDir, 'speech');
const speechMarker = (dir) => (existsSync(join(dir, 'staged.json')) ? readFileSync(join(dir, 'staged.json'), 'utf8') : null);
if (!existsSync(speech)) rmSync(stagedSpeech, { recursive: true, force: true });
else if (speechMarker(speech) !== speechMarker(stagedSpeech)) {
  rmSync(stagedSpeech, { recursive: true, force: true });
  cpSync(speech, stagedSpeech, { recursive: true });
}
console.log(`${fresh ? '' : 'Bungee Dev.app is up to date. '}Staged the build in ${codeDir}.`);
