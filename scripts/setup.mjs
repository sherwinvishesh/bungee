#!/usr/bin/env node
// One command from a fresh clone to a runnable development build:
//
//   npm run setup
//
// 1. Installs dependencies exactly as locked, with install scripts turned off.
// 2. Fetches the Electron binary through Electron's own installer (the one
//    install script we allow, run by name).
// 3. On macOS, builds the Swift helper and the "Bungee Dev" app wrapper.
// 4. Builds the app bundles and the bungee command.
//
// Options: --no-install skips step 1; --no-dev-app skips the Bungee Dev wrapper
// (for CI, or a second checkout that should not replace the staged copy).

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const [major] = process.versions.node.split('.').map(Number);
if (major < 22) {
  console.error(`Bungee needs Node 22 or newer; this is Node ${process.versions.node}.`);
  process.exit(1);
}

function step(title, cmd, args) {
  const t = Date.now();
  process.stdout.write(`• ${title}… `);
  try {
    execFileSync(cmd, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' && cmd.endsWith('.cmd') });
  } catch (e) {
    console.log('failed');
    console.error(String(e.stderr ?? e.message).trim());
    process.exit(1);
  }
  console.log(`done in ${((Date.now() - t) / 1000).toFixed(1)} s`);
}

if (!process.argv.includes('--no-install')) step('Installing dependencies', npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
step('Fetching Electron', process.execPath, [join(root, 'node_modules', 'electron', 'install.js')]);
if (process.platform === 'darwin') {
  if (existsSync('/usr/bin/swiftc') || existsSync('/usr/bin/xcrun')) step('Building the macOS helper', process.execPath, [join(root, 'scripts', 'build-helper.mjs')]);
  else console.log('• Skipped the macOS helper: install the Xcode command line tools (xcode-select --install).');
}
if (process.platform !== 'darwin') step('Building the desktop helper (needs Go)', process.execPath, [join(root, 'scripts', 'build-helper.mjs')]);
step('Building the app', process.execPath, [join(root, 'scripts', 'build.mjs')]);
const devApp = process.platform === 'darwin' && !process.argv.includes('--no-dev-app');
if (devApp) step('Making Bungee Dev.app', process.execPath, [join(root, 'scripts', 'dev-bundle.mjs')]);

console.log(`
Ready. Next:
  npm run check                    typecheck, lint and tests
  ${devApp ? 'open "build/Bungee Dev.app"       start Bungee (development build)' : 'npx electron apps/desktop/dist/main.cjs   start Bungee (development build)'}
  node packages/cli/dist/bungee.cjs --help
`);
