#!/usr/bin/env node
// Makes build/Bungee Dev.app on macOS: a copy of Electron with its own name and
// bundle id, whose only code is a two-line loader that runs this project's
// apps/desktop/dist/main.cjs. macOS ties Accessibility and Screen Recording
// permission to an app's identity, so the person grants them once to
// "Bungee Dev" and rebuilding the code never asks again.
//
// The bundle is signed ad hoc once. Signing it again changes its identity and
// macOS forgets the permissions, so this script leaves an existing bundle alone
// unless its Electron version or project path changed, or --force is given.
//
//   node scripts/dev-bundle.mjs [--force]

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const mainEntry = join(root, 'apps', 'desktop', 'dist', 'main.cjs');
const appPkg = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8'));
const electronVersion = JSON.parse(readFileSync(join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const marker = { electron: electronVersion, main: mainEntry, bundleId: 'app.bungee.desktop.dev', layout: 1 };

if (!existsSync(electronApp)) {
  console.error('Electron is not installed. Run `npm run setup` first.');
  process.exit(1);
}

const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

if (existsSync(markerPath) && !process.argv.includes('--force')) {
  const old = JSON.parse(readFileSync(markerPath, 'utf8'));
  if (JSON.stringify(old) === JSON.stringify(marker)) {
    console.log(`Bungee Dev.app is up to date: ${target}`);
    process.exit(0);
  }
  console.log('Bungee Dev.app is out of date and will be rebuilt. macOS will ask for its permissions again.');
}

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
  const set = join(work, 'icon.iconset');
  mkdirSync(set, { recursive: true });
  for (const s of [16, 32, 128, 256, 512]) {
    run('sips', ['-z', String(s), String(s), icon, '--out', join(set, `icon_${s}x${s}.png`)]);
    run('sips', ['-z', String(s * 2), String(s * 2), icon, '--out', join(set, `icon_${s}x${s}@2x.png`)]);
  }
  run('iconutil', ['-c', 'icns', set, '-o', join(resources, 'electron.icns')]);
  rmSync(work, { recursive: true, force: true });
}

// The loader. It never changes after signing; the code it loads lives in the project.
rmSync(join(resources, 'default_app.asar'), { force: true });
const appDir = join(resources, 'app');
mkdirSync(appDir);
writeFileSync(join(appDir, 'package.json'), JSON.stringify({ name: 'bungee-dev', productName: 'Bungee Dev', version: appPkg.version, main: 'loader.cjs' }, null, 2) + '\n');
writeFileSync(join(appDir, 'loader.cjs'), `// Bungee Dev: runs the development build from the project folder.\nrequire(${JSON.stringify(mainEntry)});\n`);
writeFileSync(markerPath, JSON.stringify(marker, null, 2) + '\n');

run('codesign', ['--force', '--deep', '--sign', '-', target]);
run('codesign', ['--verify', '--deep', '--strict', target]);
console.log(`Made ${target} (Electron ${electronVersion}, signed ad hoc).`);
